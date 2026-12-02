// @vitest-environment jsdom
import type { PluginTheme } from "@getpaseo/plugin";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelTotals, UsageMetric, UsageOverview as Overview } from "./aggregate.js";
import type { ProjectRow } from "./breakdown.js";
import { UsageOverview } from "./UsageOverview.js";
import type { BreakdownView } from "./usagePreferences.js";

const platformState = vi.hoisted(() => ({ drawsSvgImages: true }));

vi.mock("./platform.js", () => ({
  get drawsSvgImages() {
    return platformState.drawsSvgImages;
  },
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: ({ icon, name }: { icon?: { svg: string }; name?: string }) => (
    <span data-testid={icon ? "svg-icon" : `icon-${name ?? "unknown"}`} data-svg={icon?.svg} />
  ),
  Modal: Object.assign(
    ({ open, title, children }: { open?: boolean; title?: string; children?: ReactNode }) =>
      open ? (
        <div role="dialog" aria-label={title}>
          {children}
        </div>
      ) : null,
    { Content: ({ children }: { children?: ReactNode }) => children },
  ),
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TextInput: () => null,
}));

const THEME: PluginTheme = {
  colors: {
    surface0: "#141414",
    surface1: "#1c1c1c",
    surface2: "#262626",
    border: "#2e2e2e",
    foreground: "#ededed",
    foregroundMuted: "#8f8f8f",
    accent: "#3b82f6",
    accentForeground: "#ffffff",
    statusSuccess: "#22c55e",
    statusWarning: "#f59e0b",
    statusDanger: "#ef4444",
  },
};

function makeModels(count: number): ModelTotals[] {
  return Array.from({ length: count }, (_, index) => {
    const costUsd = (count - index) * 10;
    return {
      provider: index % 2 === 0 ? "claude" : "codex",
      model: `model-${index + 1}`,
      costUsd,
      totalTokens: costUsd * 1_000,
      costShare: 0.1,
      tokenShare: 0.1,
      unpriced: false,
      unpricedTokens: 0,
    };
  });
}

const UNPRICED_MODEL: ModelTotals = {
  provider: "claude",
  model: "custom-unpriced",
  costUsd: 0,
  totalTokens: 50_000,
  costShare: 0,
  tokenShare: 0.05,
  unpriced: true,
  unpricedTokens: 50_000,
};

function makeProjects(count: number, zeroCost = false): ProjectRow[] {
  return Array.from({ length: count }, (_, index) => {
    const costUsd = zeroCost ? 0 : (count - index) * 15;
    const totalTokens = (count - index) * 10_000;
    return {
      key: `proj-${index + 1}`,
      name: `project-${index + 1}`,
      costUsd,
      totalTokens,
      costShare: zeroCost ? 0 : 0.2,
      tokenShare: 0.2,
      agents: 2,
      sessions: 3,
      machines: [
        { serverId: "local", root: `/local/${index + 1}`, costUsd: costUsd / 2, totalTokens: totalTokens / 2 },
        { serverId: "remote", root: `/remote/${index + 1}`, costUsd: costUsd / 2, totalTokens: totalTokens / 2 },
      ],
    };
  });
}

function makeOverview(models: readonly ModelTotals[]): Overview {
  const costUsd = models.reduce((sum, entry) => sum + entry.costUsd, 0);
  const totalTokens = models.reduce((sum, entry) => sum + entry.totalTokens, 0);
  return {
    costUsd,
    totalTokens,
    uncachedInputTokens: totalTokens * 0.4,
    cachedInputTokens: totalTokens * 0.4,
    cacheCreationTokens: totalTokens * 0.1,
    outputTokens: totalTokens * 0.1,
    cacheSavingsUsd: costUsd * 0.2,
    categoryCost: { input: costUsd * 0.3, cacheRead: costUsd * 0.2, cacheWrite: costUsd * 0.2, output: costUsd * 0.3 },
    records: models.length * 4,
    unpricedRecords: models.filter((entry) => entry.unpriced).length,
    sessions: 4,
    providers: [
      {
        provider: "claude",
        costUsd,
        totalTokens,
        costShare: costUsd > 0 ? 1 : 0,
        tokenShare: totalTokens > 0 ? 1 : 0,
        sessions: 4,
      },
    ],
    models,
    periods: [
      {
        period: "2026-12-01",
        costUsd,
        totalTokens,
        byProvider: { claude: { costUsd, totalTokens } },
      },
    ],
  };
}

function Harness({
  compact = false,
  initialView = "model",
  metric = "cost",
  models = makeModels(2),
  projects = makeProjects(2),
}: {
  readonly compact?: boolean;
  readonly initialView?: BreakdownView;
  readonly metric?: UsageMetric;
  readonly models?: readonly ModelTotals[];
  readonly projects?: readonly ProjectRow[];
}) {
  const [breakdown, setBreakdown] = useState<BreakdownView>(initialView);
  const overview = makeOverview(models);
  return (
    <UsageOverview
      theme={THEME}
      compact={compact}
      overview={overview}
      projects={projects}
      machines={[
        { serverId: "local", label: "Local" },
        { serverId: "remote", label: "Remote" },
      ]}
      metric={metric}
      resolution="day"
      range="7d"
      filter={{ machines: [], providers: [], models: [], projects: [] }}
      pageSize={20}
      onPageSizeChange={vi.fn()}
      breakdown={breakdown}
      onBreakdownChange={setBreakdown}
      notices={[]}
      modelUsage={() => overview}
      projectUsage={() => overview}
    />
  );
}

function mockRingRect(ring: HTMLElement) {
  vi.spyOn(ring, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 184,
    bottom: 184,
    width: 184,
    height: 184,
    toJSON() {},
  });
}

afterEach(() => {
  platformState.drawsSvgImages = true;
  vi.restoreAllMocks();
  cleanup();
});

describe("Breakdown Donut layout and state persistence", () => {
  it("shows donut beside table on wide screens, uses accent project bars, and hides donut on Day", () => {
    render(<Harness compact={false} />);
    expect(screen.getByRole("img", { name: /Model share donut chart/i })).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "Breakdown display" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Project" }));
    expect(screen.getByRole("img", { name: /Project share donut chart/i })).toBeTruthy();
    const projectRow = screen.getByRole("button", { name: "project-1" });
    const barColors = Array.from(projectRow.querySelectorAll('[style*="background-color"]')).map(
      (node) => (node as HTMLElement).style.backgroundColor,
    );
    expect(barColors).toContain("rgb(59, 130, 246)");

    fireEvent.click(screen.getByRole("tab", { name: "Day" }));
    expect(screen.queryByRole("img", { name: /donut chart/i })).toBeNull();
  });

  it("preserves expanded project machine rows across compact Chart toggle and Tokens-to-Cost switches", () => {
    render(<Harness compact initialView="project" />);
    fireEvent.click(screen.getByRole("button", { name: "Show machines for project-1" }));
    expect(screen.getByRole("button", { name: "Hide machines for project-1" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Chart" }));
    expect(screen.getByRole("img", { name: /Project share donut chart/i })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Table" }));
    expect(screen.getByRole("button", { name: "Hide machines for project-1" })).toBeTruthy();

    cleanup();
    const zeroCostProjects = makeProjects(2, true);
    const { rerender } = render(
      <Harness compact={false} initialView="project" metric="tokens" projects={zeroCostProjects} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show machines for project-1" }));
    rerender(
      <Harness compact={false} initialView="project" metric="cost" projects={zeroCostProjects} />,
    );
    expect(screen.queryByRole("list", { name: "Project share breakdown" })).toBeNull();
    expect(screen.getByRole("button", { name: "Hide machines for project-1" })).toBeTruthy();
  });

  it("renders the native stacked fallback bar when SVG images are unsupported", () => {
    platformState.drawsSvgImages = false;
    render(<Harness compact={false} />);
    expect(screen.queryByRole("img", { name: /Model share donut chart/i })).toBeNull();
    expect(screen.getByRole("list", { name: "Model share breakdown" })).toBeTruthy();
  });
});

describe("Breakdown Donut interactions and Other highlight", () => {
  it("highlights Other rows bidirectionally without highlighting zero-cost unpriced rows", () => {
    const models = [...makeModels(8), UNPRICED_MODEL];
    render(<Harness compact={false} models={models} />);
    const ring = screen.getByRole("img", { name: /Model share donut chart/i });
    const legend = screen.getByRole("list", { name: "Model share breakdown" });
    const initialCenter = ring.textContent;

    const unpricedRow = screen.getByRole("button", { name: "custom-unpriced" });
    fireEvent.pointerEnter(unpricedRow, { pointerType: "mouse" });
    expect(ring.textContent).toBe(initialCenter);
    fireEvent.pointerLeave(unpricedRow, { pointerType: "mouse" });

    const otherLegend = within(legend).getByRole("listitem", { name: /Other \(2\)/ });
    fireEvent.pointerEnter(otherLegend, { pointerType: "mouse" });
    expect(ring.textContent).toContain("Other (2)");
    expect(getComputedStyle(screen.getByRole("button", { name: "model-7" })).backgroundColor).toBe(
      "rgb(28, 28, 28)",
    );
    expect(getComputedStyle(screen.getByRole("button", { name: "model-8" })).backgroundColor).toBe(
      "rgb(28, 28, 28)",
    );
    expect(
      getComputedStyle(screen.getByRole("button", { name: "custom-unpriced" })).backgroundColor,
    ).not.toBe("rgb(28, 28, 28)");

    fireEvent.pointerLeave(otherLegend, { pointerType: "mouse" });
    expect(getComputedStyle(screen.getByRole("button", { name: "model-7" })).backgroundColor).not.toBe(
      "rgb(28, 28, 28)",
    );
  });

  it("opens the clicked slice dialog, ignores center hole clicks, and guards stale pointer measurements", async () => {
    render(<Harness compact={false} />);
    const ring = screen.getByRole("img", { name: /Model share donut chart/i });
    mockRingRect(ring);
    expect(ring.getAttribute("tabindex")).toBe("-1");

    // 3 o'clock on the 184px ring hits the first slice (model-1, 66.7%)
    fireEvent.pointerMove(ring, { pointerType: "mouse", clientX: 162, clientY: 92 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(ring.textContent).toContain("model-1");

    // Clicking center hole clears without opening any dialog
    fireEvent.click(ring, { clientX: 92, clientY: 92 });
    expect(screen.queryByRole("dialog")).toBeNull();

    // Hover and click model-1 opens model-1 (never model-2)
    fireEvent.pointerMove(ring, { pointerType: "mouse", clientX: 162, clientY: 92 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    fireEvent.click(ring, { clientX: 162, clientY: 92 });
    expect(screen.getByRole("dialog", { name: "model-1" })).toBeTruthy();

    // Pointer leave before async measurement resolves must not restore highlight
    fireEvent.pointerMove(ring, { pointerType: "mouse", clientX: 162, clientY: 92 });
    fireEvent.pointerLeave(ring, { pointerType: "mouse" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(ring.textContent).toContain("Total cost");
  });

  it("requires two touch taps on a ring slice to open details and ignores touch pointerleave", () => {
    render(<Harness compact={false} />);
    const ring = screen.getByRole("img", { name: /Model share donut chart/i });
    mockRingRect(ring);

    fireEvent.pointerLeave(ring, { pointerType: "touch" });
    fireEvent.click(ring, { clientX: 162, clientY: 92, pointerType: "touch" });
    expect(ring.textContent).toContain("model-1");
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.pointerLeave(ring, { pointerType: "touch" });
    expect(ring.textContent).toContain("model-1");

    fireEvent.click(ring, { clientX: 162, clientY: 92, pointerType: "touch" });
    expect(screen.getByRole("dialog", { name: "model-1" })).toBeTruthy();
  });
});
