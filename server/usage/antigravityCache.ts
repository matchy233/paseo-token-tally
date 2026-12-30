import type { TokenTotals } from "../../shared/contracts/usage.js";
import type { DatabaseEntry, UsageCandidate } from "./antigravity.js";
import { keepReadable, sameEntries, unreadable, type CacheCodec } from "./cacheFile.js";
import {
  absentOr,
  isString,
  listOf,
  nonEmptyString,
  nullOr,
  parseObject,
  shapeOf,
} from "../json.js";
import { tokenTotals, type UsageRecord } from "./records.js";

const ANTIGRAVITY_CACHE_VERSION = 2;
export const ANTIGRAVITY_CACHE_FILE_NAME = `antigravity-cache-v${ANTIGRAVITY_CACHE_VERSION}.json`;

interface SavedCandidate
  extends
    Omit<UsageCandidate, "record">,
    Pick<
      UsageRecord,
      "sessionId" | "cwd" | "parentSessionId" | "timestampMs" | "model" | "totals" | "dedupeKey"
    > {}

interface SavedEntry {
  readonly fingerprint: string;
  readonly data: {
    readonly candidates: readonly SavedCandidate[];
    readonly models: ReadonlyArray<readonly [number, string | null]>;
  } | null;
}

export function encodeAntigravityCache(entries: ReadonlyMap<string, DatabaseEntry>): string {
  const saved: Record<string, SavedEntry> = {};
  for (const [path, { fingerprint, data }] of entries) {
    const candidates = data?.candidates.map(({ record, ...decoded }) => {
      const { sessionId, cwd, parentSessionId, timestampMs, model, totals, dedupeKey } = record;
      return { sessionId, cwd, parentSessionId, timestampMs, model, totals, dedupeKey, ...decoded };
    });
    saved[path] = {
      fingerprint,
      data: data && candidates ? { candidates, models: [...data.models] } : null,
    };
  }
  return JSON.stringify({ version: ANTIGRAVITY_CACHE_VERSION, entries: saved });
}

const isAmount = (value: unknown) => Number.isFinite(value) && Number(value) >= 0;

const isSavedEntry = shapeOf<SavedEntry>({
  fingerprint: isString,
  data: nullOr(
    shapeOf<NonNullable<SavedEntry["data"]>>({
      candidates: listOf(
        shapeOf<SavedCandidate>({
          sessionId: isString,
          cwd: absentOr(isString),
          parentSessionId: absentOr(isString),
          timestampMs: Number.isFinite,
          model: isString,
          totals: shapeOf<TokenTotals>({
            uncachedInputTokens: isAmount,
            cachedInputTokens: isAmount,
            cacheCreationTokens: isAmount,
            outputTokens: isAmount,
            reasoningTokens: isAmount,
          }),
          dedupeKey: isString,
          modelId: Number.isFinite,
          modelQuality: Number.isFinite,
          keys: listOf(isString),
          timestampQuality: Number.isFinite,
        }),
      ),
      models: listOf(
        (row) =>
          Array.isArray(row) && Number.isFinite(row[0]) && (row[1] === null || isString(row[1])),
      ),
    }),
  ),
});

function readEntry(saved: unknown): DatabaseEntry {
  if (!isSavedEntry(saved)) return unreadable();
  const { fingerprint, data } = saved;
  if (data === null) return { fingerprint, data };
  const candidates = data.candidates.map(
    ({ modelId, modelQuality, keys, timestampQuality, cwd, parentSessionId, ...saved }) => ({
      record: {
        provider: "antigravity" as const,
        sessionId: saved.sessionId,
        cwd: nonEmptyString(cwd),
        parentSessionId: nonEmptyString(parentSessionId),
        timestampMs: saved.timestampMs,
        model: saved.model,
        totals: tokenTotals((field) => saved.totals[field]),
        reportedCostUsd: null,
        speed: "standard" as const,
        dedupeKey: saved.dedupeKey,
      },
      modelId,
      modelQuality,
      keys,
      timestampQuality,
    }),
  );
  return { fingerprint, data: { candidates, models: new Map(data.models) } };
}

/** The saved entries that are intact; text that is not a saved decode gives none. */
export function decodeAntigravityCache(text: string): Map<string, DatabaseEntry> {
  const saved = parseObject(text);
  if (saved?.["version"] !== ANTIGRAVITY_CACHE_VERSION) return new Map();
  return keepReadable(saved["entries"], readEntry);
}

export const ANTIGRAVITY_CODEC: CacheCodec<Map<string, DatabaseEntry>> = {
  empty: () => new Map(),
  decode: decodeAntigravityCache,
  encode: encodeAntigravityCache,
  copy: (entries) => new Map(entries),
  same: sameEntries,
};
