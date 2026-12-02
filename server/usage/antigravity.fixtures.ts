// Test helpers ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
import { DatabaseSync } from "node:sqlite";

export function protoNumber(field: number, value: number): number[] {
  const varint = (number: number) => {
    const bytes: number[] = [];
    do {
      const byte = number % 128;
      number = Math.floor(number / 128);
      bytes.push(byte + (number > 0 ? 128 : 0));
    } while (number > 0);
    return bytes;
  };
  return [...varint(field * 8), ...varint(value)];
}
export function protoBytes(field: number, bytes: readonly number[]): number[] {
  const encoded = protoNumber(field, bytes.length);
  encoded[0] = encoded[0]! + 2;
  return [...encoded, ...bytes];
}
export const protoText = (field: number, value: string) =>
  protoBytes(field, [...Buffer.from(value)]);

export function seedAntigravityDatabase(
  file: string,
  rows: {
    gen?: [number, number[]][];
    steps?: [number, number[]][];
    trajectory?: number[][];
  },
) {
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE gen_metadata (idx INTEGER, data BLOB); CREATE TABLE steps (idx INTEGER, metadata BLOB)",
  );
  for (const [idx, bytes] of rows.gen ?? []) {
    db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(idx, new Uint8Array(bytes));
  }
  for (const [idx, bytes] of rows.steps ?? []) {
    db.prepare("INSERT INTO steps VALUES (?, ?)").run(idx, new Uint8Array(bytes));
  }
  if (rows.trajectory !== undefined) {
    db.exec("CREATE TABLE trajectory_metadata_blob (id TEXT, data BLOB)");
    for (const [index, bytes] of rows.trajectory.entries()) {
      db.prepare("INSERT INTO trajectory_metadata_blob VALUES (?, ?)").run(
        index === 0 ? "main" : `extra-${index}`,
        new Uint8Array(bytes),
      );
    }
  }
  db.close();
}
