/**
 * The gate stage and the audit packet, against fakes.
 *
 * These exist because the real bugs in this area were invisible until a live
 * run: a gate query that SonarQube answers with 400, a patch whose commit came
 * back empty, and an Auditor that asked for a scope report nobody sent it.
 */
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { createCrewTools, type CrewContext } from "../src/omega/crew-tools.js";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { SonarClient, clearStaleScannerLock, type GateResult } from "../src/tools/sonar.js";
import { commitAll } from "../src/worktree.js";
import type { Config } from "../src/config.js";

function run(toolDefinition: { execute?: unknown }, input: Record<string, unknown>): unknown {
  const execute = toolDefinition.execute as (value: Record<string, unknown>) => unknown;
  return execute(input);
}

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ck-repo-"));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "config", "user.email", "t@example.com"]);
  execFileSync("git", ["-C", dir, "config", "user.name", "t"]);
  writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  mkdirSync(join(dir, "examples", "catalog-api"), { recursive: true });
  writeFileSync(join(dir, "examples", "catalog-api", "data.ts"), "export const price = 1;\n");
  mkdirSync(join(dir, "contracts"), { recursive: true });
  writeFileSync(
    join(dir, "contracts", "released-contract.json"),
    JSON.stringify({ endpoints: [{ id: "products.list", path: "/products", required: { "products[].priceCents": "number" } }] })
  );
  execFileSync("git", ["-C", dir, "add", "-A"]);
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", "base"]);
  return dir;
}

function context(options: { scanner: string; gate: GateResult }): { ctx: CrewContext; root: string } {
  const root = mkdtempSync(join(tmpdir(), "ck-ctx-"));
  const repo = tempRepo();
  const store = new Store(join(root, "state.db"));
  store.startShift("test");
  store.createTask({
    id: "t1",
    shiftId: "test",
    repo: "UserAkku/contractkeeper",
    baseCommit: "base",
    candidateCommit: execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    contractHash: "hash"
  });
  const config = {
    model: null,
    modelFallback: null,
    tirionBin: "tirion",
    tirionTimeoutSeconds: 1,
    github: null,
    sonar: { host: "https://sonarcloud.io", token: "t", projectKey: "p", gateTimeoutSeconds: 1, scannerCmd: options.scanner },
    dbPath: join(root, "state.db"),
    logDir: root,
    workDir: root,
    faultAfterPrCreate: false
  } as unknown as Config;
  const sonar = {
    gateForCommit: async (): Promise<GateResult> => options.gate,
    waitForGate: async (): Promise<GateResult> => options.gate
  } as unknown as SonarClient;
  const ctx: CrewContext = {
    config,
    store,
    log: new ShiftLog(root, "test"),
    repoRoot: repo,
    contractDir: join(repo, "contracts"),
    workRoot: join(root, "work"),
    github: null,
    sonar
  };
  return { ctx, root };
}

const okGate: GateResult = {
  state: "OK",
  analysisId: "analysis-1",
  analysedCommit: "commit-1",
  conditions: [],
  detail: "all conditions passed"
};

describe("sonar gate stage", () => {
  it("scans the repair worktree for the repaired commit, then reads the gate", async () => {
    const scannerLog = join(mkdtempSync(join(tmpdir(), "ck-scan-")), "scan.log");
    const scanner = join(mkdtempSync(join(tmpdir(), "ck-scanner-")), "scanner.sh");
    writeFileSync(scanner, `#!/bin/sh\nprintf '%s\\n' "$@" > ${scannerLog}\nexit 0\n`, { mode: 0o755 });
    const { ctx } = context({ scanner, gate: okGate });
    const repair = join(ctx.workRoot, "t1", "repair");
    mkdirSync(repair, { recursive: true });

    const result = (await run(createCrewTools(ctx).sonarGate, { taskId: "t1", commit: "abc123" })) as GateResult;

    expect(result.state).toBe("OK");
    const scan = JSON.parse(readFileSync(join(ctx.workRoot, "evidence", "t1", "sonar_scan.json"), "utf8").toString()) as {
      exitCode: number;
      commit: string;
    };
    expect(scan.exitCode).toBe(0);
    expect(scan.commit).toBe("abc123");
    const args = readFileSync(scannerLog, "utf8");
    expect(args).toContain("-Dsonar.scm.revision=abc123");
    expect(args).toContain("-Dsonar.projectKey=p");
  });

  it("produces the coverage report the gate reads, in the worktree being scanned", async () => {
    const scannerLog = join(mkdtempSync(join(tmpdir(), "ck-scan-")), "scan.log");
    const scanner = join(mkdtempSync(join(tmpdir(), "ck-scanner-")), "scanner.sh");
    writeFileSync(scanner, `#!/bin/sh\nprintf '%s\\n' "$@" > ${scannerLog}\n[ -f coverage/lcov.info ] && echo HAS_COVERAGE >> ${scannerLog}\nexit 0\n`, { mode: 0o755 });
    const { ctx } = context({ scanner, gate: okGate });
    const repair = join(ctx.workRoot, "t1", "repair");
    mkdirSync(repair, { recursive: true });
    writeFileSync(join(repair, "package.json"), JSON.stringify({ name: "fixture", scripts: { "test:coverage": "vitest run --coverage" } }));
    mkdirSync(join(repair, "node_modules", "vitest"), { recursive: true });
    writeFileSync(
      join(repair, "node_modules", "vitest", "vitest.mjs"),
      'import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync("coverage", { recursive: true });\nwriteFileSync("coverage/lcov.info", "SF:src/a.ts\\nDA:1,1\\nend_of_record\\n");\n'
    );

    const result = (await run(createCrewTools(ctx).sonarGate, { taskId: "t1", commit: "abc123" })) as GateResult;

    expect(result.state).toBe("OK");
    expect(existsSync(join(repair, "coverage", "lcov.info"))).toBe(true);
    expect(readFileSync(scannerLog, "utf8")).toContain("HAS_COVERAGE");
  });

  it("says why it could not produce a coverage report", async () => {
    const scanner = join(mkdtempSync(join(tmpdir(), "ck-scanner-")), "scanner.sh");
    writeFileSync(scanner, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const { ctx } = context({ scanner, gate: okGate });
    const repair = join(ctx.workRoot, "t1", "repair");
    mkdirSync(repair, { recursive: true });
    writeFileSync(join(repair, "package.json"), JSON.stringify({ name: "fixture" }));

    const result = (await run(createCrewTools(ctx).sonarGate, { taskId: "t1", commit: "abc123" })) as GateResult;
    expect(result.state).toBe("OK");
    const lines = readFileSync(join(ctx.config.logDir, "test.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as { event: string; reason?: string });
    const skipped = lines.find((line) => line.event === "verification.coverage_skipped");
    expect(skipped?.reason).toContain("test:coverage");
  });

  it("fails closed when the scan fails: no analysis means no proof", async () => {
    const scanner = join(mkdtempSync(join(tmpdir(), "ck-scanner-")), "scanner.sh");
    writeFileSync(scanner, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    const { ctx } = context({ scanner, gate: okGate });
    mkdirSync(join(ctx.workRoot, "t1", "repair"), { recursive: true });

    const result = (await run(createCrewTools(ctx).sonarGate, { taskId: "t1", commit: "abc123" })) as GateResult;

    expect(result.state).toBe("NONE");
    expect(result.detail).toContain("failed with exit 3");
  });
});

describe("audit packet", () => {
  it("states the scope report the Auditor used to say was missing", () => {
    const { ctx } = context({ scanner: "/bin/true", gate: okGate });
    const root = join(ctx.workRoot, "evidence");
    mkdirSync(join(root, "t1"), { recursive: true });
    writeFileSync(
      join(root, "t1", "patch.json"),
      JSON.stringify({
        commit: "abc",
        filesChanged: ["examples/catalog-api/data.ts"],
        diff: "--- a\n+++ b\n+  priceCents: number;\n-  price: number;\n"
      })
    );
    writeFileSync(join(root, "t1", "scout.json"), JSON.stringify({ classification: "safe-repair-candidate" }));
    writeFileSync(join(root, "t1", "probe_before.json"), JSON.stringify({ failing: ["consumer.products.price"] }));
    writeFileSync(
      join(root, "t1", "regression.json"),
      JSON.stringify({ testsExitCode: 0, probes: { ok: true, failing: [], results: [] } })
    );

    const packet = run(createCrewTools(ctx).auditPacket, { taskId: "t1" }) as {
      scope: { filesChanged: number; lines: number; withinScope: boolean };
      patch: { commit: string };
    };

    expect(packet.patch.commit).toBe("abc");
    expect(packet.scope.filesChanged).toBe(1);
    expect(packet.scope.lines).toBe(2);
    expect(packet.scope.withinScope).toBe(true);
    expect((packet as unknown as { consumerAfter: { ok: boolean } }).consumerAfter.ok).toBe(true);
  });
});

describe("worktree staging", () => {
  it("commits a worktree that has an ignored node_modules link", () => {
    const repo = tempRepo();
    mkdirSync(join(repo, "node_modules", "left-pad"), { recursive: true });
    writeFileSync(join(repo, "examples", "catalog-api", "data.ts"), "export const price = 2;\n");

    const sha = commitAll(repo, "repair");

    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(join(repo, "examples", "catalog-api", "data.ts"))).toBe(true);
  });
});

describe("sonar client", () => {
  it("asks the gate for one analysis by analysisId alone", async () => {
    const urls: string[] = [];
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "t",
      projectKey: "p",
      fetchImpl: (async (url: string) => {
        urls.push(url);
        return {
          status: 200,
          text: async () => JSON.stringify({ projectStatus: { status: "OK", conditions: [] } })
        } as unknown as Response;
      }) as unknown as typeof fetch
    });

    const result = await client.gateForAnalysis("analysis-1", "abc123");

    expect(result.state).toBe("OK");
    expect(urls[0]).toContain("analysisId=analysis-1");
    expect(urls[0]).not.toContain("projectKey=");
  });

  it("finds the analysis whose revision is the repaired commit", async () => {
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "t",
      projectKey: "p",
      fetchImpl: (async () =>
        ({
          status: 200,
          text: async () =>
            JSON.stringify({
              analyses: [
                { key: "newer", revision: "other" },
                { key: "match", revision: "abc123" }
              ]
            })
        }) as unknown as Response) as unknown as typeof fetch
    });

    expect((await client.findAnalysisForCommit("abc123"))?.key).toBe("match");
  });

  it("returns NONE rather than a stale green when no analysis matches", async () => {
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "t",
      projectKey: "p",
      fetchImpl: (async () =>
        ({ status: 200, text: async () => JSON.stringify({ analyses: [] }) }) as unknown as Response) as unknown as typeof fetch
    });

    const gate = await client.gateForCommit("abc123");
    expect(gate.state).toBe("NONE");
    expect(gate.analysedCommit).toBeNull();
  });
});

describe("repair commit capture", () => {
  it("adopts the commit Tirion made itself instead of returning an empty patch", async () => {
    // A fake Tirion: it edits the target file and commits, which leaves the
    // working tree clean. That is exactly the case that produced commit "".
    const fake = join(mkdtempSync(join(tmpdir(), "ck-tirion-")), "tirion.sh");
    writeFileSync(
      fake,
      [
        "#!/bin/sh",
        "set -e",
        'echo "export const priceCents = 1;" >> examples/catalog-api/data.ts',
        'git add -A -- .',
        'git -c user.name=fake -c user.email=fake@example.com commit -q -m "tirion repair"',
        "exit 0"
      ].join("\n"),
      { mode: 0o755 }
    );
    const { ctx } = context({ scanner: "/bin/true", gate: okGate });
    const tirionBin = fake;
    (ctx.config as unknown as { tirionBin: string }).tirionBin = tirionBin;
    const repair = join(ctx.workRoot, "t1", "repair");
    mkdirSync(repair, { recursive: true });
    execFileSync("git", ["-C", ctx.repoRoot, "worktree", "add", "-B", "repair-branch", repair, "HEAD"]);

    const patch = (await run(createCrewTools(ctx).tirionRepair, {
      taskId: "t1",
      instruction: "restore priceCents",
      attempt: 1
    })) as { commit: string; filesChanged: string[] };

    // The commit Tirion made is adopted instead of being reported as empty.
    expect(patch.commit).toMatch(/^[0-9a-f]{40}$/);
    const head = execFileSync("git", ["-C", repair, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    expect(patch.commit).toBe(head);
  });
});

describe("the scanner lock a killed run leaves behind", () => {
  it("clears a stale lock and says where it was", () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-lock-"));
    mkdirSync(join(dir, ".scannerwork"), { recursive: true });
    const lock = join(dir, ".scannerwork", ".sonar_lock");
    writeFileSync(lock, "");
    expect(clearStaleScannerLock(dir)).toBe(lock);
    expect(existsSync(lock)).toBe(false);
  });

  it("does nothing when there is no lock", () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-lock-"));
    expect(clearStaleScannerLock(dir)).toBeNull();
  });
});
