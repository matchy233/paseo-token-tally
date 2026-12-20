/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_PROVIDERS, type MergedUsageSummary, type UsageOverview } from "./aggregate.js";
import type { ProjectRow } from "./breakdown.js";
import { OverlayHost } from "./Dialog.js";
import { projectAgents, type ProjectAgentRow } from "./figures.js";
import { ProjectDialog } from "./ProjectDialog.js";
import { NO_FILTER } from "./screenFilter.js";

vi.mock("@getpaseo/plugin/client/ui", () => {
  const Modal = Object.assign(
    ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    { Content: ({ children }: { children: React.ReactNode }) => <div>{children}</div> },
  );
  return {
    Icon: ({ name }: { name?: string }) => (name ? <span data-icon={name} /> : null),
    Modal,
  };
});

const theme: PluginTheme = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f5f5f5",
    surface2: "#e8e8e8",
    border: "#d0d0d0",
    foreground: "#111111",
    foregroundMuted: "#666666",
    accent: "#6b4ce6",
    accentForeground: "#ffffff",
    statusSuccess: "#15803d",
    statusWarning: "#b45309",
    statusDanger: "#b91c1c",
  },
};

const project: ProjectRow = {
  key: "proj-1",
  name: "paseo-token-tally",
  costUsd: 12,
  totalTokens: 100_000,
  costShare: 1,
  tokenShare: 1,
  sessions: 3,
  agents: 2,
  machines: [],
};

const usage: UsageOverview = {
  costUsd: 12,
  totalTokens: 100_000,
  uncachedInputTokens: 50_000,
  cachedInputTokens: 30_000,
  cacheCreationTokens: 0,
  outputTokens: 20_000,
  reasoningTokens: 0,
  sessions: 3,
  cacheSavingsUsd: 1,
  cacheSavingsStatus: "available",
  categoryCost: { input: 5, cacheRead: 1, cacheWrite: 0, output: 6 },
  speedCost: { standard: 12, fast: 0, ultrafast: 0, premium: 0 },
  records: 10,
  unpricedRecords: 0,
  providers: [
    {
      provider: "claude",
      costUsd: 12,
      totalTokens: 100_000,
      sessions: 3,
      costShare: 1,
      tokenShare: 1,
    },
  ],
  models: [],
  periods: [],
};

const agents: readonly ProjectAgentRow[] = [
  {
    key: "host-a:agent-1",
    agentId: "agent-1",
    serverId: "host-a",
    provider: "claude",
    title: "Refactor limits view",
    archived: false,
    costUsd: 8,
    totalTokens: 70_000,
  },
  {
    key: "host-a:agent-2",
    agentId: "agent-2",
    serverId: "host-a",
    provider: "codex",
    title: "Fix quota tests",
    archived: true,
    costUsd: 4,
    totalTokens: 30_000,
  },
];

describe("ProjectDialog agents", () => {
  afterEach(cleanup);

  it("calls onOpenAgent with the raw agentId when an agent row is clicked", () => {
    const onOpenAgent = vi.fn();
    render(
      <OverlayHost>
        <ProjectDialog
          theme={theme}
          compact={false}
          project={project}
          usage={usage}
          agents={agents}
          metric="cost"
          resolution="day"
          multiHost={false}
          onOpenAgent={onOpenAgent}
          onClose={() => {}}
        />
      </OverlayHost>,
    );

    expect(screen.getByText("Agents")).toBeTruthy();
    const first = screen.getByRole("button", { name: "Open agent Refactor limits view" });
    fireEvent.click(first);
    expect(onOpenAgent).toHaveBeenCalledTimes(1);
    expect(onOpenAgent).toHaveBeenCalledWith("agent-1");

    const second = screen.getByRole("button", { name: "Open agent Fix quota tests" });
    fireEvent.click(second);
    expect(onOpenAgent).toHaveBeenCalledWith("agent-2");
    expect(screen.getByText("Archived")).toBeTruthy();
  });

  it("hides interactive button affordances when onOpenAgent is omitted", () => {
    render(
      <OverlayHost>
        <ProjectDialog
          theme={theme}
          compact={false}
          project={project}
          usage={usage}
          agents={agents}
          metric="cost"
          resolution="day"
          multiHost={false}
          onClose={() => {}}
        />
      </OverlayHost>,
    );

    expect(screen.getByText("Refactor limits view")).toBeTruthy();
    expect(screen.getByText("Fix quota tests")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Open agent/ })).toBeNull();
  });

  it("caps displayed agent rows and shows a count for remaining agents", () => {
    const manyAgents: ProjectAgentRow[] = Array.from({ length: 10 }, (_, idx) => ({
      key: `host-a:agent-${idx}`,
      agentId: `agent-${idx}`,
      serverId: "host-a",
      provider: "claude",
      title: `Agent task ${idx}`,
      archived: false,
      costUsd: 10 - idx,
      totalTokens: 1000,
    }));
    render(
      <OverlayHost>
        <ProjectDialog
          theme={theme}
          compact={false}
          project={project}
          usage={usage}
          agents={manyAgents}
          metric="cost"
          resolution="day"
          multiHost={false}
          onClose={() => {}}
        />
      </OverlayHost>,
    );

    expect(screen.getByText("Agent task 0")).toBeTruthy();
    expect(screen.getByText("Agent task 7")).toBeTruthy();
    expect(screen.queryByText("Agent task 8")).toBeNull();
    expect(screen.getByText("+2 more agents")).toBeTruthy();
  });

  it("aggregates and ranks project agents by active metric with raw host agent ids", () => {
    const summary: MergedUsageSummary = {
      readAt: "2026-12-20T12:00:00Z",
      resolution: "day",
      timeZone: "UTC",
      buckets: [
        {
          bucket: "2026-12-20",
          serverId: "host-a",
          provider: "claude",
          model: "claude-sonnet-4",
          project: "proj-1",
          agent: "host-a:agent-small",
          totals: {
            uncachedInputTokens: 1000,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 500,
            reasoningTokens: 0,
          },
          costUsd: 1,
          categoryCostUsd: { input: 0.5, cacheRead: 0, cacheWrite: 0, output: 0.5 },
          cacheSavingsUsd: 0,
          records: 1,
          unpricedRecords: 0,
        },
        {
          bucket: "2026-12-20",
          serverId: "host-a",
          provider: "codex",
          model: "gpt-5",
          project: "proj-1",
          agent: "host-a:agent-big",
          totals: {
            uncachedInputTokens: 5000,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 2000,
            reasoningTokens: 0,
          },
          costUsd: 5,
          categoryCostUsd: { input: 2.5, cacheRead: 0, cacheWrite: 0, output: 2.5 },
          cacheSavingsUsd: 0,
          records: 1,
          unpricedRecords: 0,
        },
      ],
      projects: {},
      agents: {
        "host-a:agent-big": {
          serverId: "host-a",
          id: "agent-big",
          title: "Big run",
          provider: "codex",
          project: "proj-1",
          workspace: null,
          parentId: null,
          archived: false,
        },
      },
      sources: [],
      pricing: { status: "fresh", fetchedAt: null, knownModels: 0 },
      scanDurationMs: 1,
    };

    const rows = projectAgents(summary, ALL_PROVIDERS, NO_FILTER, "proj-1", "cost");
    expect(rows.map((r) => [r.agentId, r.title, r.costUsd])).toEqual([
      ["agent-big", "Big run", 5],
      ["agent-small", null, 1],
    ]);
  });
});
