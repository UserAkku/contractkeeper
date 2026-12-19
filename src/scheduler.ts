/**
 * The night shift.
 *
 * Poll a queue of release candidates, run the crew on the ones that are new,
 * resume any task a crash interrupted, and keep logging when there is nothing
 * to do. Idle time is reported as idle: the crew does not invent work.
 */
import { readFileSync, existsSync } from "node:fs";
import type { Store } from "./state/store.js";
import type { ShiftLog } from "./log/jsonl.js";
import { finalizeTask, runTaskWorkflow, type CrewRuntime } from "./omega/runtime.js";

export interface QueueEntry {
  readonly id: string;
  readonly baseCommit: string;
  readonly candidateCommit: string;
  readonly repo?: string;
  readonly note?: string;
}

export interface ShiftOptions {
  readonly runtime: CrewRuntime;
  readonly store: Store;
  readonly log: ShiftLog;
  readonly shiftId: string;
  readonly hours: number;
  readonly pollSeconds: number;
  readonly queuePath: string;
  readonly repo: string;
  readonly contractHash: string;
  readonly maxTasks?: number;
  readonly evidenceRoot: string;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export function loadQueue(path: string): QueueEntry[] {
  if (!existsSync(path)) return [];
  const raw = JSON.parse(readFileSync(path, "utf8")) as QueueEntry[] | { entries: QueueEntry[] };
  return Array.isArray(raw) ? raw : raw.entries;
}

export async function runShift(options: ShiftOptions): Promise<{ processed: number; resumed: number }> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + options.hours * 3_600_000;
  let processed = 0;
  let resumed = 0;

  options.log.write({ event: "shift.started", hours: options.hours, pollSeconds: options.pollSeconds, queue: options.queuePath });

  // Anything a crash left unfinished is picked up before new work.
  for (const task of options.store.listTasks(options.shiftId)) {
    const done = ["verified", "blocked", "no_regression", "failed"].includes(task.status);
    if (done) continue;
    // The resume itself is logged by the runtime, at the point where the
    // checkpoint is read, so there is exactly one workflow.resumed per resume.
    try {
      const result = await runTaskWorkflow(options.runtime, options.store, task.id);
      finalizeTask(options.store, task.id, result.output, options.evidenceRoot);
      options.log.write({ event: "workflow.finished", taskId: task.id, resumed: result.resumed, status: result.output.status });
      resumed += 1;
    } catch (error) {
      options.log.write({ event: "error", taskId: task.id, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const skipped = new Set<string>();

  while (now() < deadline) {
    const queue = loadQueue(options.queuePath);
    const known = new Set(options.store.listTasks(options.shiftId).map((task) => task.id));
    const next = queue.find((entry) => !known.has(entry.id) && !skipped.has(entry.id));
    const limitReached = options.maxTasks !== undefined && processed >= options.maxTasks;

    if (!next || limitReached) {
      options.log.write({ event: "shift.poll", found: 0, queued: queue.length, processed, limitReached: Boolean(limitReached) });
      if (limitReached) break;
      await sleep(options.pollSeconds * 1000);
      continue;
    }

    if (options.store.getTask(next.id)) {
      skipped.add(next.id);
      options.log.write({ event: "shift.poll", found: 0, taskId: next.id, skipped: "already examined in an earlier shift" });
      await sleep(Math.min(options.pollSeconds * 1000, 5000));
      continue;
    }

    options.log.write({ event: "shift.poll", found: 1, taskId: next.id, candidateCommit: next.candidateCommit });
    options.store.createTask({
      id: next.id,
      shiftId: options.shiftId,
      repo: next.repo ?? options.repo,
      baseCommit: next.baseCommit,
      candidateCommit: next.candidateCommit,
      contractHash: options.contractHash
    });
    try {
      const result = await runTaskWorkflow(options.runtime, options.store, next.id);
      finalizeTask(options.store, next.id, result.output, options.evidenceRoot);
      options.log.write({ event: "workflow.finished", taskId: next.id, resumed: result.resumed, status: result.output.status });
    } catch (error) {
      options.store.updateTask(next.id, { status: "failed", blockedReason: error instanceof Error ? error.message : String(error) });
      options.log.write({ event: "error", taskId: next.id, error: error instanceof Error ? error.message : String(error) });
    }
    processed += 1;
    await sleep(Math.min(options.pollSeconds * 1000, 5000));
  }

  options.log.write({ event: "shift.finished", processed, resumed, tasks: options.store.listTasks(options.shiftId).length });
  options.store.endShift(options.shiftId);
  return { processed, resumed };
}
