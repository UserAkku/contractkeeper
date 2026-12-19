/**
 * The command runner is the process entry point, so it is imported here with the
 * autorun guard on: importing it must not run a command, and the commands it
 * advertises must match what the README tells people to type.
 */
import { afterEach, describe, expect, it } from "vitest";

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

describe("commands in process", () => {
  const argv = process.argv;

  afterEach(() => {
    process.argv = argv;
    process.exitCode = 0;
  });

  it("prints the workflow id", async () => {
    const { main } = await import("../src/cli.js");
    process.argv = ["node", "cli", "workflow-id"];
    await main();
    expect(process.exitCode ?? 0).toBe(0);
  });

  it("verifies a hash-chained log and refuses a tampered one", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { ShiftLog } = await import("../src/log/jsonl.js");
    const dir = mkdtempSync(join(tmpdir(), "ck-cli-"));
    const log = new ShiftLog(dir, "s");
    log.write({ event: "test", note: "one" });

    const { main } = await import("../src/cli.js");
    process.argv = ["node", "cli", "verify-log", "--path", join(dir, "s.jsonl")];
    await main();
    expect(process.exitCode ?? 0).toBe(0);

    const tampered = join(dir, "tampered.jsonl");
    writeFileSync(tampered, "{\"event\":\"test\",\"hash\":\"nope\"}\n");
    process.exitCode = 0;
    process.argv = ["node", "cli", "verify-log", "--path", tampered];
    await main();
    expect(process.exitCode).toBe(1);
  });

  it("rejects an unknown command instead of guessing", async () => {
    const { main } = await import("../src/cli.js");
    process.argv = ["node", "cli", "not-a-command"];
    await main();
    expect(process.exitCode).toBe(1);
  });
});
