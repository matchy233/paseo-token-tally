/** @vitest-environment jsdom */
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import type { PluginAgentPanelProps, PluginClientContext } from "@getpaseo/plugin/client";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, expect, it, vi } from "vitest";
import contribute from "../index.client.js";
import { AgentUsagePanel } from "./AgentUsagePanel.js";
import { shows } from "./screen.fixtures.js";
import { theme } from "./theme.fixtures.js";

type Shown = Pick<
  PluginAgentSnapshot,
  "title" | "provider" | "model" | "lastUsage" | "sessionMetrics"
>;

/** The host's side of the panel: its agent and the plugin's device settings. */
const host = vi.hoisted(() => ({
  settings: { status: "ready", values: { maskEmails: false }, revision: "1" },
  agent: null as unknown,
  listeners: new Set<() => void>(),
}));

vi.mock("@getpaseo/plugin/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAgent: (_: string, selector: (agent: unknown) => unknown) => {
    const agent = useSyncExternalStore(
      (listener) => {
        host.listeners.add(listener);
        return () => host.listeners.delete(listener);
      },
      () => host.agent,
    );
    return agent ? selector(agent) : null;
  },
  useSettings: () => host.settings,
}));

function publish(shown: Partial<Shown>) {
  host.agent = {
    title: "Fix the parser",
    provider: "claude",
    model: "claude-sonnet-4-5",
    lastUsage: null,
    sessionMetrics: [],
    ...shown,
  } satisfies Shown;
  act(() => host.listeners.forEach((listener) => listener()));
}

function openPanel(shown?: Partial<Shown>, { status = "ready", maskEmails = false } = {}) {
  host.settings = { status, values: { maskEmails }, revision: "1" };
  host.agent = null;
  if (shown) publish(shown);
  const props = { theme, layout: { compact: true, platform: "web" }, params: { agentId: "a" } };
  render(<AgentUsagePanel {...(props as unknown as PluginAgentPanelProps)} />);
}

const text = () => document.body.textContent ?? "";

/** Each row reads as its label followed by its figure. */
function expectRows(rows: Record<string, string>) {
  for (const [label, figure] of Object.entries(rows)) {
    expect(screen.getByText(label).parentElement?.textContent).toBe(`${label}${figure}`);
  }
}

afterEach(cleanup);

it.each<[string, Partial<Shown>, Record<string, string>, RegExp]>([
  [
    "the latest tokens, the reported cost and the session metrics",
    {
      lastUsage: {
        inputTokens: 1_500,
        cachedInputTokens: 0,
        outputTokens: 320,
        totalCostUsd: 1.234,
      },
      sessionMetrics: [{ label: "Tool calls", value: "7" }],
    },
    {
      Input: "1.50K",
      "Cached input": "0",
      Output: "320",
      "Reported cost": "$1.23",
      "Tool calls": "7",
    },
    /No usage reported yet/,
  ],
  [
    "no zeros a provider fills in for figures it does not have",
    {
      lastUsage: {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        totalCostUsd: 0,
        contextWindowMaxTokens: 128_000,
      },
    },
    { "Window size": "128K tokens" },
    /\$|Input|Output|%/,
  ],
  [
    "a cost below a cent without rounding it to zero",
    { lastUsage: { totalCostUsd: 0.0042 } },
    { "Reported cost": "$0.0042" },
    /Input|Output/,
  ],
  [
    "that a cost is next to nothing",
    { lastUsage: { totalCostUsd: 0.000004 } },
    { "Reported cost": "<$0.0001" },
    /Input|Output/,
  ],
  [
    "a cost once when the provider's metrics already carry it",
    { lastUsage: { totalCostUsd: 2.5 }, sessionMetrics: [{ label: "cost", value: "$2.50" }] },
    { cost: "$2.50" },
    /Reported cost/,
  ],
])("shows %s", (_, shown, rows, absent) => {
  openPanel(shown);
  shows("Fix the parser", "claude · claude-sonnet-4-5");
  expectRows(rows);
  expect(text()).not.toMatch(absent);
});

it("shows how full the context window is", () => {
  openPanel({
    model: null,
    lastUsage: { contextWindowUsedTokens: 50_000, contextWindowMaxTokens: 200_000 },
  });
  shows("claude");
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
  expect(text()).toContain("50K of 200K tokens");
});

it("drops older tokens once a running turn reports only its context", () => {
  openPanel({ lastUsage: { inputTokens: 1_000, outputTokens: 10 } });
  expectRows({ Input: "1K" });
  expect(screen.queryByRole("progressbar")).toBeNull();
  publish({ lastUsage: { contextWindowUsedTokens: 12_000 } });
  expectRows({ "In use": "12K tokens" });
  expect(text()).not.toContain("Input");
});

it("says that nothing is reported, or that there is no agent, instead of showing zeros", () => {
  openPanel({});
  expect(text()).toContain("No usage reported yet");
  expect(text()).not.toMatch(/\$|Input|Output|Context window|Session/);
  cleanup();
  openPanel();
  expect(text()).toContain("This agent is unavailable");
});

it.each([
  ["is on", { maskEmails: true }],
  ["still loads", { status: "loading" }],
])("masks email addresses while that setting %s", (_, settings) => {
  openPanel(
    {
      title: "Reply to dana@example.com",
      sessionMetrics: [{ label: "Account", value: "sam@example.com" }],
    },
    settings,
  );
  expect(document.body.innerHTML).not.toContain("@example.com");
});

it("is opened by a command of its agent, and both are gone once the plugin unloads", () => {
  const added = new Map<string, Record<string, unknown>>();
  const client = new Proxy({} as PluginClientContext, {
    get: (_, method: string) => (contribution: { id: string }) => {
      const key = `${method}:${contribution.id}`;
      added.set(key, contribution);
      return () => added.delete(key);
    },
  });
  const unload = contribute(client) as () => void;
  expect(added.get("addAgentPanel:agent-usage")?.["Component"]).toBe(AgentUsagePanel);
  const command = added.get("addCommandCenterItem:open-agent-usage") as {
    context: string;
    onSelect(input: unknown): void;
  };
  expect(command.context).toBe("agent");
  const open = vi.fn();
  command.onSelect({ agent: { id: "agent-9" }, workspaceLayout: { open } });
  expect(open).toHaveBeenCalledWith({ panelId: "agent-usage", params: { agentId: "agent-9" } });

  unload();
  expect(added.size).toBe(0);
});
