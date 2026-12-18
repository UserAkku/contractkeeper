/**
 * Durable task state.
 *
 * The rule this file exists to enforce: an external side effect is recorded as
 * an *intent* before it happens and reconciled against the outside world after
 * a crash, so a restart adopts the PR that already exists instead of opening a
 * second one.
 */
import { openDatabase, type Database } from "./sqlite.js";

export type TaskStatus =
  | "queued"
  | "probing"
  | "triaged"
  | "repairing"
  | "verifying"
  | "publishing"
  | "verified"
  | "blocked"
  | "no_regression"
  | "failed";

export interface TaskRecord {
  id: string;
  shiftId: string;
  repo: string;
  baseCommit: string;
  candidateCommit: string;
  contractHash: string;
  status: TaskStatus;
  attempt: number;
  patchHash: string | null;
  prNumber: number | null;
  branch: string | null;
  sonarAnalysis: string | null;
  blockedReason: string | null;
  classification: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublishIntent {
  taskId: string;
  branch: string;
  headSha: string | null;
  state: "intent" | "pushed" | "created" | "failed";
  prNumber: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CheckpointRow {
  runId: string;
  checkpointId: string;
  superstep: number;
  phase: string;
  payload: string;
  createdAt: string;
}

export interface EvidenceRow {
  id: string;
  taskId: string;
  kind: string;
  path: string;
  sha256: string;
  createdAt: string;
}

export interface StepRow {
  taskId: string;
  step: string;
  status: "started" | "succeeded" | "failed" | "skipped";
  startedAt: string | null;
  endedAt: string | null;
  detail: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS shifts (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  meta TEXT
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  candidate_commit TEXT NOT NULL,
  contract_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0,
  patch_hash TEXT,
  pr_number INTEGER,
  branch TEXT,
  sonar_analysis TEXT,
  blocked_reason TEXT,
  classification TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS steps (
  task_id TEXT NOT NULL,
  step TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  detail TEXT,
  PRIMARY KEY (task_id, step)
);
CREATE TABLE IF NOT EXISTS publish_intents (
  task_id TEXT PRIMARY KEY,
  branch TEXT NOT NULL,
  head_sha TEXT,
  state TEXT NOT NULL,
  pr_number INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS checkpoints (
  run_id TEXT NOT NULL,
  checkpoint_id TEXT NOT NULL,
  superstep INTEGER NOT NULL,
  phase TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, checkpoint_id)
);
CREATE TABLE IF NOT EXISTS evidence (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_shift ON tasks (shift_id);
CREATE INDEX IF NOT EXISTS evidence_task ON evidence (task_id);
`;

function now(): string {
  return new Date().toISOString();
}

function toTask(row: Record<string, unknown>): TaskRecord {
  return {
    id: String(row.id),
    shiftId: String(row.shift_id),
    repo: String(row.repo),
    baseCommit: String(row.base_commit),
    candidateCommit: String(row.candidate_commit),
    contractHash: String(row.contract_hash),
    status: String(row.status) as TaskStatus,
    attempt: Number(row.attempt),
    patchHash: row.patch_hash === null ? null : String(row.patch_hash),
    prNumber: row.pr_number === null ? null : Number(row.pr_number),
    branch: row.branch === null ? null : String(row.branch),
    sonarAnalysis: row.sonar_analysis === null ? null : String(row.sonar_analysis),
    blockedReason: row.blocked_reason === null ? null : String(row.blocked_reason),
    classification: row.classification === null ? null : String(row.classification),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export class Store {
  private readonly db: Database;

  constructor(path: string) {
    this.db = openDatabase(path);
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  startShift(id: string, meta: Record<string, unknown> = {}): void {
    this.db
      .prepare("INSERT OR REPLACE INTO shifts (id, started_at, ended_at, meta) VALUES (?, ?, NULL, ?)")
      .run(id, now(), JSON.stringify(meta));
  }

  endShift(id: string): void {
    this.db.prepare("UPDATE shifts SET ended_at = ? WHERE id = ?").run(now(), id);
  }

  getShift(id: string): { id: string; startedAt: string; endedAt: string | null; meta: Record<string, unknown> } | null {
    const row = this.db.prepare("SELECT * FROM shifts WHERE id = ?").get(id);
    if (!row) return null;
    return {
      id: String(row.id),
      startedAt: String(row.started_at),
      endedAt: row.ended_at === null ? null : String(row.ended_at),
      meta: JSON.parse(String(row.meta ?? "{}")) as Record<string, unknown>
    };
  }

  createTask(input: Omit<TaskRecord, "status" | "attempt" | "patchHash" | "prNumber" | "branch" | "sonarAnalysis" | "blockedReason" | "classification" | "createdAt" | "updatedAt"> & { status?: TaskStatus }): TaskRecord {
    const ts = now();
    this.db
      .prepare(
        `INSERT INTO tasks (id, shift_id, repo, base_commit, candidate_commit, contract_hash, status, attempt, patch_hash, pr_number, branch, sonar_analysis, blocked_reason, classification, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)`
      )
      .run(
        input.id,
        input.shiftId,
        input.repo,
        input.baseCommit,
        input.candidateCommit,
        input.contractHash,
        input.status ?? "queued",
        ts,
        ts
      );
    const task = this.getTask(input.id);
    if (!task) throw new Error(`task ${input.id} was not created`);
    return task;
  }

  getTask(id: string): TaskRecord | null {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
    return row ? toTask(row) : null;
  }

  listTasks(shiftId?: string): TaskRecord[] {
    const rows = shiftId
      ? this.db.prepare("SELECT * FROM tasks WHERE shift_id = ? ORDER BY created_at").all(shiftId)
      : this.db.prepare("SELECT * FROM tasks ORDER BY created_at").all();
    return rows.map(toTask);
  }

  updateTask(id: string, patch: Partial<Omit<TaskRecord, "id" | "createdAt">>): void {
    const columns: Record<string, string> = {
      status: "status",
      attempt: "attempt",
      patchHash: "patch_hash",
      prNumber: "pr_number",
      branch: "branch",
      sonarAnalysis: "sonar_analysis",
      blockedReason: "blocked_reason",
      classification: "classification"
    };
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries(columns)) {
      if (key in patch) {
        sets.push(`${column} = ?`);
        values.push((patch as Record<string, unknown>)[key]);
      }
    }
    sets.push("updated_at = ?");
    values.push(now());
    values.push(id);
    this.db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).run(...values);
  }

  /** Record a step once. A completed step is never repeated by a resumed run. */
  recordStep(taskId: string, step: string, status: StepRow["status"], detail?: string): void {
    const ts = now();
    const existing = this.db.prepare("SELECT * FROM steps WHERE task_id = ? AND step = ?").get(taskId, step);
    if (existing) {
      this.db
        .prepare("UPDATE steps SET status = ?, ended_at = ?, detail = COALESCE(?, detail) WHERE task_id = ? AND step = ?")
        .run(status, status === "started" ? null : ts, detail ?? null, taskId, step);
      return;
    }
    this.db
      .prepare("INSERT INTO steps (task_id, step, status, started_at, ended_at, detail) VALUES (?, ?, ?, ?, ?, ?)")
      .run(taskId, step, status, ts, status === "started" ? null : ts, detail ?? null);
  }

  getSteps(taskId: string): StepRow[] {
    return this.db
      .prepare("SELECT * FROM steps WHERE task_id = ? ORDER BY started_at")
      .all(taskId)
      .map((row) => ({
        taskId: String(row.task_id),
        step: String(row.step),
        status: String(row.status) as StepRow["status"],
        startedAt: row.started_at === null ? null : String(row.started_at),
        endedAt: row.ended_at === null ? null : String(row.ended_at),
        detail: row.detail === null ? null : String(row.detail)
      }));
  }

  isStepSucceeded(taskId: string, step: string): boolean {
    const row = this.db.prepare("SELECT status FROM steps WHERE task_id = ? AND step = ?").get(taskId, step);
    return row?.status === "succeeded";
  }

  /** Written before the external call, so a crash leaves a breadcrumb to reconcile. */
  beginPublishIntent(taskId: string, branch: string): PublishIntent {
    const ts = now();
    const existing = this.getPublishIntent(taskId);
    if (existing) {
      this.db.prepare("UPDATE publish_intents SET branch = ?, state = 'intent', updated_at = ? WHERE task_id = ?").run(branch, ts, taskId);
    } else {
      this.db
        .prepare("INSERT INTO publish_intents (task_id, branch, head_sha, state, pr_number, created_at, updated_at) VALUES (?, ?, NULL, 'intent', NULL, ?, ?)")
        .run(taskId, branch, ts, ts);
    }
    const intent = this.getPublishIntent(taskId);
    if (!intent) throw new Error("publish intent was not written");
    return intent;
  }

  getPublishIntent(taskId: string): PublishIntent | null {
    const row = this.db.prepare("SELECT * FROM publish_intents WHERE task_id = ?").get(taskId);
    if (!row) return null;
    return {
      taskId: String(row.task_id),
      branch: String(row.branch),
      headSha: row.head_sha === null ? null : String(row.head_sha),
      state: String(row.state) as PublishIntent["state"],
      prNumber: row.pr_number === null ? null : Number(row.pr_number),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at)
    };
  }

  advancePublishIntent(taskId: string, patch: Partial<Pick<PublishIntent, "state" | "prNumber" | "headSha">>): void {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.state !== undefined) {
      sets.push("state = ?");
      values.push(patch.state);
    }
    if (patch.prNumber !== undefined) {
      sets.push("pr_number = ?");
      values.push(patch.prNumber);
    }
    if (patch.headSha !== undefined) {
      sets.push("head_sha = ?");
      values.push(patch.headSha);
    }
    sets.push("updated_at = ?");
    values.push(now());
    values.push(taskId);
    this.db.prepare(`UPDATE publish_intents SET ${sets.join(", ")} WHERE task_id = ?`).run(...values);
  }

  saveCheckpoint(runId: string, checkpoint: { id: string; superstep: number; phase: string; [key: string]: unknown }): void {
    this.db
      .prepare("INSERT OR REPLACE INTO checkpoints (run_id, checkpoint_id, superstep, phase, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(runId, checkpoint.id, checkpoint.superstep, checkpoint.phase, JSON.stringify(checkpoint), now());
  }

  listCheckpoints(runId: string): CheckpointRow[] {
    return this.db
      .prepare("SELECT * FROM checkpoints WHERE run_id = ? ORDER BY superstep")
      .all(runId)
      .map((row) => ({
        runId: String(row.run_id),
        checkpointId: String(row.checkpoint_id),
        superstep: Number(row.superstep),
        phase: String(row.phase),
        payload: String(row.payload),
        createdAt: String(row.created_at)
      }));
  }

  latestCheckpoint(runId: string): CheckpointRow | null {
    const row = this.db
      .prepare("SELECT * FROM checkpoints WHERE run_id = ? ORDER BY superstep DESC, created_at DESC LIMIT 1")
      .get(runId);
    if (!row) return null;
    return {
      runId: String(row.run_id),
      checkpointId: String(row.checkpoint_id),
      superstep: Number(row.superstep),
      phase: String(row.phase),
      payload: String(row.payload),
      createdAt: String(row.created_at)
    };
  }

  addEvidence(row: Omit<EvidenceRow, "createdAt">): void {
    this.db
      .prepare("INSERT OR REPLACE INTO evidence (id, task_id, kind, path, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(row.id, row.taskId, row.kind, row.path, row.sha256, now());
  }

  listEvidence(taskId: string): EvidenceRow[] {
    return this.db
      .prepare("SELECT * FROM evidence WHERE task_id = ? ORDER BY created_at")
      .all(taskId)
      .map((row) => ({
        id: String(row.id),
        taskId: String(row.task_id),
        kind: String(row.kind),
        path: String(row.path),
        sha256: String(row.sha256),
        createdAt: String(row.created_at)
      }));
  }

  counts(shiftId: string): Record<TaskStatus | "total", number> {
    const rows = this.db.prepare("SELECT status, COUNT(*) AS n FROM tasks WHERE shift_id = ? GROUP BY status").all(shiftId);
    const out: Record<string, number> = { total: 0 };
    for (const row of rows) {
      out[String(row.status)] = Number(row.n);
      out.total = (out.total ?? 0) + Number(row.n);
    }
    return out as Record<TaskStatus | "total", number>;
  }
}
