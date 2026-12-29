import type { QuotaProvider } from "../shared/contracts/quota.js";
import { knownProvider, QUOTA_PROVIDER_ORDER } from "./aggregate.js";
import {
  displayLimitWindows,
  type LimitDisplayMode,
  type LimitPool,
  type LimitPoolWindow,
} from "./limits.js";

export interface SidebarValue {
  /** Spoken form, e.g. "5h 62% left". */
  readonly label: string;
  /** e.g. "62%". */
  readonly valueText: `${number}%`;
  /** e.g. "5h", "wk"; empty when the window has no short name. */
  readonly shortLabel: string;
}

export interface SidebarSource {
  readonly key: string;
  readonly provider: QuotaProvider | null;
  readonly label: string;
  readonly values: readonly SidebarValue[];
}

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
  if (window.shortLabel) return window.shortLabel;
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
function tightestWindow(windows: readonly LimitPoolWindow[]): LimitPoolWindow | undefined {
  return windows.reduce<LimitPoolWindow | undefined>(
    (tightest, window) =>
      tightest === undefined || window.remainingPercent < tightest.remainingPercent
        ? window
        : tightest,
    undefined,
  );
}

function sidebarWindows(pool: LimitPool): readonly LimitPoolWindow[] {
  const windows = displayLimitWindows(pool);
  const session = tightestWindow(windows.filter((window) => window.kind === "session"));
  const weekly = tightestWindow(windows.filter((window) => window.kind === "weekly"));
  const preferred = [session, weekly].filter((window) => window !== undefined);
  if (preferred.length > 0) return preferred;
  const fallback = tightestWindow(windows);
  return fallback ? [fallback] : [];
}

const providerRank = (pool: LimitPool) => {
  const provider = knownProvider(pool.driver);
  const index = provider === null ? -1 : QUOTA_PROVIDER_ORDER.indexOf(provider);
  return index === -1 ? QUOTA_PROVIDER_ORDER.length : index;
};

/** One entry per provider pool, in the screen's provider order. */
export function sidebarSources(
  pools: readonly LimitPool[],
  mode: LimitDisplayMode,
): readonly SidebarSource[] {
  return [...pools]
    .sort((left, right) => providerRank(left) - providerRank(right))
    .flatMap((pool) => {
      const values = sidebarWindows(pool).map((window): SidebarValue => {
        const percent = mode === "used" ? window.usedPercent : window.remainingPercent;
        const shortLabel = windowShortLabel(window);
        const valueText: SidebarValue["valueText"] = `${percent}%`;
        return {
          label: `${shortLabel || window.label} ${valueText} ${mode === "used" ? "used" : "left"}`,
          valueText,
          shortLabel,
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
