import { existsSync, readdirSync } from "node:fs";
import * as NodePath from "node:path";
import { chromium, defineConfig } from "@playwright/test";

function findCachedWindowsChromium(): string | undefined {
  if (process.platform !== "win32") return undefined;
  const localAppData = process.env["LOCALAPPDATA"];
  if (!localAppData) return undefined;
  const cacheDir = NodePath.join(localAppData, "ms-playwright");
  if (!existsSync(cacheDir)) return undefined;
  const dirs = readdirSync(cacheDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("chromium-"))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  for (const dir of dirs) {
    const candidate = NodePath.join(cacheDir, dir, "chrome-win64", "chrome.exe");
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function resolveChromiumExecutable(): string | undefined {
  const override = process.env["PASEO_E2E_CHROMIUM"]?.trim();
  if (override) return override;
  const defaultPath = chromium.executablePath();
  if (defaultPath && existsSync(defaultPath)) return undefined;
  return findCachedWindowsChromium();
}

const executablePath = resolveChromiumExecutable();

export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  reporter: "list",
  use: {
    colorScheme: "dark",
    viewport: { width: 1280, height: 900 },
    screenshot: "only-on-failure",
    launchOptions: executablePath ? { executablePath } : {},
  },
});
