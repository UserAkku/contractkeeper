/**
 * The remediation step, short of the network and short of the worker.
 *
 * The cycle itself is covered in tests/cycle.test.ts with fakes; what is pinned
 * here is the wiring: the step refuses to start when there is no gate to ask,
 * and it does not reach for the worker when the gate is not failing.
 */
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync } from "node:fs";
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

interface RemediateResult {
  attempted: boolean;
  reason: string | null;
  after: unknown;
  steps: string[];
}

function harness(sonar: SonarClient | null, withStoredGate: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "ck-remediate-"));
  const workRoot = join(dir, "work");
  mkdirSync(workRoot, { recursive: true });
  const store = new Store(join(dir, "test.db"));
  const log = new ShiftLog(dir, "s");
  store.startShift("s");
  store.createTask({ id: "t1", shiftId: "s", repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
  const bundle = new EvidenceBundle(join(workRoot, "evidence"), store, "t1");
  if (withStoredGate) {
    bundle.write("sonar", { state: "OK", analysisId: "an-1", analysedCommit: "abc123", conditions: [], detail: "all conditions passed" });
  }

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
    sonar
  });
  const run = async (): Promise<RemediateResult> =>
    (await (tools.sonarRemediate as unknown as Callable).execute({ taskId: "t1", commit: "abc123" })) as RemediateResult;
  return { run, store };
}

describe("sonar remediate wiring", () => {
  it("refuses to start when there is no gate to ask", async () => {
    const h = harness(null, true);
    const result = await h.run();
    expect(result.attempted).toBe(false);
    expect(result.reason).toBe("there is no Sonar client to ask");
    expect(result.after).toBeNull();
    h.store.close();
  });

  it("does not reach for the worker when the gate is not failing", async () => {
    const asked: string[] = [];
    const fakeSonar = {
      waitForGate: async (commit: string) => {
        asked.push(commit);
        return { state: "OK", analysisId: "an-2", analysedCommit: commit, conditions: [], detail: "all conditions passed" };
      },
      issuesNewCode: async () => []
    } as unknown as SonarClient;
    const h = harness(fakeSonar, true);
    const result = await h.run();
    expect(result.attempted).toBe(false);
    expect(result.reason).toBe("the gate is not failing");
    expect(result.after).toBeNull();
    expect(asked).toEqual([]);
    h.store.close();
  });
});
