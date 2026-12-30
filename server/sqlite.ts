import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import type { Fields } from "./json.js";

export type Sqlite = Pick<typeof import("node:sqlite"), "DatabaseSync">;
export type Database = DatabaseSync;

export const rowsOf = (db: Database, sql: string, ...parameters: SQLInputValue[]): Fields[] =>
  db.prepare(sql).all(...parameters);

export function withDatabase<T>(sqlite: Sqlite, path: string, read: (db: Database) => T): T {
  const db = new sqlite.DatabaseSync(path, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

/** Reads a database another program owns. Rejects where Node has no SQLite (before 22.5). */
export const readDatabase = async <T>(path: string, read: (db: Database) => T): Promise<T> =>
  withDatabase(await import("node:sqlite"), path, read);
