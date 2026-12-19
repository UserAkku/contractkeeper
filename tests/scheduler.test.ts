/**
 * The night shift's loop, without a crew.
 *
 * The review found the queue could be starved: an entry examined in an earlier
 * shift was picked again on every poll and the loop slept on it forever. These
 * tests drive the loop with an injected clock and no work to do, which is enough
 * to pin the polling, the skip and the finish.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { readLog } from "../src/log/jsonl.js";
import { runShift } from "../src/scheduler.js";
import type { CrewRuntime } from "../src/omega/runtime.js";

function harness(queue: unknown[]) {
  const dir = mkdtempSync(join(tmpdir(), "ck-sched-"));
  const store = new Store(join(dir, "test.db"));
  const log = new ShiftLog(dir, "s");
  const queuePath = join(dir, "queue.json");
  writeFileSync(queuePath, JSON.stringify(queue));
  return { dir, store, log, queuePath, logPath: join(dir, "s.jsonl") };
}

/** A clock that advances one poll per read, and a sleep that does not sleep. */
function clock(stepMs: number) {
  let t = Date.parse("2026-12-19T00:00:00.000Z");
  return {
    now: () => {
      t += stepMs;
      return t;
    },
    sleep: async () => {}
  };
}

describe("runShift", () => {
  it("polls an empty queue until the shift's deadline and says it finished", async () => {
    const { store, log, queuePath, logPath } = harness([]);
    const { now, sleep } = clock(60_000);
    const result = await runShift({
      runtime: {} as CrewRuntime,
      store,
      log,
      shiftId: "s",
      hours: 0.05,
      pollSeconds: 60,
      queuePath,
      repo: "r",
      contractHash: "h",
      evidenceRoot: "/tmp",
      now,
      sleep
    });
    expect(result.processed).toBe(0);
    const lines = readLog(logPath);
    expect(lines.filter((line) => line.event === "shift.poll").length).toBeGreaterThan(0);
    expect(lines.some((line) => line.event === "shift.finished")).toBe(true);
    store.close();
  });

  it("skips an entry examined in an earlier shift instead of polling on it forever", async () => {
    const { store, log, queuePath, logPath } = harness([{ id: "old", baseCommit: "b", candidateCommit: "c" }]);
    // The task exists, but in another shift: this shift has no work to do.
    store.startShift("earlier");
    store.createTask({ id: "old", shiftId: "earlier", repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
    const { now, sleep } = clock(60_000);
    const result = await runShift({
      runtime: {} as CrewRuntime,
      store,
      log,
      shiftId: "s",
      hours: 0.05,
      pollSeconds: 60,
      queuePath,
      repo: "r",
      contractHash: "h",
      evidenceRoot: "/tmp",
      now,
      sleep
    });
    expect(result.processed).toBe(0);
    const lines = readLog(logPath);
    const skipped = lines.filter((line) => line.event === "shift.poll" && line.skipped !== undefined);
    expect(skipped).toHaveLength(1);
    store.close();
  });
});
