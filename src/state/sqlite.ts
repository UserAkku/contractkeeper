/**
 * Thin wrapper over node:sqlite.
 *
 * node:sqlite ships with Node 22 but its type definitions lag, so the module is
 * loaded through createRequire and given the small surface this project uses.
 * Nothing outside this file knows how the database is opened.
 */
import { createRequire } from "node:module";

interface Statement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

export interface Database {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}

interface SqliteModule {
  DatabaseSync: new (path: string) => Database;
}

const require = createRequire(import.meta.url);

export function openDatabase(path: string): Database {
  const sqlite = require("node:sqlite") as SqliteModule;
  const db = new sqlite.DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
}
