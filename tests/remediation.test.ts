/**
 * Tests for the Sonar remediation module.
 */
import { describe, expect, it } from "vitest";
import { planRemediation, analysesSection, type GateFinding, type GateSnapshot, type RemediationPolicy } from "../src/verification/remediation.js";

describe("remediation planning", () => {
  const defaultPolicy: RemediationPolicy = {
    maxAttempts: 3,
    allowedPaths: ["src/"]
  };

  const sampleFinding: GateFinding = {
    rule: "typescript:S1854",
    message: "Remove this redundant assignment.",
    component: "src/cli.ts",
    line: 42,
    severity: "MAJOR"
  };

  const sampleFindingNullLine: GateFinding = {
    rule: "typescript:S1481",
    message: "Unused local variable.",
    component: "src/tools/sonar.ts",
    line: null,
    severity: "MINOR"
  };

  it("refuses when gate is not failing (e.g. OK)", () => {
    const plan = planRemediation({
      state: "OK",
      attempt: 0,
      policy: defaultPolicy,
      findings: [sampleFinding]
    });
    expect(plan.allowed).toBe(false);
    expect(plan.reason).toBe("the gate is not failing");
    expect(plan.instruction).toBe("");
    expect(plan.files).toEqual([]);
  });

  it("refuses when attempt count reaches or exceeds maxAttempts", () => {
    const plan = planRemediation({
      state: "ERROR",
      attempt: 3,
      policy: defaultPolicy,
      findings: [sampleFinding]
    });
    expect(plan.allowed).toBe(false);
    expect(plan.reason).toContain("no remediation attempts left");
  });

  it("refuses when findings list is empty", () => {
    const plan = planRemediation({
      state: "ERROR",
      attempt: 0,
      policy: defaultPolicy,
      findings: []
    });
    expect(plan.allowed).toBe(false);
    expect(plan.reason).toBe("the analysis named no findings");
  });

  it("refuses when a component is outside allowed prefixes (path-aware src/ vs srcx/)", () => {
    const plan = planRemediation({
      state: "ERROR",
      attempt: 0,
      policy: defaultPolicy,
      findings: [{ ...sampleFinding, component: "srcx/cli.ts" }]
    });
    expect(plan.allowed).toBe(false);
    expect(plan.reason).toBeDefined();
  });

  it("produces a successful plan with sorted unique files and instructions", () => {
    const plan = planRemediation({
      state: "ERROR",
      attempt: 0,
      policy: defaultPolicy,
      findings: [sampleFinding, sampleFindingNullLine, { ...sampleFinding, component: "src/cli.ts", line: 100 }]
    });
    expect(plan.allowed).toBe(true);
    expect(plan.reason).toBeNull();
    expect(plan.files).toEqual(["src/cli.ts", "src/tools/sonar.ts"]);
    expect(plan.instruction).toContain("SonarQube gate failed for the commit context.");
    expect(plan.instruction).toContain("1. typescript:S1854 (MAJOR) src/cli.ts:42 - Remove this redundant assignment.");
    expect(plan.instruction).toContain("2. typescript:S1481 (MINOR) src/tools/sonar.ts - Unused local variable.");
    expect(plan.instruction).toContain("Constraints:\n- change only the files listed above\n- keep the existing test suite passing\n- do not edit tests/, contracts/, .github/ or sonar-project.properties\n- say in the commit message which rule each change addresses");
  });

  it("formats analyses section correctly", () => {
    const before: GateSnapshot = {
      analysisId: "an-1",
      commit: "abc123456789",
      state: "ERROR"
    };
    const after: GateSnapshot = {
      analysisId: "an-2",
      commit: "def567890123",
      state: "OK"
    };
    const section = analysesSection({
      before,
      after,
      host: "https://sonarcloud.io/",
      projectKey: "my_project"
    });

    expect(section).toContain("## SonarQube analyses");
    expect(section).toContain(`- before: gate ERROR at abc1234 (analysis an-1) - [dashboard](https://sonarcloud.io/dashboard?id=my_project)`);
    expect(section).toContain(`- after: gate OK at def5678 (analysis an-2) - [dashboard](https://sonarcloud.io/dashboard?id=my_project)`);
    expect(section).not.toContain("https://sonarcloud.io/dashboard?id=my_project\n");
    expect(section).toContain("The after line is the analysis for the commit that was published.");
  });
});
