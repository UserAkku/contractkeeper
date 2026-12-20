/**
 * The remediation cycle, run against the failure that really happened.
 *
 * On the night this was built, the gate failed commit f85494c on
 * new_reliability_rating 4 against a threshold of 1: one CRITICAL bug,
 * typescript:S2871, on a sort in src/verification/remediation.ts - code the
 * coding worker had written for the cycle itself. The fix shipped in b2c3be6.
 *
 * This job re-runs the cycle against that historical failing analysis rather
 * than breaking main to film a failure. The worker's worktree is that commit,
 * so the correction it makes is the correction that night needed. The gate comes from Sonar's own record,
 * the finding is the issue that analysis produced, and everything after it -
 * the planner, the worker, the probes, the suite and the fresh analysis - is
 * real and runs here.
 *
 * The one thing that must not be left behind is main's analysis: this job scans
 * a correction commit onto main, so it re-scans main's own tip in a finally
 * block and refuses to exit quietly until the API shows main back.
 */
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { loadConfig } from "../src/config.js";
import { Store } from "../src/state/store.js";
import { ShiftLog } from "../src/log/jsonl.js";
import { EvidenceBundle } from "../src/verification/evidence.js";
import { createCrewTools } from "../src/omega/crew-tools.js";
import { SonarClient } from "../src/tools/sonar.js";
import { ensureBranchWorktree } from "../src/worktree.js";
import { deterministicBranch } from "../src/publish/publisher.js";
import { runRemediationCycle } from "../src/verification/cycle.js";
import { loadPolicy } from "../src/verification/diff-policy.js";
import type { GateFinding } from "../src/verification/remediation.js";

const TASK = "remediation-demo";
// Two runs of one cycle. "refusal" hands the planner the finding that sits in a
// protected path, and the run ends with the scope check refusing the worker.
// "correction" hands it the project's open findings inside the repairable paths,
// so the correction survives the scope check and the rest of the cycle runs.
const MODE = process.env.DEMO_MODE ?? "refusal";
const FAILING_ANALYSIS = process.env.FAILING_ANALYSIS ?? "";
const FAILING_COMMIT = process.env.FAILING_COMMIT ?? "";
const MAIN_TIP = process.env.MAIN_TIP ?? "";
if (!FAILING_ANALYSIS || !FAILING_COMMIT || !MAIN_TIP) {
  throw new Error("FAILING_ANALYSIS, FAILING_COMMIT and MAIN_TIP are required");
}

const repoRoot = process.cwd();
const workRoot = join(process.env.RUNNER_TEMP ?? "/tmp", "ck-remediation-demo");
mkdirSync(workRoot, { recursive: true });
const say = (line: string) => console.log(`${new Date().toISOString()}  ${line}`);

const config = loadConfig(process.env);
if (!config.sonar) throw new Error("SonarQube is not configured");
const sonarConfig = config.sonar;

const store = new Store(join(workRoot, "demo.db"));
const log = new ShiftLog(join(workRoot, "runs"), TASK);
store.startShift(TASK);
store.createTask({ id: TASK, shiftId: TASK, repo: "UserAkku/contractkeeper", baseCommit: FAILING_COMMIT, candidateCommit: FAILING_COMMIT, contractHash: "demo" });
const bundle = new EvidenceBundle(join(workRoot, "evidence"), store, TASK);

const auth = `Basic ${Buffer.from(`${sonarConfig.token}:`).toString("base64")}`;
const api = async (path: string): Promise<Record<string, unknown>> => {
  const response = await fetch(`${sonarConfig.host}${path}`, { headers: { authorization: auth, accept: "application/json" } });
  return (await response.json()) as Record<string, unknown>;
};
const newestMainAnalysis = async (): Promise<{ key: string; revision: string | null }> => {
  const data = (await api(`/api/project_analyses/search?project=${sonarConfig.projectKey}&ps=1`)) as {
    analyses?: { key: string; revision?: string }[];
  };
  const first = data.analyses?.[0];
  return first ? { key: first.key, revision: first.revision ?? null } : { key: "", revision: null };
};

const sonar = new SonarClient({
  host: sonarConfig.host,
  token: sonarConfig.token,
  projectKey: sonarConfig.projectKey,
  branch: "main"
});
const tools = createCrewTools({
  config,
  store,
  log,
  repoRoot,
  contractDir: join(repoRoot, "contracts"),
  workRoot,
  github: null,
  sonar
}) as unknown as Record<string, { execute: (input: Record<string, string>) => Promise<unknown> }>;

async function restoreMain(): Promise<void> {
  say(`restore: scanning main's own tip ${MAIN_TIP}`);
  execFileSync("npm", ["run", "test:coverage"], { cwd: repoRoot, stdio: "inherit" });
  execFileSync(
    sonarConfig.scannerCmd as string,
    [
      `-Dsonar.host.url=${sonarConfig.host}`,
      `-Dsonar.token=${sonarConfig.token}`,
      `-Dsonar.projectKey=${sonarConfig.projectKey}`,
      `-Dsonar.scm.revision=${MAIN_TIP}`,
      "-Dsonar.javascript.node.maxspace=4096"
    ],
    { cwd: repoRoot, stdio: "inherit" }
  );
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const newest = await newestMainAnalysis();
    if (newest.revision === MAIN_TIP) {
      const gate = (await api(`/api/qualitygates/project_status?projectKey=${sonarConfig.projectKey}&branch=main`)) as {
        projectStatus?: { status?: string };
      };
      say(`restored: analysis ${newest.key} revision ${newest.revision} gate ${gate.projectStatus?.status}`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 6000));
  }
  say("RESTORE FAILED: main's newest analysis is still not the tip");
  process.exitCode = 2;
}

try {
  const before = await sonar.gateForAnalysis(FAILING_ANALYSIS, FAILING_COMMIT);
  say(`failing gate: ${JSON.stringify({ state: before.state, analysisId: before.analysisId, detail: before.detail, failing: before.conditions.filter((c) => c.status === "ERROR") })}`);
  if (before.state !== "ERROR") throw new Error(`analysis ${FAILING_ANALYSIS} is ${before.state}, not ERROR; nothing to remediate`);

  const prefix = `${sonarConfig.projectKey}:`;
  const toFinding = (raw: { rule: string; severity: string; component: string; line?: number; message: string }): GateFinding => ({
    rule: raw.rule,
    severity: raw.severity,
    component: raw.component.startsWith(prefix) ? raw.component.slice(prefix.length) : raw.component,
    line: typeof raw.line === "number" ? raw.line : null,
    message: raw.message
  });
  const repairable = loadPolicy(join(repoRoot, "contracts")).repairable;
  const query =
    MODE === "correction" || MODE === "third"
      ? `/api/issues/search?componentKeys=${sonarConfig.projectKey}&resolved=false&inNewCodePeriod=true&ps=50`
      : `/api/issues/search?componentKeys=${sonarConfig.projectKey}&rules=typescript:S2871&ps=5`;
  const issueData = (await api(query)) as {
    issues?: { rule: string; severity: string; component: string; line?: number; message: string }[];
  };
  const wanted = (issueData.issues ?? []).map(toFinding);
  const inRepairable = wanted.filter((f) => repairable.some((prefixPath) => f.component.startsWith(prefixPath)));
  const findings =
    MODE === "third"
      ? // The third run takes the one finding whose fix lands in code the suite
        // already runs, so the correction's own lines can be covered.
        inRepairable.filter((f) => f.rule === "typescript:S8786").slice(0, 1)
      : MODE === "correction"
        ? inRepairable.slice(0, 2)
        : wanted.slice(0, 1);
  if (findings.length === 0) throw new Error("no finding to work from");
  say(`findings handed to the planner (${MODE}): ${JSON.stringify(findings)}`);

  bundle.write("sonar", before);
  // The refusal run works in the commit that failed. The correction run works in
  // today's main, so the correction is a step away from what is deployed and the
  // fresh analysis measures the correction rather than a season of history.
  const base = MODE === "refusal" ? FAILING_COMMIT : MAIN_TIP;
  say(`worker worktree based on ${base}`);
  ensureBranchWorktree(repoRoot, join(workRoot, TASK, "repair"), deterministicBranch(TASK), base);

  const result = await runRemediationCycle({
    commit: MODE === "refusal" ? FAILING_COMMIT : MAIN_TIP,
    policy: { maxAttempts: 1, allowedPaths: loadPolicy(join(repoRoot, "contracts")).repairable },
    host: sonarConfig.host,
    projectKey: sonarConfig.projectKey,
    deps: {
      gateFor: async () => ({ state: before.state, analysisId: before.analysisId, commit: before.analysedCommit ?? FAILING_COMMIT }),
      findings: async () => findings,
      repair: async (instruction: string) => {
        say(`instruction handed to the worker:\n${instruction}`);
        const repaired = (await tools.tirionRepair.execute({
          taskId: TASK,
          instruction,
          restores: "the released contract",
          keeps: "the behaviour the task asked for",
          scope: "the files named in the instruction"
        })) as { ok: boolean; commit: string };
        return { ok: repaired.ok, commit: repaired.commit };
      },
      regress: async () => {
        const regression = (await tools.runRegression.execute({ taskId: TASK })) as { testsExitCode: number; probesOk: boolean };
        return { testsExitCode: regression.testsExitCode, probesOk: regression.probesOk };
      },
      rescan: async (repairedCommit: string) => {
        const gate = (await tools.sonarGate.execute({ taskId: TASK, commit: repairedCommit })) as {
          state: "OK" | "ERROR" | "NONE" | "UNKNOWN";
          analysisId: string | null;
          analysedCommit: string | null;
        };
        return { state: gate.state, analysisId: gate.analysisId, commit: gate.analysedCommit ?? repairedCommit };
      }
    }
  });
  bundle.write("remediation", result);
  say(`cycle: ${JSON.stringify(result, null, 2)}`);
  if (result.section !== "") say(`pull request section:\n${result.section}`);
} finally {
  await restoreMain();
  store.close();
}
