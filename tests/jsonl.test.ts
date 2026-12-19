import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShiftLog, mirrorLine, verifyChain, readLog } from "../src/log/jsonl.js";

describe("run log", () => {
  it("chains lines and detects an edit", () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-log-"));
    const log = new ShiftLog(dir, "shift-test");
    log.write({ event: "shift.started" });
    log.write({ event: "shift.poll", found: 0 });
    log.write({ event: "shift.finished" });

    expect(verifyChain(log.path).ok).toBe(true);

    const lines = readLog(log.path);
    const tampered = readFileSync(log.path, "utf8").replace('"found":0', '"found":7');
    writeFileSync(log.path, tampered);
    expect(verifyChain(log.path).ok).toBe(false);
    expect(lines.length).toBe(3);
  });

  it("resumes an existing chain", () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-log-"));
    const first = new ShiftLog(dir, "shift-resume");
    first.write({ event: "shift.started" });
    const second = ShiftLog.resume(dir, "shift-resume");
    second.write({ event: "worker.restart" });
    const result = verifyChain(second.path);
    expect(result.ok).toBe(true);
    expect(result.lines).toBe(2);
  });
});

describe("the console mirror", () => {
  it("prints one readable line per event without touching the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "ck-mirror-"));
    const log = ShiftLog.resume(dir, "s1");
    const captured: string[] = [];
    const original = process.stdout.write.bind(process.stdout);
    (process.stdout as unknown as { write: (chunk: string) => boolean }).write = (chunk: string) => {
      captured.push(chunk);
      return true;
    };
    try {
      const line = log.write({ event: "workflow.step.started", nodeId: "probe_candidate", taskId: "t1" });
      expect(mirrorLine(line)).toContain("workflow.step.started");
      expect(mirrorLine(line)).toContain("probe_candidate");
    } finally {
      (process.stdout as unknown as { write: typeof original }).write = original;
    }
    expect(captured.join("")).toContain("workflow.step.started");
    expect(readLog(log.path).length).toBe(1);
  });
});
