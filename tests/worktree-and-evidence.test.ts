/**
 * The small pieces the crew leans on: isolated worktrees, the evidence bundle
 * that every claim points at, and the gate wait that turns a timeout into a
 * refusal rather than a pass.
 */
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ensureBranchWorktree, ensureDetachedWorktree, headOf, removeWorktree, git } from "../src/worktree.js";
import { EvidenceBundle } from "../src/verification/evidence.js";
import { Store } from "../src/state/store.js";
import { SonarClient, type GateResult } from "../src/tools/sonar.js";

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ck-wt-"));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "config", "user.email", "t@example.com"]);
  execFileSync("git", ["-C", dir, "config", "user.name", "t"]);
  writeFileSync(join(dir, "file.txt"), "one\n");
  mkdirSync(join(dir, "node_modules", "dep"), { recursive: true });
  execFileSync("git", ["-C", dir, "add", "-A"]);
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", "base"]);
  return dir;
}

describe("worktrees", () => {
  it("creates a detached worktree at an exact commit and removes it again", () => {
    const root = repo();
    const head = headOf(root);
    const path = join(mkdtempSync(join(tmpdir(), "ck-wtd-")), "candidate");

    ensureDetachedWorktree(root, path, head);
    expect(headOf(path)).toBe(head);
    expect(readFileSync(join(path, "file.txt"), "utf8")).toBe("one\n");

    removeWorktree(root, path);
    expect(existsSync(path)).toBe(false);
  });

  it("creates a branch worktree the repair can commit on", () => {
    const root = repo();
    const path = join(mkdtempSync(join(tmpdir(), "ck-wtb-")), "repair");

    ensureBranchWorktree(root, path, "ck-repair-branch", headOf(root));
    writeFileSync(join(path, "file.txt"), "two\n");
    git(path, ["add", "-A"]);
    git(path, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "change"]);

    expect(headOf(path)).not.toBe(headOf(root));
    expect(git(path, ["branch", "--show-current"])).toBe("ck-repair-branch");
  });
});

describe("evidence bundle", () => {
  it("writes, hashes, reads back and lists what it stored", () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-ev-"));
    const store = new Store(join(dir, "state.db"));
    store.startShift("s");
    store.createTask({ id: "t", shiftId: "s", repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
    const bundle = new EvidenceBundle(dir, store, "t");

    const ref = bundle.write("patch", { commit: "abc" });
    expect(ref.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(bundle.read<{ commit: string }>("patch")?.commit).toBe("abc");
    expect(bundle.pathOf("patch")).toContain("patch.json");
    expect(bundle.refs().map((item) => item.kind)).toContain("patch");
    expect(bundle.read("missing")).toBeNull();
  });
});

describe("gate waiting", () => {
  it("gives up as NONE, never as a pass, when no analysis appears", async () => {
    const none: GateResult = { state: "NONE", analysisId: null, analysedCommit: null, conditions: [], detail: "no analysis" };
    const client = new SonarClient({
      host: "https://sonarcloud.io",
      token: "t",
      projectKey: "p",
      fetchImpl: (async () =>
        ({ status: 200, text: async () => JSON.stringify({ analyses: [] }) }) as unknown as Response) as unknown as typeof fetch
    });

    const gate = await client.waitForGate("abc", { timeoutMs: 30, intervalMs: 10 });
    expect(gate.state).toBe("NONE");
    expect(gate.detail).toContain("gave up");
    expect(none.state).toBe("NONE");
  });
});
