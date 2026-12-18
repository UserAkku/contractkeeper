/**
 * The retrospective benchmark.
 *
 * Ground truth is a labelled corpus written before the run. The contract and the
 * consumer scenarios are frozen before the run (their hashes are checked here,
 * not assumed). Each scenario applies one ordinary source change to the released
 * API at a fixed baseline commit, then the crew's deterministic detection runs
 * against the result.
 *
 * What this can and cannot prove is printed with the numbers: it measures
 * detection and repair on a small disclosed corpus, not production reliability.
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureDetachedWorktree, commitAll, git, removeWorktree } from "../worktree.js";
import { loadContract, loadScenarios, runProbes, startApiFrom, hashFile } from "../tools/probes.js";

export interface Scenario {
  readonly id: string;
  readonly label: "breaking" | "compatible";
  readonly kind: string;
  readonly file: string;
  readonly find: string;
  readonly replace: string;
  readonly alsoFind?: string;
  readonly alsoReplace?: string;
  readonly why: string;
}

export interface ScenarioOutcome {
  readonly id: string;
  readonly label: "breaking" | "compatible";
  readonly kind: string;
  readonly outcome: "true-positive" | "false-positive" | "true-negative" | "false-negative" | "invalid";
  readonly detected: boolean | null;
  readonly failingScenarios: readonly string[];
  readonly candidateCommit: string | null;
  readonly note: string;
}

export interface BenchmarkSummary {
  readonly baselineCommit: string;
  readonly corpusSize: number;
  readonly valid: number;
  readonly invalid: number;
  readonly breaking: number;
  readonly compatible: number;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly trueNegatives: number;
  readonly falseNegatives: number;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly specificity: number | null;
  readonly contractFrozenHash: string;
  readonly contractCurrentHash: string;
  readonly scenariosFrozenHash: string;
  readonly scenariosCurrentHash: string;
  readonly contractsFrozenBeforeRun: boolean;
  readonly repairStage: string;
}

export interface BenchmarkOptions {
  readonly repoRoot: string;
  readonly workRoot: string;
  readonly corpusDir: string;
  readonly outDir: string;
  readonly only?: string;
  readonly keepWorktrees?: boolean;
  readonly baseline?: string;
}

function applyMutation(path: string, find: string, replace: string): boolean {
  const before = readFileSync(path, "utf8");
  if (!before.includes(find)) return false;
  writeFileSync(path, before.replace(find, replace));
  return true;
}

export async function runBenchmark(options: BenchmarkOptions): Promise<{ summary: BenchmarkSummary; outcomes: ScenarioOutcome[] }> {
  const corpus = JSON.parse(readFileSync(join(options.corpusDir, "scenarios.json"), "utf8")) as { scenarios: Scenario[] };
  const scenarios = options.only ? corpus.scenarios.filter((s) => s.id.includes(options.only!)) : corpus.scenarios;
  const baseline = options.baseline ?? git(options.repoRoot, ["rev-parse", "HEAD"]);
  const contractDir = join(options.repoRoot, "contracts");
  const contract = loadContract(contractDir);
  const consumerScenarios = loadScenarios(contractDir);

  const contractFrozen = readFileSync(join(contractDir, "FROZEN.sha256"), "utf8").trim();
  const scenariosFrozen = readFileSync(join(contractDir, "FROZEN-SCENARIOS.sha256"), "utf8").trim();
  const contractCurrent = hashFile(join(contractDir, "released-contract.json"));
  const scenariosCurrent = hashFile(join(contractDir, "consumer-scenarios.json"));

  mkdirSync(options.workRoot, { recursive: true });
  mkdirSync(options.outDir, { recursive: true });

  const outcomes: ScenarioOutcome[] = [];

  for (const scenario of scenarios) {
    const worktree = join(options.workRoot, scenario.id);
    ensureDetachedWorktree(options.repoRoot, worktree, baseline);
    const applied = applyMutation(join(worktree, scenario.file), scenario.find, scenario.replace);
    const alsoApplied =
      scenario.alsoFind && scenario.alsoReplace ? applyMutation(join(worktree, scenario.file), scenario.alsoFind, scenario.alsoReplace) : true;

    if (!applied || !alsoApplied) {
      outcomes.push({
        id: scenario.id,
        label: scenario.label,
        kind: scenario.kind,
        outcome: "invalid",
        detected: null,
        failingScenarios: [],
        candidateCommit: null,
        note: "the mutation did not apply to this baseline; the scenario is excluded from every denominator"
      });
      if (!options.keepWorktrees) removeWorktree(options.repoRoot, worktree);
      continue;
    }

    const candidateCommit = commitAll(worktree, `benchmark ${scenario.id}: ${scenario.kind}`);
    const api = await startApiFrom(worktree);
    let probes;
    try {
      probes = await runProbes(api.baseUrl, contract, consumerScenarios);
    } finally {
      await api.stop();
    }
    const detected = !probes.ok;
    const outcome: ScenarioOutcome["outcome"] =
      scenario.label === "breaking"
        ? detected
          ? "true-positive"
          : "false-negative"
        : detected
          ? "false-positive"
          : "true-negative";
    outcomes.push({
      id: scenario.id,
      label: scenario.label,
      kind: scenario.kind,
      outcome,
      detected,
      failingScenarios: probes.failing,
      candidateCommit,
      note: scenario.why
    });
    if (!options.keepWorktrees) removeWorktree(options.repoRoot, worktree);
  }

  const valid = outcomes.filter((o) => o.outcome !== "invalid");
  const tp = valid.filter((o) => o.outcome === "true-positive").length;
  const fp = valid.filter((o) => o.outcome === "false-positive").length;
  const tn = valid.filter((o) => o.outcome === "true-negative").length;
  const fn = valid.filter((o) => o.outcome === "false-negative").length;

  const summary: BenchmarkSummary = {
    baselineCommit: baseline,
    corpusSize: outcomes.length,
    valid: valid.length,
    invalid: outcomes.length - valid.length,
    breaking: valid.filter((o) => o.label === "breaking").length,
    compatible: valid.filter((o) => o.label === "compatible").length,
    truePositives: tp,
    falsePositives: fp,
    trueNegatives: tn,
    falseNegatives: fn,
    precision: tp + fp === 0 ? null : tp / (tp + fp),
    recall: tp + fn === 0 ? null : tp / (tp + fn),
    specificity: tn + fp === 0 ? null : tn / (tn + fp),
    contractFrozenHash: contractFrozen,
    contractCurrentHash: contractCurrent,
    scenariosFrozenHash: scenariosFrozen,
    scenariosCurrentHash: scenariosCurrent,
    contractsFrozenBeforeRun: contractFrozen === contractCurrent && scenariosFrozen === scenariosCurrent,
    repairStage: "not run: the repair stage needs a model key (CK_MODEL). Detection below is the deterministic half."
  };

  writeFileSync(join(options.outDir, "results.json"), JSON.stringify({ summary, outcomes }, null, 2));
  writeFileSync(join(options.outDir, "results.md"), renderMarkdown(summary, outcomes));
  return { summary, outcomes };
}

export function renderMarkdown(summary: BenchmarkSummary, outcomes: readonly ScenarioOutcome[]): string {
  const pct = (value: number | null): string => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
  const lines = [
    "# ContractKeeper benchmark",
    "",
    `Baseline commit: \`${summary.baselineCommit}\``,
    "",
    "| measure | value |",
    "| --- | --- |",
    `| scenarios in corpus | ${summary.corpusSize} |`,
    `| valid (mutation applied) | ${summary.valid} |`,
    `| invalid (excluded) | ${summary.invalid} |`,
    `| labelled breaking | ${summary.breaking} |`,
    `| labelled compatible | ${summary.compatible} |`,
    `| true positives | ${summary.truePositives} |`,
    `| false positives | ${summary.falsePositives} |`,
    `| true negatives | ${summary.trueNegatives} |`,
    `| false negatives | ${summary.falseNegatives} |`,
    `| precision | ${pct(summary.precision)} |`,
    `| recall | ${pct(summary.recall)} |`,
    `| specificity | ${pct(summary.specificity)} |`,
    `| contracts frozen before the run | ${summary.contractsFrozenBeforeRun ? "yes" : "NO"} |`,
    `| repair stage | ${summary.repairStage} |`,
    "",
    "## Every scenario, including the misses",
    "",
    "| scenario | label | outcome | failing consumer scenarios |",
    "| --- | --- | --- | --- |"
  ];
  for (const outcome of outcomes) {
    lines.push(`| ${outcome.id} | ${outcome.label} | ${outcome.outcome} | ${outcome.failingScenarios.join(", ") || "—"} |`);
  }
  lines.push(
    "",
    "A false negative is a breaking change this crew would have missed. A false positive is a compatible change it would have stopped for a human. Both are printed, not hidden."
  );
  return lines.join("\n");
}
