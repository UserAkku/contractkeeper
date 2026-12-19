/**
 * The acceptance policy.
 *
 * Seven conditions, all of them evidence, none of them an opinion. The repair
 * agent cannot edit this file (it is protected), and the Auditor's verdict is
 * one input among several rather than the decision.
 *
 * Missing, failed or stale evidence means the repair is not verified. There is
 * no path here that turns "probably fine" into "verified".
 */
import type { DiffReport } from "./diff-policy.js";
import type { ProbeRun } from "../tools/probes.js";

export interface ReproductionEvidence {
  readonly failingScenarioIds: readonly string[];
  readonly probeRunId: string;
  readonly candidateCommit: string;
}

export interface ContractIntegrity {
  readonly frozenHash: string;
  readonly currentHash: string;
  readonly scenariosHash: string;
  readonly scenariosFrozenHash: string;
}

export interface RegressionEvidence {
  readonly command: string;
  readonly exitCode: number;
  readonly evidenceRef: string;
}

export type SonarGateState = "OK" | "ERROR" | "NONE" | "UNKNOWN";

export interface SonarEvidence {
  readonly state: SonarGateState;
  readonly analysedCommit: string | null;
  readonly expectedCommit: string;
  readonly analysisId: string | null;
  readonly detail: string;
}

export interface RepairEvidence {
  /** Did the coding worker exit cleanly? */
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly detail: string;
  /** A human explicitly accepted a failed invocation for this task. */
  readonly humanOverride: boolean;
}

export interface AcceptanceInput {
  readonly reproduction: ReproductionEvidence | null;
  readonly contract: ContractIntegrity | null;
  readonly probesAfter: ProbeRun | null;
  readonly regression: RegressionEvidence | null;
  readonly diff: DiffReport | null;
  readonly sonar: SonarEvidence | null;
  readonly auditorVerdict: "VERIFIED" | "RETRY" | "BLOCKED" | "NEEDS_HUMAN" | null;
  readonly repair: RepairEvidence | null;
  readonly evidenceRefs: readonly string[];
}

export interface AcceptanceCheck {
  readonly id: string;
  readonly title: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface AcceptanceResult {
  readonly verified: boolean;
  readonly checks: readonly AcceptanceCheck[];
  readonly blockedReason: string | null;
  readonly retryable: boolean;
}

export function evaluateAcceptance(input: AcceptanceInput): AcceptanceResult {
  const checks: AcceptanceCheck[] = [];
  const blocked: string[] = [];
  let retryable = false;

  const reproductionOk = input.reproduction !== null && input.reproduction.failingScenarioIds.length > 0;
  checks.push({
    id: "reproduction",
    title: "Original failure reproduces on the candidate",
    ok: reproductionOk,
    detail: input.reproduction ? `${input.reproduction.failingScenarioIds.length} consumer scenario(s) failed at ${input.reproduction.candidateCommit}` : "no reproduction evidence"
  });
  if (!reproductionOk) blocked.push("no reproduced failure: there is nothing to repair");

  const contractOk =
    input.contract !== null &&
    input.contract.currentHash === input.contract.frozenHash &&
    input.contract.scenariosHash === input.contract.scenariosFrozenHash;
  checks.push({
    id: "contract",
    title: "Protected contract and probes unchanged",
    ok: contractOk,
    detail: input.contract
      ? contractOk
        ? `contract ${input.contract.frozenHash.slice(0, 12)} and scenarios ${input.contract.scenariosFrozenHash.slice(0, 12)} match their frozen hashes`
        : `hash mismatch: contract ${input.contract.currentHash.slice(0, 12)} vs frozen ${input.contract.frozenHash.slice(0, 12)}, scenarios ${input.contract.scenariosHash.slice(0, 12)} vs frozen ${input.contract.scenariosFrozenHash.slice(0, 12)}`
      : "no contract evidence"
  });
  if (!contractOk) blocked.push("the repair changed the contract or the probes");

  const probesOk = input.probesAfter !== null && input.probesAfter.ok;
  checks.push({
    id: "consumer",
    title: "Consumer checks pass on the repaired build",
    ok: probesOk,
    detail: input.probesAfter ? (probesOk ? `${input.probesAfter.results.length} scenario(s) passed` : `failing: ${input.probesAfter.failing.join(", ")}`) : "no post-repair probe evidence"
  });
  if (!probesOk) {
    blocked.push("consumer checks still fail after the repair");
    retryable = input.probesAfter !== null;
  }

  const regressionOk = input.regression !== null && input.regression.exitCode === 0;
  checks.push({
    id: "regression",
    title: "Existing test suite passes",
    ok: regressionOk,
    detail: input.regression ? `${input.regression.command} exited ${input.regression.exitCode}` : "no regression evidence"
  });
  if (!regressionOk) {
    blocked.push("the existing test suite fails on the repaired build");
    retryable = retryable || input.regression !== null;
  }

  const diffOk = input.diff !== null && input.diff.ok;
  checks.push({
    id: "scope",
    title: "Diff stays in scope",
    ok: diffOk,
    detail: input.diff ? (diffOk ? `${input.diff.filesChanged} file(s), ${input.diff.linesChanged} line(s)` : input.diff.violations.join("; ")) : "no diff evidence"
  });
  if (!diffOk) blocked.push("the patch is out of scope");

  const sonarOk =
    input.sonar !== null &&
    input.sonar.state === "OK" &&
    input.sonar.analysedCommit !== null &&
    input.sonar.analysedCommit === input.sonar.expectedCommit;
  checks.push({
    id: "sonar",
    title: "SonarQube gate passes for this exact commit",
    ok: sonarOk,
    detail: input.sonar
      ? sonarOk
        ? `gate OK for ${input.sonar.analysedCommit?.slice(0, 12)} (analysis ${input.sonar.analysisId ?? "n/a"})`
        : `gate ${input.sonar.state} for ${input.sonar.analysedCommit?.slice(0, 12) ?? "no analysis"}; expected ${input.sonar.expectedCommit.slice(0, 12)} (${input.sonar.detail})`
      : "no SonarQube evidence"
  });
  if (!sonarOk) blocked.push("no passing SonarQube gate for the repaired commit");

  const evidenceOk = input.evidenceRefs.length >= 3;
  checks.push({
    id: "evidence",
    title: "Evidence bundle is complete",
    ok: evidenceOk,
    detail: `${input.evidenceRefs.length} artifact(s) recorded`
  });
  if (!evidenceOk) blocked.push("the evidence bundle is incomplete");

  // A worker that exited non-zero did not finish its job, whatever its diff
  // looks like. Its output is not accepted on its own: only a human can say
  // "publish this anyway", and when they do the log records it.
  const repairClean = input.repair !== null && input.repair.ok && (input.repair.exitCode === null || input.repair.exitCode === 0);
  const repairOk = repairClean || (input.repair?.humanOverride ?? false);
  checks.push({
    id: "repair",
    title: "The coding worker finished cleanly",
    ok: repairOk,
    detail: input.repair
      ? repairClean
        ? `the worker exited ${input.repair.exitCode ?? 0}`
        : input.repair.humanOverride
          ? `the worker did not finish cleanly (${input.repair.detail}) and a human accepted it (CK_ACCEPT_FAILED_TIRION)`
          : `the worker did not finish cleanly: ${input.repair.detail}`
      : "no repair evidence"
  });
  if (!repairOk) blocked.push("the coding worker did not finish cleanly, so its output is not published without a human decision");

  const auditorOk = input.auditorVerdict === "VERIFIED";
  checks.push({
    id: "auditor",
    title: "Independent auditor found no objection",
    ok: auditorOk,
    detail: input.auditorVerdict ?? "the auditor did not run"
  });
  if (input.auditorVerdict === "NEEDS_HUMAN") {
    blocked.push("the auditor escalated: the intended behaviour cannot be established");
  } else if (input.auditorVerdict === "RETRY") {
    blocked.push("the auditor asked for another attempt");
    retryable = true;
  } else if (input.auditorVerdict === "BLOCKED") {
    blocked.push("the auditor blocked the repair");
  } else if (!auditorOk) {
    blocked.push("the auditor did not verify the repair");
  }

  const verified = checks.every((check) => check.ok);
  return {
    verified,
    checks,
    blockedReason: verified ? null : blocked.join("; "),
    retryable: !verified && retryable
  };
}

export function renderChecks(result: AcceptanceResult): string {
  return result.checks
    .map((check) => `${check.ok ? "PASS" : "FAIL"}  ${check.title} — ${check.detail}`)
    .join("\n");
}
