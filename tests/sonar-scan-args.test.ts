/**
 * What the gate step tells the scanner.
 *
 * The scan runs in the worktree where the coverage report was just produced, so
 * the report path has to be passed to the scanner explicitly. A scan that does
 * not read it measures zero coverage on every corrected line, which is the
 * symptom the correction runs showed; relying on sonar-project.properties being
 * found is not enough.
 */
import { describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { EvidenceBundle } from "../src/verification/evidence.js";
import { createCrewTools } from "../src/omega/crew-tools.js";
import type { Config } from "../src/config.js";
import type { SonarClient } from "../src/tools/sonar.js";

interface Callable {
  execute: (input: Record<string, string>) => unknown | Promise<unknown>;
}

describe("the gate step's scanner arguments", () => {
  it("names the coverage report and the revision it is analysing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-scan-args-"));
    const workRoot = join(dir, "work");
    const worktree = join(workRoot, "t1", "repair");
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, "package.json"), JSON.stringify({ name: "x", scripts: { test: "true" } }));
    const argsFile = join(dir, "args.txt");
    const scanner = join(dir, "scan.sh");
    writeFileSync(scanner, `#!/bin/sh\nprintf '%s\\n' "$@" > ${argsFile}\nexit 0\n`);
    chmodSync(scanner, 0o755);

    const store = new Store(join(dir, "test.db"));
    const log = new ShiftLog(dir, "s");
    store.startShift("s");
    store.createTask({ id: "t1", shiftId: "s", repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
    const bundle = new EvidenceBundle(join(workRoot, "evidence"), store, "t1");
    bundle.write("diff", { ok: true, violations: [], filesChanged: 1, linesChanged: 3 });
    bundle.write("patch", { commit: "abc123" });

    const fakeSonar = {
      waitForGate: async (commit: string) => ({ state: "OK", analysisId: "an-1", analysedCommit: commit, conditions: [], detail: "all conditions passed" })
    } as unknown as SonarClient;

    const config: Config = {
      model: null,
      modelFallback: null,
      tirionBin: "tirion",
      tirionTimeoutSeconds: 1,
      github: null,
      sonar: {
        host: "https://sonarcloud.io",
        token: "t",
        projectKey: "p",
        gateTimeoutSeconds: 1,
        scannerCmd: scanner,
        branch: "night-shift"
      },
      dbPath: join(dir, "test.db"),
      logDir: dir,
      workDir: workRoot,
      faultAfterPrCreate: false,
      acceptFailedTirion: null
    };
    const tools = createCrewTools({
      config,
      store,
      log,
      repoRoot: dir,
      contractDir: join(process.cwd(), "contracts"),
      workRoot,
      github: null,
      sonar: fakeSonar
    });

    await (tools.sonarGate as unknown as Callable).execute({ taskId: "t1", commit: "abc123" });

    const args = readFileSync(argsFile, "utf8").split("\n");
    expect(args).toContain("-Dsonar.scm.revision=abc123");
    expect(args).toContain("-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info");
    expect(args).toContain("-Dsonar.branch.name=night-shift");
    store.close();
  });
});
