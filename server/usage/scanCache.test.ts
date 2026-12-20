import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";

import { CacheFile, sameEntries } from "./cacheFile.js";
import { claudeUsageFormat } from "./claude.js";
import { codexUsageFormat, initialCodexScanState } from "./codex.js";
import { grokUsageFormat } from "./grok.js";
import type { TranscriptFormat, UsageRecord } from "./records.js";
import {
  decodeScanCache,
  encodeScanCache,
  PREVIOUS_SCAN_CACHE_FILE_NAME,
  SCAN_CACHE_FILE_NAME,
  type CachedFile,
  type ScanCache,
  type ScanState,
} from "./scanCache.js";
import { scanTranscriptDir } from "./transcriptScan.js";

const formats = new Map<string, TranscriptFormat<unknown>>([
  ["claude", claudeUsageFormat as TranscriptFormat<unknown>],
  ["codex", codexUsageFormat as TranscriptFormat<unknown>],
  ["grok", grokUsageFormat as TranscriptFormat<unknown>],
]) as Parameters<typeof decodeScanCache>[1];

const record = (overrides: Partial<UsageRecord> = {}): UsageRecord => ({
  provider: "claude",
  timestampMs: 1_700_000_000_000,
  model: "claude-opus-5-5",
  sessionId: "s1",
  totals: {
    uncachedInputTokens: 1,
    cachedInputTokens: 2,
    cacheCreationTokens: 3,
    outputTokens: 4,
    reasoningTokens: 0,
  },
  reportedCostUsd: null,
  speed: "standard",
  dedupeKey: "m:r",
  ...overrides,
});

const entry = (overrides: Partial<CachedFile> = {}): CachedFile => ({
  size: 100,
  mtimeMs: 1_700_000_000_500,
  provider: "claude",
  records: [record()],
  tailRecords: [],
  malformedRecords: [],
  position: { resumeOffset: 100, guardLength: 64, guardHash: 123, state: null },
  ...overrides,
});

const codexState = () => ({
  ...initialCodexScanState(),
  model: "gpt-6.2-sol",
  sessionId: "c1",
  unreportedRequests: [
    {
      timestampMs: 1,
      model: "gpt-6.2-sol",
      speed: "fast" as const,
      usage: {
        input_tokens: 10,
        cached_input_tokens: 0,
        cache_write_input_tokens: 0,
        output_tokens: 1,
        reasoning_output_tokens: 0,
        total_tokens: 11,
      },
    },
  ],
});

describe("scan cache codec", () => {
  it("round-trips every record field and a format's parser state", () => {
    const cache: ScanCache = new Map([
      [
        "/a.jsonl",
        entry({
          records: [
            record({ rateModel: "claude-opus-5", cacheCreation1hTokens: 2, reportedCostUsd: 0.5 }),
          ],
          tailRecords: [record({ dedupeKey: null, speed: "fast", sessionId: "" })],
          malformedRecords: [5, 6],
        }),
      ],
      [
        "/rollout.jsonl",
        entry({
          provider: "codex",
          records: [record({ provider: "codex", model: "gpt-6.2-sol", dedupeKey: null })],
          position: { resumeOffset: 10, guardLength: 10, guardHash: 9, state: codexState() },
        }),
      ],
      [
        "/updates.jsonl",
        entry({
          provider: "grok",
          records: [
            record({
              provider: "grok",
              model: "grok-4.5-build",
              modelCalls: 8,
              dedupeKey: "s:p:grok-4.5-build",
            }),
          ],
          position: { resumeOffset: 10, guardLength: 10, guardHash: 9, state: null },
        }),
      ],
    ]);

    expect(decodeScanCache(encodeScanCache(cache), formats).files).toEqual(cache);
  });

  it("decodes unreadable or foreign documents to an empty cache", () => {
    expect(decodeScanCache("{oops", formats).files.size).toBe(0);
    expect(decodeScanCache("null", formats).files.size).toBe(0);
    const saved = JSON.parse(encodeScanCache(new Map([["/a.jsonl", entry()]])));
    expect(decodeScanCache(JSON.stringify({ ...saved, version: 99 }), formats).files.size).toBe(0);
    expect(decodeScanCache(JSON.stringify({ ...saved, models: [7] }), formats).files.size).toBe(0);
  });

  it("drops a corrupt entry and keeps the rest", () => {
    const saved = JSON.parse(
      encodeScanCache(
        new Map([
          ["/good.jsonl", entry()],
          ["/bad-row.jsonl", entry()],
          ["/bad-position.jsonl", entry()],
          [
            "/bad-state.jsonl",
            entry({ provider: "codex", position: { ...entry().position, state: codexState() } }),
          ],
          [
            "/stateless-with-state.jsonl",
            entry({ position: { ...entry().position, state: { x: 1 } } }),
          ],
        ]),
      ),
    );
    saved.files["/bad-row.jsonl"].r[0][1] = 999;
    saved.files["/bad-position.jsonl"].gl = 500;
    saved.files["/bad-state.jsonl"].cs.model = 5;
    saved.files["/unknown-provider.jsonl"] = { ...saved.files["/good.jsonl"], p: "pi" };

    expect([...decodeScanCache(JSON.stringify(saved), formats).files.keys()]).toEqual(["/good.jsonl"]);
  });

  it("rejects records with invalid fields", () => {
    const saved = JSON.parse(encodeScanCache(new Map([["/a.jsonl", entry()]])));
    const row = saved.files["/a.jsonl"].r[0];
    for (const [index, value] of [
      [0, "time"],
      [3, -1],
      [8, 5],
      [9, "free"],
      [10, 7],
      [11, 42],
    ] as const) {
      const broken = structuredClone(saved);
      broken.files["/a.jsonl"].r[0] = row.with(index, value);
      expect(decodeScanCache(JSON.stringify(broken), formats).files.size, `field ${index}`).toBe(0);
    }
  });

  it("migrates v4 cache entries preserving deleted files and backfilling live files for activity", async () => {
    const tmpDir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-v4-migrate-"));
    try {
      const livePath = NodePath.join(tmpDir, "live.jsonl");
      const deletedPath = NodePath.join(tmpDir, "deleted.jsonl");
      const liveLine = JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-10T10:00:00.000Z",
        sessionId: "sess-live",
        requestId: "req-1",
        message: {
          id: "msg-1",
          model: "claude-opus-4-6",
          usage: { input_tokens: 100, output_tokens: 50 },
          content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "ls" } }],
        },
      });
      await NodeFS.writeFile(livePath, `${liveLine}\n`, "utf8");
      const stat = await NodeFS.stat(livePath);

      // Build a legacy v4 document (version: 4, no activities table, legacy cs: null)
      const baseV5 = JSON.parse(
        encodeScanCache(
          new Map<string, CachedFile>([
            [
              livePath,
              entry({
                size: stat.size,
                mtimeMs: stat.mtimeMs,
                records: [
                  record({
                    timestampMs: Date.parse("2026-12-10T10:00:00.000Z"),
                    sessionId: "sess-live",
                  }),
                ],
                position: { resumeOffset: stat.size, guardLength: 0, guardHash: 0, state: null },
              }),
            ],
            [
              deletedPath,
              entry({
                size: 200,
                mtimeMs: Date.parse("2026-12-09T10:00:00.000Z"),
                records: [
                  record({
                    timestampMs: Date.parse("2026-12-09T10:00:00.000Z"),
                    sessionId: "sess-deleted",
                    dedupeKey: "del:1",
                  }),
                ],
                position: { resumeOffset: 200, guardLength: 0, guardHash: 0, state: null },
              }),
            ],
          ]),
          new Map([
            [
              "/repo",
              { key: "repo", name: "Repo", root: "/repo", remote: "https://example.com/repo" },
            ],
          ]),
        ),
      );
      delete baseV5.activities;
      baseV5.version = 4;

      const v4Path = NodePath.join(tmpDir, PREVIOUS_SCAN_CACHE_FILE_NAME);
      const v5Path = NodePath.join(tmpDir, SCAN_CACHE_FILE_NAME);
      await NodeFS.writeFile(v4Path, JSON.stringify(baseV5), "utf8");

      const cacheFile = new CacheFile<ScanState>(
        v5Path,
        {
          empty: () => ({ files: new Map(), projects: new Map() }),
          decode: (text) => decodeScanCache(text, formats),
          encode: ({ files, projects }) => encodeScanCache(files, projects),
          copy: ({ files, projects }) => ({ files: new Map(files), projects: new Map(projects) }),
          same: (a, b) => sameEntries(a.files, b.files) && sameEntries(a.projects, b.projects),
        },
        [v4Path],
      );

      const loaded = await cacheFile.load();
      expect(loaded.files.size).toBe(2);
      expect(loaded.files.get(deletedPath)?.needsActivityBackfill).toBe(true);
      expect(loaded.files.get(livePath)?.needsActivityBackfill).toBe(true);
      expect(loaded.projects.get("/repo")?.name).toBe("Repo");

      const scanned = await scanTranscriptDir(
        loaded.files,
        claudeUsageFormat,
        tmpDir,
        Date.parse("2026-12-01T00:00:00.000Z"),
        false,
      );
      const byPath = new Map((scanned.files ?? []).map((f) => [f.path, f]));

      // Deleted transcript keeps its preserved historical usage records
      expect(byPath.get(deletedPath)?.records).toHaveLength(1);
      expect(byPath.get(deletedPath)?.records[0]?.sessionId).toBe("sess-deleted");

      // Live transcript was re-read to backfill Bash tool activity and cleared needsActivityBackfill
      expect(byPath.get(livePath)?.activities?.some((a) => a.name === "Bash")).toBe(true);
      expect(loaded.files.get(livePath)?.needsActivityBackfill).toBeUndefined();

      // Saving persists the new v5 file to disk
      cacheFile.saveLater(loaded);
      await cacheFile.flush();
      const persisted = JSON.parse(await NodeFS.readFile(v5Path, "utf8"));
      expect(persisted.version).toBe(5);
      expect(persisted.files[deletedPath].r).toHaveLength(1);
    } finally {
      await NodeFS.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses to overwrite an existing cache and retries loading after a transient EBUSY read error", async () => {
    const tmpDir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-ebusy-"));
    try {
      const v5Path = NodePath.join(tmpDir, SCAN_CACHE_FILE_NAME);
      const originalText = encodeScanCache(new Map([["/gone.jsonl", entry()]]), new Map());
      await NodeFS.writeFile(v5Path, originalText, "utf8");

      let failReads = true;
      let readAttempts = 0;
      const flakyReadFile = async (filePath: string, encoding: BufferEncoding) => {
        readAttempts += 1;
        if (failReads) {
          const err = Object.assign(new Error("resource busy"), { code: "EBUSY" });
          throw err;
        }
        return NodeFS.readFile(filePath, encoding);
      };

      const cacheFile = new CacheFile<ScanState>(
        v5Path,
        {
          empty: () => ({ files: new Map(), projects: new Map() }),
          decode: (text) => decodeScanCache(text, formats),
          encode: ({ files, projects }) => encodeScanCache(files, projects),
          copy: ({ files, projects }) => ({ files: new Map(files), projects: new Map(projects) }),
          same: (a, b) => sameEntries(a.files, b.files) && sameEntries(a.projects, b.projects),
        },
        [],
        flakyReadFile,
      );

      // First load fails with EBUSY -> returns empty, and saveLater must NOT clobber disk.
      const first = await cacheFile.load();
      expect(first.files.size).toBe(0);
      cacheFile.saveLater(first);
      await cacheFile.flush();
      expect(await NodeFS.readFile(v5Path, "utf8")).toBe(originalText);

      // Once EBUSY clears, a subsequent load retries disk and recovers preserved history.
      failReads = false;
      const recovered = await cacheFile.load();
      expect(readAttempts).toBe(2);
      expect(recovered.files.size).toBe(1);
      expect(recovered.files.has("/gone.jsonl")).toBe(true);
    } finally {
      await NodeFS.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
