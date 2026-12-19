/**
 * Tests for the remediation cycle orchestration.
 */
import { describe, expect, it } from "vitest";
import { runRemediationCycle, type CycleDeps, type CycleResult } from "../src/verification/cycle.js";
import type { GateFinding, GateSnapshot, RemediationPolicy } from "../src/verification/remediation.js";

describe("remediation cycle orchestration", () => {
  const defaultPolicy: RemediationPolicy = {
    maxAttempts: 3,
    allowedPaths: ["src/"]
  };

  const sampleFinding: GateFinding = {
    rule: "typescript:S1854",
    message: "Remove redundant assignment.",
    component: "src/cli.ts",
    line: 42,
    severity: "MAJOR"
  };

  const commitSha = "abc1234567890123456789012345678901234567";

  it("gate is already OK: attempted false, reason from planner, no repair call, empty section", async () => {
    let repairCalled = false;
    const deps: CycleDeps = {
      gateFor: async (commit) => ({ analysisId: "a1", commit, state: "OK" }),
      findings: async () => [sampleFinding],
      repair: async () => {
        repairCalled = true;
        return { commit: "rep123456789", ok: true };
      },
      regress: async () => ({ testsExitCode: 0, probesOk: true }),
      rescan: async (commit) => ({ analysisId: "a2", commit, state: "OK" })
    };

    const result = await runRemediationCycle({
      commit: commitSha,
      policy: defaultPolicy,
      host: "https://sonarcloud.io",
      projectKey: "proj",
      deps
    });

    expect(result.attempted).toBe(false);
    expect(result.reason).toBe("the gate is not failing");
    expect(result.after).toBeNull();
    expect(result.repairedCommit).toBeNull();
    expect(result.section).toBe("");
    expect(repairCalled).toBe(false);
    expect(result.steps).toEqual([
      "gate OK for abc1234",
      "1 finding(s) read from the analysis"
    ]);
  });

  it("gate fails and plan is refused because findings point outside allowed paths", async () => {
    let repairCalled = false;
    const deps: CycleDeps = {
      gateFor: async (commit) => ({ analysisId: "a1", commit, state: "ERROR" }),
      findings: async () => [{ ...sampleFinding, component: "other/outside.ts" }],
      repair: async () => {
        repairCalled = true;
        return { commit: "rep123456789", ok: true };
      },
      regress: async () => ({ testsExitCode: 0, probesOk: true }),
      rescan: async (commit) => ({ analysisId: "a2", commit, state: "OK" })
    };

    const result = await runRemediationCycle({
      commit: commitSha,
      policy: defaultPolicy,
      host: "https://sonarcloud.io",
      projectKey: "proj",
      deps
    });

    expect(result.attempted).toBe(false);
    expect(result.reason).toContain("outside allowed path prefix");
    expect(repairCalled).toBe(false);
    expect(result.section).toBe("");
  });

  it("worker produces no commit: attempted true, after null, reason, steps show worker step", async () => {
    const deps: CycleDeps = {
      gateFor: async (commit) => ({ analysisId: "a1", commit, state: "ERROR" }),
      findings: async () => [sampleFinding],
      repair: async () => ({ commit: "", ok: false }),
      regress: async () => ({ testsExitCode: 0, probesOk: true }),
      rescan: async (commit) => ({ analysisId: "a2", commit, state: "OK" })
    };

    const result = await runRemediationCycle({
      commit: commitSha,
      policy: defaultPolicy,
      host: "https://sonarcloud.io",
      projectKey: "proj",
      deps
    });

    expect(result.attempted).toBe(true);
    expect(result.after).toBeNull();
    expect(result.repairedCommit).toBeNull();
    expect(result.reason).toBe("the correction did not produce a commit");
    expect(result.steps).toContain("worker produced no commit");
    expect(result.section).toBe("");
  });

  it("suite fails: attempted true, after null, repairedCommit set, no rescan call", async () => {
    let rescanCalled = false;
    const repairedSha = "rep1234567890123456789012345678901234567";
    const deps: CycleDeps = {
      gateFor: async (commit) => ({ analysisId: "a1", commit, state: "ERROR" }),
      findings: async () => [sampleFinding],
      repair: async () => ({ commit: repairedSha, ok: true }),
      regress: async () => ({ testsExitCode: 1, probesOk: false }),
      rescan: async (commit) => {
        rescanCalled = true;
        return { analysisId: "a2", commit, state: "OK" };
      }
    };

    const result = await runRemediationCycle({
      commit: commitSha,
      policy: defaultPolicy,
      host: "https://sonarcloud.io",
      projectKey: "proj",
      deps
    });

    expect(result.attempted).toBe(true);
    expect(result.after).toBeNull();
    expect(result.repairedCommit).toBe(repairedSha);
    expect(result.reason).toBe("the correction broke the suite or the probes");
    expect(rescanCalled).toBe(false);
    expect(result.section).toBe("");
  });

  it("happy path: order of calls, repairedCommit, fresh gate, section, and steps", async () => {
    const callOrder: string[] = [];
    let receivedInstruction = "";
    const repairedSha = "rep1234567890123456789012345678901234567";

    const deps: CycleDeps = {
      gateFor: async (commit) => {
        callOrder.push("gateFor");
        return { analysisId: "a1", commit, state: "ERROR" };
      },
      findings: async () => {
        callOrder.push("findings");
        return [sampleFinding];
      },
      repair: async (instruction) => {
        callOrder.push("repair");
        receivedInstruction = instruction;
        return { commit: repairedSha, ok: true };
      },
      regress: async (commit) => {
        callOrder.push("regress");
        return { testsExitCode: 0, probesOk: true };
      },
      rescan: async (commit) => {
        callOrder.push("rescan");
        return { analysisId: "a2", commit, state: "OK" };
      }
    };

    const result = await runRemediationCycle({
      commit: commitSha,
      policy: defaultPolicy,
      host: "https://sonarcloud.io",
      projectKey: "proj",
      deps
    });

    expect(callOrder).toEqual(["gateFor", "findings", "repair", "regress", "rescan"]);
    expect(result.attempted).toBe(true);
    expect(result.reason).toBeNull();
    expect(result.repairedCommit).toBe(repairedSha);
    expect(result.after).toEqual({ analysisId: "a2", commit: repairedSha, state: "OK" });
    expect(result.section).toContain("## SonarQube analyses");
    expect(result.section).toContain("abc1234");
    expect(result.section).toContain("rep1234");
    expect(result.section).toContain("https://sonarcloud.io/dashboard?id=proj");
    expect(result.steps).toEqual([
      "gate ERROR for abc1234",
      "1 finding(s) read from the analysis",
      "correction scoped to 1 file(s)",
      "worker returned commit rep1234",
      "suite exit 0, probes ok",
      "fresh gate OK for rep1234"
    ]);

    expect(receivedInstruction).toContain("typescript:S1854");
    expect(receivedInstruction).toContain("src/cli.ts");
    expect(receivedInstruction).toContain(":42");
  });

  it("instruction handed to repair fake names the rule, component path, and line number", async () => {
    let capturedInstruction = "";
    const deps: CycleDeps = {
      gateFor: async (commit) => ({ analysisId: "a1", commit, state: "ERROR" }),
      findings: async () => [{
        rule: "typescript:S1234",
        message: "Fix issue",
        component: "src/utils.ts",
        line: 99,
        severity: "BLOCKER"
      }],
      repair: async (instruction) => {
        capturedInstruction = instruction;
        return { commit: "rep123456789", ok: true };
      },
      regress: async () => ({ testsExitCode: 0, probesOk: true }),
      rescan: async (commit) => ({ analysisId: "a2", commit, state: "OK" })
    };

    await runRemediationCycle({
      commit: commitSha,
      policy: defaultPolicy,
      host: "https://sonarcloud.io",
      projectKey: "proj",
      deps
    });

    expect(capturedInstruction).toContain("typescript:S1234");
    expect(capturedInstruction).toContain("src/utils.ts");
    expect(capturedInstruction).toContain(":99");
  });
});
