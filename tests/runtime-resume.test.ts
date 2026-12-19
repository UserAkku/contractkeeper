/**
 * runTaskWorkflow: the resume path a judge can watch.
 *
 * The workflow resumes from the stored checkpoint when one exists, and falls
 * back to a second model only when the first is refused for capacity. Both are
 * decided here, before the runner is called.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { runTaskWorkflow, type CrewRuntime } from "../src/omega/runtime.js";
import { buildWorkflow } from "../src/omega/workflow.js";
import type { Config } from "../src/config.js";
import type { AgentWorkflowRunOutput } from "@future-agi/omega-core";

function harness(options: { checkpoint?: boolean; modelFallback?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ck-resume-"));
  const store = new Store(join(dir, "test.db"));
  const log = new ShiftLog(dir, "s");
  store.startShift("s");
  store.createTask({ id: "t1", shiftId: "s", repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
  if (options.checkpoint) {
    store.saveCheckpoint(`ck-${buildWorkflow().id}:t1`, { id: "cp-1", superstep: 4, phase: "running" });
  }
  const config: Config = {
    model: null,
    modelFallback: options.modelFallback ? { model: "google:backup", apiKey: "k" } : null,
    tirionBin: "tirion",
    tirionTimeoutSeconds: 1,
    github: null,
    sonar: null,
    dbPath: join(dir, "test.db"),
    logDir: dir,
    workDir: join(dir, "work"),
    faultAfterPrCreate: false,
    acceptFailedTirion: null
  };
  return { dir, store, log, config };
}

function output(nodeId: string): AgentWorkflowRunOutput {
  return { status: "succeeded", steps: [{ nodeId, status: "succeeded" }], output: {} } as unknown as AgentWorkflowRunOutput;
}

function fakeRuntime(store: Store, log: ShiftLog, config: Config, calls: string[], fail?: string): CrewRuntime {
  return {
    runner: {
      run: async () => {
        calls.push("run");
        if (fail) throw new Error(fail);
        return output("verified");
      },
      resume: async () => {
        calls.push("resume");
        return output("verified");
      }
    },
    ctx: { store, log, config, repoRoot: "/tmp", contractDir: "/tmp", workRoot: "/tmp", github: null, sonar: null },
    workflow: buildWorkflow(),
    modelLabel: "test:model"
  } as unknown as CrewRuntime;
}

describe("runTaskWorkflow", () => {
  it("starts a fresh run when there is no checkpoint", async () => {
    const { store, log, config } = harness();
    const calls: string[] = [];
    const result = await runTaskWorkflow(fakeRuntime(store, log, config, calls), store, "t1");
    expect(calls).toEqual(["run"]);
    expect(result.resumed).toBe(false);
    store.close();
  });

  it("resumes from the stored checkpoint and logs that it did", async () => {
    const { store, log, config, dir } = harness({ checkpoint: true });
    const calls: string[] = [];
    const result = await runTaskWorkflow(fakeRuntime(store, log, config, calls), store, "t1");
    expect(calls).toEqual(["resume"]);
    expect(result.resumed).toBe(true);
    const { readFileSync } = await import("node:fs");
    const lines = readFileSync(join(dir, "s.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    expect(lines.some((line) => line.event === "workflow.resumed")).toBe(true);
    store.close();
  });

  it("falls back to the second model only on a capacity error", async () => {
    const { store, log, config } = harness({ modelFallback: true });
    const calls: string[] = [];
    const result = await runTaskWorkflow(fakeRuntime(store, log, config, calls, "429 rate limit"), store, "t1");
    expect(result.usedFallback).toBe(true);
    store.close();
  });

  it("does not fall back on an ordinary failure", async () => {
    const { store, log, config } = harness({ modelFallback: true });
    const calls: string[] = [];
    await expect(runTaskWorkflow(fakeRuntime(store, log, config, calls, "the model said no"), store, "t1")).rejects.toThrow("the model said no");
    store.close();
  });
});
