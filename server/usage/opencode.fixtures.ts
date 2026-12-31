import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { writeDatabase } from "../files.fixtures.js";

type Entry = [id: string, sessionId: string, at: number, data: object];

const COLUMNS = {
  session: "id TEXT PRIMARY KEY, directory TEXT, parent_id TEXT",
  message: "id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT",
  part: "id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT",
};

/** A database of OpenCode or Kilo Code with just the tables named. */
export function seedOpenCodeDatabase(
  file: string,
  tables: {
    readonly session?: [id: string, directory: string, parentId: string | null][];
    readonly message?: Entry[];
    readonly part?: Entry[];
  },
  partOptions = "",
) {
  mkdirSync(dirname(file), { recursive: true });
  writeDatabase(file, (db) => {
    for (const [table, columns] of Object.entries(COLUMNS)) {
      const rows = tables[table as keyof typeof COLUMNS];
      if (!rows) continue;
      db.exec(`CREATE TABLE ${table} (${columns}) ${table === "part" ? partOptions : ""}`);
      for (const row of rows) {
        const values = row.map((value) =>
          typeof value === "object" && value !== null ? JSON.stringify(value) : value,
        );
        db.prepare(`INSERT INTO ${table} VALUES (${values.map(() => "?").join()})`).run(...values);
      }
    }
  });
}
