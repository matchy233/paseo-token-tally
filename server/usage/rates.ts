// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: the rate loading in apps/server/src/usage/UsageService.ts.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import type { UsageSummary } from "../../shared/contracts/usage.js";
import { isUnlistedModel, parseRateTable, type RateTable } from "./pricing.js";

export const LITELLM_RATES_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const LITELLM_RATES_API_URL =
  "https://api.github.com/repos/BerriAI/litellm/contents/model_prices_and_context_window.json?ref=main";

const RATES_TTL_MS = 24 * 60 * 60 * 1000;
const RATES_REFRESH_FLOOR_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

export type FetchJson = (url: string, accept: string) => Promise<unknown>;

export const fetchJson: FetchJson = async (url, accept) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers: { accept }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
};

export interface RatesLoader {
  /** Loads the saved table, then refetches when it is older than `maxAgeMs`. */
  ensure(force?: boolean): Promise<void>;
  /**
   * A model released after the table was fetched would stay unpriced for a day. Meeting a model
   * the table does not list refetches early, once per model against a fresh table.
   */
  refreshForUnlistedModels(models: ReadonlySet<string>): Promise<void>;
  table(): RateTable;
  info(): UsageSummary["pricing"];
}

export function createRatesLoader(options: {
  readonly cachePath: string;
  readonly fetchJson: FetchJson;
  readonly now: () => number;
}): RatesLoader {
  let table: RateTable = new Map();
  let fetchedAtMs: number | null = null;
  let lastFailedAtMs: number | null = null;
  let status: UsageSummary["pricing"]["status"] = "unavailable";
  let savedLoaded: Promise<void> | null = null;
  let inflight: Promise<void> = Promise.resolve();
  const checkedUnlisted = new Set<string>();

  const loadSaved = () =>
    (savedLoaded ??= NodeFS.readFile(options.cachePath, "utf8")
      .then(
        (raw) => {
          const saved = JSON.parse(raw) as { fetchedAtMs?: unknown; document?: unknown };
          const parsed = parseRateTable(saved.document);
          if (parsed.size === 0 || typeof saved.fetchedAtMs !== "number") return;
          table = parsed;
          fetchedAtMs = saved.fetchedAtMs;
          status = "cached";
        },
        () => undefined,
      )
      .catch(() => undefined));

  const fetchTable = async (url: string, accept: string) => {
    try {
      const document = await options.fetchJson(url, accept);
      const parsed = parseRateTable(document);
      return parsed.size > 0 ? { document, parsed } : null;
    } catch {
      return null;
    }
  };

  const load = async (force: boolean) => {
    const now = options.now();
    await loadSaved();
    if (
      fetchedAtMs !== null &&
      now - fetchedAtMs < (force ? RATES_REFRESH_FLOOR_MS : RATES_TTL_MS)
    ) {
      return;
    }
    if (lastFailedAtMs !== null && now - lastFailedAtMs < RATES_REFRESH_FLOOR_MS) return;
    const fetched =
      (await fetchTable(LITELLM_RATES_URL, "application/json")) ??
      (await fetchTable(LITELLM_RATES_API_URL, "application/vnd.github.raw+json"));
    if (fetched === null) {
      lastFailedAtMs = options.now();
      return;
    }
    table = fetched.parsed;
    fetchedAtMs = now;
    lastFailedAtMs = null;
    status = "fresh";
    try {
      await NodeFS.mkdir(NodePath.dirname(options.cachePath), { recursive: true });
      await writeFileAtomically(
        options.cachePath,
        JSON.stringify({ fetchedAtMs: now, document: fetched.document }),
      );
    } catch {
      // Cache persistence is best-effort; keep the fetched table in memory.
    }
  };

  // One fetch at a time; recover any prior rejection before scheduling the next load.
  const ensure = (force = false) =>
    (inflight = inflight.catch(() => undefined).then(() => load(force)));

  return {
    ensure,
    async refreshForUnlistedModels(models) {
      const unlisted = [...models].filter(
        (model) => !checkedUnlisted.has(model) && isUnlistedModel(table, model),
      );
      if (unlisted.length === 0) return;
      await ensure(true);
      // A failed fetch leaves the models unchecked, so a later scan tries again.
      if (fetchedAtMs === null || options.now() - fetchedAtMs >= RATES_REFRESH_FLOOR_MS) return;
      for (const model of unlisted) checkedUnlisted.add(model);
    },
    table: () => table,
    info: () => ({
      status,
      fetchedAt: fetchedAtMs === null ? null : new Date(fetchedAtMs).toISOString(),
      knownModels: table.size,
    }),
  };
}

/** Writes beside the target, then renames, so a reader never sees half a file. */
export async function writeFileAtomically(filePath: string, contents: string): Promise<void> {
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await NodeFS.writeFile(temp, contents);
    await NodeFS.rename(temp, filePath);
  } catch (error) {
    await NodeFS.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
