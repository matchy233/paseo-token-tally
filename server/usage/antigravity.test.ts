import { existsSync } from "node:fs";
import * as NodeFS from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { tempFolder } from "../files.fixtures.js";
import { createAntigravityReader } from "./antigravity.js";
import { neonStep, seedAntigravityDatabase } from "./antigravity.fixtures.js";
import { listAntigravityActivityFiles } from "./antigravityActivity.js";

const at = Date.parse("2026-04-10T10:00:00Z");
const DAY = 86_400_000;

it("lists only the transcripts of conversations, and those written since", async () => {
  const log = (id: string, folder = "logs") => `${id}/.system_generated/${folder}/transcript.jsonl`;
  const brain = await tempFolder({
    [log("recent")]: "{}",
    [log("old")]: "{}",
    [log("recent", "steps/1")]: "{}",
    "no-logs/.keep": "",
    "stray.txt": "x",
  });
  await NodeFS.utimes(join(brain, log("old")), at / 1000 - 1, at / 1000 - 1);
  const { files, walked, failedPaths } = await listAntigravityActivityFiles(brain, at);
  expect(files.map(({ path }) => path)).toEqual([join(brain, log("recent"))]);
  expect([...walked].sort()).toEqual([log("old"), log("recent")].map((path) => join(brain, path)));
  expect(failedPaths).toBe(0);
  expect((await listAntigravityActivityFiles(join(brain, "missing"), 0)).failedPaths).toBe(1);
});

it("counts reasoning as output, also where a step does not state its whole output", async () => {
  const folder = await tempFolder();
  const whole = neonStep("m0", at, 100, { 3: 30, 4: 7, 5: 40, 9: 5, 10: 10 });
  const parts = neonStep("m1", at, 100, { 9: 8, 10: 12 });
  seedAntigravityDatabase(join(folder, "a.db"), {
    steps: [
      [0, whole],
      [1, parts],
    ],
  });
  const { files } = await createAntigravityReader()([folder], 0);
  const totals = files[0]!.records.map((record) => Object.values(record.totals));
  expect(totals).toEqual([
    [100, 40, 7, 30, 5],
    [100, 0, 0, 20, 8],
  ]);
});

describe("a conversation database", () => {
  let folder: string;
  let path: string;
  beforeEach(async () => {
    folder = await tempFolder();
    path = join(folder, "session #1 %41.db");
    seedAntigravityDatabase(path, { steps: [[0, neonStep("m0", at, 100)]] });
  });

  const addStep = (db: DatabaseSync, index: number, day = 0) =>
    db
      .prepare("INSERT INTO steps VALUES (?, ?)")
      .run(index, new Uint8Array(neonStep(`m${index}`, at + day * DAY, 100)));
  const closeInWalMode = () => {
    const db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL");
    addStep(db, 1);
    db.close();
    expect(existsSync(`${path}-wal`)).toBe(false);
  };

  /** Fails like Apple's SQLite, which Bun uses on macOS, when a WAL database has no -wal file. */
  const appleSqlite = (onImmutableOpen: () => void = () => {}) =>
    Promise.resolve({
      DatabaseSync: class extends DatabaseSync {
        constructor(file: string, options?: { readOnly?: boolean }) {
          if (file.startsWith("file:")) onImmutableOpen();
          else if (!existsSync(`${file}-wal`)) throw new Error("unable to open database file");
          super(file, options);
        }
      },
    });

  it("is read again for another period and once a session that has it open added to it", async () => {
    const session = new DatabaseSync(path);
    try {
      addStep(session, 1, 2);
      const read = createAntigravityReader();
      const recordsSince = async (since: number) =>
        (await read([folder], since)).files[0]?.records.length;
      expect(await recordsSince(at - 1000)).toBe(2);
      expect(await recordsSince(at + DAY)).toBe(1);
      session.exec("PRAGMA journal_mode = WAL");
      addStep(session, 2, 3);
      expect(await recordsSince(at + DAY)).toBe(2);
    } finally {
      session.close();
    }
  });

  it("closed in WAL mode is read where the runtime's SQLite cannot open it read-only", async () => {
    closeInWalMode();
    const read = createAntigravityReader(new Map(), () => appleSqlite());
    const { files, errors } = await read([folder], 0);
    expect(errors).toEqual([]);
    expect(files[0]?.records).toHaveLength(2);
  });

  it.each(["stays open", "closes again"])(
    "is read again later when a session writes to it during the read and %s",
    async (writer) => {
      closeInWalMode();
      let session: DatabaseSync | undefined;
      const read = createAntigravityReader(new Map(), () =>
        appleSqlite(() => {
          if (session) return;
          session = new DatabaseSync(path);
          addStep(session, 2);
          if (writer === "closes again") session.close();
        }),
      );
      try {
        expect((await read([folder], 0)).errors).toEqual([path]);
        const after = await read([folder], 0);
        expect(after.errors).toEqual([]);
        expect(after.files[0]?.records).toHaveLength(3);
      } finally {
        if (writer === "stays open") session!.close();
      }
    },
  );

  it("is not read past the lock of a session that is not in WAL mode", async () => {
    const session = new DatabaseSync(path);
    try {
      session.exec("BEGIN EXCLUSIVE");
      const { files, errors } = await createAntigravityReader()([folder], 0);
      expect([files, errors]).toEqual([[], [path]]);
    } finally {
      session.close();
    }
  });
});
