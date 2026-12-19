/**
 * The ninth condition, read from the field the repair actually writes.
 *
 * The repair stores its verdict under `tirion: { ok, exitCode }`. The acceptance
 * step used to read a top-level `patch.ok`, which does not exist, so a worker
 * that exited non-zero looked clean and its patch went to publication. These
 * tests pin the field, and pin the human override to a single task id: there is
 * no global switch that accepts every task.
 */
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/state/store.js";
import { ShiftLog, readLog } from "../src/log/jsonl.js";
import { EvidenceBundle } from "../src/verification/evidence.js";
import { createCrewTools } from "../src/omega/crew-tools.js";
import type { Config } from "../src/config.js";

interface Callable {
  execute: (input: Record<string, string>) => unknown | Promise<unknown>;
}

interface Check {
  id: string;
  ok: boolean;
  detail: string;
}

interface AcceptanceResult {
  verified: boolean;
  blockedReason?: string;
  checks: Check[];
}

function harness(acceptFailedTirion: string | null, tirion: { ok: boolean; exitCode: number | null } | null) {
  const dir = mkdtempSync(join(tmpdir(), "ck-accept-"));
  const workRoot = join(dir, "work");
  mkdirSync(workRoot, { recursive: true });
  const store = new Store(join(dir, "test.db"));
  const log = new ShiftLog(dir, "s");
  store.startShift("s");
  store.createTask({ id: "t1", shiftId: "s", repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
  const bundle = new EvidenceBundle(join(workRoot, "evidence"), store, "t1");
  bundle.write("diff", { ok: true, violations: [], filesChanged: 1, linesChanged: 2 });
  bundle.write(
    "patch",
    tirion === null
      ? { attempt: 1, commit: "abc123" }
      : { attempt: 1, commit: "abc123", tirion: { ...tirion, stderrTail: "the model gave up" } }
  );
  bundle.write("probe_before", { failing: ["s1"], commit: "c" });
  bundle.write("regression", {
    testsExitCode: 0,
    probes: { ok: true, failing: [], results: [], baseUrl: "http://127.0.0.1:1", startedAt: "a", endedAt: "b" }
  });
  bundle.write("sonar", { state: "OK", analysedCommit: "abc123", analysisId: "an-1", detail: "gate passed" });
  bundle.write("auditor", { verdict: "VERIFIED" });

  const config: Config = {
    model: null,
    modelFallback: null,
    tirionBin: "tirion",
    tirionTimeoutSeconds: 1,
    github: null,
    sonar: null,
    dbPath: join(dir, "test.db"),
    logDir: dir,
    workDir: workRoot,
    faultAfterPrCreate: false,
    acceptFailedTirion
  };
  const tools = createCrewTools({
    config,
    store,
    log,
    repoRoot: dir,
    contractDir: join(process.cwd(), "contracts"),
    workRoot,
    github: null,
    sonar: null
  });
  const run = async (): Promise<AcceptanceResult> => {
    const result = (await (tools.acceptance as unknown as Callable).execute({ taskId: "t1" })) as AcceptanceResult;
    return result;
  };
  const events = (): string[] => readLog(log.path).map((line) => String(line.event));
  return { run, events, store };
}

function repairCheck(result: AcceptanceResult): Check {
  const check = result.checks.find((c) => c.id === "repair");
  if (!check) throw new Error("no repair check");
  return check;
}

describe("acceptance reads the worker's own verdict", () => {
  it("refuses a patch from a worker that exited non-zero", async () => {
    const h = harness(null, { ok: false, exitCode: 1 });
    const result = await h.run();
    expect(repairCheck(result).ok).toBe(false);
    expect(result.verified).toBe(false);
    expect(result.blockedReason).toContain("the repair step failed");
    h.store.close();
  });

  it("accepts a patch from a worker that finished cleanly", async () => {
    const h = harness(null, { ok: true, exitCode: 0 });
    const result = await h.run();
    expect(repairCheck(result).ok).toBe(true);
    h.store.close();
  });

  it("does not treat a missing verdict as a clean finish", async () => {
    const h = harness(null, null);
    const result = await h.run();
    expect(repairCheck(result).ok).toBe(false);
    h.store.close();
  });
});

describe("the human override is one task, never a global switch", () => {
  it("ignores the global value 1", async () => {
    const h = harness("1", { ok: false, exitCode: 1 });
    const result = await h.run();
    expect(repairCheck(result).ok).toBe(false);
    expect(h.events()).not.toContain("acceptance.human_override");
    h.store.close();
  });

  it("ignores another task's id", async () => {
    const h = harness("t9", { ok: false, exitCode: 1 });
    const result = await h.run();
    expect(repairCheck(result).ok).toBe(false);
    h.store.close();
  });

  it("accepts the named task and records it in the log", async () => {
    const h = harness("t1", { ok: false, exitCode: 1 });
    const result = await h.run();
    const check = repairCheck(result);
    expect(check.ok).toBe(true);
    expect(check.detail).toContain("CK_ACCEPT_FAILED_TIRION");
    expect(h.events()).toContain("acceptance.human_override");
    h.store.close();
  });
});
