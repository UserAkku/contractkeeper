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
  /** True only when a pull request now exists for the certified commit. */
  readonly published: boolean;
  readonly prNumber: number | null;
  readonly htmlUrl: string | null;
  readonly adopted: boolean;
  readonly reconciled: boolean;
  /** Set when the publication was refused: the reason a human needs to read. */
  readonly reason: string | null;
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
      // The number alone is not proof: the branch can be pushed again after the
      // PR exists, which moves its head away from the commit the evidence
      // certifies. Adopting on the number would certify the wrong commit.
      if (pr.headSha !== input.headSha) {
        return refuse(deps, input, pr.number, pr.htmlUrl, pr.headSha);
      }
      log.write({ event: "publish.already_created", taskId: input.taskId, prNumber: pr.number });
      return { published: true, prNumber: pr.number, htmlUrl: pr.htmlUrl, adopted: true, reconciled: false, reason: null };
    }
  }

  store.beginPublishIntent(input.taskId, input.branch);
  log.write({ event: "publish.intent_written", taskId: input.taskId, branch: input.branch, headSha: input.headSha });

  // Reconcile before creating. This is the line that prevents the duplicate PR,
  // and the head check is what keeps "the PR certifies this commit" true.
  const found: PullRequest | null = await github.findPullRequestByHead(input.branch);
  if (found) {
    if (found.headSha !== input.headSha) {
      return refuse(deps, input, found.number, found.htmlUrl, found.headSha);
    }
    store.advancePublishIntent(input.taskId, { state: "created", prNumber: found.number, headSha: input.headSha });
    store.updateTask(input.taskId, { prNumber: found.number, status: "publishing" });
    log.write({ event: "publish.reconciled", taskId: input.taskId, prNumber: found.number, headSha: found.headSha });
    return { published: true, prNumber: found.number, htmlUrl: found.htmlUrl, adopted: true, reconciled: true, reason: null };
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

  if (created.headSha !== input.headSha) {
    return refuse(deps, input, created.number, created.htmlUrl, created.headSha);
  }

  store.advancePublishIntent(input.taskId, { state: "created", prNumber: created.number, headSha: input.headSha });
  store.updateTask(input.taskId, { prNumber: created.number, status: "publishing" });
  log.write({ event: "publish.created", taskId: input.taskId, prNumber: created.number, htmlUrl: created.htmlUrl });
  return { published: true, prNumber: created.number, htmlUrl: created.htmlUrl, adopted: false, reconciled: false, reason: null };
}

/**
 * Refuse to certify a pull request whose head is a different commit.
 *
 * This is the failure the review found: a later push to the same branch moved
 * the PR head, and the publisher adopted it anyway, so the body certified one
 * commit while the PR merged another. There is no safe way to "adopt" that: the
 * evidence in the body describes a commit that is no longer the PR.
 */
function refuse(deps: PublishDeps, input: PublishInput, prNumber: number, htmlUrl: string, actualHead: string): PublishOutcome {
  const reason = `pull request #${prNumber} already exists for ${input.branch} at ${actualHead.slice(0, 12)}, not the certified commit ${input.headSha.slice(0, 12)}`;
  deps.log.write({
    event: "publish.head_mismatch",
    taskId: input.taskId,
    prNumber,
    branch: input.branch,
    certifiedHead: input.headSha,
    pullRequestHead: actualHead
  });
  deps.store.updateTask(input.taskId, { status: "blocked", blockedReason: `${reason}: a human has to reconcile it` });
  return { published: false, prNumber, htmlUrl, adopted: false, reconciled: false, reason };
}
