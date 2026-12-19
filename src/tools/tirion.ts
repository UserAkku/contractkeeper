/**
 * Tirion, driven headlessly.
 *
 * Tirion is a terminal coding agent, so the integration is its real headless
 * contract, not a wrapper around a prompt string:
 *
 *   tirion --prompt <task> --cd <isolated worktree> --format result-json
 *          --result-file <path> --output-schema @schema.json
 *          --prompt-permission-mode fail-on-ask|allow-and-record
 *          --access workspace --timeout <seconds> --session-id <id>
 *
 * The run happens in a git worktree that contains only the repository, so the
 * worker cannot see the rest of the machine. Its diff is captured afterwards,
 * which is what the Auditor and the diff policy inspect.
 */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";

export interface TirionRunOptions {
  readonly bin: string;
  readonly cwd: string;
  readonly prompt: string;
  readonly timeoutSeconds: number;
  readonly resultFile: string;
  readonly outputSchemaPath?: string;
  readonly sessionId?: string;
  readonly access?: "manual" | "workspace" | "auto" | "full";
  readonly permissionMode?: "allow-and-record" | "fail-on-ask" | "auto-approve-ask";
  readonly ephemeral?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly onStart?: (pid: number, argv: readonly string[]) => void;
}

export interface TirionRunResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly sessionId: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly result: unknown | null;
  readonly resultFile: string;
  readonly diff: string;
  readonly filesChanged: readonly string[];
  readonly argv: readonly string[];
}

/**
 * Resolve the worker binary against a fixed list of directories instead of
 * letting the child inherit whatever `PATH` happens to contain. The operator
 * still chooses the binary (TIRION_BIN); this only decides where a bare name is
 * looked up, so an inherited or attacker-writable PATH cannot redirect it.
 */
export function resolveBinary(bin: string, home = process.env.HOME ?? ""): string {
  if (bin.includes("/")) return bin;
  const fixed = ["/usr/local/bin", "/usr/bin", "/bin", `${home}/.local/bin`];
  for (const dir of fixed) {
    const candidate = join(dir, bin);
    if (existsSync(candidate)) return candidate;
  }
  return bin;
}

export function buildTirionArgs(options: TirionRunOptions): string[] {
  const args = [
    "--prompt",
    options.prompt,
    "--cd",
    options.cwd,
    "--format",
    "result-json",
    "--result-file",
    options.resultFile,
    "--prompt-permission-mode",
    options.permissionMode ?? "fail-on-ask",
    "--access",
    options.access ?? "workspace",
    "--timeout",
    String(options.timeoutSeconds),
    "--quiet"
  ];
  if (options.outputSchemaPath) args.push("--output-schema", `@${options.outputSchemaPath}`);
  if (options.sessionId) args.push("--session-id", options.sessionId);
  if (options.ephemeral) args.push("--ephemeral");
  return args;
}

export async function runTirion(options: TirionRunOptions): Promise<TirionRunResult> {
  const argv = buildTirionArgs(options);
  const startedAt = Date.now();
  // An explicit env replaces the parent's instead of merging over it: the crew
  // passes a scrubbed environment so the worker cannot read credentials it does
  // not need.
  const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env), TIRION_NO_UPDATE_CHECK: "1" };
  // The worker is started from a fixed directory list, not from an inherited
  // PATH: a bare "tirion" resolves to whatever the caller's PATH happens to
  // contain, which is how a headless run ended in "spawn tirion EACCES".
  const bin = resolveBinary(options.bin, env.HOME ?? process.env.HOME ?? "");

  return new Promise<TirionRunResult>((resolve) => {
    const child = spawn(bin, argv, {
      cwd: options.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const cap = 400_000;

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < cap) stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < cap) stderr += chunk.toString();
    });
    options.onStart?.(child.pid ?? -1, argv);

    const killTree = (signal: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
        try {
          child.kill(signal);
        } catch {
          // already gone
        }
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree("SIGTERM");
      setTimeout(() => killTree("SIGKILL"), 5000);
    }, (options.timeoutSeconds + 20) * 1000);

    child.on("exit", (code) => {
      clearTimeout(timer);
      const durationMs = Date.now() - startedAt;
      const diff = captureDiff(options.cwd);
      resolve({
        ok: code === 0 && !timedOut,
        exitCode: code,
        timedOut,
        durationMs,
        sessionId: readSessionId(options.resultFile, stderr),
        stdout,
        stderr,
        result: readResultFile(options.resultFile),
        resultFile: options.resultFile,
        diff: diff.patch,
        filesChanged: diff.files,
        argv
      });
    });

    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        exitCode: null,
        timedOut: false,
        durationMs: Date.now() - startedAt,
        sessionId: null,
        stdout,
        stderr: `${stderr}\n${error.message}`,
        result: null,
        resultFile: options.resultFile,
        diff: "",
        filesChanged: [],
        argv
      });
    });
  });
}

function readResultFile(path: string): unknown | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return readFileSync(path, "utf8");
  }
}

function readSessionId(resultFile: string, stderr: string): string | null {
  const result = readResultFile(resultFile);
  if (result && typeof result === "object") {
    const record = result as Record<string, unknown>;
    for (const key of ["session_id", "sessionId", "session"]) {
      const value = record[key];
      if (typeof value === "string" && value.startsWith("sess_")) return value;
    }
  }
  const match = /(sess_[0-9a-f]{4,})/.exec(stderr);
  return match?.[1] ?? null;
}

/**
 * Stage everything the worker wrote, read it as a patch, then leave the tree as
 * it was.
 *
 * The pathspec deliberately names nothing: `git add -A` already skips ignored
 * paths, while naming an ignored one (`node_modules`, linked into every
 * worktree) makes git exit non-zero, which used to turn a real repair into an
 * empty patch. Staging also picks up work the worker staged itself and never
 * committed, which a plain `git diff` cannot see.
 */
export function captureDiff(cwd: string): { patch: string; files: string[] } {
  try {
    execFileSync(resolveBinary("git"), ["add", "-A"], { cwd, stdio: "ignore" });
    const patch = execFileSync(resolveBinary("git"), ["diff", "--cached", "--binary"], { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
    const names = execFileSync(resolveBinary("git"), ["diff", "--cached", "--name-only"], { cwd, encoding: "utf8" });
    execFileSync(resolveBinary("git"), ["reset"], { cwd, stdio: "ignore" });
    return { patch, files: names.split("\n").filter((line) => line.trim() !== "") };
  } catch {
    return { patch: "", files: [] };
  }
}

export async function tirionVersion(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(bin, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.on("error", () => resolve(null));
    child.on("exit", () => resolve(out.trim() || null));
    setTimeout(() => {
      child.kill("SIGKILL");
      resolve(null);
    }, 10000);
  });
}

export function cleanResultFile(path: string): void {
  rmSync(path, { force: true });
}
