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

  it("only reaches verified from a published pull request", () => {
    // The review's finding: edge e20 went publish -> verified unconditionally, so
    // a failed publication ended in "verified". Verified now requires the
    // publish tool to report that a pull request exists for the certified commit.
    const workflow = buildWorkflow();
    const toVerified = workflow.edges.filter((edge) => edge.target === "verified");
    expect(toVerified).toHaveLength(1);
    expect(toVerified[0]?.source).toBe("publish");
    expect(toVerified[0]?.condition).toEqual({ path: "output.content.published", equals: true });
    const fallback = workflow.edges.find((edge) => edge.source === "publish" && edge.kind === "fallback");
    expect(fallback?.target).toBe("blocked");
  });

  it("has one entry and one output", () => {
    const workflow = buildWorkflow();
    expect(workflow.entryNodeIds).toEqual(["ingest"]);
    expect(workflow.outputNodeId).toBe("verified");
  });
});
