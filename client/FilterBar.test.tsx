/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, render, screen } from "@testing-library/react";
import { Text } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FilterBar, offersModels } from "./FilterBar.js";
import type { ScreenFilter } from "./screenFilter.js";

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
  TextInput: () => null,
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

const emptyFilter: ScreenFilter = { providers: [], machines: [], models: [], projects: [] };
const twoModelsSummary = {
  buckets: [
    {
      serverId: "host-a",
      bucket: "2026-11-28T10",
      provider: "claude" as const,
      model: "claude-sonnet-4-5",
      project: "alpha",
      totals: {
        uncachedInputTokens: 100,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      },
      costUsd: 0.1,
      categoryCostUsd: { input: 0.05, cacheRead: 0, cacheWrite: 0, output: 0.05 },
      cacheSavingsUsd: 0,
      records: 1,
      unpricedRecords: 0,
    },
    {
      serverId: "host-a",
      bucket: "2026-11-28T11",
      provider: "codex" as const,
      model: "gpt-5",
      project: "alpha",
      totals: {
        uncachedInputTokens: 100,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      },
      costUsd: 0.05,
      categoryCostUsd: { input: 0.02, cacheRead: 0, cacheWrite: 0, output: 0.03 },
      cacheSavingsUsd: 0,
      records: 1,
      unpricedRecords: 0,
    },
  ],
  projects: {},
};

afterEach(cleanup);

describe("FilterBar and offersModels", () => {
  it("detects when model filtering offers a real choice", () => {
    expect(offersModels(undefined, emptyFilter)).toBe(false);
    expect(offersModels({ buckets: [], projects: {} }, emptyFilter)).toBe(false);
    expect(offersModels({ buckets: [twoModelsSummary.buckets[0]!], projects: {} }, emptyFilter)).toBe(
      false,
    );
    expect(offersModels(twoModelsSummary, emptyFilter)).toBe(true);
    expect(
      offersModels({ buckets: [], projects: {} }, { ...emptyFilter, models: ["gpt-5"] }),
    ).toBe(true);
  });

  it("returns null when neither machines nor models should render", () => {
    const { container } = render(
      <FilterBar
        theme={theme}
        machines={null}
        summary={twoModelsSummary}
        filter={emptyFilter}
        labelOf={(_, value) => value}
        onChange={vi.fn()}
        showModels={false}
      />,
    );
    expect(container.textContent).toBe("");
  });

  it("renders machine filter alone when showModels is false, and renders models when showModels is true", () => {
    const { rerender } = render(
      <FilterBar
        theme={theme}
        machines={<Text>MachinesSlot</Text>}
        summary={twoModelsSummary}
        filter={emptyFilter}
        labelOf={(_, value) => value}
        onChange={vi.fn()}
        showModels={false}
      />,
    );
    expect(screen.getByText("MachinesSlot")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Filter models" })).toBeNull();

    rerender(
      <FilterBar
        theme={theme}
        machines={null}
        summary={twoModelsSummary}
        filter={emptyFilter}
        labelOf={(_, value) => value}
        onChange={vi.fn()}
        showModels
      />,
    );
    expect(screen.getByRole("button", { name: "Filter models" })).toBeTruthy();
  });
});
