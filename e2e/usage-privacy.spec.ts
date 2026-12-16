import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import * as NodePath from "node:path";
import { promisify } from "node:util";

import { startIsolatedDaemon, type IsolatedDaemon } from "./support/daemon.js";

const execFileAsync = promisify(execFile);
const visible = (locator: Locator) => locator.filter({ visible: true });

const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

interface HubCall {
  readonly method: string;
  readonly url: string;
  readonly auth: string;
  readonly body: string;
  readonly apiUrl?: string;
}

async function mockHub(): Promise<{ server: Server; url: string; calls: HubCall[] }> {
  const calls: HubCall[] = [];
  const resetAt = Math.floor((Date.now() + 5 * 3600_000) / 1000);
  const weeklyResetAt = Math.floor((Date.now() + 7 * 86_400_000) / 1000);
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      let apiUrl: string | undefined;
      if (req.url === "/v0/management/api-call") {
        apiUrl = (JSON.parse(body) as { url?: string }).url;
      }
      calls.push({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        auth: String(req.headers.authorization ?? ""),
        body,
        ...(apiUrl ? { apiUrl } : {}),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.method === "GET" && req.url === "/v0/management/auth-files") {
        res.end(
          JSON.stringify({
            files: [
              {
                id: "codex1.json",
                auth_index: "idx-c",
                provider: "codex",
                email: "codex@example.com",
                id_token: { chatgpt_account_id: "ws-1", plan_type: "plus" },
              },
              {
                id: "claude1.json",
                auth_index: "idx-a",
                provider: "claude",
                email: "claude@example.com",
              },
            ],
          }),
        );
        return;
      }
      if (req.url?.startsWith("/v0/management/auth-files/models")) {
        res.end(JSON.stringify({ models: [{ id: "gpt-5" }, { id: "claude-sonnet-4-5" }] }));
        return;
      }
      if (req.url === "/v0/management/reset-quota") {
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (apiUrl?.endsWith("/backend-api/wham/usage")) {
        res.end(
          JSON.stringify({
            status_code: 200,
            body: JSON.stringify({
              plan_type: "plus",
              rate_limit: {
                primary_window: {
                  used_percent: 25,
                  reset_at: resetAt,
                  limit_window_seconds: 18000,
                },
                secondary_window: {
                  used_percent: 60,
                  reset_at: weeklyResetAt,
                  limit_window_seconds: 604800,
                },
              },
            }),
          }),
        );
        return;
      }
      if (apiUrl?.endsWith("/rate-limit-reset-credits")) {
        res.end(JSON.stringify({ status_code: 200, body: JSON.stringify({ credits: [] }) }));
        return;
      }
      if (apiUrl === CLAUDE_USAGE_URL) {
        res.end(
          JSON.stringify({
            status_code: 200,
            body: JSON.stringify({
              five_hour: {
                utilization: 20,
                resets_at: new Date(Date.now() + 4 * 3600_000).toISOString(),
              },
              seven_day: {
                utilization: 55,
                resets_at: new Date(Date.now() + 5 * 86_400_000).toISOString(),
              },
            }),
          }),
        );
        return;
      }
      res.end(JSON.stringify({}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No mock hub port");
  return { server, url: `http://127.0.0.1:${address.port}`, calls };
}

async function boot(page: Page, baseUrl: string): Promise<string[]> {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const skip = page.getByText("Skip setup", { exact: true });
  if (await skip.waitFor({ timeout: 4_000 }).then(() => true, () => false)) {
    await page.getByText("Dark", { exact: true }).first().click();
    await skip.click();
  }
  const trust = page.getByText("Allow plugin in this app?", { exact: true });
  if (await trust.waitFor({ timeout: 4_000 }).then(() => true, () => false)) {
    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await page.waitForTimeout(800);
  }
  return pageErrors;
}

async function openPluginUsage(page: Page) {
  const usage = page.getByTestId("plugin-sidebar-footer-token-tally-usage");
  if (!(await usage.isVisible().catch(() => false))) {
    await page.getByRole("button", { name: /menu|sidebar/i }).first().click();
    await page.waitForTimeout(300);
  }
  await usage.click();
  await page.waitForTimeout(500);
}

async function usageSourceIds(daemon: IsolatedDaemon): Promise<string[]> {
  const result = await execFileAsync(
    daemon.cli,
    ["usage", "ls", "--json", "--home", daemon.paseoHome],
    { env: { ...process.env, HOME: daemon.home, PASEO_HOME: daemon.paseoHome } },
  );
  const parsed = JSON.parse(result.stdout) as { sourceId?: string }[];
  return parsed.flatMap((report) => (report.sourceId ? [report.sourceId] : []));
}

test("usage access gates hub discovery, reads, Limits, and reset-credit access", async ({ page }) => {
  test.setTimeout(120_000);
  const daemon = await startIsolatedDaemon();
  const hub = await mockHub();
  try {
    const settingsDir = NodePath.join(daemon.paseoHome, "plugin-settings", "token-tally");
    await mkdir(settingsDir, { recursive: true });
    await writeFile(
      NodePath.join(settingsDir, "usage-sources.json"),
      JSON.stringify({
        version: 1,
        values: {
          sources: [
            {
              id: "hub",
              kind: "cliproxy",
              label: "Work hub",
              url: hub.url,
              managementKey: "hub-secret",
              enabled: true,
            },
          ],
        },
      }),
      "utf8",
    );
    const accessFile = NodePath.join(settingsDir, "usage-access.json");
    await rm(accessFile, { force: true });

    // Unanswered: Paseo's registered hub usage sources must not discover or fetch anything.
    expect(hub.calls).toEqual([]);
    expect((await usageSourceIds(daemon)).filter((id) => id.startsWith("token-tally-"))).toEqual(
      [],
    );
    expect(hub.calls).toEqual([]);

    const pageErrors = await boot(page, daemon.baseUrl);
    await openPluginUsage(page);
    await expect(page.getByText("Show agent usage?", { exact: true })).toBeVisible();
    expect(hub.calls).toEqual([]);

    // "Don't allow" still reads nothing, including the Limits tab and usage.external.
    await page.getByRole("button", { name: "Don't allow", exact: true }).click();
    await expect(page.getByText("Show agent usage?", { exact: true })).toHaveCount(0);
    await expect
      .poll(async () => {
        const parsed = JSON.parse(await readFile(accessFile, "utf8")) as {
          values?: { answered?: boolean };
        };
        return parsed.values?.answered;
      })
      .toBe(true);
    await visible(page.getByRole("tab", { name: "Limits", exact: true })).click();
    await expect(
      visible(page.getByText("No provider reports subscription limits.", { exact: true })),
    ).toBeVisible();
    expect(hub.calls).toEqual([]);
    expect((await usageSourceIds(daemon)).filter((id) => id.startsWith("token-tally-"))).toEqual(
      [],
    );
    expect(hub.calls).toEqual([]);

    // Allow only Claude: Claude hub accounts become visible, while denied Codex/Grok are never
    // requested by discovery, usage-source fetch, or the Limits tab's external provider read.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Plugins", exact: true }).click();
    await visible(page.getByText("Token Tally", { exact: true })).last().click();
    await visible(page.getByRole("button", { name: "Usage history", exact: true })).waitFor();
    await visible(page.getByRole("button", { name: "Usage access", exact: true })).last().click();
    const claudeSwitch = visible(page.getByRole("switch", { name: "Claude Code", exact: true }));
    await expect(claudeSwitch).toHaveAttribute("aria-checked", "false");
    await claudeSwitch.click();
    await expect(claudeSwitch).toHaveAttribute("aria-checked", "true");
    await expect
      .poll(async () => {
        const parsed = JSON.parse(await readFile(accessFile, "utf8")) as {
          values?: { answered?: boolean; allowed?: Record<string, boolean> };
        };
        return [
          parsed.values?.answered,
          parsed.values?.allowed?.["claude"],
          parsed.values?.allowed?.["codex"],
        ];
      })
      .toEqual([true, true, false]);

    const sourceIds = await usageSourceIds(daemon);
    expect(sourceIds).toContain("token-tally-claude");
    expect(sourceIds).not.toContain("token-tally-codex");
    expect(sourceIds).not.toContain("token-tally-grok");
    const apiUrls = () =>
      hub.calls.flatMap((call) => (call.apiUrl ? [call.apiUrl] : []));
    expect(apiUrls().length).toBeGreaterThan(0);
    expect(apiUrls().every((url) => url === CLAUDE_USAGE_URL)).toBe(true);
    expect(hub.calls.some((call) => call.url === "/v0/management/reset-quota")).toBe(false);
    expect(hub.calls.every((call) => call.auth === "Bearer hub-secret")).toBe(true);

    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await openPluginUsage(page);
    await visible(page.getByRole("tab", { name: "Limits", exact: true })).click();
    await expect(visible(page.getByText("Work hub", { exact: true })).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(visible(page.getByText("80%", { exact: true })).first()).toBeVisible();
    await expect(visible(page.getByText("45%", { exact: true })).first()).toBeVisible();
    expect(apiUrls().length).toBeGreaterThan(0);
    expect(apiUrls().every((url) => url === CLAUDE_USAGE_URL)).toBe(true);
    expect(pageErrors).toEqual([]);
  } finally {
    await new Promise<void>((resolve) => hub.server.close(() => resolve()));
    await daemon.stop();
  }
});
