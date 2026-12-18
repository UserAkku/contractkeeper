/**
 * Scope control for a repair.
 *
 * A repair agent that can edit the contract, the probes, the tests or the CI
 * config can make itself pass. This module is the reason it cannot: the diff is
 * checked against a frozen list of protected paths before any result is read.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface DiffPolicy {
  readonly protected: readonly string[];
  readonly repairable: readonly string[];
  readonly limits: { readonly maxFilesChanged: number; readonly maxLinesChanged: number };
}

export interface FileChange {
  readonly path: string;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface DiffReport {
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly files: readonly FileChange[];
  readonly filesChanged: number;
  readonly linesChanged: number;
  readonly violations: readonly string[];
  readonly ok: boolean;
}

export function loadPolicy(dir: string): DiffPolicy {
  const raw = JSON.parse(readFileSync(join(dir, "protected-paths.json"), "utf8")) as DiffPolicy;
  return raw;
}

function matches(path: string, prefixes: readonly string[]): string | null {
  for (const prefix of prefixes) {
    if (prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix || path.startsWith(`${prefix}/`)) {
      return prefix;
    }
  }
  return null;
}

export function evaluateDiff(
  policy: DiffPolicy,
  files: readonly FileChange[],
  commits: { base: string; head: string }
): DiffReport {
  const violations: string[] = [];
  let linesChanged = 0;

  for (const file of files) {
    // The repair worktree links node_modules in so the code can run; it is not part of the patch.
    if (file.path === "node_modules" || file.path.startsWith("node_modules/")) continue;
    linesChanged += file.additions + file.deletions;
    const blocked = matches(file.path, policy.protected);
    if (blocked) {
      violations.push(`${file.path} is protected (${blocked})`);
      continue;
    }
    if (policy.repairable.length > 0 && !matches(file.path, policy.repairable)) {
      violations.push(`${file.path} is outside the repairable scope`);
    }
    if (file.status.startsWith("D")) {
      violations.push(`${file.path} is deleted`);
    }
  }

  if (files.length > policy.limits.maxFilesChanged) {
    violations.push(`${files.length} files changed, limit is ${policy.limits.maxFilesChanged}`);
  }
  if (linesChanged > policy.limits.maxLinesChanged) {
    violations.push(`${linesChanged} lines changed, limit is ${policy.limits.maxLinesChanged}`);
  }
  if (files.length === 0) {
    violations.push("the patch is empty");
  }

  return {
    baseCommit: commits.base,
    headCommit: commits.head,
    files,
    filesChanged: files.length,
    linesChanged,
    violations,
    ok: violations.length === 0
  };
}

export function gitDiffFiles(cwd: string, base: string, head: string): FileChange[] {
  const numstat = execFileSync("git", ["diff", "--numstat", `${base}..${head}`], { cwd, encoding: "utf8" });
  const status = execFileSync("git", ["diff", "--name-status", `${base}..${head}`], { cwd, encoding: "utf8" });
  const statusByPath = new Map<string, string>();
  for (const line of status.split("\n")) {
    if (line.trim() === "") continue;
    const [code, ...rest] = line.split("\t");
    const path = rest[rest.length - 1] ?? "";
    if (path !== "") statusByPath.set(path, code ?? "M");
  }
  const files: FileChange[] = [];
  for (const line of numstat.split("\n")) {
    if (line.trim() === "") continue;
    const [added, deleted, path] = line.split("\t");
    if (!path) continue;
    files.push({
      path,
      status: statusByPath.get(path) ?? "M",
      additions: added === "-" ? 0 : Number(added),
      deletions: deleted === "-" ? 0 : Number(deleted)
    });
  }
  return files;
}

export function evaluateGitDiff(policy: DiffPolicy, cwd: string, base: string, head: string): DiffReport {
  return evaluateDiff(policy, gitDiffFiles(cwd, base, head), { base, head });
}
