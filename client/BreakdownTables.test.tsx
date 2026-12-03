/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelTotals } from "./aggregate.js";
import type { ProjectRow } from "./breakdown.js";
import { ModelBreakdownTable, ProjectTable } from "./BreakdownTables.js";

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

const sampleModels: readonly ModelTotals[] = [
  {
    provider: "claude",
    model: "claude-sonnet-4-5",
    costUsd: 120,
    costShare: 0.8,
    totalTokens: 1_500_000,
    tokenShare: 0.75,
    unpriced: false,
    unpricedTokens: 0,
  },
  {
    provider: "codex",
    model: "custom-unpriced",
    costUsd: 0,
    costShare: 0,
    totalTokens: 500_000,
    tokenShare: 0.25,
    unpriced: true,
    unpricedTokens: 500_000,
  },
];

const sampleProjects: readonly ProjectRow[] = Array.from({ length: 6 }, (_, index) => ({
  key: `proj-${index + 1}`,
  name: `project-name-${index + 1}`,
  costUsd: (6 - index) * 20,
  costShare: (6 - index) / 21,
  totalTokens: (6 - index) * 100_000,
  tokenShare: (6 - index) / 21,
  agents: index + 1,
  sessions: (index + 1) * 2,
  machines:
    index === 0
      ? [
          { serverId: "host-a", root: "/work/proj-1", costUsd: 80, totalTokens: 400_000 },
          { serverId: "host-b", root: "/srv/proj-1", costUsd: 40, totalTokens: 200_000 },
        ]
      : [{ serverId: "host-a", root: "/work/other", costUsd: (6 - index) * 20, totalTokens: (6 - index) * 100_000 }],
}));

const machines = [
  { serverId: "host-a", label: "workstation-a" },
  { serverId: "host-b", label: "laptop-wsl" },
] as const;

afterEach(cleanup);

describe("ModelBreakdownTable", () => {
  it("renders wide headers including Share and opens details on row press", () => {
    const onOpenModel = vi.fn();
    render(
      <ModelBreakdownTable
        theme={theme}
        compact={false}
        metric="cost"
        models={sampleModels}
        onOpenModel={onOpenModel}
      />,
    );

    expect(screen.getByText("Model")).toBeTruthy();
    expect(screen.getByText("Cost")).toBeTruthy();
    expect(screen.getByText("Share")).toBeTruthy();
    expect(screen.getByText("Tokens")).toBeTruthy();
    expect(screen.getByText("Unpriced")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "claude-sonnet-4-5" }));
    expect(onOpenModel).toHaveBeenCalledWith("claude:claude-sonnet-4-5");
  });

  it("renders a single stacked figure header on narrow/compact widths for both metrics", () => {
    const { rerender } = render(
      <ModelBreakdownTable theme={theme} compact metric="cost" models={sampleModels} />,
    );
    expect(screen.getByText("Cost")).toBeTruthy();
    expect(screen.queryByText("Share")).toBeNull();
    expect(screen.queryByText("Tokens")).toBeNull();
    expect(screen.getByText("$120.00")).toBeTruthy();
    expect(screen.getByText("1.50M")).toBeTruthy();

    rerender(<ModelBreakdownTable theme={theme} compact metric="tokens" models={sampleModels} />);
    expect(screen.getByText("Tokens")).toBeTruthy();
    expect(screen.queryByText("Cost")).toBeNull();
    expect(screen.getByText("Unpriced")).toBeTruthy();
  });

  it("renders empty state when there are no models", () => {
    render(<ModelBreakdownTable theme={theme} compact={false} metric="cost" models={[]} />);
    expect(screen.getByText("No activity in this window.")).toBeTruthy();
  });
});

describe("ProjectTable", () => {
  it("paginates 6 projects at 5 per page and expands multi-machine rows cleanly", () => {
    const onPageChange = vi.fn();
    const onPageSizeChange = vi.fn();
    const onOpenProject = vi.fn();

    render(
      <ProjectTable
        theme={theme}
        compact
        metric="cost"
        projects={sampleProjects}
        machines={machines}
        paging={{ page: 1, pageSize: 5, onPageChange, onPageSizeChange }}
        onOpenProject={onOpenProject}
      />,
    );

    expect(screen.getByText("Showing 1\u20135 of 6")).toBeTruthy();
    expect(screen.getByText("project-name-1")).toBeTruthy();
    expect(screen.queryByText("project-name-6")).toBeNull();

    // Expand multi-machine breakdown without opening the project dialog.
    fireEvent.click(screen.getByRole("button", { name: "Show machines for project-name-1" }));
    expect(onOpenProject).not.toHaveBeenCalled();
    expect(screen.getByText("/work/proj-1")).toBeTruthy();
    expect(screen.getByText("/srv/proj-1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Hide machines for project-name-1" }));
    expect(screen.queryByText("/work/proj-1")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "project-name-2" }));
    expect(onOpenProject).toHaveBeenCalledWith("proj-2");
  });
});
