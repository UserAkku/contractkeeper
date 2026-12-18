/**
 * Evidence on disk.
 *
 * Every artifact the crew relies on is written once, hashed, and referenced by
 * id. The morning report and the PR body quote these ids, so a reader can go
 * from a claim to the bytes that support it.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Store } from "../state/store.js";

export interface EvidenceRef {
  readonly id: string;
  readonly kind: string;
  readonly path: string;
  readonly sha256: string;
}

export class EvidenceBundle {
  private readonly root: string;
  private readonly store: Store;
  private readonly taskId: string;

  constructor(root: string, store: Store, taskId: string) {
    this.root = join(root, taskId);
    this.store = store;
    this.taskId = taskId;
    mkdirSync(this.root, { recursive: true });
  }

  write(kind: string, data: unknown): EvidenceRef {
    const id = `${kind}`;
    const path = join(this.root, `${id}.json`);
    const body = JSON.stringify(data, null, 2);
    writeFileSync(path, body);
    const sha256 = createHash("sha256").update(body).digest("hex");
    this.store.addEvidence({ id: `${this.taskId}:${id}`, taskId: this.taskId, kind, path, sha256 });
    return { id, kind, path, sha256 };
  }

  read<T>(kind: string): T | null {
    const path = join(this.root, `${kind}.json`);
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8")) as T;
  }

  pathOf(kind: string): string {
    return join(this.root, `${kind}.json`);
  }

  refs(): EvidenceRef[] {
    return this.store.listEvidence(this.taskId).map((row) => ({ id: row.id, kind: row.kind, path: row.path, sha256: row.sha256 }));
  }
}
