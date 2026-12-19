/**
 * The publish tool's decisions, short of the push.
 *
 * Every path below stops before `git push`, which is the point: whether a
 * publication is allowed at all is decided from the evidence and from GitHub,
 * and each refusal has to be a refusal rather than a fall-through to "verified".
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { GithubClient } from "../src/tools/github.js";
import { EvidenceBundle } from "../src/verification/evidence.js";
import { createCrewTools } from "../src/omega/crew-tools.js";
import { startStubGithub } from "../src/testing/stub-github.js";
import type { Config } from "../src/config.js";

function harness(options: { github: boolean; patchCommit?: string }) {
  const dir = mkdtempSync(join(tmpdir(), "ck-publish-"));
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
  const config: Config = {
    model: null,
    modelFallback: null,
    tirionBin: "tirion",
    tirionTimeoutSeconds: 1,
    github: options.github ? { token: "t", repository: "UserAkku/contractkeeper", baseBranch: "main" } : null,
    sonar: null,
    dbPath: join(dir, "test.db"),
    logDir: dir,
    workDir: join(dir, "work"),
    faultAfterPrCreate: false,
    acceptFailedTirion: null
  };
  if (options.patchCommit !== undefined) {
    new EvidenceBundle(join(dir, "work", "evidence"), store, "task-1").write("patch", { commit: options.patchCommit });
  }
  return { dir, store, log, config };
}

/** Omega types a tool's execute with a second, runner-supplied argument. */
interface Callable {
  execute: (input: Record<string, string>) => Promise<unknown>;
}

function toolsFor(ctx: { store: Store; log: ShiftLog; config: Config; dir: string }, github: GithubClient | null): Callable {
  return createCrewTools({
    config: ctx.config,
    store: ctx.store,
    log: ctx.log,
    repoRoot: ctx.dir,
    contractDir: join(ctx.dir, "contracts"),
    workRoot: join(ctx.dir, "work"),
    github,
    sonar: null
  }).publish as unknown as Callable;
}

describe("publish_pr", () => {
  it("refuses when GitHub is not configured", async () => {
    const ctx = harness({ github: false, patchCommit: "sha1" });
    const result = (await toolsFor(ctx, null).execute({ taskId: "task-1", title: "t", body: "b" })) as { published: boolean; reason: string };
    expect(result.published).toBe(false);
    expect(result.reason).toContain("not configured");
    expect(ctx.store.getTask("task-1")?.status).toBe("blocked");
    ctx.store.close();
  });

  it("refuses when the repair produced no commit", async () => {
    const stub = await startStubGithub();
    const ctx = harness({ github: true });
    const github = new GithubClient({ token: "t", repository: "UserAkku/contractkeeper", apiBase: stub.url });
    const result = (await toolsFor(ctx, github).execute({ taskId: "task-1", title: "t", body: "b" })) as { published: boolean; reason: string };
    expect(result.published).toBe(false);
    expect(result.reason).toContain("no commit");
    expect(stub.pulls).toHaveLength(0);
    await stub.close();
    ctx.store.close();
  });

  it("refuses to publish over a pull request that stands on another commit", async () => {
    const stub = await startStubGithub({ headSha: "sha-other" });
    const ctx = harness({ github: true, patchCommit: "sha1" });
    const github = new GithubClient({ token: "t", repository: "UserAkku/contractkeeper", apiBase: stub.url });
    await github.createPullRequest({ title: "t", body: "b", head: "contractkeeper/task-1", base: "main" });

    const result = (await toolsFor(ctx, github).execute({ taskId: "task-1", title: "t", body: "b" })) as { published: boolean; reason: string };
    expect(result.published).toBe(false);
    expect(result.reason).toContain("not the certified commit");
    expect(ctx.store.getTask("task-1")?.status).toBe("blocked");
    expect(stub.pulls).toHaveLength(1);
    await stub.close();
    ctx.store.close();
  });

  it("adopts the pull request that already certifies this commit, without pushing", async () => {
    const stub = await startStubGithub({ headSha: "sha1" });
    const ctx = harness({ github: true, patchCommit: "sha1" });
    const github = new GithubClient({ token: "t", repository: "UserAkku/contractkeeper", apiBase: stub.url });
    await github.createPullRequest({ title: "t", body: "b", head: "contractkeeper/task-1", base: "main" });

    const result = (await toolsFor(ctx, github).execute({ taskId: "task-1", title: "t", body: "b" })) as { published: boolean; prNumber: number; adopted: boolean };
    expect(result.published).toBe(true);
    expect(result.prNumber).toBe(1);
    expect(result.adopted).toBe(true);
    expect(ctx.store.getTask("task-1")?.prNumber).toBe(1);
    expect(stub.pulls).toHaveLength(1);
    await stub.close();
    ctx.store.close();
  });
});
