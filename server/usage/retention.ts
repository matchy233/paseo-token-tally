import { DEFAULT_RETENTION_DAYS, type HistorySettings } from "../../shared/contracts/settings.js";

const DAY_MS = 24 * 60 * 60 * 1000;
// Transcripts touched just before the cutoff can still hold records inside a window that opens
// near it, so the cache keeps this much more than the setting says.
const MARGIN_DAYS = 2;

export type HistorySettingsRead =
  | { readonly status: "ready"; readonly values: HistorySettings }
  | { readonly status: "invalid"; readonly error: string };

/**
 * Saved parses of transcripts last written before this instant are dropped. 0 drops none.
 * An unreadable setting drops none either: pruning is the one step that cannot be undone.
 */
export async function retainSinceMs(
  nowMs: number,
  read: (() => Promise<HistorySettingsRead>) | undefined,
): Promise<number> {
  let days: number | null = DEFAULT_RETENTION_DAYS;
  if (read !== undefined) {
    try {
      const settings = await read();
      if (settings.status !== "ready") return 0;
      days = settings.values.retentionDays;
    } catch {
      return 0;
    }
  }
  return days === null ? 0 : Math.max(0, nowMs - (days + MARGIN_DAYS) * DAY_MS);
}
