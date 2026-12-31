/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it } from "vitest";
import { ALL_PROVIDERS } from "./aggregate.js";
import { PlanUsageHistoryChart } from "./PlanUsageHistoryChart.js";
import { bucket, monthlyBars, quotaSeries } from "./quotaHistory.fixtures.js";
import { providerUsageToQuotaSnapshots } from "./quotaSnapshots.js";
import { expectResetReasons } from "./screen.fixtures.js";
import { theme } from "./theme.fixtures.js";

const now = Date.parse("2026-12-19T12:00:00Z");

const chart = (props: Partial<ComponentProps<typeof PlanUsageHistoryChart>>) => (
  <PlanUsageHistoryChart
    theme={theme}
    compact={false}
    series={[]}
    visible={ALL_PROVIDERS}
    days={30}
    now={now}
    {...props}
  />
);

const gapped = quotaSeries({
  bars: [null, 65, null, 60, null].map((left, i) =>
    bucket(Date.parse("2026-12-11T00:00:00Z") + i * 12 * 3_600_000, left),
  ),
});

afterEach(cleanup);

it("records Paseo's reports under the window ids of the history, and none without a read time", () => {
  const fetchedAt = "2026-12-19T12:00:00Z";
  const windows = [{ id: "weekly", label: "Weekly", usedPct: 10 }];
  const gemini = {
    id: "gemini-weekly",
    label: "Gemini · Weekly",
    usedPct: 26,
    resetsAt: "2026-12-26T00:00:00Z",
    durationSeconds: 7 * 24 * 3600,
  };
  const status = "available";
  expect(
    providerUsageToQuotaSnapshots([
      {
        providerId: "antigravity",
        displayName: "Antigravity (me@example.com)",
        status,
        fetchedAt,
        windows: [gemini],
      },
      { providerId: "claude", displayName: "   ", status, fetchedAt, windows },
      { providerId: "codex", displayName: "Codex", status, fetchedAt: null, windows },
    ]),
  ).toMatchObject([
    {
      provider: "antigravity",
      accountKey: "me@example.com",
      windowId: "gemini-weekly",
      remainingPct: 74,
      source: "paseo",
    },
    { provider: "claude", accountKey: "claude", windowId: "seven_day", remainingPct: 90 },
  ]);
});

it("numbers accounts instead of showing an email in labels, menus or errors", () => {
  const accounts = ["first@secret.io", "second@secret.io"];
  const series = accounts.map((accountKey) =>
    quotaSeries({
      accountKey,
      accountLabel: accountKey,
      planLabel: "Max (bob@secret.io)",
      windowLabel: "Weekly for carol@secret.io",
    }),
  );
  const accountProfiles = new Map(accounts.map((account, i) => [`codex\0${account}`, i + 1]));
  const { rerender } = render(chart({ series, accountProfiles }));
  fireEvent.click(screen.getByRole("button", { name: "Quota series" }));
  screen.getByRole("menuitem", { name: /Profile 1/ });
  screen.getByRole("menuitem", { name: /Profile 2/ });
  expect(document.body.innerHTML).not.toContain("secret.io");

  rerender(chart({ error: new Error("Failed loading quota for dave@secret.io") }));
  expect(screen.getByRole("alert").textContent).toContain("Failed loading quota for");
  expect(document.body.innerHTML).not.toContain("secret.io");
});

it("is as high while it loads, fails or has nothing as with its history", () => {
  const { rerender } = render(chart({ loading: true }));
  const heights = () =>
    ["quota-history-card", "quota-history-panel"].map(
      (part) => getComputedStyle(screen.getByTestId(part)).minHeight,
    );
  const whileLoading = heights();
  expect(whileLoading.map(Number.parseFloat).every((height) => height > 0)).toBe(true);
  for (const props of [{ error: new Error("DB offline") }, {}, { series: [gapped] }]) {
    rerender(chart(props));
    expect(heights()).toEqual(whileLoading);
  }
});

it("draws gaps between readings as estimates, but not on a line that has no width yet", () => {
  const { rerender } = render(chart({ series: [gapped], days: 7, chartStyle: "bar" }));
  expect(screen.getAllByTestId("quota-estimated-bar")).toHaveLength(2);
  rerender(chart({ series: [gapped], days: 7, chartStyle: "line" }));
  expect(screen.queryByTestId("quota-estimated-bar")).toBeNull();
});

it("colors the kinds of reset apart and explains them once there is more than one", () => {
  const month = (mixed: boolean) =>
    chart({ series: [quotaSeries({ bars: monthlyBars(mixed, 55) })] });
  const { rerender } = render(month(false));
  screen.getByTestId("plan-reset-line-scheduled-8");
  expect(screen.queryByTestId("plan-reset-reason-legend")).toBeNull();
  rerender(month(true));
  expectResetReasons("plan-");
});
