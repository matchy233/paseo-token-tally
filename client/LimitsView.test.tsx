/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { QuotaBarPoint, QuotaWindowSeries } from "../shared/contracts/quota.js";
import { ALL_PROVIDERS } from "./aggregate.js";
import type { LimitDisplayMode } from "./limits.js";
import { LimitsView } from "./LimitsView.js";
import { bucket, monthlyBars, quotaSeries } from "./quotaHistory.fixtures.js";
import { RedactionProvider, SensitiveText } from "./RedactedText.js";
import {
  expectResetReasons,
  hides,
  isSelected,
  mockLayout,
  moveMouse,
  press,
  shows,
} from "./screen.fixtures.js";
import { theme } from "./theme.fixtures.js";
import { type UsageBackend, UsageBackendContext } from "./usageBackend.js";
import type { ProviderUsage } from "./usageReports.js";
import type { LimitsData } from "./useLimitsData.js";

const HOUR = 3_600_000;
const now = Date.parse("2026-12-20T12:00:00Z");
const MOUSE = { pointerType: "mouse" };

const redeem = vi.fn<UsageBackend["redeemResetCredit"]>();
const backend = { redeemResetCredit: redeem } as Partial<UsageBackend> as UsageBackend;

type LimitsHistory = LimitsData["history"];
type HistoryRead = LimitsHistory["byDays"][7];

const NOT_READ: HistoryRead = { data: undefined, loading: false, error: null };

interface LimitsOptions extends Partial<LimitsHistory> {
  credits?: LimitsData["credits"];
  compact?: boolean;
  displayMode?: LimitDisplayMode;
  masked?: boolean;
}

function renderLimits(providers: ProviderUsage[], initial: LimitsOptions = {}) {
  const client = new QueryClient();
  const view = ({
    credits = { accounts: [], errors: [] },
    masked = false,
    compact = false,
    displayMode = "remaining",
    byDays = { 7: NOT_READ, 30: NOT_READ },
    request = () => {},
    prefetch = () => {},
  }: LimitsOptions) => (
    <QueryClientProvider client={client}>
      <UsageBackendContext.Provider value={backend}>
        <RedactionProvider value={masked}>
          <LimitsView
            theme={theme}
            compact={compact}
            reading={{ providers, now }}
            limits={{
              credits,
              logins: [],
              antigravityLogins: [],
              history: { byDays, request, prefetch },
              accountRefresh: { pending: null, busy: false, run: () => {} },
              redeemed: () => {},
            }}
            machine="Desk"
            visible={ALL_PROVIDERS}
            displayMode={displayMode}
          />
        </RedactionProvider>
      </UsageBackendContext.Provider>
    </QueryClientProvider>
  );
  const { rerender } = render(view(initial));
  return (next: LimitsOptions) => rerender(view({ ...initial, ...next }));
}

/** A login that has used `usedPct` of its week. */
function login(
  providerId: "claude" | "codex",
  name: string,
  usedPct: number,
  resetsAt: string,
): ProviderUsage {
  const sourceLabel = providerId === "claude" ? "Claude" : "Codex";
  return {
    providerId,
    displayName: `${sourceLabel} (${name}@example.com)`,
    status: "available",
    planLabel: providerId === "claude" ? "Max 5x" : "Pro",
    sourceLabel,
    fetchedAt: "2026-12-20T11:55:00Z",
    windows: [{ id: "weekly", label: "Weekly", usedPct, resetsAt, durationSeconds: 7 * 24 * 3600 }],
    error: null,
  };
}

const fourHours = (start: string | number, left: number | null) => bucket(start, left, 4 * HOUR);

/** The recorded week of `login`. */
const recorded = (
  { providerId, displayName, windows }: ProviderUsage,
  bars: QuotaBarPoint[],
): QuotaWindowSeries => {
  const accountKey = displayName.slice(displayName.indexOf("(") + 1, -1);
  return quotaSeries({
    provider: providerId as "claude" | "codex",
    accountKey,
    accountLabel: accountKey,
    windowId: providerId === "claude" ? "seven_day" : "weekly",
    historyThroughMs: bars.at(-1)!.bucketEndMs,
    nextResetAtMs: Date.parse(windows[0]!.resetsAt!),
    bars,
  });
};

const history = (
  series: QuotaWindowSeries[],
  { days = 7, error = null, ...data }: Partial<HistoryRead["data"] & { error: Error | null }> = {},
): LimitsHistory["byDays"] => ({
  7: NOT_READ,
  30: NOT_READ,
  [days]: {
    loading: false,
    error,
    data: { generatedAt: new Date(now).toISOString(), days, bucketHours: 4, series, ...data },
  },
});

afterEach(cleanup);

it("shows balances beside the windows of an account and on a card of their own", () => {
  const extra = { id: "extra_usage", label: "Extra usage", used: 12, remaining: 38, limit: 50 };
  const credits = { id: "credits", label: "Prepaid credits", remaining: 250 };
  const claude = login("claude", "dev", 40, "2026-12-24T12:00:00Z");
  renderLimits([
    {
      ...claude,
      balances: [{ ...extra, unit: "usd", resetsAt: "2026-12-24T12:00:00Z", tone: "ok" }],
    },
    {
      ...claude,
      providerId: "pi",
      displayName: "Pi (DeepSeek)",
      sourceLabel: "Pi",
      windows: [],
      balances: [{ ...credits, unit: "credits" }],
    },
  ]);
  shows("Weekly", "Balances", "Extra usage", "$12.00 / $50.00");
  shows(/\$38\.00 left · resets in 4d 0h/);
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("24");
  shows("Pi (DeepSeek)", "Prepaid credits", "250 credits left");
  hides("No limits reported.");
});

it("opens a segment on hover, keeps it open under the mouse, and pins it on a click", () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  renderLimits([
    login("claude", "first", 30, "2026-12-24T12:00:00Z"),
    login("claude", "second", 50, "2026-12-25T12:00:00Z"),
  ]);
  const segments = screen.getAllByRole("button", { name: /left/ });
  expect(segments).toHaveLength(2);
  const segment = segments[0]!;
  const isOpenAfter = (ms: number) => {
    act(() => void vi.advanceTimersByTime(ms));
    return segment.getAttribute("aria-expanded") === "true";
  };

  fireEvent.pointerEnter(segment, MOUSE);
  expect(isOpenAfter(0)).toBe(true);
  shows("Max 5x", "70%");
  const popover = screen.getByTestId("segment-popover");
  fireEvent.pointerLeave(segment, MOUSE);
  fireEvent.pointerEnter(popover, MOUSE);
  expect(isOpenAfter(200)).toBe(true);
  fireEvent.pointerLeave(popover, MOUSE);
  expect(isOpenAfter(200)).toBe(false);

  fireEvent.pointerEnter(segment, MOUSE);
  expect(isOpenAfter(0)).toBe(true);
  fireEvent.click(segment);
  fireEvent.pointerLeave(segment, MOUSE);
  expect(isOpenAfter(200)).toBe(true);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(isOpenAfter(0)).toBe(false);
});

it("sends a redemption once, and until it is answered again as the same one", async () => {
  redeem.mockRejectedValueOnce(new Error("connection lost"));
  redeem.mockResolvedValue({ outcome: "reset" });
  const owner = { provider: "codex", email: "dev@example.com", availableCount: 2 } as const;
  const option = { description: "Clears it.", availableCount: 2 };
  for (const sent of [1, 2, 3]) {
    // The daemon was restarted, which gives the credit another id. The first one was spent, though
    // its answer got lost, so Codex names the next.
    const options = [{ ...option, creditId: `listed-${sent}`, label: `Reset ${sent}` }];
    const credits = { accounts: [{ ...owner, options }], errors: [] };
    renderLimits([login("codex", "dev", 90, "2026-12-24T12:00:00Z")], { credits });
    press("button", /left/);
    fireEvent.click(await screen.findByRole("button", { name: "Use" }));
    for (let click = 0; click < 2; click += 1) press("button", "Use reset");
    await screen.findByRole("button", { name: sent === 1 ? "Use reset" : /left/ });
    expect(redeem).toHaveBeenCalledTimes(sent);
    cleanup();
  }
  const [unanswered, again, next] = redeem.mock.calls.map(([{ requestId }]) => requestId);
  expect(again).toBe(unanswered);
  expect(next).not.toBe(again);
});

it("says when an account runs out and explains its pace on a click", () => {
  renderLimits([login("claude", "dev", 50, "2026-12-26T12:00:00Z")]);
  shows("Runs out in 1d 0h");
  hides("Ahead of pace");
  press("button", /Ahead of pace/);
  shows("Ahead of pace", "At this pace, runs out in 1d 0h");
  press("button", /Ahead of pace/);
  hides("Ahead of pace");
});

it("shows used instead of left when the user chose that", () => {
  renderLimits([login("claude", "dev", 35, "2026-12-25T12:00:00Z")], { displayMode: "used" });
  shows("35%", "used");
  hides("left");
});

it("asks for the history of a window, one account at a time, without emails when masked", () => {
  const logins = [
    login("claude", "alpha", 30, "2026-12-24T12:00:00Z"),
    login("claude", "beta", 55, "2026-12-25T12:00:00Z"),
  ];
  const bars = [fourHours("2026-12-19T08:00:00Z", 80), fourHours("2026-12-19T12:00:00Z", 70)];
  const request = vi.fn();
  const byDays = history(logins.map((each) => recorded(each, bars)));
  const update = renderLimits(logins, { byDays, request });

  press("tab", "Line");
  expect(request).toHaveBeenCalledWith(7);
  expect(isSelected("alpha")).toBe(true);
  hides("All");
  press("tab", "beta");
  press("tab", "Bar");
  expect(isSelected("beta")).toBe(true);

  update({ masked: true });
  expect(isSelected("Profile 1")).toBe(false);
  expect(isSelected("Profile 2")).toBe(true);
  expect(document.body.innerHTML).not.toContain("@example.com");
});

it("shows an email where nothing says whether to mask it", () => {
  const { rerender } = render(<SensitiveText text="Claude (alice@example.com)" />);
  shows("Claude (alice@example.com)");
  rerender(
    <RedactionProvider value={true}>
      <SensitiveText text="Claude (alice@example.com)" />
    </RedactionProvider>,
  );
  hides(/alice@example\.com/);
});

it("labels one of many resets on a phone", () => {
  const codex = login("codex", "solo", 9, "2026-12-26T12:00:00Z");
  const base = Date.parse("2026-11-21T00:00:00Z");
  const bars = Array.from({ length: 12 }, (_, i) =>
    bucket(
      base + i * 12 * HOUR,
      i % 3 === 0 ? 100 : 60,
      12 * HOUR,
      i > 0 && i % 3 === 0 ? "scheduled" : undefined,
    ),
  );
  renderLimits([codex], {
    compact: true,
    byDays: history([recorded(codex, bars)], { bucketHours: 12 }),
  });
  press("tab", "Line");
  press("tab", "7d");
  shows("Reset");
});

it("reads the bar or point under the mouse, in the current week and in the last seven days", async () => {
  const measure = mockLayout(400, 150, 100, 50);
  const codex = login("codex", "solo", 86, "2026-12-26T12:00:00Z");
  const start = Date.parse("2026-12-19T00:00:00Z");
  const bars = [95, 62, 31, 14].map((left, i) => fourHours(start + i * 4 * HOUR, left));
  renderLimits([codex], { byDays: history([recorded(codex, bars)]) });
  const open = async (tab: string) => {
    press("tab", tab);
    await measure();
  };
  const readAt = (chart: string, x: number, ...texts: string[]) => {
    moveMouse(screen.getByRole("img", { name: `Weekly ${chart} chart` }), x);
    shows(...texts);
  };

  await open("Bar");
  expect(isSelected("This week")).toBe(true);
  readAt("current cycle pace", 460, "Projected left", "Projected at current pace");
  await open("Line");
  // One of seven days has gone by: 4 + 392 / 7 = 60 px into the plot.
  readAt("current cycle pace", 160);
  expect(screen.getByTestId("cycle-hover-guide-weekly").style.left).toBe("59.5px");

  press("tab", "Bar");
  await open("7d");
  readAt("quota history", 150, "95%");
  readAt("quota history", 250, "62%");
  readAt("quota history", 350, "31%");
  press("tab", "Line");
  hides("31%");
  readAt("quota history", 233, "62%");
  readAt("quota history", 367, "31%");
});

it("has a history for a week but not for a 5h window", () => {
  const request = vi.fn();
  const claude = login("claude", "dev", 62, "2026-12-24T00:00:00Z");
  const session = { id: "session", label: "Session", usedPct: 20, durationSeconds: 5 * 3600 };
  const windows = [{ ...session, resetsAt: "2026-12-20T14:30:00Z" }, ...claude.windows];
  renderLimits([{ ...claude, windows }], { request });
  shows("80%");
  expect(screen.queryByRole("tablist", { name: "Session view" })).toBeNull();
  const views = within(screen.getByRole("tablist", { name: "Weekly view" })).getAllByRole("tab");
  expect(views.map(({ textContent }) => textContent)).toEqual(["Progress", "Line", "Bar"]);

  press("tab", "Line");
  expect(request.mock.calls).toEqual([[7]]);
  expect(isSelected("This week")).toBe(true);
  // Half of the week has gone by, so 50% should be left and 38% are.
  shows(/Pace 50% \(-12%\)/, /Runs out in 2d 3h/);
});

it("loads a history on hover, and shows no half-drawn cycle while it loads or after an error", () => {
  const request = vi.fn();
  const prefetch = vi.fn();
  const codex = login("codex", "dev", 62, "2026-12-24T00:00:00Z");
  const update = renderLimits([codex], {
    byDays: { 7: { ...NOT_READ, loading: true }, 30: NOT_READ },
    request,
    prefetch,
  });
  const expectLoading = (loading: boolean) => {
    expect(screen.queryAllByTestId("window-history-loading-weekly")).toHaveLength(loading ? 1 : 0);
    expect(screen.queryAllByText(/Pace 50% \(-12%\)/)).toHaveLength(loading ? 0 : 1);
  };

  fireEvent.pointerEnter(screen.getByRole("tab", { name: "Line" }), MOUSE);
  expect([prefetch.mock.calls, request.mock.calls]).toEqual([[[7]], []]);
  press("tab", "Line");
  expect(request.mock.calls).toEqual([[7]]);
  expectLoading(true);

  // Codex logs are still read: neither no bar nor only the present one is a line yet.
  update({ byDays: history([], { passiveScanPending: true }) });
  expectLoading(true);
  const present = [fourHours("2026-12-17T08:00:00Z", null), fourHours(now - 4 * HOUR, 38)];
  update({ byDays: history([recorded(codex, present)], { passiveScanPending: true }) });
  expectLoading(true);
  update({ byDays: history([recorded(codex, present)]) });
  expectLoading(false);

  update({ byDays: history([], { passiveScanPending: true, error: new Error("DB offline") }) });
  expect(screen.getByRole("alert").textContent).toContain("Unable to load quota history");
  hides(/Pace 50%/);

  const week = [fourHours("2026-12-17T08:00:00Z", 92), fourHours("2026-12-19T08:00:00Z", 64)];
  update({ byDays: history([recorded(codex, week)]) });
  expectLoading(false);
});

it("colors the kinds of reset apart and explains them once there is more than one", () => {
  const codex = login("codex", "solo", 11, "2026-12-27T12:00:00Z");
  const month = (mixed: boolean) =>
    history([recorded(codex, monthlyBars(mixed, 60))], { days: 30, bucketHours: 12 });
  const update = renderLimits([codex], { byDays: month(false) });
  press("tab", "Line");
  press("tab", "30d");
  screen.getByTestId("reset-line-scheduled-8");
  expect(screen.queryByTestId("reset-reason-legend")).toBeNull();
  update({ byDays: month(true) });
  expectResetReasons("");
});
