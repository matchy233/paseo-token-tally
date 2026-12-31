import * as NodeFS from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { writeFileAtomically } from "../files.js";
import { tempFolder, writeFiles } from "../files.fixtures.js";
import { CacheFile, sameEntries } from "./cacheFile.js";
import { claudeUsageFormat } from "./claude.js";
import {
  type CachedFile,
  decodeScanCache,
  encodeScanCache,
  PREVIOUS_SCAN_CACHE_FILE_NAME,
  SCAN_CACHE_FILE_NAME,
  type ScanState,
} from "./scanCache.js";
import { scanTranscriptDir } from "./transcriptScan.js";
import { listTranscriptFiles } from "./transcripts.js";

const codec = {
  empty: (): ScanState => ({ files: new Map(), projects: new Map() }),
  decode: (text: string) => decodeScanCache(text, new Map([["claude", claudeUsageFormat]])),
  encode: ({ files, projects }: ScanState) => encodeScanCache(files, projects),
  copy: ({ files, projects }: ScanState) => ({
    files: new Map(files),
    projects: new Map(projects),
  }),
  same: (a: ScanState, b: ScanState) =>
    sameEntries(a.files, b.files) && sameEntries(a.projects, b.projects),
};

const cached = (sessionId: string, size: number, mtimeMs: number): CachedFile => ({
  provider: "claude",
  size,
  mtimeMs,
  records: [
    {
      provider: "claude",
      timestampMs: Date.parse("2026-12-10T10:00:00.000Z"),
      model: "claude-opus-5-5",
      sessionId,
      totals: {
        uncachedInputTokens: 100,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      },
      reportedCostUsd: null,
      speed: "standard",
      dedupeKey: `k:${sessionId}`,
    },
  ],
  tailRecords: [],
  activities: [],
  tailActivities: [],
  malformedRecords: [],
  position: { resumeOffset: size, guardLength: 0, guardHash: 0, state: null },
});

it("keeps usage of deleted transcripts from the cache before it and adds tool calls of the others", async () => {
  const root = await tempFolder({
    "live.jsonl": [
      {
        type: "assistant",
        timestamp: "2026-12-10T10:00:00.000Z",
        sessionId: "live",
        requestId: "req-m1",
        message: {
          id: "m1",
          model: "claude-opus-5-5",
          usage: { input_tokens: 0, output_tokens: 50 },
          content: [{ type: "tool_use", id: "tool-m1", name: "Bash", input: { command: "ls" } }],
        },
      },
    ],
  });
  const [live, deleted] = [join(root, "live.jsonl"), join(root, "deleted.jsonl")];
  const { size, mtimeMs } = await NodeFS.stat(live);
  const files = new Map([
    [live, cached("live", size, mtimeMs)],
    [deleted, cached("deleted", 200, Date.parse("2026-12-09T10:00:00.000Z"))],
  ]);
  const { activities: _, ...older } = JSON.parse(encodeScanCache(files));
  await writeFiles(root, { [PREVIOUS_SCAN_CACHE_FILE_NAME]: { ...older, version: 4 } });

  const path = join(root, SCAN_CACHE_FILE_NAME);
  const cache = new CacheFile<ScanState>(path, codec, [join(root, PREVIOUS_SCAN_CACHE_FILE_NAME)]);
  const state = await cache.load();
  const since = Date.parse("2026-12-01T00:00:00.000Z");
  const scanned = await scanTranscriptDir(state.files, claudeUsageFormat, root, since, false);
  const read = new Map(scanned.files?.map((file) => [file.path, file]));
  expect(read.get(deleted)?.records).toMatchObject([{ sessionId: "deleted" }]);
  expect(read.get(live)?.activities).toMatchObject([{ name: "Bash" }]);
  cache.saveLater(state);
  await cache.flush();
  expect(JSON.parse(await NodeFS.readFile(path, "utf8")).version).toBe(5);
});

it("leaves a cache it could not read for a moment alone and reads it later", async () => {
  const saved = encodeScanCache(new Map([["/a.jsonl", cached("a", 200, 1)]]));
  const root = await tempFolder({ "cache.json": saved });
  const path = join(root, "cache.json");
  let isBusy = true;
  const cache = new CacheFile<ScanState>(path, codec, [], async (file, encoding) => {
    if (isBusy) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return NodeFS.readFile(file, encoding);
  });
  const state = await cache.load();
  expect(state.files.size).toBe(0);
  cache.saveLater(state);
  await cache.flush();
  expect(await NodeFS.readFile(path, "utf8")).toBe(saved);
  isBusy = false;
  expect((await cache.load()).files.size).toBe(1);
});

it("leaves nothing behind when a file cannot be written", async () => {
  const folder = await tempFolder({ "taken/.keep": "" });
  await expect(writeFileAtomically(join(folder, "taken"), "text")).rejects.toThrow();
  expect(await NodeFS.readdir(folder)).toEqual(["taken"]);
});

it("finds a transcript behind several links once and stops where links go in a circle", async () => {
  const root = await tempFolder({ "real/one.jsonl": "" });
  await NodeFS.symlink(join(root, "real"), join(root, "same"), "junction");
  await NodeFS.symlink(root, join(root, "real/loop"), "junction");
  const { files, failedPaths } = await listTranscriptFiles(root, 0);
  expect(files).toHaveLength(1);
  expect(failedPaths).toBe(0);
});
