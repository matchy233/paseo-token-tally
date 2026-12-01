import { describe, expect, it } from "vitest";

import { claudeUsageFormat } from "./claude.js";
import { codexUsageFormat, initialCodexScanState } from "./codex.js";
import { grokUsageFormat } from "./grok.js";
import type { TranscriptFormat, UsageRecord } from "./records.js";
import { decodeScanCache, encodeScanCache, type CachedFile, type ScanCache } from "./scanCache.js";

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
});
