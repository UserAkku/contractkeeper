/**
 * The audit packet and the pull request body.
 *
 * Both are assembled from stored evidence rather than from a model, so they can
 * be checked exactly: what the Auditor sees, and what a reader of the pull
 * request is told.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { EvidenceBundle } from "../src/verification/evidence.js";
import { createCrewTools } from "../src/omega/crew-tools.js";
import type { Config } from "../src/config.js";

interface Callable {
  execute: (input: Record<string, string>) => unknown | Promise<unknown>;
}

const CONTRACTS = join(process.cwd(), "contracts");

function harness() {
  const dir = mkdtempSync(join(tmpdir(), "ck-packet-"));
  const workRoot = join(dir, "work");
  const store = new Store(join(dir, "test.db"));
  const log = new ShiftLog(dir, "s");
  store.startShift("s");
  store.createTask({ id: "t1", shiftId: "s", repo: "r", baseCommit: "b", candidateCommit: "c", contractHash: "h" });
  const bundle = new EvidenceBundle(join(workRoot, "evidence"), store, "t1");
  bundle.write("scout", { classification: "safe-repair-candidate", endpoint: "products.list", expectedField: "priceCents", rationale: "renamed" });
  bundle.write("patch", {
    commit: "abc123",
    filesChanged: ["examples/catalog-api/data.ts"],
    diff: "+  priceCents: number;\n-  price: number;\n",
    patchHash: "deadbeef"
  });
  bundle.write("regression", { testsExitCode: 0, probes: { ok: true, failing: [], results: [{ id: "a" }] } });
  bundle.write("probe_before", { failing: ["consumer.products.price"] });
  bundle.write("sonar", { state: "OK", analysedCommit: "abc123", analysisId: "an-1", detail: "all conditions passed" });
  bundle.write("acceptance", {
    verified: true,
    checks: [{ id: "scope", title: "Diff stays in scope", ok: true, detail: "1 file(s), 7 line(s)" }]
  });
  const config: Config = {
    model: null,
    modelFallback: null,
    tirionBin: "tirion",
    tirionTimeoutSeconds: 1,
    github: null,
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
    contractDir: CONTRACTS,
    workRoot,
    github: null,
    sonar: null
  });
  return { store, tools, dir };
}

describe("audit packet", () => {
  it("gives the auditor the scope, the probes and the contract from evidence", () => {
    const { store, tools } = harness();
    const packet = (tools.auditPacket as unknown as Callable).execute({ taskId: "t1" }) as Record<string, unknown>;
    expect(packet.scout).toBeTruthy();
    const scope = packet.scope as { withinScope: boolean; filesChanged: number };
    expect(scope.withinScope).toBe(true);
    expect(scope.filesChanged).toBe(1);
    expect(packet.failingBefore).toEqual(["consumer.products.price"]);
    expect(packet.consumerAfter).toBeTruthy();
    expect(packet.contract).toBeTruthy();
    store.close();
  });
});

describe("compose_pr", () => {
  it("builds the body from evidence, including the checks that passed", () => {
    const { store, tools } = harness();
    const composed = (tools.composePr as unknown as Callable).execute({ taskId: "t1" }) as {
      title: string;
      body: string;
    };
    expect(composed.title).toContain("priceCents");
    expect(composed.body).toContain("products.list");
    expect(composed.body).toContain("PASS **Diff stays in scope**");
    expect(composed.body).toContain("No automatic merge");
    store.close();
  });
});
