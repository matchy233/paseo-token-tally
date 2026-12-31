import { expect, it } from "vitest";
import { vibeListedUsage } from "../shared/mistralVibe.fixtures.js";
import { limitAccounts } from "./limitAccounts.js";
import {
  collectLimitPools,
  type LimitAccount,
  type LimitDisplayMode,
  type LimitWindowKind,
} from "./limits.js";
import { limitAccount } from "./quotaHistory.fixtures.js";
import { sidebarAccessibilityLabel, sidebarSources } from "./sidebarSummary.js";

const NOW = Date.parse("2026-09-03T12:00:00.000Z");
const MINUTES: Partial<Record<string, number>> = { session: 300, weekly: 10_080 };

const account = (name: string, used: Partial<Record<LimitWindowKind, number>>): LimitAccount =>
  limitAccount({
    key: name,
    driver: name.toLowerCase(),
    providerLabel: name,
    windows: Object.entries(used).map(([kind, usedPercent]) => ({
      id: kind,
      kind: kind as LimitWindowKind,
      label: "Allowance",
      usedPercent,
      resetsAt: "2026-09-03T14:00:00.000Z",
      windowDurationMins: MINUTES[kind],
    })),
  });

function vibe(monthly: number, api: number): LimitAccount {
  const windows = vibeListedUsage.windows.map((window, index) => {
    const usedPct = [monthly, api][index]!;
    return { ...window, usedPct, remainingPct: Math.max(0, 100 - usedPct) };
  });
  const usage = { ...vibeListedUsage, windows, sourceLabel: null, fetchedAt: null, error: null };
  return limitAccounts([usage]).accounts[0]!;
}

it.each<[string, LimitDisplayMode, LimitAccount[], string]>([
  [
    "the 5h and the weekly allowance together",
    "remaining",
    [
      account("Claude", { weekly: 20, monthly: 5, session: 38 }),
      account("Codex", { session: 10, monthly: 40 }),
    ],
    "Codex 5h 90% left; Claude 5h 62% left, wk 80% left",
  ],
  [
    "a monthly-only plan and an exhausted weekly allowance",
    "remaining",
    [account("Claude", { session: 10, weekly: 100 }), account("Cursor", { monthly: 40 })],
    "Claude 5h 90% left, wk 0% left; Cursor mo 60% left",
  ],
  [
    "used instead of left when the user chose that",
    "used",
    [account("Claude", { session: 38, weekly: 20 })],
    "Claude 5h 38% used, wk 20% used",
  ],
  ["the tighter Vibe allowance: API", "remaining", [vibe(42, 110)], "Mistral Vibe API 0% left"],
  ["the tighter Vibe allowance: plan", "remaining", [vibe(90, 20)], "Mistral Vibe mo 10% left"],
])("the sidebar names %s", (_, mode, accounts, expected) => {
  const sources = sidebarSources(collectLimitPools(accounts, NOW), mode);
  expect(sidebarAccessibilityLabel("Token Tally", sources)).toBe(`Token Tally: ${expected}`);
});
