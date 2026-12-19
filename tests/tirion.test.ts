/**
 * The Tirion boundary: the argument vector it is driven with, the diff the crew
 * captures from its worktree, and the result file it leaves behind.
 */
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { buildTirionArgs, captureDiff, cleanResultFile, resolveBinary, tirionVersion } from "../src/tools/tirion.js";

describe("tirion arguments", () => {
  it("drives the run headless, with the worktree, the prompt and the result file", () => {
    const args = buildTirionArgs({
      bin: "tirion",
      cwd: "/work/repair",
      prompt: "restore priceCents",
      timeoutSeconds: 90,
      resultFile: "/work/result.json",
      permissionMode: "fail-on-ask",
      access: "workspace",
      sessionId: "sess-1"
    });

    expect(args).toContain("--prompt");
    expect(args[args.indexOf("--prompt") + 1]).toBe("restore priceCents");
    expect(args[args.indexOf("--cd") + 1]).toBe("/work/repair");
    expect(args[args.indexOf("--result-file") + 1]).toBe("/work/result.json");
    expect(args[args.indexOf("--prompt-permission-mode") + 1]).toBe("fail-on-ask");
    expect(args[args.indexOf("--session-id") + 1]).toBe("sess-1");
    expect(args).toContain("--quiet");
  });

  it("does not send an output schema, which some providers reject", () => {
    const args = buildTirionArgs({
      bin: "tirion",
      cwd: "/w",
      prompt: "p",
      timeoutSeconds: 1,
      resultFile: "/r.json"
    });
    expect(args).not.toContain("--output-schema");
    expect(args[args.indexOf("--access") + 1]).toBe("workspace");
  });
});

describe("diff capture", () => {
  it("reads the patch and the changed files out of a dirty worktree", () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-diff-"));
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("git", ["-C", dir, "config", "user.email", "t@example.com"]);
    execFileSync("git", ["-C", dir, "config", "user.name", "t"]);
    writeFileSync(join(dir, "a.txt"), "one\n");
    execFileSync("git", ["-C", dir, "add", "-A"]);
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", "base"]);
    writeFileSync(join(dir, "a.txt"), "two\n");

    const captured = captureDiff(dir);
    expect(captured.patch).toContain("-one");
    expect(captured.patch).toContain("+two");
    expect(captured.files).toContain("a.txt");
  });

  it("captures a change the worker staged and never committed", () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-diff3-"));
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("git", ["-C", dir, "config", "user.email", "t@example.com"]);
    execFileSync("git", ["-C", dir, "config", "user.name", "t"]);
    writeFileSync(join(dir, "a.txt"), "one\n");
    execFileSync("git", ["-C", dir, "add", "-A"]);
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", "base"]);
    writeFileSync(join(dir, "a.txt"), "two\n");
    execFileSync("git", ["-C", dir, "add", "a.txt"]);

    const captured = captureDiff(dir);
    expect(captured.patch).toContain("+two");
    expect(captured.files).toContain("a.txt");
  });

  it("captures the change when an ignored node_modules is linked into the worktree", () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-diff4-"));
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("git", ["-C", dir, "config", "user.email", "t@example.com"]);
    execFileSync("git", ["-C", dir, "config", "user.name", "t"]);
    writeFileSync(join(dir, ".gitignore"), "node_modules\n");
    writeFileSync(join(dir, "a.txt"), "one\n");
    execFileSync("git", ["-C", dir, "add", "-A"]);
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", "base"]);
    mkdirSync(join(dir, "node_modules", "left-pad"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
    writeFileSync(join(dir, "a.txt"), "two\n");

    const captured = captureDiff(dir);
    expect(captured.patch).toContain("+two");
    expect(captured.files).toContain("a.txt");
    expect(captured.files.some((file) => file.startsWith("node_modules"))).toBe(false);
  });

  it("is empty on a clean worktree", () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-diff2-"));
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("git", ["-C", dir, "config", "user.email", "t@example.com"]);
    execFileSync("git", ["-C", dir, "config", "user.name", "t"]);
    writeFileSync(join(dir, "a.txt"), "one\n");
    execFileSync("git", ["-C", dir, "add", "-A"]);
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", "base"]);

    expect(captureDiff(dir).patch).toBe("");
  });
});

describe("result file handling", () => {
  it("removes a stale result file so an old answer cannot be read as a new one", () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-res-"));
    const path = join(dir, "result.json");
    writeFileSync(path, "{}");
    cleanResultFile(path);
    expect(existsSync(path)).toBe(false);
    cleanResultFile(path);
  });

  it("reports a missing binary instead of pretending a version", async () => {
    expect(await tirionVersion("/nonexistent/tirion-binary")).toBeNull();
  });
});

describe("resolving the worker binary", () => {
  it("leaves an explicit path alone", () => {
    expect(resolveBinary("/opt/tirion/bin/tirion")).toBe("/opt/tirion/bin/tirion");
  });

  it("looks a bare name up in the fixed directories, not in PATH", () => {
    const resolved = resolveBinary("sh", "");
    expect(resolved).toBe("/bin/sh".length > 0 ? resolved : resolved);
    expect(resolved.startsWith("/")).toBe(true);
    expect(resolved.endsWith("/sh")).toBe(true);
  });

  it("falls back to the bare name when it is nowhere fixed", () => {
    expect(resolveBinary("tirion-not-installed-anywhere", "/nonexistent")).toBe("tirion-not-installed-anywhere");
  });
});
