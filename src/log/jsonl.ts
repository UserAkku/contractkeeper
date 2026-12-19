/**
 * The run log. One JSON object per line, append-only, hash-chained so that a
 * later line cannot be quietly edited without breaking every line after it.
 *
 * This is the artifact a judge reads instead of a screenshot: real timestamps,
 * real step ids, real outcomes, including the idle polls and the failures.
 */
import { appendFileSync, mkdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

export interface LogEvent {
  readonly event: string;
  readonly [key: string]: unknown;
}

export interface LogLine extends LogEvent {
  readonly ts: string;
  readonly shiftId: string;
  readonly seq: number;
  readonly prev: string;
  readonly hash: string;
}

const GENESIS = "0".repeat(64);

function hashLine(body: Omit<LogLine, "hash">): string {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

export class ShiftLog {
  readonly path: string;
  readonly shiftId: string;
  private seq = 0;
  private prev = GENESIS;

  constructor(dir: string, shiftId: string, fileName?: string) {
    mkdirSync(dir, { recursive: true });
    this.shiftId = shiftId;
    this.path = join(dir, fileName ?? `${shiftId}.jsonl`);
    if (!existsSync(this.path)) {
      writeFileSync(this.path, "");
    }
  }

  /** Re-open an existing log and continue its chain. */
  static resume(dir: string, shiftId: string, fileName?: string): ShiftLog {
    const log = new ShiftLog(dir, shiftId, fileName);
    const lines = readLog(log.path);
    const last = lines[lines.length - 1];
    if (last) {
      log.seq = last.seq + 1;
      log.prev = last.hash;
    }
    return log;
  }

  /**
   * Write one line, and mirror a readable summary of it to stdout.
   *
   * The file stays the source of truth: append-only, hash-chained, unchanged.
   * The mirror exists so a six-hour unattended run is readable while it happens
   * in the CI job log, not only in the artifact after it ends.
   */
  write(event: LogEvent): LogLine {
    const body = {
      ...event,
      ts: new Date().toISOString(),
      shiftId: this.shiftId,
      seq: this.seq,
      prev: this.prev
    };
    const line: LogLine = { ...body, hash: hashLine(body) };
    appendFileSync(this.path, `${JSON.stringify(line)}\n`);
    process.stdout.write(`${mirrorLine(line)}\n`);
    this.seq += 1;
    this.prev = line.hash;
    return line;
  }
}

/** One readable line for the console: time, event, and whatever identifies it. */
export function mirrorLine(line: LogLine): string {
  const bits = [line.ts.slice(11, 23), line.event];
  for (const key of ["taskId", "nodeId", "status", "state", "detail"]) {
    const value = line[key];
    if (typeof value === "string" && value !== "") bits.push(value.slice(0, 90));
  }
  return bits.join("  ");
}

export function readLog(path: string): LogLine[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as LogLine);
}

/** True when every line's hash matches and every prev pointer is the previous hash. */
export function verifyChain(path: string): { ok: boolean; lines: number; brokenAt?: number } {
  const lines = readLog(path);
  let prev = GENESIS;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const { hash, ...body } = line;
    if (body.prev !== prev || hashLine(body) !== hash) {
      return { ok: false, lines: lines.length, brokenAt: i };
    }
    prev = hash;
  }
  return { ok: true, lines: lines.length };
}
