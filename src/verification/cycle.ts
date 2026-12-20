/**
 * Remediation cycle execution.
 *
 * Orchestrates the remediation loop when a quality gate fails: reads findings,
 * plans a scoped correction handed to an external worker, re-runs regression
 * probes and test suite on the repaired commit, requests a fresh Sonar analysis
 * scan, and renders both analyses for the pull request body.
 *
 * Every external step (gate check, finding read, code repair, test/probe regression,
 * and analysis rescan) arrives as an injected function so the sequence can be
 * thoroughly tested with fakes and cannot quietly skip a step.
 */
import { planRemediation, analysesSection, type GateFinding, type GateSnapshot, type RemediationPolicy } from "./remediation.js";

export interface CycleDeps {
  readonly gateFor: (commit: string) => Promise<GateSnapshot>;
  readonly findings: () => Promise<readonly GateFinding[]>;
  readonly repair: (instruction: string) => Promise<{ readonly commit: string; readonly ok: boolean }>;
  readonly regress: (commit: string) => Promise<{ readonly testsExitCode: number; readonly probesOk: boolean }>;
  readonly rescan: (commit: string) => Promise<GateSnapshot>;
}

export interface CycleResult {
  readonly attempted: boolean;
  readonly reason: string | null;
  readonly before: GateSnapshot;
  readonly after: GateSnapshot | null;
  readonly repairedCommit: string | null;
  readonly findings: readonly GateFinding[];
  readonly section: string;
  readonly steps: readonly string[];
}

export async function runRemediationCycle(input: {
  readonly commit: string;
  readonly policy: RemediationPolicy;
  readonly host: string;
  readonly projectKey: string;
  readonly deps: CycleDeps;
}): Promise<CycleResult> {
  const steps: string[] = [];

  const before = await input.deps.gateFor(input.commit);
  steps.push(`gate ${before.state} for ${input.commit.slice(0, 7)}`);

  const findings = await input.deps.findings();
  steps.push(`${findings.length} finding(s) read from the analysis`);

  const plan = planRemediation({
    state: before.state,
    attempt: 0,
    policy: input.policy,
    findings
  });

  if (!plan.allowed) {
    return {
      attempted: false,
      reason: plan.reason,
      before,
      after: null,
      repairedCommit: null,
      findings,
      section: "",
      steps
    };
  }

  steps.push(`correction scoped to ${plan.files.length} file(s)`);
  const repairResult = await input.deps.repair(plan.instruction);
  const repairedCommit = repairResult.commit && repairResult.commit.length > 0 ? repairResult.commit : null;
  if (repairedCommit !== null) {
    steps.push(`worker returned commit ${repairedCommit.slice(0, 7)}`);
  } else {
    steps.push("worker produced no commit");
  }

  // An expected failure in repair is returned as a result rather than thrown to allow graceful handling.
  if (!repairResult.ok || repairedCommit === null) {
    return {
      attempted: true,
      // A worker can produce a commit and still report failure - it asked for a
      // permission the run would not grant, for instance. Saying "no commit" then
      // hides a patch that exists and a reason worth reading.
      reason:
        repairedCommit === null
          ? "the correction did not produce a commit"
          : `the correction worker reported failure after producing commit ${repairedCommit.slice(0, 7)}`,
      before,
      after: null,
      repairedCommit,
      findings,
      section: "",
      steps
    };
  }

  const regressResult = await input.deps.regress(repairedCommit);
  const probesState = regressResult.probesOk ? "ok" : "failing";
  steps.push(`suite exit ${regressResult.testsExitCode}, probes ${probesState}`);

  // Failed regression checks are returned as a result rather than thrown so the failure outcome can be inspected.
  if (regressResult.testsExitCode !== 0 || !regressResult.probesOk) {
    return {
      attempted: true,
      reason: "the correction broke the suite or the probes",
      before,
      after: null,
      repairedCommit,
      findings,
      section: "",
      steps
    };
  }

  const after = await input.deps.rescan(repairedCommit);
  steps.push(`fresh gate ${after.state} for ${repairedCommit.slice(0, 7)}`);

  const section = analysesSection({
    before,
    after,
    host: input.host,
    projectKey: input.projectKey
  });

  return {
    attempted: true,
    reason: null,
    before,
    after,
    repairedCommit,
    findings,
    section,
    steps
  };
}
