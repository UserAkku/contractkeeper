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

describe("morning report page", () => {
  it("prints the repair commit, not the patch digest, and says the shift did not finish", async () => {
    const { writeFileSync, mkdirSync } = await import("node:fs");
    const { buildMorningReport } = await import("../src/reports/morning-report.js");
    const { store, log, dir, shiftId, logPath } = harness("report-test");
    const evidenceRoot = join(dir, "evidence");
    mkdirSync(join(evidenceRoot, "task-1"), { recursive: true });
    writeFileSync(join(evidenceRoot, "task-1", "patch.json"), JSON.stringify({ commit: "abc123def4567890", patchHash: "deadbeef" }));
    writeFileSync(join(evidenceRoot, "task-1", "scout.json"), JSON.stringify({ endpoint: "products.one", expectedField: "priceCents", rationale: "renamed" }));
    writeFileSync(join(evidenceRoot, "task-1", "acceptance.json"), JSON.stringify({ checks: [{ title: "scope", ok: true, detail: "1 file" }] }));
    store.createTask({ id: "task-1", shiftId, repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
    store.updateTask("task-1", { status: "verified", prNumber: 1, patchHash: "deadbeef" });
    log.write({ event: "publish.created", taskId: "task-1", prNumber: 1 });

    const out = buildMorningReport({
      store,
      shiftId,
      logPath,
      outDir: join(dir, "out"),
      repoUrl: "https://github.com/o/r",
      sonarHost: null,
      sonarProject: null,
      evidenceRoot
    });
    const { readFileSync } = await import("node:fs");
    const html = readFileSync(out.htmlPath, "utf8");
    const md = readFileSync(out.markdownPath, "utf8");
    expect(html).toContain("abc123def456");
    expect(html).not.toContain("deadbeef");
    expect(html).toContain("This shift did not finish");
    expect(md).toContain("abc123def456");
    store.close();
  });

  it("lists a task that was still publishing separately from the ones ready for review", async () => {
    const { mkdirSync, writeFileSync, readFileSync } = await import("node:fs");
    const { buildMorningReport } = await import("../src/reports/morning-report.js");
    const { store, log, dir, shiftId, logPath } = harness("report-flight");
    const evidenceRoot = join(dir, "evidence");
    mkdirSync(join(evidenceRoot, "task-2"), { recursive: true });
    writeFileSync(join(evidenceRoot, "task-2", "scout.json"), JSON.stringify({ endpoint: "products.one", expectedField: "priceCents" }));
    store.createTask({ id: "task-2", shiftId, repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
    store.updateTask("task-2", { status: "publishing" });
    log.write({ event: "shift.finished", processed: 1, resumed: 0, tasks: 1 });

    const out = buildMorningReport({
      store,
      shiftId,
      logPath,
      outDir: join(dir, "out"),
      repoUrl: null,
      sonarHost: null,
      sonarProject: null,
      evidenceRoot
    });
    const html = readFileSync(out.htmlPath, "utf8");
    expect(html).toContain("Still publishing when the shift ended");
    // Nothing is ready for review, and the page says so rather than implying it is.
    expect(html).toContain("No repair reached a verified state tonight");
    store.close();
  });
});
