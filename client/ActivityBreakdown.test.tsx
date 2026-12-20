/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActivitySummary } from "./activity.js";
import { ActivityBreakdownTable, ActivityKindSummary } from "./ActivityBreakdown.js";

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
}));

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

const sampleSummary: ActivitySummary = {
  available: true,
  totalCalls: 25,
  totalErrors: 3,
  totalEstInputTokens: 1_500,
  totalEstOutputTokens: 18_500,
  totalEstTokens: 20_000,
  byKind: {
    tool: {
      kind: "tool",
      calls: 15,
      errors: 2,
      share: 0.6,
      estInputTokens: 1_000,
      estOutputTokens: 3_000,
      estTokens: 4_000,
      tokenShare: 0.2,
    },
    skill: {
      kind: "skill",
      calls: 6,
      errors: 0,
      share: 0.24,
      estInputTokens: 100,
      estOutputTokens: 3_900,
      estTokens: 4_000,
      tokenShare: 0.2,
    },
    mcp: {
      kind: "mcp",
      calls: 3,
      errors: 1,
      share: 0.12,
      estInputTokens: 400,
      estOutputTokens: 11_600,
      estTokens: 12_000,
      tokenShare: 0.6,
    },
    subagent: {
      kind: "subagent",
      calls: 1,
      errors: 0,
      share: 0.04,
      estInputTokens: 0,
      estOutputTokens: 0,
      estTokens: 0,
      tokenShare: 0,
    },
  },
  rows: [
    {
      key: "tool::Bash",
      kind: "tool",
      namespace: null,
      name: "Bash",
      displayName: "Bash",
      calls: 15,
      errors: 2,
      errorRate: 2 / 15,
      share: 0.6,
      estInputTokens: 1_000,
      estOutputTokens: 3_000,
      estTokens: 4_000,
      tokenShare: 0.2,
      avgDurationMs: 1200,
      providers: ["claude"],
      machines: ["host-a"],
    },
    {
      key: "skill::brainstorming",
      kind: "skill",
      namespace: null,
      name: "brainstorming",
      displayName: "brainstorming",
      calls: 6,
      errors: 0,
      errorRate: 0,
      share: 0.24,
      estInputTokens: 100,
      estOutputTokens: 3_900,
      estTokens: 4_000,
      tokenShare: 0.2,
      avgDurationMs: null,
      providers: ["claude"],
      machines: ["host-a"],
    },
    {
      key: "mcp:paseo:list_agents",
      kind: "mcp",
      namespace: "paseo",
      name: "list_agents",
      displayName: "paseo / list_agents",
      calls: 3,
      errors: 1,
      errorRate: 1 / 3,
      share: 0.12,
      estInputTokens: 400,
      estOutputTokens: 11_600,
      estTokens: 12_000,
      tokenShare: 0.6,
      avgDurationMs: null,
      providers: ["antigravity"],
      machines: ["host-a"],
    },
  ],
};

afterEach(cleanup);

describe("ActivityBreakdownTable and ActivityKindSummary", () => {
  it("renders ranked activity rows, estimated tokens, and switches category and sort controls", () => {
    const onKindFilterChange = vi.fn();
    render(
      <ActivityBreakdownTable
        theme={theme}
        compact={false}
        summary={sampleSummary}
        kindFilter="all"
        onKindFilterChange={onKindFilterChange}
        modelFiltered
      />,
    );

    expect(screen.getByText("Bash")).toBeTruthy();
    expect(screen.getByText("brainstorming")).toBeTruthy();
    expect(screen.getByText("paseo / list_agents")).toBeTruthy();
    expect(screen.getByText("~12K")).toBeTruthy();
    expect(screen.getByText(/~1K in \/ ~3K out/)).toBeTruthy();
    expect(screen.getByText("Not filtered by model.")).toBeTruthy();

    // Switching sort to ~Tokens promotes the highest-token row (paseo / list_agents: ~12K) first.
    const sortTokensTab = screen.getByRole("tab", { name: "~Tokens" });
    fireEvent.click(sortTokensTab);
    const bodyText = document.body.textContent ?? "";
    expect(bodyText.indexOf("paseo / list_agents")).toBeLessThan(bodyText.indexOf("Bash"));

    fireEvent.click(screen.getByText("Skills"));
    expect(onKindFilterChange).toHaveBeenCalledWith("skill");
  });

  it("renders category summary in calls and tokens mode and toggles selection on click", () => {
    const onSelectKind = vi.fn();
    const { rerender } = render(
      <ActivityKindSummary
        theme={theme}
        summary={sampleSummary}
        activeKind="all"
        onSelectKind={onSelectKind}
      />,
    );

    expect(screen.getByText("By category")).toBeTruthy();
    expect(screen.getByText(/~20K tok/)).toBeTruthy();
    fireEvent.click(screen.getByText("MCP"));
    expect(onSelectKind).toHaveBeenCalledWith("mcp");

    rerender(
      <ActivityKindSummary
        theme={theme}
        summary={sampleSummary}
        activeKind="all"
        onSelectKind={onSelectKind}
        sortBy="tokens"
      />,
    );
    expect(screen.getByText(/~20K est\. tokens/)).toBeTruthy();
    expect(screen.getByText("~12K · 60.0%")).toBeTruthy();
  });
});
