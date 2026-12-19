/**
 * The gate step, short of the network.
 *
 * sonar_gate produces the analysis for the repaired commit itself and then asks
 * SonarQube for the gate on that commit. The scanner here is /bin/true and the
 * client is a fake, which is enough to pin the order: coverage, scanner, gate.
 */
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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

describe("sonar gate", () => {
  it("scans the repair worktree, then reads the gate for that exact commit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-gate-"));
    const workRoot = join(dir, "work");
    const worktree = join(workRoot, "t1", "repair");
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, "package.json"), JSON.stringify({ name: "x", scripts: { test: "true" } }));
    const store = new Store(join(dir, "test.db"));
    const log = new ShiftLog(dir, "s");
    store.startShift("s");
    store.createTask({ id: "t1", shiftId: "s", repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
    const bundle = new EvidenceBundle(join(workRoot, "evidence"), store, "t1");
    bundle.write("diff", { ok: true, violations: [], filesChanged: 1, linesChanged: 3 });
    bundle.write("patch", { commit: "abc123" });

    const asked: string[] = [];
    const fakeSonar = {
      waitForGate: async (commit: string) => {
        asked.push(commit);
        return { state: "OK", analysisId: "an-1", analysedCommit: commit, conditions: [], detail: "all conditions passed" };
      }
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
        scannerCmd: "/bin/true",
        branch: "crash-test"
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

    const gate = (await (tools.sonarGate as unknown as Callable).execute({ taskId: "t1", commit: "abc123" })) as {
      state: string;
    };
    expect(gate.state).toBe("OK");
    expect(asked).toEqual(["abc123"]);
    const scan = bundle.read<{ commit: string; exitCode: number }>("sonar_scan");
    expect(scan?.commit).toBe("abc123");
    expect(scan?.exitCode).toBe(0);
    store.close();
  });
});
