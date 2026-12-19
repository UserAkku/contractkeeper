/**
 * The publish tool, all the way to a pushed branch.
 *
 * The push goes to a throwaway bare repository and the pull request to the
 * GitHub double, so this is the whole path a real publication takes: push the
 * repair, then create exactly one pull request for the commit that was pushed.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { EvidenceBundle } from "../src/verification/evidence.js";
import { createCrewTools } from "../src/omega/crew-tools.js";
import { GithubClient } from "../src/tools/github.js";
import { startStubGithub } from "../src/testing/stub-github.js";
import type { Config } from "../src/config.js";

interface Callable {
  execute: (input: Record<string, string>) => unknown | Promise<unknown>;
}

describe("publish_pr", () => {
  it("pushes the repair and opens one pull request for that commit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-push-"));
    const origin = join(dir, "origin.git");
    const workRoot = join(dir, "work");
    const repo = join(workRoot, "t1", "repair");
    mkdirSync(repo, { recursive: true });
    const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git(dir, "init", "-q", "--bare", origin);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "t@example.com");
    git(repo, "config", "user.name", "t");
    writeFileSync(join(repo, "a.txt"), "a\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "repair");
    git(repo, "remote", "add", "origin", origin);
    const head = git(repo, "rev-parse", "HEAD");

    const store = new Store(join(dir, "test.db"));
    const log = new ShiftLog(dir, "s");
    store.startShift("s");
    store.createTask({ id: "t1", shiftId: "s", repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
    new EvidenceBundle(join(workRoot, "evidence"), store, "t1").write("patch", { commit: head });

    const stub = await startStubGithub({ headSha: head });
    const github = new GithubClient({ token: "t", repository: "UserAkku/contractkeeper", apiBase: stub.url });
    const config: Config = {
      model: null,
      modelFallback: null,
      tirionBin: "tirion",
      tirionTimeoutSeconds: 1,
      github: { token: "t", repository: "UserAkku/contractkeeper", baseBranch: "main" },
      sonar: null,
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
      repoRoot: dir,
      contractDir: join(process.cwd(), "contracts"),
      workRoot,
      github,
      sonar: null
    });

    const result = (await (tools.publish as unknown as Callable).execute({ taskId: "t1", title: "t", body: "b" })) as {
      published: boolean;
      prNumber: number;
    };
    expect(result.published).toBe(true);
    expect(result.prNumber).toBe(1);
    expect(stub.pulls).toHaveLength(1);
    // The branch really moved, and to the commit the evidence certifies.
    expect(git(origin, "rev-parse", "refs/heads/contractkeeper/t1")).toBe(head);
    await stub.close();
    store.close();
  });
});
