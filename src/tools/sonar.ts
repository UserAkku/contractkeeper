import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

/**
 * SonarQube Cloud gate reader.
 *
 * The gate is tied to an analysis whose revision is the repaired commit. If no
 * analysis exists for that exact commit, the answer is NONE and the repair is
 * not verified. An old green result is never reused for a new patch.
 */
export interface SonarOptions {
  readonly host: string;
  readonly token: string;
  readonly projectKey: string;
  /**
   * The Sonar branch this client works on. Empty means the project's default
   * branch. A test that scans a throwaway worktree sets one, so its analysis
   * never lands on main and moves the dashboard off the commit CI scanned.
   */
  readonly branch?: string | null;
  readonly fetchImpl?: typeof fetch;
}

export interface AnalysisRef {
  readonly key: string;
  readonly revision: string | null;
  readonly date: string | null;
}

export interface SonarIssue {
  readonly rule: string;      // for example "typescript:S4036"
  readonly severity: string;  // BLOCKER, CRITICAL, MAJOR, MINOR or INFO
  readonly component: string; // repository-relative path, for example "src/cli.ts"
  readonly line: number | null;
  readonly message: string;
}

export interface GateCondition {
  readonly metric: string;
  readonly status: string;
  readonly actualValue: string | null;
  readonly errorThreshold: string | null;
}

export type GateState = "OK" | "ERROR" | "NONE" | "UNKNOWN";

export interface GateResult {
  readonly state: GateState;
  readonly analysisId: string | null;
  readonly analysedCommit: string | null;
  readonly conditions: readonly GateCondition[];
  readonly detail: string;
}

export class SonarClient {
  private readonly host: string;
  private readonly token: string;
  private readonly projectKey: string;
  private readonly branch: string | null;
  private readonly fetchImpl: typeof fetch;

  constructor(options: SonarOptions) {
    this.host = options.host.replace(/\/+$/, "");
    this.token = options.token;
    this.projectKey = options.projectKey;
    this.branch = options.branch ?? null;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async get<T>(path: string, params: Record<string, string>): Promise<{ status: number; data: T | null }> {
    const url = new URL(`${this.host}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await this.fetchImpl(url.toString(), {
      headers: { authorization: `Basic ${Buffer.from(`${this.token}:`).toString("base64")}`, accept: "application/json" }
    });
    const text = await response.text();
    let data: T | null = null;
    if (text !== "") {
      try {
        data = JSON.parse(text) as T;
      } catch {
        data = null;
      }
    }
    return { status: response.status, data };
  }

  /** Newest analyses first, looking for the one whose revision is this commit. */
  async findAnalysisForCommit(commit: string): Promise<AnalysisRef | null> {
    const { status, data } = await this.get<{ analyses: { key: string; revision?: string; date?: string }[] }>(
      "/api/project_analyses/search",
      this.branch ? { project: this.projectKey, branch: this.branch, ps: "20" } : { project: this.projectKey, ps: "20" }
    );
    if (status >= 300 || !data) return null;
    for (const analysis of data.analyses) {
      if (analysis.revision === commit) {
        return { key: analysis.key, revision: analysis.revision ?? null, date: analysis.date ?? null };
      }
    }
    return null;
  }

  async gateForAnalysis(analysisId: string, commit: string): Promise<GateResult> {
    // SonarQube Cloud rejects analysisId combined with projectKey ("Either
    // 'analysisId', 'projectId' or 'projectKey' must be provided"), so the gate
    // for a specific analysis is asked for by analysisId alone.
    const { status, data } = await this.get<{
      projectStatus: { status: string; conditions?: { metricKey: string; status: string; actualValue?: string; errorThreshold?: string }[] };
    }>("/api/qualitygates/project_status", { analysisId });

    if (status >= 300 || !data?.projectStatus) {
      return { state: "UNKNOWN", analysisId, analysedCommit: commit, conditions: [], detail: `gate query failed with ${status}` };
    }
    const raw = data.projectStatus;
    const conditions: GateCondition[] = (raw.conditions ?? []).map((condition) => ({
      metric: condition.metricKey,
      status: condition.status,
      actualValue: condition.actualValue ?? null,
      errorThreshold: condition.errorThreshold ?? null
    }));
    const state: GateState = raw.status === "OK" ? "OK" : raw.status === "ERROR" ? "ERROR" : "NONE";
    return {
      state,
      analysisId,
      analysedCommit: commit,
      conditions,
      detail: state === "OK" ? "all conditions passed" : conditions.filter((c) => c.status === "ERROR").map((c) => c.metric).join(", ") || `status ${raw.status}`
    };
  }

  /** One attempt: is there a passing gate for exactly this commit? */
  async gateForCommit(commit: string): Promise<GateResult> {
    const analysis = await this.findAnalysisForCommit(commit);
    if (!analysis) {
      return { state: "NONE", analysisId: null, analysedCommit: null, conditions: [], detail: `no analysis found for ${commit.slice(0, 12)}` };
    }
    return this.gateForAnalysis(analysis.key, commit);
  }

  /**
   * The open findings in the project's new code period on this client's branch.
   *
   * The issues endpoint has no per-analysis filter, so these are the branch's
   * open findings rather than the ones a single analysis produced; the cycle
   * records which analysis failed separately. A failed query returns an empty
   * list, which the planner reads as "the analysis named no findings" - never as
   * a clean gate.
   */
  async issuesNewCode(): Promise<readonly SonarIssue[]> {
    const params: Record<string, string> = {
      componentKeys: this.projectKey,
      resolved: "false",
      inNewCodePeriod: "true",
      ps: "100"
    };
    if (this.branch !== null) {
      params.branch = this.branch;
    }
    const { status, data } = await this.get<{
      issues?: {
        rule?: string;
        severity?: string;
        component?: string;
        line?: number;
        message?: string;
      }[];
    }>("/api/issues/search", params);

    if (status >= 300 || !data || !Array.isArray(data.issues)) {
      return [];
    }

    const prefix = `${this.projectKey}:`;
    const issues: SonarIssue[] = data.issues.slice(0, 100).map((issue) => {
      let comp = issue.component ?? "";
      if (comp.startsWith(prefix)) {
        comp = comp.slice(prefix.length);
      }
      return {
        rule: issue.rule ?? "",
        severity: issue.severity ?? "",
        component: comp,
        line: typeof issue.line === "number" ? issue.line : null,
        message: issue.message ?? ""
      };
    });

    issues.sort((a, b) => {
      if (a.component !== b.component) {
        return a.component < b.component ? -1 : 1;
      }
      if (a.line !== b.line) {
        if (a.line === null) return 1;
        if (b.line === null) return -1;
        return a.line - b.line;
      }
      if (a.rule !== b.rule) {
        return a.rule < b.rule ? -1 : 1;
      }
      return 0;
    });

    return issues;
  }

  /**
   * Poll until an analysis for this commit reaches a terminal gate state.
   * A timeout is a failure, not a pass: state NONE means "cannot prove".
   */
  async waitForGate(
    commit: string,
    options: { timeoutMs: number; intervalMs?: number; onPoll?: (result: GateResult, attempt: number) => void }
  ): Promise<GateResult> {
    const interval = options.intervalMs ?? 15000;
    const deadline = Date.now() + options.timeoutMs;
    let attempt = 0;
    let last: GateResult = { state: "NONE", analysisId: null, analysedCommit: null, conditions: [], detail: "not started" };
    while (Date.now() < deadline) {
      attempt += 1;
      last = await this.gateForCommit(commit);
      options.onPoll?.(last, attempt);
      if (last.state === "OK" || last.state === "ERROR") return last;
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
    return {
      ...last,
      state: last.state === "UNKNOWN" ? "UNKNOWN" : "NONE",
      detail: `${last.detail}; gave up after ${attempt} attempt(s)`
    };
  }
}

/**
 * A scan that was killed mid-run leaves SonarScanner's lock file behind, and the
 * next scanner in the same worktree blocks on it until it times out. A run that
 * is killed on purpose (the crash test, a cancelled shift, a stopped laptop) is
 * an ordinary event here, so the lock is cleared before every scan and the
 * clearing is reported rather than hidden.
 */
export function clearStaleScannerLock(worktree: string): string | null {
  const lock = join(worktree, ".scannerwork", ".sonar_lock");
  if (!existsSync(lock)) return null;
  rmSync(lock, { force: true });
  return lock;
}

