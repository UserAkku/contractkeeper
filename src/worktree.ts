/**
 * Isolated working trees.
 *
 * The candidate is probed in its own worktree at an exact commit, and the repair
 * happens in a second worktree on a deterministic branch. Neither shares a
 * working directory with the developer's checkout, and node_modules is linked in
 * so the code can actually run.
 */
import { execFileSync } from "node:child_process";
import { existsSync, symlinkSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export function git(cwd: string, args: readonly string[], options: { allowFailure?: boolean } = {}): string {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trim();
  } catch (error) {
    if (options.allowFailure) return "";
    throw error;
  }
}

export function removeWorktree(repoRoot: string, path: string): void {
  if (!existsSync(path)) return;
  git(repoRoot, ["worktree", "remove", "--force", path], { allowFailure: true });
  if (existsSync(path)) rmSync(path, { recursive: true, force: true });
  git(repoRoot, ["worktree", "prune"], { allowFailure: true });
}

export function ensureDetachedWorktree(repoRoot: string, path: string, commit: string): string {
  removeWorktree(repoRoot, path);
  mkdirSync(join(path, ".."), { recursive: true });
  git(repoRoot, ["worktree", "add", "--detach", path, commit]);
  linkNodeModules(repoRoot, path);
  return path;
}

export function ensureBranchWorktree(repoRoot: string, path: string, branch: string, base: string): string {
  removeWorktree(repoRoot, path);
  mkdirSync(join(path, ".."), { recursive: true });
  git(repoRoot, ["worktree", "add", "-B", branch, path, base]);
  // A worktree that commits needs an identity. Without one the coding worker
  // stops and asks for permission to edit .git/config, which a non-interactive
  // run cannot grant - the third demonstration run died exactly there, holding a
  // correct patch. Setting it here costs nothing and removes the whole class of
  // friction.
  git(path, ["config", "user.name", "ContractKeeper"], { allowFailure: true });
  git(path, ["config", "user.email", "contractkeeper@users.noreply.github.com"], { allowFailure: true });
  linkNodeModules(repoRoot, path);
  return path;
}

function linkNodeModules(repoRoot: string, worktree: string): void {
  const source = join(repoRoot, "node_modules");
  const target = join(worktree, "node_modules");
  if (existsSync(source) && !existsSync(target)) {
    symlinkSync(source, target, "dir");
  }
}

export function commitAll(worktree: string, message: string): string {
  // node_modules is gitignored; naming it in a pathspec makes git fail on an
  // ignored path in a clean checkout (as on a CI runner), so it is left to the
  // ignore rules instead of being excluded explicitly.
  git(worktree, ["add", "-A", "--", "."]);
  git(worktree, ["-c", "user.name=ContractKeeper", "-c", "user.email=contractkeeper@users.noreply.github.com", "commit", "-m", message]);
  return git(worktree, ["rev-parse", "HEAD"]);
}

export function pushBranch(worktree: string, branch: string, remote = "origin"): void {
  git(worktree, ["push", "--force-with-lease", remote, `HEAD:refs/heads/${branch}`]);
}

export function headOf(cwd: string): string {
  return git(cwd, ["rev-parse", "HEAD"]);
}
