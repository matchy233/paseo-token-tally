/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { summarizeActivity } from "./activity.js";
import { ActivityBreakdownTable } from "./ActivityBreakdown.js";
import {
  ALL_PROVIDERS,
  mergeMachineSummaries,
  summarizeUsage,
  type UsageMetric,
  type UsageOverview as Overview,
} from "./aggregate.js";
import { DEFAULT_DAYPARTS } from "./dayparts.js";
import { OverlayHost } from "./Dialog.js";
import { ProjectDialog } from "./ProjectDialog.js";
import { hides, press, shows } from "./screen.fixtures.js";
import { NO_FILTER } from "./screenFilter.js";
import { ShareBar } from "./ShareBar.js";
import { theme } from "./theme.fixtures.js";
import { activityBucket, bucket, summary } from "./usage.fixtures.js";
import { UsageOverview } from "./UsageOverview.js";

const DAY = "2026-12-01";
const usage = {
  ...summary([
    bucket(DAY, "claude", "model-1", 30, 30_000),
    bucket(DAY, "codex", "model-2", 20, 20_000),
  ]),
  activityBuckets: [
    activityBucket("tool", "Bash", 15, { errors: 2 }),
    activityBucket("mcp", "list_agents", 3, { namespace: "paseo", estOutputTokens: 12_000 }),
  ],
};
const totals = summarizeUsage(usage, [DAY], ALL_PROVIDERS);

function showOverview(metric: UsageMetric, figures: Partial<Overview>) {
  const overview = { ...totals, ...figures };
  render(
    <UsageOverview
      theme={theme}
      compact={false}
      metric={metric}
      range="30d"
      resolution="day"
      overview={overview}
      comparison={undefined}
      projects={[]}
      machines={[]}
      filter={NO_FILTER}
      modelUsage={() => overview}
      projectUsage={() => overview}
      projectAgents={() => []}
      pageSize={10}
      onPageSizeChange={() => {}}
      breakdown="model"
      onBreakdownChange={() => {}}
      chartStyle="line"
      onChartStyleChange={() => {}}
      dayparts={DEFAULT_DAYPARTS}
      onDaypartsChange={() => {}}
      notices={[]}
    />,
  );
}

const savings = () => screen.getByText("Cache savings").nextElementSibling?.textContent;

afterEach(cleanup);

it("splits costs by speed, says which savings are unknown, and opens a model with the keyboard", () => {
  showOverview("cost", {
    categoryCost: { input: 10, cacheRead: 10, cacheWrite: 10, output: 10 },
    speedCost: { standard: 40, fast: 8, ultrafast: 2, premium: 5 },
    cacheSavingsStatus: "unavailable",
  });
  expect(savings()).toBe("Unavailable");
  shows("Cost by speed");
  expect(screen.getByText("$5.00").parentElement?.textContent).toBe("Premium $5.00");

  const legend = screen.getByRole("list", { name: "Model share breakdown" });
  fireEvent.keyDown(within(legend).getByRole("listitem", { name: /model-1/ }), { key: " " });
  const dialog = screen.getByRole("dialog", { name: "model-1" });
  within(dialog).getByLabelText("Other $10.00, 20.0%");
});

it("splits output tokens into thinking and the rest", () => {
  showOverview("tokens", {
    outputTokens: 1_000,
    reasoningTokens: 400,
    cacheSavingsUsd: 1.5,
    cacheSavingsStatus: "partial",
  });
  expect(savings()).toBe("$1.50 (partial)");
  hides("Cost by speed");
  screen.getByLabelText(/^Thinking 400,/);
  screen.getByLabelText(/^Other output 600,/);
});

it("fills the whole track of a share bar also when its figures add up to less than one", () => {
  const segments = [
    { label: "Input", value: 0.15, ink: 0.6 },
    { label: "Output", value: 0.1, ink: 1 },
    { label: "Cache read", value: 0, ink: 0.3 },
  ];
  const { container } = render(
    <ShareBar theme={theme} title="Cost by type" segments={segments} format={String} />,
  );
  const track = container.querySelector('[aria-hidden="true"]')!;
  const shares = Array.from(track.children, (part) => Number(getComputedStyle(part).flexGrow));
  expect(shares.map(Math.round)).toEqual([60, 40]);
});

it("lists activity by calls until the user asks for tokens", () => {
  const onSort = vi.fn();
  const machine = { hostKey: "desk", serverId: "desk", label: "Desk", summary: usage };
  render(
    <ActivityBreakdownTable
      theme={theme}
      compact={false}
      summary={summarizeActivity(mergeMachineSummaries(usage, [machine]), ALL_PROVIDERS, NO_FILTER)}
      kindFilter="all"
      onKindFilterChange={() => {}}
      sortBy="calls"
      onSortByChange={onSort}
    />,
  );
  shows("Bash", "paseo / list_agents");
  press("tab", "~Tokens");
  expect(onSort).toHaveBeenCalledWith("tokens");
});

it("opens an agent of a project by its own id where the page can open agents", () => {
  const dialog = (onOpenAgent?: (id: string) => void) => (
    <OverlayHost sheet={false}>
      <ProjectDialog
        theme={theme}
        compact={false}
        project={{
          key: "proj-1",
          name: "paseo-token-tally",
          costUsd: 12,
          totalTokens: 100_000,
          costShare: 1,
          tokenShare: 1,
          sessions: 3,
          agents: 1,
          machines: [],
        }}
        usage={totals}
        agents={[
          {
            key: "host-a:agent-1",
            agentId: "agent-1",
            serverId: "host-a",
            provider: "claude",
            title: "Refactor limits view",
            archived: false,
            costUsd: 12,
            totalTokens: 100_000,
          },
        ]}
        metric="cost"
        resolution="day"
        multiHost={false}
        onClose={() => {}}
        {...(onOpenAgent && { onOpenAgent })}
      />
    </OverlayHost>
  );
  const onOpenAgent = vi.fn();
  const { rerender } = render(dialog(onOpenAgent));
  press("button", /Refactor limits view/);
  expect(onOpenAgent).toHaveBeenCalledWith("agent-1");
  rerender(dialog());
  shows("Refactor limits view");
  expect(screen.queryByRole("button", { name: /Refactor limits view/ })).toBeNull();
});
