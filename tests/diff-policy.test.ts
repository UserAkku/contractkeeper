import { describe, expect, it } from "vitest";
import { evaluateDiff, loadPolicy } from "../src/verification/diff-policy.js";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const policy = loadPolicy(join(root, "contracts"));

const commits = { base: "a", head: "b" };

describe("diff policy", () => {
  it("allows a repair inside the API", () => {
    const report = evaluateDiff(policy, [{ path: "examples/catalog-api/server.ts", status: "M", additions: 4, deletions: 1 }], commits);
    expect(report.ok).toBe(true);
  });

  it("blocks an edit to the contract", () => {
    const report = evaluateDiff(policy, [{ path: "contracts/released-contract.json", status: "M", additions: 1, deletions: 1 }], commits);
    expect(report.ok).toBe(false);
    expect(report.violations.join(" ")).toContain("protected");
  });

  it("blocks an edit to the verification harness", () => {
    const report = evaluateDiff(policy, [{ path: "src/verification/acceptance.ts", status: "M", additions: 2, deletions: 2 }], commits);
    expect(report.ok).toBe(false);
  });

  it("blocks a change outside the repairable scope", () => {
    const report = evaluateDiff(policy, [{ path: "README.md", status: "M", additions: 2, deletions: 0 }], commits);
    expect(report.ok).toBe(false);
    expect(report.violations.join(" ")).toContain("outside the repairable scope");
  });

  it("blocks a deletion and an oversized patch", () => {
    const deleted = evaluateDiff(policy, [{ path: "examples/catalog-api/data.ts", status: "D", additions: 0, deletions: 40 }], commits);
    expect(deleted.ok).toBe(false);
    const big = evaluateDiff(policy, [{ path: "examples/catalog-api/server.ts", status: "M", additions: 400, deletions: 10 }], commits);
    expect(big.ok).toBe(false);
    expect(big.violations.join(" ")).toContain("lines changed");
  });

  it("blocks an empty patch", () => {
    expect(evaluateDiff(policy, [], commits).ok).toBe(false);
  });
});
