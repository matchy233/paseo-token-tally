import type { TokenTotals } from "../../shared/contracts/usage.js";
import type { DatabaseEntry, DatabaseUsage, UsageCandidate } from "./antigravity.js";
import { sameEntries, type CacheCodec } from "./cacheFile.js";
import { nonEmptyString, optional, originFields } from "./records.js";

const ANTIGRAVITY_CACHE_VERSION = 2;
export const ANTIGRAVITY_CACHE_FILE_NAME = `antigravity-cache-v${ANTIGRAVITY_CACHE_VERSION}.json`;

const TOTALS_FIELDS = [
  "uncachedInputTokens",
  "cachedInputTokens",
  "cacheCreationTokens",
  "outputTokens",
  "reasoningTokens",
] as const satisfies readonly (keyof TokenTotals)[];

interface SavedCandidate {
  readonly sessionId: string;
  readonly cwd?: string;
  readonly parentSessionId?: string;
  readonly timestampMs: number;
  readonly model: string;
  readonly totals: TokenTotals;
  readonly dedupeKey: string;
  readonly modelId: number;
  readonly modelQuality: number;
  readonly keys: readonly string[];
  readonly timestampQuality: number;
}

interface SavedEntry {
  readonly fingerprint: string;
  readonly data: {
    readonly candidates: readonly SavedCandidate[];
    readonly models: ReadonlyArray<readonly [number, string | null]>;
  } | null;
}

function savedCandidate({ record, modelId, modelQuality, keys, timestampQuality }: UsageCandidate) {
  return {
    sessionId: record.sessionId,
    ...originFields(record.cwd, record.parentSessionId),
    timestampMs: record.timestampMs,
    model: record.model,
    totals: record.totals,
    dedupeKey: record.dedupeKey ?? "",
    modelId,
    modelQuality,
    keys,
    timestampQuality,
  };
}

export function encodeAntigravityCache(entries: ReadonlyMap<string, DatabaseEntry>): string {
  const saved: Record<string, SavedEntry> = {};
  for (const [path, { fingerprint, data }] of entries) {
    saved[path] = {
      fingerprint,
      data:
        data === null
          ? null
          : { candidates: data.candidates.map(savedCandidate), models: [...data.models] },
    };
  }
  return JSON.stringify({ version: ANTIGRAVITY_CACHE_VERSION, entries: saved });
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function decodeTotals(raw: unknown): TokenTotals | null {
  if (!isRecord(raw)) return null;
  const totals = Object.fromEntries(TOTALS_FIELDS.map((field) => [field, raw[field]]));
  return Object.values(totals).every((count) => isNumber(count) && count >= 0)
    ? (totals as unknown as TokenTotals)
    : null;
}

function decodeCandidate(raw: unknown): UsageCandidate | null {
  if (!isRecord(raw)) return null;
  const { sessionId, cwd, parentSessionId, timestampMs, model, dedupeKey, modelId, modelQuality } =
    raw;
  const { keys, timestampQuality } = raw;
  const totals = decodeTotals(raw["totals"]);
  if (totals === null) return null;
  if (![sessionId, model, dedupeKey].every(isString)) return null;
  if (!optional(cwd, isString) || !optional(parentSessionId, isString)) return null;
  if (![timestampMs, modelId, modelQuality, timestampQuality].every(isNumber)) return null;
  if (!Array.isArray(keys) || !keys.every(isString)) return null;
  return {
    record: {
      provider: "antigravity",
      sessionId: sessionId as string,
      ...originFields(nonEmptyString(cwd), nonEmptyString(parentSessionId)),
      timestampMs: timestampMs as number,
      model: model as string,
      totals,
      reportedCostUsd: null,
      speed: "standard",
      dedupeKey: dedupeKey as string,
    },
    modelId: modelId as number,
    modelQuality: modelQuality as number,
    keys,
    timestampQuality: timestampQuality as number,
  };
}

function decodeModels(raw: unknown): Map<number, string | null> | null {
  if (!Array.isArray(raw)) return null;
  const models = new Map<number, string | null>();
  for (const row of raw) {
    if (!Array.isArray(row) || !isNumber(row[0])) return null;
    if (row[1] !== null && !isString(row[1])) return null;
    models.set(row[0], row[1]);
  }
  return models;
}

function decodeUsage(raw: unknown): DatabaseUsage | null {
  if (!isRecord(raw) || !Array.isArray(raw["candidates"])) return null;
  const candidates = raw["candidates"].map(decodeCandidate);
  const models = decodeModels(raw["models"]);
  if (models === null || candidates.includes(null)) return null;
  return { candidates: candidates as UsageCandidate[], models };
}

function decodeEntry(raw: unknown): DatabaseEntry | null {
  if (!isRecord(raw) || !isString(raw["fingerprint"])) return null;
  if (raw["data"] === null) return { fingerprint: raw["fingerprint"], data: null };
  const data = decodeUsage(raw["data"]);
  return data === null ? null : { fingerprint: raw["fingerprint"], data };
}

/** The saved entries that are intact; text that is not a saved decode gives none. */
export function decodeAntigravityCache(text: string): Map<string, DatabaseEntry> {
  const entries = new Map<string, DatabaseEntry>();
  let saved: unknown;
  try {
    saved = JSON.parse(text);
  } catch {
    return entries;
  }
  if (!isRecord(saved) || saved["version"] !== ANTIGRAVITY_CACHE_VERSION) return entries;
  if (!isRecord(saved["entries"])) return entries;
  for (const [path, raw] of Object.entries(saved["entries"])) {
    const entry = decodeEntry(raw);
    if (entry !== null) entries.set(path, entry);
  }
  return entries;
}

export const ANTIGRAVITY_CODEC: CacheCodec<Map<string, DatabaseEntry>> = {
  empty: () => new Map(),
  decode: decodeAntigravityCache,
  encode: encodeAntigravityCache,
  copy: (entries) => new Map(entries),
  same: sameEntries,
};
