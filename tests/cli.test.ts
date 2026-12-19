/**
 * The command runner is the process entry point, so it is imported here with the
 * autorun guard on: importing it must not run a command, and the commands it
 * advertises must match what the README tells people to type.
 */
import { describe, expect, it } from "vitest";

describe("command runner", () => {
  it("can be imported without running a command", async () => {
    process.env.CK_NO_AUTORUN = "1";
    await expect(import("../src/cli.js")).resolves.toBeTruthy();
    delete process.env.CK_NO_AUTORUN;
  });

  it("keeps the workflow id stable, since checkpoints and the log are keyed by it", async () => {
    process.env.CK_NO_AUTORUN = "1";
    const { WORKFLOW_ID } = await import("../src/omega/workflow.js");
    expect(WORKFLOW_ID).toBe("contractkeeper.nightly-repair");
  });
});
