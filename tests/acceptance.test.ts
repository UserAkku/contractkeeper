/**
 * The acceptance policy is the product. These tests are the reason to believe a
 * repair marked "verified" actually was.
 */
import { describe, expect, it } from "vitest";
import { evaluateAcceptance, type AcceptanceInput } from "../src/verification/acceptance.js";
import type { DiffReport } from "../src/verification/diff-policy.js";
import type { ProbeRun } from "../src/tools/probes.js";

const goodDiff: DiffReport = {
  baseCommit: "base",
  headCommit: "head",
  files: [{ path: "examples/catalog-api/server.ts", status: "M", additions: 6, deletions: 1 }],
  filesChanged: 1,
  linesChanged: 7,
  violations: [],
  ok: true
};

const goodProbes: ProbeRun = {
  baseUrl: "http://127.0.0.1:1",
  startedAt: "2026-12-18T00:00:00.000Z",
  endedAt: "2026-12-18T00:00:01.000Z",
  ok: true,
  results: [],
  failing: []
};

function good(): AcceptanceInput {
  return {
    reproduction: { failingScenarioIds: ["consumer.products.price"], probeRunId: "probe_before", candidateCommit: "candidate" },
    contract: { frozenHash: "h", currentHash: "h", scenariosHash: "s", scenariosFrozenHash: "s" },
    probesAfter: goodProbes,
    regression: { command: "npx vitest run", exitCode: 0, evidenceRef: "regression" },
    diff: goodDiff,
    sonar: { state: "OK", analysedCommit: "head", expectedCommit: "head", analysisId: "AY123", detail: "all conditions passed" },
    auditorVerdict: "VERIFIED",
    evidenceRefs: ["probe_before", "patch", "regression", "sonar", "acceptance"]
  };
}

describe("acceptance policy", () => {
  it("verifies a repair where every condition holds", () => {
    const result = evaluateAcceptance(good());
    expect(result.verified).toBe(true);
    expect(result.blockedReason).toBeNull();
    expect(result.checks).toHaveLength(8);
  });

  it("refuses a repair with no reproduced failure", () => {
    const input = good();
    const result = evaluateAcceptance({ ...input, reproduction: { failingScenarioIds: [], probeRunId: "x", candidateCommit: "c" } });
    expect(result.verified).toBe(false);
    expect(result.blockedReason).toContain("no reproduced failure");
  });

  it("refuses a repair that changed the contract or the probes", () => {
    const input = good();
    const result = evaluateAcceptance({ ...input, contract: { frozenHash: "h", currentHash: "other", scenariosHash: "s", scenariosFrozenHash: "s" } });
    expect(result.verified).toBe(false);
    expect(result.blockedReason).toContain("changed the contract");
  });

  it("refuses a SonarQube result for a different commit", () => {
    const input = good();
    const result = evaluateAcceptance({
      ...input,
      sonar: { state: "OK", analysedCommit: "some-old-commit", expectedCommit: "head", analysisId: "AY1", detail: "all conditions passed" }
    });
    expect(result.verified).toBe(false);
    expect(result.blockedReason).toContain("SonarQube gate");
  });

  it("refuses when there is no analysis for the repaired commit", () => {
    const input = good();
    const result = evaluateAcceptance({
      ...input,
      sonar: { state: "NONE", analysedCommit: null, expectedCommit: "head", analysisId: null, detail: "no analysis found" }
    });
    expect(result.verified).toBe(false);
  });

  it("refuses a failed gate even when everything else passes", () => {
    const input = good();
    const result = evaluateAcceptance({
      ...input,
      sonar: { state: "ERROR", analysedCommit: "head", expectedCommit: "head", analysisId: "AY1", detail: "new_violations" }
    });
    expect(result.verified).toBe(false);
  });

  it("refuses an out-of-scope patch", () => {
    const input = good();
    const result = evaluateAcceptance({ ...input, diff: { ...goodDiff, ok: false, violations: ["contracts/ is protected"] } });
    expect(result.verified).toBe(false);
    expect(result.blockedReason).toContain("out of scope");
  });

  it("refuses when the auditor asks for another attempt, and says it is retryable", () => {
    const input = good();
    const result = evaluateAcceptance({ ...input, auditorVerdict: "RETRY" });
    expect(result.verified).toBe(false);
    expect(result.retryable).toBe(true);
  });

  it("does not retry a repair whose evidence is missing", () => {
    const input = good();
    const result = evaluateAcceptance({ ...input, auditorVerdict: null, probesAfter: null });
    expect(result.verified).toBe(false);
    expect(result.retryable).toBe(false);
  });

  it("refuses an incomplete evidence bundle", () => {
    const input = good();
    const result = evaluateAcceptance({ ...input, evidenceRefs: ["patch"] });
    expect(result.verified).toBe(false);
    expect(result.blockedReason).toContain("evidence bundle");
  });
});
