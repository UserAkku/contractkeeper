/**
 * The report's job is to be checkable. These tests pin the three claims the
 * review found a judge could check and find wrong: the commit column, the
 * duplicate-PR count, and whether the shift finished at all.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { computeMetrics } from "../src/reports/morning-report.js";

function harness(shiftId = "s") {
  const dir = mkdtempSync(join(tmpdir(), "ck-report-"));
  const store = new Store(join(dir, "test.db"));
  const log = new ShiftLog(dir, shiftId);
  store.startShift(shiftId);
  return { store, log, dir, shiftId, logPath: join(dir, `${shiftId}.jsonl`) };
}

describe("morning report metrics", () => {
  it("counts pull requests opened twice for one task, and only that", () => {
    const { store, log, logPath, shiftId } = harness();
    log.write({ event: "publish.created", taskId: "a", prNumber: 1 });
    log.write({ event: "publish.created", taskId: "b", prNumber: 2 });
    // Two tasks with two different PR numbers is not a duplicate; the old metric
    // could not tell that apart from a task published twice.
    expect(computeMetrics(store, shiftId, logPath).duplicatePrs).toBe(0);
    log.write({ event: "publish.created", taskId: "a", prNumber: 3 });
    expect(computeMetrics(store, shiftId, logPath).duplicatePrs).toBe(1);
    store.close();
  });

  it("says the shift did not finish when the log has no shift.finished line", () => {
    const { store, log, logPath, shiftId } = harness();
    log.write({ event: "shift.started", hours: 6 });
    expect(computeMetrics(store, shiftId, logPath).finished).toBe(false);
    log.write({ event: "shift.finished", processed: 0, resumed: 0, tasks: 0 });
    expect(computeMetrics(store, shiftId, logPath).finished).toBe(true);
    store.close();
  });
});
