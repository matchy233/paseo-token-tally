// The sidebar footer's limit summary, styled like Paseo's built-in Usage summary: a provider mark, a
// quiet meter, the percentage and a short window name for each provider's tightest window. A narrow
// sidebar drops the meters, then wraps, but always keeps the window names.
import type { UsageProvider } from "../shared/usage.js";
import { knownProvider, PROVIDER_ORDER } from "./aggregate.js";
import {
  displayLimitWindows,
  type LimitDisplayMode,
  type LimitPool,
  type LimitPoolWindow,
} from "./limits.js";

export interface SidebarMeterValue {
  readonly key: string;
  /** Spoken form, e.g. "5h 62% left". */
  readonly label: string;
  /** e.g. "62%". */
  readonly valueText: string;
  /** e.g. "5h", "wk"; empty when the window has no short name. */
  readonly shortLabel: string;
  /** Meter fill, 0-100, in the screen's display mode. */
  readonly percent: number;
}

export interface SidebarSource {
  readonly key: string;
  readonly provider: UsageProvider | null;
  readonly label: string;
  readonly values: readonly SidebarMeterValue[];
}

/** Paseo's `MIN_METER_WIDTH` and `METER_GAP`. */
export const MIN_METER_WIDTH = 16;
export const METER_GAP = 4;
/** Room each meter needs beside the labels before meters show: Paseo's 20px. */
const METER_ROOM = MIN_METER_WIDTH + METER_GAP;

export type SidebarSummaryLayout = "meters" | "labels" | "wrapped";

const SHORT_LABEL = /^\d+[smhd]$/i;

function durationLabel(mins: number | undefined): string | null {
  if (mins === undefined || !Number.isFinite(mins) || mins <= 0) return null;
  if (mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins % 60 === 0) return `${mins / 60}h`;
  return `${Math.round(mins)}m`;
}

function compactWord(word: string): string | null {
  const lower = word.toLowerCase();
  if (lower === "wk" || lower === "weekly" || lower === "week") return "wk";
  if (lower === "mo" || lower === "monthly" || lower === "month") return "mo";
  return SHORT_LABEL.test(word) ? lower : null;
}

/** Paseo's compact window names: "5h", "wk", "mo", else the label's own short form, else none. */
export function windowShortLabel(window: LimitPoolWindow): string {
  if (window.kind === "weekly") return "wk";
  if (window.kind === "monthly") return "mo";
  const duration = durationLabel(window.members[0]?.window.windowDurationMins);
  if (window.kind === "session" && duration) return duration;
  const words = window.label.trim().split(/\s+/).filter(Boolean);
  for (const word of [words[0], words[words.length - 1]]) {
    const short = word === undefined ? null : compactWord(word);
    if (short) return short;
  }
  return window.kind === "session" ? "5h" : (duration ?? "");
}

/** The window with the least left; the earlier one on a tie. */
function tightestWindow(pool: LimitPool): LimitPoolWindow | undefined {
  return displayLimitWindows(pool).reduce<LimitPoolWindow | undefined>(
    (tightest, window) =>
      tightest === undefined || window.remainingPercent < tightest.remainingPercent
        ? window
        : tightest,
    undefined,
  );
}

const providerRank = (pool: LimitPool) => {
  const provider = knownProvider(pool.driver);
  const index = provider === null ? -1 : PROVIDER_ORDER.indexOf(provider);
  return index === -1 ? PROVIDER_ORDER.length : index;
};

/** One entry per provider pool, in the screen's provider order. */
export function sidebarSources(
  pools: readonly LimitPool[],
  mode: LimitDisplayMode,
): readonly SidebarSource[] {
  return [...pools]
    .sort((left, right) => providerRank(left) - providerRank(right))
    .flatMap((pool) => {
      const tightest = tightestWindow(pool);
      const values = (tightest ? [tightest] : []).map((window): SidebarMeterValue => {
        const percent = mode === "used" ? window.usedPercent : window.remainingPercent;
        const shortLabel = windowShortLabel(window);
        const valueText = `${percent}%`;
        return {
          key: `${pool.driver}/${window.id}`,
          label: `${shortLabel || window.label} ${valueText} ${mode === "used" ? "used" : "left"}`,
          valueText,
          shortLabel,
          percent,
        };
      });
      if (values.length === 0) return [];
      return [
        { key: pool.driver, provider: knownProvider(pool.driver), label: pool.label, values },
      ];
    });
}

/** "Token Tally: Claude 5h 62% left, wk 80% left; Codex …" */
export function sidebarAccessibilityLabel(
  title: string,
  sources: readonly SidebarSource[],
): string {
  if (sources.length === 0) return title;
  const parts = sources.map(
    (source) => `${source.label} ${source.values.map((value) => value.label).join(", ")}`,
  );
  return `${title}: ${parts.join("; ")}`;
}

/** Changes whenever what the measured layouts draw changes, so they measure again. */
export function sidebarMeasureKey(sources: readonly SidebarSource[]): string {
  return sources
    .map((source) =>
      [source.key, ...source.values.map((value) => `${value.valueText} ${value.shortLabel}`)].join(
        "\0",
      ),
    )
    .join("\x01");
}

/**
 * After Paseo's `choosePinnedUsageLayout`: meters while each still gets its room beside the labels,
 * then labels on one line, then wrapped lines. Unlike Paseo it never drops the window names.
 */
export function chooseSidebarLayout(input: {
  readonly available: number | null;
  readonly labelsWidth: number | null;
  readonly meterCount: number;
}): SidebarSummaryLayout | null {
  const { available, labelsWidth, meterCount } = input;
  if (available === null || labelsWidth === null) return null;
  if (meterCount > 0 && labelsWidth + METER_ROOM * meterCount <= available) return "meters";
  if (labelsWidth <= available) return "labels";
  return "wrapped";
}
