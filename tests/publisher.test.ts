/**
 * Publishing exactly once.
 *
 * The crash window is the one that matters: GitHub created the PR, the process
 * died before the number was saved. The CLI's `crash-test` kills a real process
 * in that window; these tests reproduce the same state directly.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { GithubClient } from "../src/tools/github.js";
import { publishPullRequest, deterministicBranch } from "../src/publish/publisher.js";
import { startStubGithub } from "../src/testing/stub-github.js";

function harness() {
  const dir = mkdtempSync(join(tmpdir(), "ck-pub-"));
  const store = new Store(join(dir, "test.db"));
  const log = new ShiftLog(dir, "shift-test");
  store.startShift("shift-test");
  store.createTask({
    id: "task-1",
    shiftId: "shift-test",
    repo: "UserAkku/contractkeeper",
    baseCommit: "base",
    candidateCommit: "candidate",
    contractHash: "hash"
  });
  return { store, log };
}

describe("publisher", () => {
  it("creates one pull request and records it", async () => {
    const stub = await startStubGithub({ headSha: "sha1" });
    const { store, log } = harness();
    const github = new GithubClient({ token: "t", repository: "UserAkku/contractkeeper", apiBase: stub.url });
    const outcome = await publishPullRequest(
      { store, github, log },
      { taskId: "task-1", branch: deterministicBranch("task-1"), headSha: "sha1", title: "t", body: "b", base: "main" }
    );
    expect(outcome.prNumber).toBe(1);
    expect(stub.pulls).toHaveLength(1);
    expect(store.getTask("task-1")?.prNumber).toBe(1);
    expect(store.getPublishIntent("task-1")?.state).toBe("created");
    await stub.close();
  });

  it("adopts the PR that a crashed attempt already created", async () => {
    const stub = await startStubGithub({ headSha: "sha1" });
    const { store, log } = harness();
    const github = new GithubClient({ token: "t", repository: "UserAkku/contractkeeper", apiBase: stub.url });
    const branch = deterministicBranch("task-1");

    // The state a crash leaves behind: an intent row, and a PR that exists on GitHub.
    store.beginPublishIntent("task-1", branch);
    await github.createPullRequest({ title: "t", body: "b", head: branch, base: "main" });
    expect(stub.pulls).toHaveLength(1);

    const outcome = await publishPullRequest({ store, github, log }, { taskId: "task-1", branch, headSha: "sha1", title: "t", body: "b", base: "main" });

    expect(outcome.adopted).toBe(true);
    expect(outcome.reconciled).toBe(true);
    expect(stub.pulls).toHaveLength(1);
    expect(store.getTask("task-1")?.prNumber).toBe(1);
    await stub.close();
  });

  it("does not open a second PR when called twice", async () => {
    const stub = await startStubGithub({ headSha: "sha1" });
    const { store, log } = harness();
    const github = new GithubClient({ token: "t", repository: "UserAkku/contractkeeper", apiBase: stub.url });
    const input = { taskId: "task-1", branch: deterministicBranch("task-1"), headSha: "sha1", title: "t", body: "b", base: "main" };
    const first = await publishPullRequest({ store, github, log }, input);
    const second = await publishPullRequest({ store, github, log }, input);
    expect(first.prNumber).toBe(second.prNumber);
    expect(stub.pulls).toHaveLength(1);
    await stub.close();
  });

  it("refuses to adopt a pull request that stands on a different commit", async () => {
    // The review's finding: a later push moved the PR head, and the publisher
    // adopted it anyway, so the body certified one commit while the PR held
    // another. The certified commit and the PR head have to be the same thing.
    const stub = await startStubGithub({ headSha: "sha-other" });
    const { store, log } = harness();
    const github = new GithubClient({ token: "t", repository: "UserAkku/contractkeeper", apiBase: stub.url });
    const branch = deterministicBranch("task-1");
    await github.createPullRequest({ title: "t", body: "b", head: branch, base: "main" });

    const outcome = await publishPullRequest({ store, github, log }, { taskId: "task-1", branch, headSha: "sha1", title: "t", body: "b", base: "main" });

    expect(outcome.published).toBe(false);
    expect(outcome.prNumber).toBe(1);
    expect(outcome.reason).toContain("not the certified commit");
    expect(stub.pulls).toHaveLength(1);
    expect(store.getTask("task-1")?.status).toBe("blocked");
    await stub.close();
  });

  it("refuses a pull request that GitHub created on a different commit", async () => {
    // The same guarantee as the adoption check, on the create path: what GitHub
    // reports back has to be the commit the evidence certifies.
    const stub = await startStubGithub({ headSha: "sha-elsewhere" });
    const { store, log } = harness();
    const github = new GithubClient({ token: "t", repository: "UserAkku/contractkeeper", apiBase: stub.url });
    const outcome = await publishPullRequest(
      { store, github, log },
      { taskId: "task-1", branch: deterministicBranch("task-1"), headSha: "sha1", title: "t", body: "b", base: "main" }
    );
    expect(outcome.published).toBe(false);
    expect(outcome.reason).toContain("not the certified commit");
    expect(store.getTask("task-1")?.status).toBe("blocked");
    await stub.close();
  });
});
