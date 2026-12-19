/**
 * Remediation cycle management.
 *
 * When the quality gate fails for a repaired commit, findings are turned into a scoped
 * instruction for the coding worker. Deciding whether to allow another attempt is a pure
 * function so it can be tested without a network or a worker.
 */
export interface GateFinding {
  readonly rule: string;        // Sonar rule key, for example "typescript:S1854"
  readonly message: string;
  readonly component: string;   // repository-relative path, for example "src/cli.ts"
  readonly line: number | null;
  readonly severity: string;    // BLOCKER, CRITICAL, MAJOR, MINOR or INFO
}

export interface GateSnapshot {
  readonly analysisId: string | null;
  readonly commit: string;
  readonly state: "OK" | "ERROR" | "NONE" | "UNKNOWN";
}

export interface RemediationPolicy {
  readonly maxAttempts: number;              // how many remediation attempts the cycle may make
  readonly allowedPaths: readonly string[];  // path prefixes a correction is allowed to touch
}

export interface RemediationPlan {
  readonly allowed: boolean;
  readonly reason: string | null;      // null when allowed, otherwise why not
  readonly instruction: string;        // empty string when not allowed
  readonly files: readonly string[];   // the files the correction may touch, sorted, unique
  readonly findings: readonly GateFinding[];
}

export function planRemediation(input: {
  readonly state: "OK" | "ERROR" | "NONE" | "UNKNOWN";
  readonly attempt: number;            // attempts already made, 0 for the first plan
  readonly policy: RemediationPolicy;
  readonly findings: readonly GateFinding[];
}): RemediationPlan {
  if (input.state !== "ERROR") {
    return {
      allowed: false,
      reason: "the gate is not failing",
      instruction: "",
      files: [],
      findings: input.findings
    };
  }

  if (input.attempt >= input.policy.maxAttempts) {
    return {
      allowed: false,
      reason: `no remediation attempts left (${input.attempt} of ${input.policy.maxAttempts} used)`,
      instruction: "",
      files: [],
      findings: input.findings
    };
  }

  if (input.findings.length === 0) {
    return {
      allowed: false,
      reason: "the analysis named no findings",
      instruction: "",
      files: [],
      findings: input.findings
    };
  }

  // Collect unique components
  const uniqueComponentsSet = new Set<string>();
  for (const finding of input.findings) {
    uniqueComponentsSet.add(finding.component);
  }
  // localeCompare rather than the default comparator: the default sorts by
  // UTF-16 code unit, which puts "src/Z.ts" before "src/a.ts". Sonar flags it as
  // a reliability bug (typescript:S2871) and it is one - the instruction's order
  // would not match what a reader expects.
  const files = Array.from(uniqueComponentsSet).sort((a, b) => a.localeCompare(b));

  // Check path-aware prefix matching
  for (const comp of files) {
    let allowedMatch = false;
    for (const prefix of input.policy.allowedPaths) {
      if (prefix.endsWith("/")) {
        if (comp === prefix.slice(0, -1) || comp.startsWith(prefix)) {
          allowedMatch = true;
          break;
        }
      } else {
        if (comp === prefix || comp.startsWith(prefix + "/")) {
          allowedMatch = true;
          break;
        }
      }
    }
    if (!allowedMatch) {
      return {
        allowed: false,
        reason: `component ${comp} is outside allowed path prefix`,
        instruction: "",
        files,
        findings: input.findings
      };
    }
  }

  // Instruction construction:
  // The instruction is what the worker reads, so it names the rule, the file and the line for each finding.
  const lines: string[] = [];
  lines.push("SonarQube gate failed for the commit context.");
  let index = 1;
  for (const finding of input.findings) {
    const lineSuffix = finding.line !== null ? `:${finding.line}` : "";
    lines.push(`${index}. ${finding.rule} (${finding.severity}) ${finding.component}${lineSuffix} - ${finding.message}`);
    index++;
  }
  lines.push("Constraints:");
  lines.push("- change only the files listed above");
  lines.push("- keep the existing test suite passing");
  lines.push("- do not edit tests/, contracts/, .github/ or sonar-project.properties");
  lines.push("- say in the commit message which rule each change addresses");

  const instruction = lines.join("\n");

  return {
    allowed: true,
    reason: null,
    instruction,
    files,
    findings: input.findings
  };
}

export function analysesSection(input: {
  readonly before: GateSnapshot;
  readonly after: GateSnapshot;
  readonly host: string;        // for example "https://sonarcloud.io", no trailing slash assumed
  readonly projectKey: string;
}): string {
  const hostClean = input.host.replace(/\/+$/, "");
  const dashboardUrl = `${hostClean}/dashboard?id=${encodeURIComponent(input.projectKey)}`;

  const beforeCommit = input.before.commit.slice(0, 7);
  const afterCommit = input.after.commit.slice(0, 7);

  const beforeAnalysis = input.before.analysisId !== null ? ` (analysis ${input.before.analysisId})` : "";
  const afterAnalysis = input.after.analysisId !== null ? ` (analysis ${input.after.analysisId})` : "";

  const beforeLine = `- before: gate ${input.before.state} at ${beforeCommit}${beforeAnalysis} - [dashboard](${dashboardUrl})`;
  const afterLine = `- after: gate ${input.after.state} at ${afterCommit}${afterAnalysis} - [dashboard](${dashboardUrl})`;

  const closingSentence = "The after line is the analysis for the commit that was published.";

  return [
    "## SonarQube analyses",
    beforeLine,
    afterLine,
    closingSentence
  ].join("\n");
}
