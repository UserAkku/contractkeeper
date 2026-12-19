/**
 * The parse tools and the wiring.
 *
 * The three model answers are parsed by ordinary code, and a model that answers
 * with prose instead of JSON must not crash the run: each parse tool has a
 * defined fallback, and the workflow branches on what comes back.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { createCrewTools } from "../src/omega/crew-tools.js";
import { createCrewRuntime } from "../src/omega/runtime.js";
import type { Config } from "../src/config.js";

interface Callable {
  execute: (input: Record<string, string>) => unknown | Promise<unknown>;
}

function ctx() {
  const dir = mkdtempSync(join(tmpdir(), "ck-parse-"));
  const store = new Store(join(dir, "test.db"));
  const log = new ShiftLog(dir, "s");
  store.startShift("s");
  store.createTask({ id: "t1", shiftId: "s", repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
  const config: Config = {
    model: null,
    modelFallback: null,
    tirionBin: "tirion",
    tirionTimeoutSeconds: 1,
    github: null,
    sonar: null,
    dbPath: join(dir, "test.db"),
    logDir: dir,
    workDir: join(dir, "work"),
    faultAfterPrCreate: false,
    acceptFailedTirion: null
  };
  const tools = createCrewTools({
    config,
    store,
    log,
    repoRoot: dir,
    contractDir: join(dir, "contracts"),
    workRoot: join(dir, "work"),
    github: null,
    sonar: null
  });
  return { dir, store, log, config, tools };
}

describe("parse tools", () => {
  it("reads the Scout's JSON and falls back when the answer is prose", () => {
    const { tools, store } = ctx();
    const parsed = (tools.parseScout as unknown as Callable).execute({
      taskId: "t1",
      content: 'Here you go:\n```json\n{"classification":"safe-repair-candidate","rationale":"renamed","endpoint":"products.list","expectedField":"priceCents"}\n```'
    }) as Record<string, unknown>;
    expect(parsed.classification).toBe("safe-repair-candidate");

    const fallback = (tools.parseScout as unknown as Callable).execute({ taskId: "t1", content: "I cannot answer that." }) as Record<string, unknown>;
    expect(fallback.classification).toBe("insufficient-evidence");
    store.close();
  });

  it("reads the engineer's instruction and falls back to an impossible repair", () => {
    const { tools, store } = ctx();
    const parsed = (tools.parseEngineer as unknown as Callable).execute({
      content: '{"possible":true,"instruction":"restore the field","restores":"priceCents","keeps":"the new behaviour"}'
    }) as Record<string, unknown>;
    expect(parsed.instruction).toBe("restore the field");
    const fallback = (tools.parseEngineer as unknown as Callable).execute({ content: "no json here" }) as Record<string, unknown>;
    expect(fallback.possible).toBe(false);
    store.close();
  });

  it("reads the auditor's verdict and treats an unparseable answer as a block", () => {
    const { tools, store } = ctx();
    const verified = (tools.parseAuditor as unknown as Callable).execute({ taskId: "t1", content: '{"verdict":"VERIFIED","objections":[]}' }) as { verdict: string };
    expect(verified.verdict).toBe("VERIFIED");
    const unparseable = (tools.parseAuditor as unknown as Callable).execute({ taskId: "t1", content: "looks fine to me" }) as { verdict: string };
    expect(unparseable.verdict).not.toBe("VERIFIED");
    store.close();
  });
});

describe("crew runtime", () => {
  it("builds a runtime without a model, a repository or a gate", () => {
    const { dir, store, log, config } = ctx();
    const runtime = createCrewRuntime({
      config,
      store,
      log,
      repoRoot: dir,
      contractDir: join(dir, "contracts"),
      workRoot: join(dir, "work")
    });
    expect(runtime.modelLabel).toBe("echo");
    expect(runtime.ctx.github).toBeNull();
    expect(runtime.ctx.sonar).toBeNull();
    expect(runtime.workflow.id).toBe("contractkeeper.nightly-repair");
    store.close();
  });
});
