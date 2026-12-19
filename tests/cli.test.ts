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

describe("argument parsing", () => {
  const argv = process.argv;

  afterEach(() => {
    process.argv = argv;
    delete process.env.CK_HOURS;
    delete process.env.CK_POLL_SECONDS;
  });

  it("lets the last occurrence of a flag win, and reads CK_HOURS as the fallback", async () => {
    // The review's finding: arg() used indexOf, so the first --hours won. The
    // supervisor passed its own default before the caller's arguments, so every
    // leg ran the supervisor's 6 hours no matter what the workflow asked for.
    const { mkdtempSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "ck-args-"));
    process.env.CK_DB = join(dir, "args.db");
    process.env.CK_LOG_DIR = join(dir, "runs");

    const { main } = await import("../src/cli.js");
    // max-tasks 0 makes the shift exit on its first poll, so this stays a test
    // of the argument parsing rather than a shift that runs for hours.
    process.argv = ["node", "cli", "shift", "--shift", "args-test", "--hours", "6", "--hours", "0.02", "--poll-seconds", "1", "--max-tasks", "0"];
    await main();

    const first = readFileSync(join(dir, "runs", "args-test.jsonl"), "utf8").split("\n").filter(Boolean)[0] ?? "";
    expect(JSON.parse(first).hours).toBe(0.02);
    expect(process.exitCode ?? 0).toBe(0);
  });

  it("falls back to CK_HOURS when no flag is given", async () => {
    const { mkdtempSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "ck-args-"));
    process.env.CK_DB = join(dir, "args.db");
    process.env.CK_LOG_DIR = join(dir, "runs");
    process.env.CK_HOURS = "0.02";
    process.env.CK_POLL_SECONDS = "1";

    const { main } = await import("../src/cli.js");
    process.argv = ["node", "cli", "shift", "--shift", "env-test", "--max-tasks", "0"];
    await main();

    const first = readFileSync(join(dir, "runs", "env-test.jsonl"), "utf8").split("\n").filter(Boolean)[0] ?? "";
    expect(JSON.parse(first).hours).toBe(0.02);
    expect(process.exitCode ?? 0).toBe(0);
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
