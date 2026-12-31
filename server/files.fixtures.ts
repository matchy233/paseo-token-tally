import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import { onTestFinished } from "vitest";

/** File contents by path: a text as it is, a list as lines of JSON, anything else as JSON. */
export type Files = Readonly<Record<string, unknown>>;

export const jsonLines = (lines: readonly unknown[]) =>
  lines.map((line) => `${JSON.stringify(line)}\n`).join("");

export async function writeFiles(folder: string, files: Files) {
  for (const [name, content] of Object.entries(files)) {
    const path = NodePath.resolve(folder, name);
    await NodeFS.mkdir(NodePath.dirname(path), { recursive: true });
    const text = Array.isArray(content) ? jsonLines(content) : JSON.stringify(content);
    await NodeFS.writeFile(path, typeof content === "string" ? content : text);
  }
}

/** A folder with `files` that is gone when the test ends. */
export async function tempFolder(files: Files = {}): Promise<string> {
  const folder = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-"));
  onTestFinished(() => NodeFS.rm(folder, { recursive: true, force: true }));
  await writeFiles(folder, files);
  return folder;
}

/** A database filled in one go and without waiting for the disk, which a busy machine makes slow. */
export function writeDatabase(path: string, fill: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA synchronous = OFF; BEGIN");
  fill(db);
  db.exec("COMMIT");
  db.close();
}

/** The `.git/config` of a clone of `url`. */
export const cloneOf = (url: string) => `[remote "origin"]\n\turl = ${url}\n`;
