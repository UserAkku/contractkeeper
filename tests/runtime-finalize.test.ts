/**
 * Turning the graph's terminal node into a task status.
 *
 * The workflow says what happened and the task table is what the morning report
 * and the next restart read. These tests pin the mapping, including the case the
 * review found: a step that refused records the precise reason, and that reason
 * is what a reader sees rather than a reconstruction.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/state/store.js";
import { finalizeTask } from "../src/omega/runtime.js";
import type { AgentWorkflowRunOutput } from "@future-agi/omega-core";

function harness() {
  const dir = mkdtempSync(join(tmpdir(), "ck-final-"));
  const store = new Store(join(dir, "test.db"));
  store.startShift("s");
  store.createTask({ id: "t1", shiftId: "s", repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
  return store;
}

function output(nodeId: string, payload: Record<string, unknown> = {}): AgentWorkflowRunOutput {
  return { status: "succeeded", steps: [{ nodeId, status: "succeeded" }], output: payload } as unknown as AgentWorkflowRunOutput;
}

describe("finalizeTask", () => {
  it("marks a task verified when the graph ended at verified", () => {
    const store = harness();
    finalizeTask(store, "t1", output("verified"));
    expect(store.getTask("t1")?.status).toBe("verified");
    store.close();
  });

  it("keeps the reason a refusing step recorded", () => {
    const store = harness();
    store.updateTask("t1", { blockedReason: "pull request #2 already exists at another commit" });
    finalizeTask(store, "t1", output("blocked"));
    expect(store.getTask("t1")?.status).toBe("blocked");
    expect(store.getTask("t1")?.blockedReason).toContain("another commit");
    store.close();
  });

  it("separates a quiet night from a blocked one", () => {
    const store = harness();
    store.updateTask("t1", { classification: "no-regression" });
    finalizeTask(store, "t1", output("blocked", { classification: "no-regression" }));
    expect(store.getTask("t1")?.status).toBe("no_regression");
    store.close();
  });

  it("marks a task failed when the graph stopped somewhere else", () => {
    const store = harness();
    finalizeTask(store, "t1", output("publish"));
    expect(store.getTask("t1")?.status).toBe("failed");
    store.close();
  });
});
