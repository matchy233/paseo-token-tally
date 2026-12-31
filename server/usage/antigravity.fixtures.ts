// Test helpers ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
import { writeDatabase } from "../files.fixtures.js";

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

/** A step of Gemini 4 Neon at `at` with `tokens` new input tokens and other counts by their field. */
export const neonStep = (
  id: string,
  at: number,
  tokens: number,
  counts: Readonly<Record<number, number>> = {},
) => [
  ...protoBytes(9, [
    ...Object.entries({ 2: tokens, ...counts }).flatMap(([field, count]) =>
      protoNumber(Number(field), count),
    ),
    ...protoText(11, id),
  ]),
  ...protoBytes(8, protoNumber(1, at / 1000)),
  ...protoBytes(24, protoText(12, "Gemini 4 Neon (High)")),
];

export const seedAntigravityDatabase = (
  file: string,
  rows: {
    gen?: [number, number[]][];
    steps?: [number, number[]][];
    trajectory?: number[][];
  },
) =>
  writeDatabase(file, (db) => {
    db.exec(
      "CREATE TABLE gen_metadata (idx INTEGER, data BLOB); CREATE TABLE steps (idx INTEGER, metadata BLOB)",
    );
    for (const [idx, bytes] of rows.gen ?? []) {
      db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(idx, new Uint8Array(bytes));
    }
    for (const [idx, bytes] of rows.steps ?? []) {
      db.prepare("INSERT INTO steps VALUES (?, ?)").run(idx, new Uint8Array(bytes));
    }
    if (rows.trajectory === undefined) return;
    db.exec("CREATE TABLE trajectory_metadata_blob (id TEXT, data BLOB)");
    for (const [index, bytes] of rows.trajectory.entries()) {
      db.prepare("INSERT INTO trajectory_metadata_blob VALUES (?, ?)").run(
        index === 0 ? "main" : `extra-${index}`,
        new Uint8Array(bytes),
      );
    }
  });
