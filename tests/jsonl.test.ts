import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShiftLog, verifyChain, readLog } from "../src/log/jsonl.js";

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
