// @vitest-environment jsdom
import type { PluginAgentSnapshot, PluginTheme } from "@getpaseo/plugin";
import type { PluginAgentPanelProps, PluginClientContext } from "@getpaseo/plugin/client";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import contribute from "../index.client.js";
import { AgentUsagePanel } from "./AgentUsagePanel.js";

/** The host's side of the panel: its agent snapshots and the plugin's device settings. */
const host = vi.hoisted(() => {
  const agents = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  return {
    maskEmails: false,
    settingsStatus: "ready",
    agents,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish(id: string, agent: unknown) {
      agents.set(id, agent);
      for (const listener of listeners) listener();
    },
  };
});

vi.mock("@getpaseo/plugin/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAgent: (id: string, selector: (agent: unknown) => unknown) => {
    const agent = useSyncExternalStore(host.subscribe, () => host.agents.get(id));
    return agent ? selector(agent) : null;
  },
  useSettings: () => ({
    status: host.settingsStatus,
    values: { maskEmails: host.maskEmails },
    revision: "1",
  }),
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
  Modal: () => null,
  ScrollView: () => null,
  SidebarRow: () => null,
  TextInput: () => null,
}));

const theme = {
  colors: {
    foreground: "#111111",
    foregroundMuted: "#666666",
    border: "#dddddd",
    surface0: "#ffffff",
    surface1: "#f5f5f5",
    surface2: "#eeeeee",
    statusSuccess: "#00aa00",
    statusWarning: "#aa8800",
    statusDanger: "#aa0000",
  },
} as unknown as PluginTheme;

type Shown = Pick<PluginAgentSnapshot, "title" | "provider" | "model" | "lastUsage" | "sessionMetrics">;

function agent(overrides: Partial<Shown> = {}): Shown {
  return {
    title: "Fix the parser",
    provider: "claude",
    model: "claude-sonnet-4-5",
    lastUsage: null,
    sessionMetrics: [],
    ...overrides,
  };
}

function openPanel(snapshot: Shown | null) {
  if (snapshot) host.agents.set("agent-1", snapshot);
  const props = {
    theme,
    layout: { compact: true, platform: "web" },
    params: { agentId: "agent-1" },
  } as unknown as PluginAgentPanelProps;
  return render(<AgentUsagePanel {...props} />);
}

const text = () => document.body.textContent ?? "";
/** A figure row as read on screen: its label followed by its value. */
const row = (label: string) => screen.getByText(label).parentElement?.textContent;

afterEach(() => {
  cleanup();
  host.agents.clear();
  host.maskEmails = false;
  host.settingsStatus = "ready";
});

describe("Agent usage panel", () => {
  it("shows the context window, the latest tokens, the reported cost and the session metrics", () => {
    openPanel(
      agent({
        lastUsage: {
          inputTokens: 1_500,
          cachedInputTokens: 0,
          outputTokens: 320,
          totalCostUsd: 1.234,
          contextWindowUsedTokens: 50_000,
          contextWindowMaxTokens: 200_000,
        },
        sessionMetrics: [{ label: "Tool calls", value: "7" }],
      }),
    );

    expect(screen.getByText("Fix the parser")).toBeTruthy();
    expect(screen.getByText("claude · claude-sonnet-4-5")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
    expect(text()).toContain("50K of 200K tokens");
    expect(row("Input")).toBe("Input1.50K");
    expect(row("Cached input")).toBe("Cached input0");
    expect(row("Output")).toBe("Output320");
    expect(row("Reported cost")).toBe("Reported cost$1.23");
    expect(row("Tool calls")).toBe("Tool calls7");
    expect(text()).not.toContain("No usage reported yet");
  });

  it("follows the agent: a running turn that reports only context drops the older tokens", () => {
    openPanel(agent({ lastUsage: { inputTokens: 1_000, outputTokens: 10 } }));
    expect(row("Input")).toBe("Input1K");
    expect(screen.queryByRole("progressbar")).toBeNull();

    act(() =>
      host.publish("agent-1", agent({ lastUsage: { contextWindowUsedTokens: 12_000 } })),
    );

    expect(row("In use")).toBe("In use12K tokens");
    expect(text()).not.toContain("Input");
  });

  it("says that nothing is reported instead of showing zeros", () => {
    openPanel(agent());

    expect(text()).toContain("No usage reported yet");
    expect(text()).not.toMatch(/\$|Input|Output|Context window|Session/);
  });

  it("hides the zeros a provider fills in for figures it does not have", () => {
    openPanel(
      agent({
        provider: "pi",
        model: null,
        lastUsage: {
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          totalCostUsd: 0,
          contextWindowMaxTokens: 128_000,
        },
      }),
    );

    expect(screen.getByText("pi")).toBeTruthy();
    expect(row("Window size")).toBe("Window size128K tokens");
    expect(text()).not.toMatch(/\$|Input|Output|%/);
  });

  it("shows a cost below a cent without rounding it to zero", () => {
    openPanel(agent({ lastUsage: { totalCostUsd: 0.0042 } }));
    expect(row("Reported cost")).toBe("Reported cost$0.0042");

    act(() => host.publish("agent-1", agent({ lastUsage: { totalCostUsd: 0.000004 } })));
    expect(row("Reported cost")).toBe("Reported cost<$0.0001");
  });

  it("shows one cost when the provider's metrics already carry it", () => {
    openPanel(
      agent({
        lastUsage: { totalCostUsd: 2.5 },
        sessionMetrics: [{ label: "cost", value: "$2.50" }],
      }),
    );

    expect(row("cost")).toBe("cost$2.50");
    expect(text()).not.toContain("Reported cost");
  });

  it("masks email addresses when the email setting is on", () => {
    host.maskEmails = true;
    openPanel(
      agent({
        title: "Reply to dana@example.com",
        sessionMetrics: [{ label: "Account", value: "sam@example.com" }],
      }),
    );

    expect(document.body.innerHTML).not.toContain("dana@example.com");
    expect(document.body.innerHTML).not.toContain("sam@example.com");
  });

  it("keeps email addresses masked while the email setting is still loading", () => {
    host.settingsStatus = "loading";
    openPanel(agent({ sessionMetrics: [{ label: "Account", value: "sam@example.com" }] }));

    expect(document.body.innerHTML).not.toContain("sam@example.com");
  });

  it("says when the agent is unavailable", () => {
    openPanel(null);
    expect(text()).toContain("This agent is unavailable");
  });
});

describe("Agent usage contribution", () => {
  it("adds only an on-demand panel and agent command, and removes them on unload", () => {
    const added = new Map<string, Record<string, unknown>>();
    const client = new Proxy({} as PluginClientContext, {
      get: (_, method: string) => (contribution: { id: string }) => {
        const key = `${method}:${contribution.id}`;
        added.set(key, contribution);
        return () => added.delete(key);
      },
    });

    const unload = contribute(client) as () => void;
    const panel = added.get("addAgentPanel:agent-usage");
    const command = added.get("addCommandCenterItem:open-agent-usage") as {
      context: string;
      onSelect(input: unknown): void;
    };
    expect(panel?.["Component"]).toBe(AgentUsagePanel);
    expect(command.context).toBe("agent");

    const open = vi.fn();
    command.onSelect({ agent: { id: "agent-9" }, workspaceLayout: { open } });
    expect(open).toHaveBeenCalledWith({ panelId: "agent-usage", params: { agentId: "agent-9" } });

    unload();
    expect(added.size).toBe(0);
  });
});
