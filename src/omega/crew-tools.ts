/**
 * The deterministic tools the workflow nodes call.
 *
 * Everything that can be done by ordinary code is done by ordinary code: probes,
 * tests, the gate, the diff check, the PR. The model is only asked the three
 * questions a model is actually needed for (classify, instruct, audit).
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync, copyFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { tool as omegaTool, type ToolDefinition } from "@future-agi/omega-core";
import type { Config } from "../config.js";
import type { Store } from "../state/store.js";
import type { ShiftLog } from "../log/jsonl.js";
import { EvidenceBundle } from "../verification/evidence.js";
import { evaluateAcceptance, type AcceptanceInput } from "../verification/acceptance.js";
import { evaluateGitDiff, loadPolicy } from "../verification/diff-policy.js";
import { loadContract, loadScenarios, runProbes, startApiFrom, hashFile, type ProbeRun } from "../tools/probes.js";
import { runTirion } from "../tools/tirion.js";
import { clearStaleScannerLock, type GateState, type GateResult } from "../tools/sonar.js";
import { runRemediationCycle } from "../verification/cycle.js";
import { type GateFinding, type GateSnapshot, type RemediationPolicy } from "../verification/remediation.js";
import { publishPullRequest, deterministicBranch } from "../publish/publisher.js";
import type { GithubClient } from "../tools/github.js";
import type { SonarClient } from "../tools/sonar.js";
import { ensureBranchWorktree, ensureDetachedWorktree, commitAll, pushBranch, headOf, git } from "../worktree.js";

/**
 * Omega types a tool's result as JsonValue. These tools return plain JSON
 * objects assembled from typed pieces, so the boundary cast lives here instead
 * of at every return statement.
 */
type LooseToolInput = Record<string, string>;
const tool = omegaTool as unknown as (definition: {
  name: string;
  description: string;
  inputSchema: LooseToolInput;
  execute: (input: any) => unknown;
}) => ToolDefinition;

export interface CrewContext {
  readonly config: Config;
  readonly store: Store;
  readonly log: ShiftLog;
  readonly repoRoot: string;
  readonly contractDir: string;
  readonly workRoot: string;
  readonly github: GithubClient | null;
  readonly sonar: SonarClient | null;
}

export function parseJsonAnswer(content: unknown): Record<string, unknown> | null {
  if (typeof content !== "string") {
    if (content && typeof content === "object") return content as Record<string, unknown>;
    return null;
  }
  const trimmed = content.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function run(command: string, args: readonly string[], cwd: string, timeoutMs = 600000): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(resolveCommand(command), args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...childEnv(), PATH: fixedPath() }
    });
    let output = "";
    const cap = 200_000;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (output.length < cap) output += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (output.length < cap) output += chunk.toString();
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, output: error.message });
    });
  });
}

/**
 * The environment a child process gets.
 *
 * The worker holds the GitHub, SonarQube and model credentials. Anything the
 * crew executes runs as a child of this process and can read its environment,
 * so an inherited process.env hands the candidate's own code every credential
 * the crew has. They are removed by name before the child starts; the few
 * children that genuinely need one get it explicitly.
 */
const SECRET_ENV = /(TOKEN|SECRET|PASSWORD|API_KEY|^GITHUB_|^GH_|^SONAR_|^CK_MODEL|^GOOGLE_|^GEMINI_)/i;

/**
 * The directories a child may look a program up in. An inherited PATH is
 * whatever the worker was started with, so it is replaced by this fixed list:
 * the node installation's own bin directory (where npx lives) and the ordinary
 * system directories.
 */
export function fixedPath(): string {
  const home = process.env.HOME ?? "";
  return ["/usr/local/bin", "/usr/bin", "/bin", dirname(process.execPath), join(home, ".local/bin")].join(":");
}

export function resolveCommand(command: string): string {
  if (command.includes("/")) return command;
  for (const dir of fixedPath().split(":")) {
    if (dir === "") continue;
    const candidate = join(dir, command);
    if (existsSync(candidate)) return candidate;
  }
  return command;
}

function scrubEnv(keep: readonly RegExp[] = []): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (SECRET_ENV.test(key) && !keep.some((pattern) => pattern.test(key))) continue;
    env[key] = value;
  }
  return env;
}

/** Children that execute candidate code: no worker credential at all. */
export function childEnv(): NodeJS.ProcessEnv {
  return scrubEnv();
}

/**
 * Tirion needs its model key and nothing else. It never talks to GitHub or
 * SonarQube, so those credentials stay out of its environment even though it is
 * the one child allowed a key.
 */
export function tirionEnv(): NodeJS.ProcessEnv {
  return scrubEnv([/^CK_MODEL_API_KEY$/, /^GOOGLE_API_KEY$/, /^GEMINI_API_KEY$/]);
}

function requireTask(ctx: CrewContext, taskId: string) {
  const task = ctx.store.getTask(taskId);
  if (!task) throw new Error(`unknown task ${taskId}`);
  return task;
}

function evidence(ctx: CrewContext, taskId: string): EvidenceBundle {
  return new EvidenceBundle(join(ctx.workRoot, "evidence"), ctx.store, taskId);
}

export function createCrewTools(ctx: CrewContext) {
  const probeCandidate = tool({
    name: "probe_candidate",
    description: "Boot the candidate commit in an isolated worktree and run the frozen consumer scenarios against it over HTTP.",
    inputSchema: { taskId: "string" },
    execute: async ({ taskId }: { taskId: string }) => {
      const task = requireTask(ctx, taskId);
      const startedAt = Date.now();
      ctx.store.updateTask(taskId, { status: "probing" });
      const worktree = join(ctx.workRoot, taskId, "candidate");
      ensureDetachedWorktree(ctx.repoRoot, worktree, task.candidateCommit);
      const contract = loadContract(ctx.contractDir);
      const scenarios = loadScenarios(ctx.contractDir);
      const api = await startApiFrom(worktree);
      try {
        const run = await runProbes(api.baseUrl, contract, scenarios);
        const ref = evidence(ctx, taskId).write("probe_before", { ...run, commit: task.candidateCommit });
        ctx.store.recordStep(taskId, "probe_candidate", "succeeded", `${run.failing.length} failing`);
        ctx.log.write({
          event: "probe.candidate",
          taskId,
          candidateCommit: task.candidateCommit,
          failing: run.failing,
          scenarioCount: run.results.length,
          durationMs: Date.now() - startedAt,
          evidenceRef: ref.id
        });
        let diffStat = "";
        try {
          diffStat = execFileSync("git", ["diff", "--stat", `${task.baseCommit}..${task.candidateCommit}`], { cwd: ctx.repoRoot, encoding: "utf8" }).trim();
        } catch {
          diffStat = "diff unavailable";
        }
        return {
          ok: run.ok,
          failing: run.failing,
          contract: contract.endpoints.map((endpoint) => ({ id: endpoint.id, method: endpoint.method, path: endpoint.path, status: endpoint.status, schema: endpoint.schema })),
          consumerScenarios: scenarios.map((scenario) => ({ id: scenario.id, endpoint: scenario.endpoint, why: scenario.why })),
          diffStat,
          scenarioCount: run.results.length,
          results: run.results.map((r) => ({
            scenarioId: r.scenarioId,
            endpoint: r.endpoint,
            ok: r.ok,
            status: r.status,
            failedAssertions: r.assertions.filter((a) => !a.ok).map((a) => `${a.assertion}: ${a.detail}`),
            observed: r.observed
          })),
          evidenceRef: ref.id
        };
      } finally {
        await api.stop();
      }
    }
  });

  const parseScout = tool({
    name: "parse_scout",
    description: "Parse the Scout's JSON answer, record it as evidence, and return the fields the workflow branches on.",
    inputSchema: { taskId: "string", content: "string" },
    execute: ({ taskId, content }: { taskId: string; content: string }) => {
      const parsed = parseJsonAnswer(content) ?? {
        classification: "insufficient-evidence",
        rationale: "the Scout did not return JSON",
        endpoint: null,
        expectedField: null,
        observedField: null,
        evidenceId: null
      };
      evidence(ctx, taskId).write("scout", parsed);
      if (typeof parsed.classification === "string") {
        ctx.store.updateTask(taskId, { classification: parsed.classification });
      }
      ctx.log.write({ event: "agent.scout", taskId, classification: parsed.classification, rationale: parsed.rationale });
      return parsed;
    }
  });

  const parseEngineer = tool({
    name: "parse_engineer",
    description: "Parse the Repair Engineer's JSON answer into the instruction Tirion will follow.",
    inputSchema: { content: "string" },
    execute: ({ content }: { content: string }) => {
      const parsed = parseJsonAnswer(content) ?? { possible: false, instruction: "", files: [], restores: "", keeps: "", risk: "unparseable answer" };
      return parsed;
    }
  });

  const parseAuditor = tool({
    name: "parse_auditor",
    description: "Parse the Auditor's JSON answer, record it as evidence, and return the verdict.",
    inputSchema: { taskId: "string", content: "string" },
    execute: ({ taskId, content }: { taskId: string; content: string }) => {
      const parsed = parseJsonAnswer(content);
      const verdict =
        parsed && typeof parsed.verdict === "string"
          ? parsed
          : { verdict: "BLOCKED", objections: ["the Auditor did not return a verdict"], checked: [], confidence: "low", note: "auditor output unparseable" };
      evidence(ctx, taskId).write("auditor", verdict);
      ctx.log.write({ event: "agent.auditor", taskId, verdict: verdict.verdict, objections: verdict.objections });
      return verdict;
    }
  });

  const tirionRepair = tool({
    name: "tirion_repair",
    description: "Hand the Repair Engineer's instruction to Tirion in an isolated worktree, then capture the patch it produced.",
    inputSchema: { taskId: "string", instruction: "string", restores: "string", keeps: "string", scope: "string", verify: "string" },
    execute: async ({
      taskId,
      instruction,
      restores,
      keeps,
      scope,
      verify
    }: {
      taskId: string;
      instruction: string;
      restores: string;
      keeps: string;
      scope?: string;
      verify?: string;
    }) => {
      const task = requireTask(ctx, taskId);
      const previous = ctx.store.getSteps(taskId).filter((step) => step.step.startsWith("tirion_repair_")).length;
      const attempt = previous + 1;
      const priorAudit = evidence(ctx, taskId).read<{ objections?: string[] }>("auditor");
      const startedAt = Date.now();
      ctx.store.updateTask(taskId, { status: "repairing", attempt: Number(attempt) });
      const branch = deterministicBranch(taskId);
      const worktree = join(ctx.workRoot, taskId, "repair");
      ensureBranchWorktree(ctx.repoRoot, worktree, branch, task.candidateCommit);

      const schemaPath = join(ctx.workRoot, taskId, `repair-schema-${attempt}.json`);
      writeFileSync(
        schemaPath,
        JSON.stringify({
          type: "object",
          required: ["summary", "filesChanged"],
          properties: { summary: { type: "string" }, filesChanged: { type: "array", items: { type: "string" } } }
        })
      );
      const resultFile = join(ctx.workRoot, taskId, `tirion-attempt-${attempt}.json`);

      const prompt = [
        instruction,
        priorAudit && attempt > 1
          ? `\nA previous attempt was rejected by the auditor. Its objections, which this attempt must answer:\n- ${(priorAudit.objections ?? []).join("\n- ")}`
          : "",
        "",
        "Constraints, non-negotiable:",
        `- Only edit files under ${scope ?? "examples/catalog-api/"}.`,
        "- Keep the new behaviour working while restoring the released contract.",
        `- Restore: ${restores}`,
        `- Must keep working: ${keeps}`,
        // A repair verifies itself before it hands the patch back. A remediation
        // correction does not: the cycle re-runs the probes and the suite on the
        // commit the worker produced, so telling the worker to run them too makes
        // it ask for a permission the run does not grant, and the worker exits
        // non-zero with a correct patch - which is what the first correction run
        // did. The step that owns the check is the one that asks for it.
        ...(verify === "false" ? [] : ["- Run the existing test suite before you finish."]),
        "- Do not edit contracts/, src/, tests/, .github/ or sonar-project.properties."
      ].join("\n");

      const headBefore = headOf(worktree);
      const run = await runTirion({
        bin: ctx.config.tirionBin,
        cwd: worktree,
        prompt,
        timeoutSeconds: ctx.config.tirionTimeoutSeconds,
        resultFile,
        sessionId: `ck-${taskId.replace(/[^a-zA-Z0-9._-]/g, "-")}-a${attempt}-${Date.now().toString(36)}`,
        permissionMode: "fail-on-ask",
        access: "workspace",
        env: tirionEnv(),
        onStart: (pid, argv) => {
          ctx.log.write({ event: "tirion.started", taskId, attempt, pid, argv: argv.slice(0, 3).concat(["..."]) });
        }
      });

      // Tirion sometimes commits its own work, which leaves the working tree
      // clean and hides the change from a plain diff. Adopt whatever HEAD moved
      // to, so the repaired commit is never an empty string.
      let diff = run.diff;
      let filesChanged = run.filesChanged;
      let commit = "";
      if (diff.trim() !== "") {
        commit = commitAll(worktree, `contractkeeper: repair ${taskId} (attempt ${attempt})\n\n${instruction.slice(0, 400)}`);
      } else if (headOf(worktree) !== headBefore) {
        commit = headOf(worktree);
        diff = git(worktree, ["diff", `${headBefore}..${commit}`], { allowFailure: true });
        const changed = git(worktree, ["diff", "--name-only", `${headBefore}..${commit}`], { allowFailure: true });
        filesChanged = changed === "" ? [] : changed.split("\n").map((line: string) => line.trim()).filter(Boolean);
      }

      const patchHash = createHash("sha256").update(diff).digest("hex");

      const ref = evidence(ctx, taskId).write("patch", {
        attempt,
        commit,
        patchHash,
        filesChanged,
        diff,
        tirion: {
          ok: run.ok,
          exitCode: run.exitCode,
          timedOut: run.timedOut,
          durationMs: run.durationMs,
          sessionId: run.sessionId,
          stderrTail: run.stderr.slice(-4000)
        }
      });

      ctx.store.recordStep(taskId, `tirion_repair_${attempt}`, run.ok && commit !== "" ? "succeeded" : "failed", run.ok ? commit : run.stderr.slice(-400));
      if (commit !== "") ctx.store.updateTask(taskId, { patchHash });
      ctx.log.write({
        event: "tirion.finished",
        taskId,
        attempt,
        ok: run.ok,
        exitCode: run.exitCode,
        timedOut: run.timedOut,
        sessionId: run.sessionId,
        durationMs: Date.now() - startedAt,
        filesChanged: run.filesChanged,
        patchHash,
        commit,
        evidenceRef: ref.id
      });

      return {
        ok: run.ok && commit !== "",
        commit,
        patchHash,
        filesChanged: run.filesChanged,
        diff: run.diff.slice(0, 12000),
        sessionId: run.sessionId,
        evidenceRef: ref.id,
        failure: run.ok ? null : run.stderr.slice(-1200)
      };
    }
  });

  const runRegression = tool({
    name: "run_regression",
    description: "Run the existing test suite and the consumer probes against the repaired build.",
    inputSchema: { taskId: "string" },
    execute: async ({ taskId }: { taskId: string }) => {
      const task = requireTask(ctx, taskId);
      const startedAt = Date.now();
      ctx.store.updateTask(taskId, { status: "verifying" });
      const worktree = join(ctx.workRoot, taskId, "repair");

      // Scope before execution. The repair worktree holds code from the
      // candidate, and running the suite is the first moment any of it runs. A
      // patch that reaches a protected path is refused here, before a single
      // test or probe executes, and the refusal is stored as evidence so the
      // gate and the acceptance policy both read it.
      const bundle = evidence(ctx, taskId);
      const patch = bundle.read<{ commit: string }>("patch");
      const diff = evaluateGitDiff(loadPolicy(ctx.contractDir), worktree, task.candidateCommit, patch?.commit ?? "HEAD");
      bundle.write("diff", diff);
      if (!diff.ok) {
        ctx.store.recordStep(taskId, "run_regression", "failed", `scope: ${diff.violations.join("; ")}`);
        ctx.log.write({
          event: "verification.scope_refused",
          taskId,
          filesChanged: diff.filesChanged,
          violations: diff.violations
        });
        return { testsExitCode: null, probesOk: false, failing: [], diffOk: false, violations: diff.violations, evidenceRef: "diff", refusedBeforeExecution: true };
      }

      const tests = await run("npx", ["vitest", "run", "--reporter=dot"], worktree, 600000);
      const contract = loadContract(ctx.contractDir);
      const scenarios = loadScenarios(ctx.contractDir);
      const api = await startApiFrom(worktree);
      let probes;
      try {
        probes = await runProbes(api.baseUrl, contract, scenarios);
      } finally {
        await api.stop();
      }
      const ref = evidence(ctx, taskId).write("regression", {
        testsExitCode: tests.code,
        testsOutputTail: tests.output.slice(-6000),
        probes,
        commit: task.patchHash
      });
      ctx.store.recordStep(taskId, "run_regression", tests.code === 0 ? "succeeded" : "failed", `tests exit ${tests.code}, probes ${probes.ok ? "ok" : "failing"}`);
      ctx.log.write({
        event: "verification.regression",
        taskId,
        testsExitCode: tests.code,
        probesOk: probes.ok,
        failing: probes.failing,
        durationMs: Date.now() - startedAt,
        evidenceRef: ref.id
      });
      return { testsExitCode: tests.code, probesOk: probes.ok, failing: probes.failing, evidenceRef: ref.id };
    }
  });


/**
 * Produce the coverage report the gate reads, in the worktree being scanned.
 * Returns null when the project has no coverage script, so a repository that
 * does not measure coverage is not forced to.
 */
async function runCoverage(worktree: string): Promise<{ code: number; durationMs: number } | { skipped: string }> {
  const manifest = join(worktree, "package.json");
  if (!existsSync(manifest)) return { skipped: "no package.json in the worktree" };
  let scripts: Record<string, string> | undefined;
  try {
    scripts = (JSON.parse(readFileSync(manifest, "utf8")) as { scripts?: Record<string, string> }).scripts;
  } catch {
    return { skipped: "package.json is not readable as JSON" };
  }
  if (!scripts?.["test:coverage"]) return { skipped: "no test:coverage script" };
  // Run the worktree's own suite, so the report describes the repaired file as
  // it is now. A report copied from the main checkout maps to different line
  // numbers and leaves the repaired lines looking uncovered. The runner is
  // started from the absolute node binary, never from PATH.
  const vitest = join(worktree, "node_modules", "vitest", "vitest.mjs");
  if (!existsSync(vitest)) return { skipped: `no runner at ${vitest}` };
  const startedAt = Date.now();
  const result = await run(process.execPath, [vitest, "run", "--coverage"], worktree, 300000);
  return { code: result.code ?? -1, durationMs: Date.now() - startedAt };
}

  const sonarGate = tool({
    name: "sonar_gate",
    description: "Read the SonarQube quality gate for the repaired commit. Fails closed when there is no analysis for that commit.",
    inputSchema: { taskId: "string", commit: "string" },
    execute: async ({ taskId, commit }: { taskId: string; commit: string }) => {
      const startedAt = Date.now();
      const storedDiff = evidence(ctx, taskId).read<{ ok: boolean; violations: string[] }>("diff");
      if (storedDiff && !storedDiff.ok) {
        const refused = {
          state: "NONE" as const,
          analysisId: null,
          analysedCommit: null,
          conditions: [],
          detail: `the patch is out of scope: ${storedDiff.violations.join("; ")}`
        };
        evidence(ctx, taskId).write("sonar", refused);
        ctx.log.write({ event: "verification.sonar", taskId, state: "NONE", detail: refused.detail });
        return refused;
      }
      if (!ctx.sonar) {
        const result = { state: "NONE" as const, analysisId: null, analysedCommit: null, conditions: [], detail: "SonarQube is not configured" };
        evidence(ctx, taskId).write("sonar", result);
        ctx.log.write({ event: "verification.sonar", taskId, state: "NONE", detail: result.detail });
        return result;
      }
      // Deterministic analysis for the repaired commit: scan the repair worktree
      // first, so the analysis revision equals the commit the gate is read for.
      const scanner = ctx.config.sonar?.scannerCmd ?? null;
      const repairWorktree = join(ctx.workRoot, taskId, "repair");
      if (scanner && existsSync(repairWorktree)) {
        // The gate measures coverage on new code, and the repair worktree is a
        // separate directory: without its own report every repaired line counts
        // as uncovered and the gate fails on 0%. The regression step runs the
        // suite without coverage, so the report is produced here, once.
        const coverage = await runCoverage(repairWorktree);
        ctx.log.write(
          "skipped" in coverage
            ? { event: "verification.coverage_skipped", taskId, reason: coverage.skipped }
            : { event: "verification.coverage_report", taskId, exitCode: coverage.code, durationMs: coverage.durationMs }
        );
        const clearedLock = clearStaleScannerLock(repairWorktree);
        if (clearedLock) {
          ctx.log.write({ event: "verification.sonar_lock_cleared", taskId, path: clearedLock });
        }
        const scan = await run(
          scanner,
          [
            `-Dsonar.host.url=${ctx.config.sonar?.host ?? ""}`,
            `-Dsonar.token=${ctx.config.sonar?.token ?? ""}`,
            `-Dsonar.projectKey=${ctx.config.sonar?.projectKey ?? ""}`,
            `-Dsonar.scm.revision=${commit}`,
            // Passed explicitly as well as living in sonar-project.properties:
            // the report is produced in the worktree this scan runs in, and a
            // scan that does not read that file would measure zero coverage on
            // every corrected line. The correction runs showed exactly that
            // symptom; this makes the scan independent of the file being found.
            "-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info",
            ...(ctx.config.sonar?.branch ? [`-Dsonar.branch.name=${ctx.config.sonar.branch}`] : []),
            // The JavaScript/TypeScript bridge is a separate node process; on a
            // repository this size the default heap lets it die mid-analysis
            // with "End of stream" and the scan exits 3.
            "-Dsonar.javascript.node.maxspace=4096"
          ],
          repairWorktree,
          600000
        );
        // The tail is what the log shows; the whole output goes to a file, because
        // diagnosing a scan that reports zero coverage needs the coverage sensor's
        // own lines, and those are thousands of characters above the end.
        writeFileSync(join(ctx.workRoot, "evidence", taskId, `sonar_scan_${commit.slice(0, 7)}.log`), scan.output);
        evidence(ctx, taskId).write("sonar_scan", { commit, exitCode: scan.code, tail: scan.output.slice(-4000) });
        ctx.log.write({ event: "verification.sonar_scan", taskId, commit, exitCode: scan.code, durationMs: Date.now() - startedAt });
        if (scan.code !== 0) {
          const failed = {
            state: "NONE" as const,
            analysisId: null,
            analysedCommit: null,
            conditions: [],
            detail: `scan of ${commit.slice(0, 12)} failed with exit ${scan.code}`
          };
          evidence(ctx, taskId).write("sonar", failed);
          ctx.log.write({ event: "verification.sonar", taskId, state: "NONE", detail: failed.detail });
          return failed;
        }
      }
      const gate = await ctx.sonar.waitForGate(commit, {
        timeoutMs: (ctx.config.sonar?.gateTimeoutSeconds ?? 600) * 1000,
        intervalMs: 15000,
        onPoll: (poll, attempt) => {
          ctx.log.write({ event: "sonar.poll", taskId, attempt, state: poll.state, detail: poll.detail });
        }
      });
      evidence(ctx, taskId).write("sonar", gate);
      ctx.store.updateTask(taskId, { sonarAnalysis: gate.analysisId });
      ctx.log.write({ event: "verification.sonar", taskId, state: gate.state, analysisId: gate.analysisId, detail: gate.detail, durationMs: Date.now() - startedAt });
      return gate;
    }
  });

  const sonarRemediate = tool({
    name: "sonar_remediate",
    description: "When the gate fails for the repaired commit, turn the findings into a scoped correction, re-run the suite and ask for a fresh analysis of the new commit.",
    inputSchema: { taskId: "string", commit: "string" },
    execute: async ({ taskId, commit }: { taskId: string; commit: string }) => {
      const bundle = evidence(ctx, taskId);
      const stored = bundle.read<{ state: GateState; analysisId: string | null; analysedCommit: string | null }>("sonar");
      const before = {
        state: stored?.state ?? "UNKNOWN",
        analysisId: stored?.analysisId ?? null,
        commit: stored?.analysedCommit ?? commit
      };
      if (!ctx.sonar) {
        return { attempted: false, reason: "there is no Sonar client to ask", before, after: null, steps: [] };
      }
      const sonar = ctx.sonar;
      // Omega types a tool's execute with a runtime context second argument; the
      // crew calls its own tools with the input alone, so the call goes through
      // one narrow signature instead of a cast at every call site.
      const call = async <T>(fn: unknown, input: Record<string, string>): Promise<T> =>
        (fn as (i: Record<string, string>) => Promise<T>)(input);
      const result = await runRemediationCycle({
        commit: before.commit,
        // The paths a correction may touch are the contract's repairable paths,
        // never anything on its protected list. A finding inside src/verification/
        // is a finding for a human: the worker must not be able to edit the files
        // that decide whether its own work is accepted. Running the demo found
        // exactly this - the worker edited a protected file and the scope check
        // refused the patch before a single test ran.
        policy: { maxAttempts: 1, allowedPaths: loadPolicy(ctx.contractDir).repairable },
        host: ctx.config.sonar?.host ?? "",
        projectKey: ctx.config.sonar?.projectKey ?? "",
        deps: {
          gateFor: async () => before,
          findings: () => sonar.issuesNewCode(),
          repair: async (instruction: string) => {
            const repaired = await call<{ ok: boolean; commit: string }>(tirionRepair.execute, {
              taskId,
              instruction,
              restores: "the released contract",
              keeps: "the behaviour the task asked for",
              scope: "the files named in the instruction",
              verify: "false"
            });
            return { ok: repaired.ok, commit: repaired.commit };
          },
          regress: async () => {
            const regression = await call<{ testsExitCode: number; probesOk: boolean }>(runRegression.execute, { taskId });
            return { testsExitCode: regression.testsExitCode, probesOk: regression.probesOk };
          },
          rescan: async (repairedCommit: string) => {
            const gate = await call<GateResult>(sonarGate.execute, { taskId, commit: repairedCommit });
            return { state: gate.state, analysisId: gate.analysisId, commit: gate.analysedCommit ?? repairedCommit };
          }
        }
      });
      bundle.write("remediation", result);
      ctx.log.write({ event: "remediation.cycle", taskId, attempted: result.attempted, reason: result.reason, before: result.before, after: result.after, repairedCommit: result.repairedCommit, steps: result.steps });
      return result;
    }
  });

  const acceptance = tool({
    name: "acceptance",
    description: "Apply the seven-condition acceptance policy to the stored evidence and return the decision.",
    inputSchema: { taskId: "string" },
    execute: ({ taskId }: { taskId: string }) => {
      const task = requireTask(ctx, taskId);
      const bundle = evidence(ctx, taskId);
      const before = bundle.read<{ failing: string[]; commit: string }>("probe_before");
      const after = bundle.read<{ ok: boolean; failing: string[]; results: unknown[]; baseUrl: string; startedAt: string; endedAt: string }>("probe_after");
      const regression = bundle.read<{ testsExitCode: number; probes: { ok: boolean; failing: string[]; results: unknown[]; baseUrl: string; startedAt: string; endedAt: string } }>("regression");
      const sonar = bundle.read<{ state: "OK" | "ERROR" | "NONE" | "UNKNOWN"; analysedCommit: string | null; analysisId: string | null; detail: string }>("sonar");
      const patch = bundle.read<{ commit: string; ok?: boolean; failure?: string | null; tirion?: { ok?: boolean; exitCode?: number | null; stderrTail?: string } }>("patch");
      const auditor = bundle.read<{ verdict: "VERIFIED" | "RETRY" | "BLOCKED" | "NEEDS_HUMAN" }>("auditor");

      const worktree = join(ctx.workRoot, taskId, "repair");
      // The scope check now runs before the suite (run_regression writes it), so
      // read that artifact rather than recomputing a second, possibly different
      // answer here.
      const storedDiff = bundle.read<Parameters<typeof evaluateAcceptance>[0]["diff"]>("diff");
      const diff =
        storedDiff ?? (existsSync(worktree) ? evaluateGitDiff(loadPolicy(ctx.contractDir), worktree, task.candidateCommit, patch?.commit ?? "HEAD") : null);

      const contractPath = join(ctx.contractDir, "released-contract.json");
      const scenariosPath = join(ctx.contractDir, "consumer-scenarios.json");
      const frozen = readFileSync(join(ctx.contractDir, "FROZEN.sha256"), "utf8").trim();
      const frozenScenarios = existsSync(join(ctx.contractDir, "FROZEN-SCENARIOS.sha256"))
        ? readFileSync(join(ctx.contractDir, "FROZEN-SCENARIOS.sha256"), "utf8").trim()
        : "";

      const probesAfter = (regression?.probes ?? after ?? null) as ProbeRun | null;

      // The repair writes its verdict under tirion: { ok, exitCode }. Reading a
      // top-level patch.ok meant a failed worker looked clean, because the field
      // did not exist and "not false" read as fine. A missing verdict is not
      // evidence of a clean finish either: the ninth condition needs the field.
      const workerOk = patch !== null && (patch.tirion?.ok ?? patch.ok) === true;
      const workerExit = patch?.tirion?.exitCode ?? null;
      // A human override names the task it is for. There is no global switch:
      // one that accepted every task is exactly what this product refuses.
      const overrideSetting = ctx.config.acceptFailedTirion;
      const humanOverride = overrideSetting !== null && overrideSetting === taskId;
      if (humanOverride && !workerOk) {
        ctx.log.write({
          event: "acceptance.human_override",
          taskId,
          setting: overrideSetting,
          note: "a human accepted a failed coding-worker invocation; this task's patch is judged on its evidence alone"
        });
      }

      const input: AcceptanceInput = {
        repair: patch
          ? {
              ok: workerOk,
              exitCode: workerExit,
              detail:
                (patch.failure ?? "")
                  .split("\n")
                  .filter((line) => line.trim() !== "")
                  .slice(-1)
                  .join(" ")
                  .slice(0, 200) || `exit ${workerExit ?? "unknown"}`,
              humanOverride
            }
          : null,
        reproduction: before ? { failingScenarioIds: before.failing, probeRunId: "probe_before", candidateCommit: before.commit } : null,
        contract: {
          frozenHash: frozen,
          currentHash: hashFile(contractPath),
          scenariosHash: hashFile(scenariosPath),
          scenariosFrozenHash: frozenScenarios
        },
        probesAfter,
        regression: regression ? { command: "npx vitest run", exitCode: regression.testsExitCode, evidenceRef: "regression" } : null,
        diff,
        sonar: sonar
          ? { state: sonar.state, analysedCommit: sonar.analysedCommit, expectedCommit: patch?.commit ?? "", analysisId: sonar.analysisId, detail: sonar.detail }
          : null,
        auditorVerdict: auditor?.verdict ?? null,
        evidenceRefs: bundle.refs().map((ref) => ref.id)
      };

      const evaluated = evaluateAcceptance(input);
      const result = { ...evaluated };
      if (patch && (patch.tirion?.ok ?? patch.ok) === false) {
        const why = (patch.failure ?? patch.tirion?.stderrTail ?? "")
          .split("\n")
          .filter((line) => line.trim() !== "")
          .slice(-2)
          .join(" ")
          .slice(0, 240);
        result.blockedReason = `the repair step failed: ${why}; ${result.blockedReason ?? ""}`.trim();
      }
      const ref = bundle.write("acceptance", { ...result, input });
      ctx.store.recordStep(taskId, "acceptance", result.verified ? "succeeded" : "failed", result.blockedReason ?? "verified");
      ctx.log.write({ event: "verification.acceptance", taskId, verified: result.verified, retryable: result.retryable, blockedReason: result.blockedReason, evidenceRef: ref.id });
      return { verified: result.verified, retryable: result.retryable, blockedReason: result.blockedReason, checks: result.checks };
    }
  });

  const auditPacket = tool({
    name: "audit_packet",
    description: "Assemble everything the Auditor needs to challenge the repair, from stored evidence.",
    inputSchema: { taskId: "string" },
    execute: ({ taskId }: { taskId: string }) => {
      const bundle = evidence(ctx, taskId);
      const scout = bundle.read<Record<string, unknown>>("scout");
      const patch = bundle.read<Record<string, unknown>>("patch");
      const regression = bundle.read<Record<string, unknown>>("regression");
      const before = bundle.read<{ failing?: string[] }>("probe_before");
      const sonar = bundle.read<Record<string, unknown>>("sonar");
      const packet = {
        taskId,
        scout,
        failingBefore: before?.failing ?? [],
        patch: patch
          ? { commit: patch.commit, filesChanged: patch.filesChanged, diff: String(patch.diff ?? "").slice(0, 8000) }
          : null,
        regression: regression
          ? { testsExitCode: regression.testsExitCode, probesOk: (regression.probes as { ok?: boolean } | undefined)?.ok ?? null }
          : null,
        // The scope report is stated explicitly so the Auditor can check it
        // instead of objecting that it is missing.
        scope: (() => {
          const files = (patch?.filesChanged as string[] | undefined) ?? [];
          const diffText = String(patch?.diff ?? "");
          const lines = diffText.split("\n").filter((line) => /^[+-][^+-]/.test(line)).length;
          const outside = files.filter((file) => !file.startsWith("examples/catalog-api/"));
          return { files, filesChanged: files.length, lines, withinScope: outside.length === 0, outsideScope: outside };
        })(),
        // The post-repair probes live inside the regression evidence; the
        // Auditor needs them to answer "do the previously failing scenarios
        // pass now" without guessing.
        consumerAfter:
          ((regression?.probes as { ok?: boolean; failing?: string[]; results?: unknown[] } | undefined) ??
            bundle.read<{ ok?: boolean; failing?: string[] }>("probe_after") ??
            null),
        // The contract the repair has to satisfy, so the Auditor checks a type
        // against the frozen document instead of assuming one.
        contract: (() => {
          try {
            return loadContract(ctx.contractDir);
          } catch {
            return null;
          }
        })(),
        sonar
      };
      bundle.write("audit_packet", packet);
      return packet;
    }
  });

  const composePr = tool({
    name: "compose_pr",
    description: "Build the pull request title and body from stored evidence. Facts only, no model.",
    inputSchema: { taskId: "string" },
    execute: ({ taskId }: { taskId: string }) => {
      const task = requireTask(ctx, taskId);
      const bundle = evidence(ctx, taskId);
      const scout = bundle.read<Record<string, unknown>>("scout") ?? {};
      const patch = bundle.read<{ commit: string; filesChanged: string[] }>("patch") ?? { commit: "", filesChanged: [] };
      const acceptance = bundle.read<{ checks: { id: string; title: string; ok: boolean; detail: string }[] }>("acceptance");
      const sonar = bundle.read<{ analysisId: string | null; state: string }>("sonar");
      const sonarUrl =
        ctx.config.sonar && sonar?.analysisId
          ? `${ctx.config.sonar.host}/dashboard?id=${encodeURIComponent(ctx.config.sonar.projectKey)}`
          : null;
      const body = buildPullRequestBody({
        taskId,
        scout,
        repair: { instruction: patch.filesChanged.join(", "), restores: String(scout.expectedField ?? "") },
        acceptance: { checks: acceptance?.checks ?? [] },
        evidenceRefs: bundle.refs().map((ref) => `${ref.kind} (${ref.sha256.slice(0, 12)})`),
        sonarUrl,
        shiftId: task.shiftId
      });
      const remediation = bundle.read<{ section?: string }>("remediation");
      const finalBody = remediation?.section && remediation.section.trim() !== "" ? `${body}\n\n${remediation.section}` : body;
      const title = `ContractKeeper: restore ${String(scout.expectedField ?? "the released contract")} on ${String(scout.endpoint ?? "the API")}`;
      return { title, body: finalBody, sonarUrl, commit: patch.commit };
    }
  });

  const publish = tool({
    name: "publish_pr",
    description: "Push the repaired branch and open exactly one pull request, reconciling with GitHub if a previous attempt already created it.",
    inputSchema: { taskId: "string", title: "string", body: "string" },
    execute: async ({ taskId, title, body }: { taskId: string; title: string; body: string }) => {
      const task = requireTask(ctx, taskId);
      const branch = deterministicBranch(taskId);
      const worktree = join(ctx.workRoot, taskId, "repair");
      const patch = evidence(ctx, taskId).read<{ commit: string }>("patch");
      const headSha = patch?.commit ?? "";
      if (!ctx.github) {
        ctx.store.updateTask(taskId, { status: "blocked", blockedReason: "GitHub is not configured" });
        ctx.log.write({ event: "publish.skipped", taskId, reason: "github_not_configured" });
        return { published: false, reason: "GitHub is not configured: set GITHUB_TOKEN and GITHUB_REPOSITORY" };
      }
      if (headSha === "") {
        ctx.store.updateTask(taskId, { status: "blocked", blockedReason: "the repair produced no commit" });
        ctx.log.write({ event: "publish.skipped", taskId, reason: "no_repair_commit" });
        return { published: false, reason: "the repair produced no commit, so there is nothing to publish" };
      }

      // Reconcile before pushing. The branch name is deterministic, so a pull
      // request may already exist for it; pushing first would move that PR's
      // head away from the commit this task's evidence certifies, which is the
      // one guarantee the pull request body makes.
      const existing = await ctx.github.findPullRequestByHead(branch);
      if (existing && existing.headSha !== headSha) {
        const reason = `pull request #${existing.number} already exists for ${branch} at ${existing.headSha.slice(0, 12)}, not the certified commit ${headSha.slice(0, 12)}`;
        ctx.log.write({
          event: "publish.head_mismatch",
          taskId,
          prNumber: existing.number,
          branch,
          certifiedHead: headSha,
          pullRequestHead: existing.headSha
        });
        ctx.store.updateTask(taskId, { status: "blocked", blockedReason: `${reason}: a human has to reconcile it` });
        return { published: false, prNumber: existing.number, htmlUrl: existing.htmlUrl, reason };
      }

      ctx.store.updateTask(taskId, { status: "publishing", branch });
      if (existing) {
        ctx.log.write({ event: "publish.push_skipped", taskId, branch, headSha, note: "the pull request already certifies this commit" });
      } else {
        try {
          pushBranch(worktree, branch);
          ctx.log.write({ event: "publish.pushed", taskId, branch, headSha });
        } catch (error) {
          ctx.log.write({ event: "publish.push_failed", taskId, branch, error: error instanceof Error ? error.message : String(error) });
          ctx.store.updateTask(taskId, { status: "blocked", blockedReason: "push failed" });
          return { published: false, reason: `push failed: ${error instanceof Error ? error.message : String(error)}` };
        }
      }

      const outcome = await publishPullRequest(
        { store: ctx.store, github: ctx.github, log: ctx.log, crashAfterCreate: ctx.config.faultAfterPrCreate },
        { taskId, branch, headSha, title, body, base: ctx.config.github?.baseBranch ?? "main" }
      );
      if (!outcome.published) {
        // The publisher refused to certify a pull request that stands on a
        // different commit. It has already recorded why; the workflow must not
        // reach "verified" from here, which is what edge e20 enforces.
        return { published: false, prNumber: outcome.prNumber, htmlUrl: outcome.htmlUrl, reason: outcome.reason };
      }
      ctx.store.updateTask(taskId, { status: "publishing", prNumber: outcome.prNumber });
      return {
        published: true,
        prNumber: outcome.prNumber,
        htmlUrl: outcome.htmlUrl,
        commit: headSha,
        adopted: outcome.adopted,
        reconciled: outcome.reconciled
      };
    }
  });

  return { probeCandidate, parseScout, parseEngineer, parseAuditor, tirionRepair, runRegression, sonarGate, sonarRemediate, auditPacket, acceptance, composePr, publish };
}

export function buildPullRequestBody(input: {
  taskId: string;
  scout: Record<string, unknown>;
  repair: Record<string, unknown>;
  acceptance: { checks: readonly { id: string; title: string; ok: boolean; detail: string }[] };
  evidenceRefs: readonly string[];
  sonarUrl: string | null;
  shiftId: string;
}): string {
  const checks = input.acceptance.checks
    .map((check) => `- ${check.ok ? "PASS" : "FAIL"} **${check.title}** — ${check.detail}`)
    .join("\n");
  return [
    "## What broke",
    `The consumer contract for \`${String(input.scout.endpoint ?? "unknown")}\` failed on the candidate commit.`,
    `Scout classification: **${String(input.scout.classification ?? "unknown")}** — ${String(input.scout.rationale ?? "")}`,
    "",
    "## The repair",
    String(input.repair.restores ?? ""),
    "",
    `Instruction given to Tirion: ${String(input.repair.instruction ?? "")}`,
    "",
    "## Evidence",
    checks,
    "",
    `SonarQube: ${input.sonarUrl ?? "not configured"}`,
    "",
    `Evidence bundle: ${input.evidenceRefs.join(", ")}`,
    "",
    `Shift: ${input.shiftId} · Task: ${input.taskId}`,
    "",
    "_Opened by ContractKeeper. No automatic merge: a human decides._"
  ].join("\n");
}
