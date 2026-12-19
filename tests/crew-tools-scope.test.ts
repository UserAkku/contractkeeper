/**
 * Scope before execution.
 *
 * The review's finding: the suite and the scanner ran before the diff policy
 * was read, so a patch that reached a protected path still got executed. These
 * tests pin the new order - the refusal happens first, and the gate reads that
 * refusal instead of scanning.
 */
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { EvidenceBundle } from "../src/verification/evidence.js";
import { createCrewTools } from "../src/omega/crew-tools.js";
import type { Config } from "../src/config.js";

interface Callable {
  execute: (input: Record<string, string>) => Promise<unknown>;
}

const CONTRACTS = join(process.cwd(), "contracts");

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/** A worktree whose repair commit changes a protected file. */
function harness() {
  const dir = mkdtempSync(join(tmpdir(), "ck-scope-"));
  const workRoot = join(dir, "work");
  const worktree = join(workRoot, "task-1", "repair");
  mkdirSync(join(worktree, "contracts"), { recursive: true });
  git(worktree, "init", "-q");
  git(worktree, "config", "user.email", "t@example.com");
  git(worktree, "config", "user.name", "t");
  writeFileSync(join(worktree, "contracts", "released-contract.json"), "{}\n");
  writeFileSync(join(worktree, "app.ts"), "export const a = 1;\n");
  git(worktree, "add", "-A");
  git(worktree, "commit", "-q", "-m", "base");
  const base = git(worktree, "rev-parse", "HEAD");
  // The repair edits the contract itself, which no repair is allowed to do.
  writeFileSync(join(worktree, "contracts", "released-contract.json"), "{ \"changed\": true }\n");
  git(worktree, "add", "-A");
  git(worktree, "commit", "-q", "-m", "repair");
  const head = git(worktree, "rev-parse", "HEAD");

  const store = new Store(join(dir, "test.db"));
  const log = new ShiftLog(dir, "shift-test");
  store.startShift("shift-test");
  store.createTask({
    id: "task-1",
    shiftId: "shift-test",
    repo: "r",
    baseCommit: base,
    candidateCommit: base,
    contractHash: "h"
  });
  new EvidenceBundle(join(workRoot, "evidence"), store, "task-1").write("patch", { commit: head });

  const config: Config = {
    model: null,
    modelFallback: null,
    tirionBin: "tirion",
    tirionTimeoutSeconds: 1,
    github: null,
    sonar: { host: "https://sonarcloud.io", token: "t", projectKey: "p", gateTimeoutSeconds: 1, scannerCmd: null, branch: null },
    dbPath: join(dir, "test.db"),
    logDir: dir,
    workDir: workRoot,
    faultAfterPrCreate: false,
    acceptFailedTirion: null
  };
  const tools = createCrewTools({
    config,
    store,
    log,
    repoRoot: worktree,
    contractDir: CONTRACTS,
    workRoot,
    github: null,
    sonar: null
  });
  return { store, log, tools, worktree, workRoot };
}

describe("scope before execution", () => {
  it("refuses a patch that reaches a protected path without running the suite", async () => {
    const { store, tools } = harness();
    const result = (await (tools.runRegression as unknown as Callable).execute({ taskId: "task-1" })) as {
      testsExitCode: number | null;
      diffOk: boolean;
      refusedBeforeExecution: boolean;
      violations: string[];
    };
    expect(result.diffOk).toBe(false);
    expect(result.refusedBeforeExecution).toBe(true);
    expect(result.testsExitCode).toBeNull();
    expect(result.violations.join(" ")).toContain("contracts/released-contract.json");
    store.close();
  });

  it("reads that refusal at the gate instead of scanning", async () => {
    const { store, tools } = harness();
    await (tools.runRegression as unknown as Callable).execute({ taskId: "task-1" });
    const gate = (await (tools.sonarGate as unknown as Callable).execute({ taskId: "task-1", commit: "whatever" })) as {
      state: string;
      detail: string;
    };
    expect(gate.state).toBe("NONE");
    expect(gate.detail).toContain("out of scope");
    store.close();
  });
});
