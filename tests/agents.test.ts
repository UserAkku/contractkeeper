/**
 * The agent instructions are part of the product: the Auditor escalated a clean
 * repair three times because its brief never said what a clean repair looks
 * like, so the brief is asserted here.
 */
import { describe, expect, it } from "vitest";
import { AUDITOR_INSTRUCTIONS, REPAIR_INSTRUCTIONS, SCOUT_INSTRUCTIONS } from "../src/omega/agents.js";

describe("auditor brief", () => {
  it("names the five checks the verdict rests on", () => {
    expect(AUDITOR_INSTRUCTIONS).toContain("failingBefore");
    expect(AUDITOR_INSTRUCTIONS).toContain("contract");
    expect(AUDITOR_INSTRUCTIONS).toContain("scope report");
    expect(AUDITOR_INSTRUCTIONS).toContain("repaired commit");
    expect(AUDITOR_INSTRUCTIONS).toContain("exit code 0");
  });

  it("reserves escalation for evidence that contradicts itself", () => {
    expect(AUDITOR_INSTRUCTIONS).toContain("Missing evidence is not this verdict");
    expect(AUDITOR_INSTRUCTIONS).toContain("VERIFIED");
  });
});

describe("other briefs", () => {
  it("keep the scout inside its lane and the repair engineer inside the repairable path", () => {
    expect(SCOUT_INSTRUCTIONS).toContain("safe-repair-candidate");
    expect(REPAIR_INSTRUCTIONS).toContain("examples/catalog-api/");
    expect(REPAIR_INSTRUCTIONS).toContain("Never touch contracts/");
  });
});
