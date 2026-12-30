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
  readonly percent: `${number}%`;
  /** e.g. "5h", "wk"; empty when the window has no short name. */
  readonly shortLabel: string;
}

export interface SidebarSource {
  readonly key: string;
  readonly provider: QuotaProvider | null;
  readonly label: string;
  readonly values: readonly SidebarValue[];
}

function durationLabel(mins = 0): string {
  if (!(mins > 0 && mins < Infinity)) return "";
  if (mins % 1440 === 0) return `${mins / 1440}d`;
  return mins % 60 === 0 ? `${mins / 60}h` : `${Math.round(mins)}m`;
}

function shortWord(word: string): string {
  if (/^(wk|week|weekly)$/i.test(word)) return "wk";
  if (/^(mo|month|monthly)$/i.test(word)) return "mo";
  return /^\d+[smhd]$/i.test(word) ? word.toLowerCase() : "";
}

/** Paseo's compact window names: "5h", "wk", "mo", else the label's own short form, else none. */
function windowShortLabel({ kind, label, shortLabel, members }: LimitPoolWindow): string {
  if (shortLabel) return shortLabel;
  if (kind === "weekly") return "wk";
  if (kind === "monthly") return "mo";
  const duration = durationLabel(members[0]?.window.windowDurationMins);
  if (kind === "session" && duration) return duration;
  const words = label.trim().split(/\s+/);
  return shortWord(words[0]!) || shortWord(words.at(-1)!) || (kind === "session" ? "5h" : duration);
}

/** The session and the weekly window with the least left, else the tightest of the others. */
function shownWindows(pool: LimitPool): readonly LimitPoolWindow[] {
  const windows = [...displayLimitWindows(pool)].sort(
    (left, right) => left.remainingPercent - right.remainingPercent,
  );
  const usual = (["session", "weekly"] as const).flatMap(
    (kind) => windows.find((window) => window.kind === kind) ?? [],
  );
  return usual.length > 0 ? usual : windows.slice(0, 1);
}

/** One entry per provider pool with a window, in the screen's provider order. */
export function sidebarSources(
  pools: readonly LimitPool[],
  mode: LimitDisplayMode,
): readonly SidebarSource[] {
  const order: readonly (QuotaProvider | null)[] = [...QUOTA_PROVIDER_ORDER, null];
  return pools
    .map((pool): SidebarSource => {
      const values = shownWindows(pool).map((window): SidebarValue => {
        const shortLabel = windowShortLabel(window);
        const percent =
          `${mode === "used" ? window.usedPercent : window.remainingPercent}%` as const;
        return {
          label: `${shortLabel || window.label} ${percent} ${mode === "used" ? "used" : "left"}`,
          percent,
          shortLabel,
        };
      });
      return { key: pool.driver, provider: knownProvider(pool.driver), label: pool.label, values };
    })
    .filter(({ values }) => values.length > 0)
    .sort((left, right) => order.indexOf(left.provider) - order.indexOf(right.provider));
}

/** "Token Tally: Claude 5h 62% left, wk 80% left; Codex …" */
export function sidebarAccessibilityLabel(
  title: string,
  sources: readonly SidebarSource[],
): string {
  const parts = sources.map(
    ({ label, values }) => `${label} ${values.map((value) => value.label).join(", ")}`,
  );
  return `${title}: ${parts.join("; ")}`;
}
