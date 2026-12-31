import type { PluginTheme } from "@getpaseo/plugin";

export const theme: PluginTheme = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f5f5f5",
    surface2: "#e8e8e8",
    border: "rgba(26, 26, 30, 0.06)",
    foreground: "#111111",
    foregroundMuted: "#666666",
    accent: "#6b4ce6",
    accentForeground: "#ffffff",
    statusSuccess: "#15803d",
    statusWarning: "#b45309",
    statusDanger: "#b91c1c",
  },
};

export const darkTheme: PluginTheme = {
  colors: {
    surface0: "#111318",
    surface1: "#181b22",
    surface2: "#222631",
    border: "rgba(250, 250, 250, 0.04)",
    foreground: "#f4f6fa",
    foregroundMuted: "#9aa3b2",
    accent: "#7c6bf5",
    accentForeground: "#ffffff",
    statusSuccess: "#4ade80",
    statusWarning: "#fbbf24",
    statusDanger: "#f87171",
  },
};
