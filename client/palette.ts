import type { PluginTheme } from "@getpaseo/plugin";
import type { ActivityKind } from "../shared/activity.js";
import type { QuotaProvider } from "../shared/contracts/quota.js";
import type { DaypartId } from "./dayparts.js";
import { isDarkColor } from "./glass.js";
import { roles } from "./scale.js";

const blue = "#2563eb";
const teal = "#0d9488";
const mint = "#2dd4bf";
const terracotta = "#d97757";
const lavender = "#8c7bd1";
const steel = "#5b9bbd";

export function providerColors(theme: PluginTheme): Record<QuotaProvider, string> {
  const { foreground, muted } = roles(theme);
  return {
    codex: foreground,
    claude: terracotta,
    grok: muted,
    cursor: "#8b8b8b",
    opencode: steel,
    antigravity: lavender,
    pi: "#4d9f8a",
    muse: "#0866ff",
    copilot: "#8534f3",
    omp: "#d646b0",
    kilo: "#e7af36",
    "mistral-vibe": "#fa500f",
  };
}

export const PROJECT_PALETTE = [
  "#2a9d8f", terracotta, lavender, "#d49b35", "#c95d84",
  steel, "#65a34e", "#e06d53", "#4f7cac", "#b5835a",
] as const;

export const EXTRA_ACCOUNT_HUES = [
  teal.toUpperCase(), blue.toUpperCase(), "#D97706", "#E11D48", "#059669", "#7C3AED",
] as const;

export const DAYPART_COLORS: Readonly<Record<DaypartId, string>> = {
  morning: "#e8b22e",
  afternoon: "#3b9ae1",
  evening: "#e06c4d",
  night: "#534fb5",
};

interface ChartPalette {
  readonly activity: Readonly<Record<ActivityKind, string>>;
  readonly peak: { readonly bar: string; readonly icon: string; readonly badgeBg: string };
  readonly lowest: ChartPalette["peak"];
}

const light: ChartPalette = {
  activity: { tool: blue, skill: "#9333ea", mcp: teal, subagent: "#ea580c" },
  peak: { bar: "#d48806", icon: "#9a5504", badgeBg: "rgba(212, 136, 6, 0.16)" },
  lowest: { bar: "#178577", icon: "#0d6b61", badgeBg: "rgba(23, 133, 119, 0.15)" },
};

const dark: ChartPalette = {
  activity: { tool: "#60a5fa", skill: "#c084fc", mcp: mint, subagent: "#fb923c" },
  peak: { bar: "#eab308", icon: "#fbbf24", badgeBg: "rgba(251, 191, 36, 0.18)" },
  lowest: { bar: mint, icon: "#5eead4", badgeBg: "rgba(45, 212, 191, 0.18)" },
};

export function chartPalette(theme: PluginTheme): ChartPalette {
  return isDarkColor(roles(theme).background) ? dark : light;
}
