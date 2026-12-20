/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UsageAccessSettings } from "../shared/usageAccessSettings.js";
import { UsageAccessGate } from "./UsageAccessPrompt.js";

vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: () => null }));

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

const allowed = {
  codex: true,
  claude: true,
  grok: true,
  cursor: true,
  opencode: true,
  antigravity: true,
  pi: true,
  muse: true,
  copilot: true,
  omp: true,
  kilo: true,
  hermes: true,
  lmstudio: true,
};

function readyState(save = vi.fn(async () => true)) {
  return {
    status: "ready" as const,
    values: { answered: false, allowed } satisfies UsageAccessSettings,
    revision: "r1",
    saving: false,
    saveError: null,
    save,
    reset: vi.fn(async () => true),
    reload: vi.fn(async () => {}),
  };
}

afterEach(() => {
  cleanup();
});

describe("UsageAccessGate", () => {
  it("asks which agents to allow and saves the selected answer", async () => {
    const save = vi.fn(async () => true);
    render(<UsageAccessGate theme={theme} settings={readyState(save)} />);
    expect(screen.getByText("Show agent usage?")).toBeTruthy();
    expect(screen.getAllByRole("switch")).toHaveLength(13);

    fireEvent.click(screen.getByRole("switch", { name: "Claude Code" }));
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));

    expect(save).toHaveBeenCalledWith(
      {
        answered: true,
        allowed: { ...allowed, claude: false },
      },
      "r1",
    );
  });

  it("denies every agent on Don't allow", () => {
    const save = vi.fn(async () => true);
    render(<UsageAccessGate theme={theme} settings={readyState(save)} />);
    fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
    expect(save).toHaveBeenCalledWith(
      {
        answered: true,
        allowed: {
          codex: false,
          claude: false,
          grok: false,
          cursor: false,
          opencode: false,
          antigravity: false,
          pi: false,
          muse: false,
          copilot: false,
          omp: false,
          kilo: false,
          hermes: false,
          lmstudio: false,
        },
      },
      "r1",
    );
  });

  it("disables Allow when every agent is off", () => {
    render(<UsageAccessGate theme={theme} settings={readyState()} />);
    for (const toggle of screen.getAllByRole("switch")) fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Allow" }).hasAttribute("disabled")).toBe(true);
  });

  it("shows a retry action for unreadable settings", () => {
    const reload = vi.fn(async () => {});
    render(
      <UsageAccessGate
        theme={theme}
        settings={{
          status: "error",
          error: "offline",
          saving: false,
          saveError: null,
          save: vi.fn(async () => true),
          reset: vi.fn(async () => true),
          reload,
        }}
      />,
    );
    expect(screen.getByText(/Couldn't read usage access settings: offline/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(reload).toHaveBeenCalled();
  });
});
