/**
 * The graph is validated by Omega itself before it runs, so a broken edge, an
 * unreachable node or a malformed loop fails here rather than at 2am.
 */
import { describe, expect, it } from "vitest";
import { validateAgentWorkflow } from "@future-agi/omega-core";
import { buildWorkflow } from "../src/omega/workflow.js";

describe("workflow graph", () => {
  it("validates", () => {
    const workflow = buildWorkflow();
    const issues = validateAgentWorkflow(workflow as never);
    const errors = issues.filter((issue) => issue.severity === "error");
    expect(errors, JSON.stringify(errors, null, 2)).toEqual([]);
  });

  it("declares a bounded retry loop", () => {
    const workflow = buildWorkflow();
    const loop = workflow.edges.find((edge) => edge.loop !== undefined);
    expect(loop).toBeDefined();
    expect(loop?.loop?.maxPasses).toBe(2);
    expect(loop?.target).toBe("repair");
  });

  it("has one entry and one output", () => {
    const workflow = buildWorkflow();
    expect(workflow.entryNodeIds).toEqual(["ingest"]);
    expect(workflow.outputNodeId).toBe("verified");
  });
});
