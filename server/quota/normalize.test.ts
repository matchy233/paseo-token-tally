import { expect, it } from "vitest";
import { parseCodexRateLimits } from "../resetCredits/codex.js";
import { parseCodexRolloutRateLimitLine } from "./codexRolloutQuota.js";
import {
  antigravityLimitsToSnapshots,
  claudeLimitsToSnapshots,
  parseCodexRateLimitsPayload,
} from "./normalize.js";
import { at, rolloutLine } from "./quota.fixtures.js";

const now = at("10T14:00");
const window = {
  id: "weekly",
  label: "Weekly",
  usedPct: 40,
  resetsAt: null as string | null,
  durationSeconds: 604_800,
};
const login = { email: "", planLabel: null, fetchedAt: null, error: null, windows: [window] };

it("keeps the limits it can read, also of an account without an email", () => {
  const windows = [
    window,
    { ...window, id: "session", usedPct: null },
    { ...window, id: "extra", usedPct: Number.NaN },
  ];
  const kept = { remainingPct: 60, capturedAtMs: now, windowLabel: "Weekly" };
  expect(claudeLimitsToSnapshots([{ ...login, windows }], now)).toMatchObject([
    { ...kept, accountKey: "claude", accountLabel: "Claude", source: "oauth" },
  ]);
  expect(antigravityLimitsToSnapshots([{ ...login, windows }], now)).toMatchObject([
    { ...kept, accountKey: "antigravity", accountLabel: "Antigravity", source: "cli" },
  ]);
});

it("takes the start of 1970 for no reset time", () => {
  const primary = { used_percent: 50, window_minutes: 300, resets_at: 0 };
  const context = { accountKey: "me@example.com", capturedAtMs: now, source: "cli" } as const;
  expect(parseCodexRateLimitsPayload({ plan_type: "pro", primary }, context)).toMatchObject([
    { usedPct: 50, resetsAtMs: null },
  ]);
  const windows = [{ ...window, resetsAt: "1970-01-01T00:00:00Z" }];
  const account = { ...login, email: "me@example.com", windows };
  expect(claudeLimitsToSnapshots([account], now)).toMatchObject([
    { accountLabel: "me@example.com", resetsAtMs: null },
  ]);
});

it("tells limits in rollouts from those Codex reports for an account without an email", () => {
  const secondary = { usedPercent: 10, windowDurationMins: 10_080, resetsAt: now / 1000 };
  const context = { email: null, planType: "pro", capturedAtMs: now };
  expect(parseCodexRateLimits({ secondary }, context)).toMatchObject([
    { accountKey: "codex-local", accountLabel: "Codex" },
  ]);
  expect(parseCodexRolloutRateLimitLine(JSON.stringify(rolloutLine(now, 90)))).toMatchObject([
    { accountKey: "codex-passive", accountLabel: "Local history", remainingPct: 10 },
  ]);
});
