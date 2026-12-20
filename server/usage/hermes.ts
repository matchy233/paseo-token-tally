// Hermes Agent keeps per-session/model usage totals in `state.db` (table `session_model_usage`).
// Its input_tokens excludes cache reads/writes, matching Token Tally's uncached input counter.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { originFields, tokenCount, totalTokens, type UsageRecord } from "./records.js";

type Row = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === "string" ? value : "");

function timestampMs(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  // Hermes stores Unix seconds; tolerate milliseconds too if a future schema changes.
  return value > 100_000_000_000 ? Math.trunc(value) : Math.round(value * 1000);
}

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export interface HermesRead {
  readonly files: Array<{ readonly path: string; readonly records: UsageRecord[] }>;
  readonly missing: boolean;
  readonly error: boolean;
}

export function hermesDirectory(environment: NodeJS.ProcessEnv, home: string): string {
  const configured = environment["HERMES_HOME"]?.trim();
  if (!configured) return NodePath.join(home, ".hermes");
  const expanded =
    configured === "~" || configured.startsWith("~/") || configured.startsWith("~\\")
      ? NodePath.join(home, configured.slice(1))
      : configured;
  return NodePath.resolve(expanded);
}

export async function readHermesUsage(
  environment: NodeJS.ProcessEnv,
  home: string,
  sinceMs: number,
): Promise<HermesRead> {
  const path = NodePath.join(hermesDirectory(environment, home), "state.db");
  if (
    !(await NodeFS.stat(path).then(
      (stat) => stat.isFile(),
      () => false,
    ))
  ) {
    return { files: [], missing: true, error: false };
  }
  const file = { path, records: [] as UsageRecord[] };
  try {
    const sqlite = await import("node:sqlite").catch(() => null);
    if (sqlite === null) throw new Error("node:sqlite is unavailable");
    const db = new sqlite.DatabaseSync(path, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 100");
      const tables = new Set(
        (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Row[]).map(
          (row) => text(row["name"]),
        ),
      );
      if (!tables.has("session_model_usage")) return { files: [file], missing: false, error: false };
      const origins = new Map<string, { cwd?: string; parentSessionId?: string }>();
      if (tables.has("sessions")) {
        for (const row of db
          .prepare("SELECT id, cwd, parent_session_id FROM sessions")
          .all() as Row[]) {
          const id = text(row["id"]);
          if (id === "") continue;
          const cwd = text(row["cwd"]) || undefined;
          const parent = text(row["parent_session_id"]) || undefined;
          origins.set(id, { ...(cwd ? { cwd } : {}), ...(parent ? { parentSessionId: parent } : {}) });
        }
      }
      const rows = db
        .prepare(
          `SELECT session_id, model, billing_provider, task, input_tokens, output_tokens,
             cache_read_tokens, cache_write_tokens, reasoning_tokens,
             estimated_cost_usd, actual_cost_usd, first_seen, last_seen
           FROM session_model_usage ORDER BY first_seen, rowid`,
        )
        .all() as Row[];
      for (const row of rows) {
        const first = timestampMs(row["first_seen"]);
        const last = timestampMs(row["last_seen"]) ?? first;
        const timestamp = last ?? first;
        if (timestamp === null || timestamp < sinceMs) continue;
        const sessionId = text(row["session_id"]);
        const model = text(row["model"]);
        if (sessionId === "" || model === "") continue;
        const outputTokens = tokenCount(row["output_tokens"]);
        const totals = {
          uncachedInputTokens: tokenCount(row["input_tokens"]),
          cachedInputTokens: tokenCount(row["cache_read_tokens"]),
          cacheCreationTokens: tokenCount(row["cache_write_tokens"]),
          outputTokens,
          reasoningTokens: Math.min(outputTokens, tokenCount(row["reasoning_tokens"])),
        };
        if (totalTokens(totals) === 0) continue;
        const origin = origins.get(sessionId);
        const reportedCostUsd =
          positive(row["actual_cost_usd"]) ?? positive(row["estimated_cost_usd"]);
        file.records.push({
          provider: "hermes",
          timestampMs: timestamp,
          model,
          sessionId,
          ...originFields(origin?.cwd, origin?.parentSessionId),
          totals,
          reportedCostUsd,
          speed: "standard",
          dedupeKey: JSON.stringify([
            "hermes",
            sessionId,
            model,
            text(row["billing_provider"]),
            text(row["task"]),
            row["first_seen"] ?? null,
            row["last_seen"] ?? null,
          ]),
        });
      }
    } finally {
      db.close();
    }
    return { files: [file], missing: false, error: false };
  } catch {
    return { files: [file], missing: false, error: true };
  }
}
