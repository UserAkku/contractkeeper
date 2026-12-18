/**
 * Publishing one pull request, exactly once.
 *
 * The hard window is real: GitHub can create the PR and the process can die
 * before the PR number reaches the database. A naive retry opens a second PR.
 *
 * So the order is fixed:
 *   1. write an intent row (branch + task id) and commit it,
 *   2. ask GitHub whether a PR already exists for that deterministic branch,
 *   3. only create one if it does not,
 *   4. save the number.
 * A restart re-enters at step 2 and adopts what is already there.
 */
import type { Store } from "../state/store.js";
import type { GithubClient, PullRequest } from "../tools/github.js";
import type { ShiftLog } from "../log/jsonl.js";

export interface PublishDeps {
  readonly store: Store;
  readonly github: GithubClient;
  readonly log: ShiftLog;
  /** Test hook: die right after GitHub created the PR, before the number is saved. */
  readonly crashAfterCreate?: boolean;
}

export interface PublishInput {
  readonly taskId: string;
  readonly branch: string;
  readonly headSha: string;
  readonly title: string;
  readonly body: string;
  readonly base: string;
}

export interface PublishOutcome {
  readonly prNumber: number;
  readonly htmlUrl: string;
  readonly adopted: boolean;
  readonly reconciled: boolean;
}

export function deterministicBranch(taskId: string): string {
  return `contractkeeper/${taskId}`;
}

export async function publishPullRequest(deps: PublishDeps, input: PublishInput): Promise<PublishOutcome> {
  const { store, github, log } = deps;

  const existingIntent = store.getPublishIntent(input.taskId);
  if (existingIntent?.state === "created" && existingIntent.prNumber !== null) {
    const pr = await github.getPullRequest(existingIntent.prNumber);
    if (pr) {
      log.write({ event: "publish.already_created", taskId: input.taskId, prNumber: pr.number });
      return { prNumber: pr.number, htmlUrl: pr.htmlUrl, adopted: true, reconciled: false };
    }
  }

  store.beginPublishIntent(input.taskId, input.branch);
  log.write({ event: "publish.intent_written", taskId: input.taskId, branch: input.branch, headSha: input.headSha });

  // Reconcile before creating. This is the line that prevents the duplicate PR.
  const found: PullRequest | null = await github.findPullRequestByHead(input.branch);
  if (found) {
    store.advancePublishIntent(input.taskId, { state: "created", prNumber: found.number, headSha: input.headSha });
    store.updateTask(input.taskId, { prNumber: found.number, status: "publishing" });
    log.write({ event: "publish.reconciled", taskId: input.taskId, prNumber: found.number, headSha: found.headSha });
    return { prNumber: found.number, htmlUrl: found.htmlUrl, adopted: true, reconciled: true };
  }

  const created = await github.createPullRequest({
    title: input.title,
    body: input.body,
    head: input.branch,
    base: input.base
  });

  if (deps.crashAfterCreate) {
    log.write({ event: "publish.crash_injected", taskId: input.taskId, prNumber: created.number, note: "process dies before the PR number is saved" });
    // Simulate a hard kill in the exact window between the external effect and its record.
    process.exit(137);
  }

  store.advancePublishIntent(input.taskId, { state: "created", prNumber: created.number, headSha: input.headSha });
  store.updateTask(input.taskId, { prNumber: created.number, status: "publishing" });
  log.write({ event: "publish.created", taskId: input.taskId, prNumber: created.number, htmlUrl: created.htmlUrl });
  return { prNumber: created.number, htmlUrl: created.htmlUrl, adopted: false, reconciled: false };
}
