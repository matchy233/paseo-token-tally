import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import * as NodePath from "node:path";
import { promisify } from "node:util";

import { openUsageScreen, waitForUsageLoaded } from "./support/app.js";
import { startIsolatedDaemon, type IsolatedDaemon } from "./support/daemon.js";
import { E2E_PROJECTS } from "./support/fixtures.js";

const execFileAsync = promisify(execFile);
const visible = (locator: Locator) => locator.filter({ visible: true });

async function openTokenTallySettings(page: Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Plugins", exact: true }).click();
  await visible(page.getByText("Token Tally", { exact: true })).last().click();
  await visible(page.getByRole("button", { name: "Usage history", exact: true })).waitFor();
}

async function openSettingsTab(page: Page, name: string) {
  await visible(page.getByRole("button", { name, exact: true })).last().click();
}

async function closeSettingsAndOpenUsage(page: Page) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  const usage = page.getByTestId("plugin-sidebar-footer-token-tally-usage");
  if (!(await usage.isVisible().catch(() => false))) {
    await page.getByRole("button", { name: /menu|sidebar/i }).first().click();
  }
  await usage.click();
  await waitForUsageLoaded(page);
}

interface MockResult {
  readonly body: unknown;
  readonly status?: number;
}

async function mockServer(
  handler: (request: { method: string; url: string; body: string; auth: string }) => MockResult,
): Promise<{
  server: Server;
  url: string;
  calls: { method: string; url: string; body: string; auth: string }[];
}> {
  const calls: { method: string; url: string; body: string; auth: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const request = {
        method: req.method ?? "GET",
        url: req.url ?? "/",
        body,
        auth: String(req.headers.authorization ?? ""),
      };
      calls.push(request);
      const result = handler(request);
      res.writeHead(result.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No mock port");
  return { server, url: `http://127.0.0.1:${address.port}`, calls };
}

test("configures hubs and HTTP quotas, pools limits, redeems hub credits, and renders chat limits", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const daemon = await startIsolatedDaemon();
  let failProviders = false;
  let failManagement = false;
  const resetAt = Math.floor((Date.now() + 5 * 3600_000) / 1000);
  const weeklyResetAt = Math.floor((Date.now() + 7 * 86_400_000) / 1000);
  const creditExpiry = new Date(Date.now() + 10 * 86_400_000).toISOString();

  const quota = await mockServer((request) => {
    if (request.url !== "/quota") return { status: 404, body: { error: "not found" } };
    return {
      body: {
        version: 1,
        accounts: [
          {
            id: "primary",
            label: "My coding plan",
            windows: [
              {
                id: "monthly",
                kind: "monthly",
                label: "Monthly budget",
                usedPercent: 35,
                resetsAt: new Date(Date.now() + 20 * 86_400_000).toISOString(),
              },
            ],
          },
        ],
      },
    };
  });

  const hub = await mockServer((request) => {
    if (request.method === "GET" && request.url === "/v0/management/auth-files") {
      if (failManagement) return { body: {}, status: 500 };
      return {
        body: {
          files: [
            {
              id: "codex1.json",
              auth_index: "idx-c",
              provider: "codex",
              email: "test@example.com",
              id_token: { chatgpt_account_id: "ws-1", plan_type: "plus" },
            },
            {
              id: "claude1.json",
              auth_index: "idx-a",
              provider: "claude",
              email: "test@example.com",
            },
          ],
        },
      };
    }
    if (request.url?.startsWith("/v0/management/auth-files/models")) {
      return {
        body: {
          models: [
            { id: request.url.includes("codex1") ? "gpt-5" : "claude-sonnet-4-5" },
          ],
        },
      };
    }
    if (request.url === "/v0/management/reset-quota") return { body: { ok: true } };
    if (request.url === "/v0/management/api-call") {
      const parsed = JSON.parse(request.body) as { url: string };
      if (parsed.url.endsWith("/backend-api/wham/usage")) {
        if (failProviders) return { body: { status_code: 500, body: "" } };
        return {
          body: {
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
          },
        };
      }
      if (parsed.url.endsWith("/rate-limit-reset-credits")) {
        return {
          body: {
            status_code: 200,
            body: JSON.stringify({
              credits: [
                {
                  id: "credit-1",
                  status: "available",
                  reset_type: "codex_rate_limits",
                  expires_at: creditExpiry,
                },
              ],
            }),
          },
        };
      }
      if (parsed.url.endsWith("/rate-limit-reset-credits/consume")) {
        return { body: { status_code: 200, body: JSON.stringify({ code: "reset" }) } };
      }
      if (parsed.url === "https://api.anthropic.com/api/oauth/usage") {
        if (failProviders) return { body: { status_code: 500, body: "" } };
        return {
          body: {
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
          },
        };
      }
    }
    return { status: 404, body: {} };
  });

  try {
    // Seed a synthetic Claude chat so the chat footer card and /usage-limits can be tested.
    const cliEnv = { ...process.env, HOME: daemon.home, PASEO_HOME: daemon.paseoHome };
    await execFileAsync(
      daemon.cli,
      [
        "import",
        "claude-alpha-recent",
        "--provider",
        "claude",
        "--cwd",
        NodePath.join(daemon.home, "projects", E2E_PROJECTS.alpha),
        "--home",
        daemon.paseoHome,
        "--json",
      ],
      { env: cliEnv },
    );

    const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);
    await openTokenTallySettings(page);
    await openSettingsTab(page, "Usage providers");

    // Credentials embedded in a URL are rejected instead of shown in clear text.
    await visible(page.getByRole("button", { name: "Add HTTP source", exact: true })).click();
    await visible(page.getByLabel("Source ID")).fill("badcreds");
    await visible(page.getByLabel("URL")).fill("https://user:secret@example.com/quota");
    await visible(page.getByRole("button", { name: "Save source", exact: true })).click();
    await expect(
      visible(page.getByText(/Remove the username and password from the URL/)),
    ).toBeVisible();
    await visible(page.getByRole("button", { name: "Cancel", exact: true })).click();

    // Add an HTTP quota source.
    await visible(page.getByRole("button", { name: "Add HTTP source", exact: true })).click();
    await visible(page.getByLabel("Source ID")).fill("quota");
    await visible(page.getByLabel("Label")).fill("Quota feed");
    await visible(page.getByLabel("URL")).fill(`${quota.url}/quota`);
    await visible(page.getByLabel("Bearer token")).fill("tok-secret");
    await visible(page.getByRole("button", { name: "Save source", exact: true })).click();
    await expect(visible(page.getByText("Quota feed", { exact: true }))).toBeVisible();

    // Add a CLIProxyAPI hub; a double-click must save once without a false conflict error.
    await visible(page.getByRole("button", { name: "Add hub", exact: true })).click();
    await visible(page.getByLabel("Source ID")).fill("hub");
    await visible(page.getByLabel("Label")).fill("Work hub");
    await visible(page.getByLabel("URL")).fill(hub.url);
    await visible(page.getByLabel("Management key")).fill("hub-secret");
    await visible(page.getByRole("button", { name: "Save source", exact: true })).evaluate((el) => {
      (el as HTMLElement).click();
      (el as HTMLElement).click();
    });
    await expect(visible(page.getByText("Work hub", { exact: true })).first()).toBeVisible();
    await expect(visible(page.getByText(/changed on another client/i))).toHaveCount(0);
    const settingsText = await page.locator("body").innerText();
    expect(settingsText).not.toContain("tok-secret");
    expect(settingsText).not.toContain("hub-secret");

    // Hub accounts are registered as Paseo usage sources for other hosts and the native Usage view.
    const usageList = await execFileAsync(
      daemon.cli,
      ["usage", "ls", "--json", "--home", daemon.paseoHome],
      { env: cliEnv },
    );
    const reports = JSON.parse(usageList.stdout) as { sourceId?: string }[];
    const sourceIds = new Set(reports.map((report) => report.sourceId));
    expect(sourceIds.has("token-tally-codex")).toBe(true);
    expect(sourceIds.has("token-tally-claude")).toBe(true);

    // Limits pools both hub providers and renders the HTTP quota card with the configured hub label.
    await closeSettingsAndOpenUsage(page);
    await visible(page.getByRole("tab", { name: "Limits", exact: true })).click();
    await expect(visible(page.getByText("Work hub", { exact: true })).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(visible(page.getByText("Quota feed", { exact: true }))).toBeVisible();
    await expect(visible(page.getByText("My coding plan", { exact: true }))).toBeVisible();
    await expect(visible(page.getByText(/65% left/))).toBeVisible();
    for (const percent of ["75%", "40%", "80%", "45%"]) {
      await expect(visible(page.getByText(percent, { exact: true })).first()).toBeVisible();
    }
    await expect(visible(page.getByText(/Token Tally (Codex|Claude)/))).toHaveCount(0);

    // Display: show used percentages and enable the chat footer card.
    await openTokenTallySettings(page);
    await openSettingsTab(page, "Display");
    await visible(page.getByRole("switch", { name: "Show used percentages" })).click();
    await visible(page.getByRole("switch", { name: "Usage limits in chat" })).click();
    await closeSettingsAndOpenUsage(page);
    await visible(page.getByRole("tab", { name: "Limits", exact: true })).click();
    await expect(visible(page.getByText(/35% used/))).toBeVisible();
    for (const percent of ["25%", "60%", "20%", "55%"]) {
      await expect(visible(page.getByText(percent, { exact: true })).first()).toBeVisible();
    }

    // Redeeming a hub Codex reset credit consumes it and clears the hub cooldown.
    const codexSegment = visible(
      page.getByRole("button", { name: /Work hub \(test@example\.com\): 25% used/ }),
    ).first();
    await codexSegment.hover();
    await visible(page.getByRole("button", { name: "Use", exact: true })).click();
    await visible(page.getByText("Use a reset credit?", { exact: true })).waitFor();
    await visible(page.getByRole("button", { name: "Use reset", exact: true })).click();
    await expect(
      visible(page.getByText("Reset applied. Your windows have cleared.", { exact: true })),
    ).toBeVisible();
    expect(hub.calls.filter((call) => call.body.includes("/consume"))).toHaveLength(1);
    expect(hub.calls.filter((call) => call.url.endsWith("/reset-quota"))).toHaveLength(1);
    expect(hub.calls.every((call) => call.auth === "Bearer hub-secret")).toBe(true);
    expect(quota.calls.every((call) => call.auth === "Bearer tok-secret")).toBe(true);

    // A provider failure keeps the last-good bars and adds a stale-read notice.
    failProviders = true;
    await visible(page.getByRole("button", { name: "Refresh usage", exact: true })).click();
    await expect(visible(page.getByText(/showing limits read/i)).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(visible(page.getByText("25%", { exact: true })).first()).toBeVisible();
    failProviders = false;
    await visible(page.getByRole("button", { name: "Refresh usage", exact: true })).click();
    await expect(visible(page.getByText(/showing limits read/i))).toHaveCount(0);

    // A whole-hub outage also keeps the last-good cards and adds the source error.
    failManagement = true;
    await visible(page.getByRole("button", { name: "Refresh usage", exact: true })).click();
    await expect(
      visible(page.getByText("Work hub: The hub answered with HTTP 500.", { exact: true })),
    ).toBeVisible();
    await expect(visible(page.getByText("25%", { exact: true })).first()).toBeVisible();
    failManagement = false;
    await visible(page.getByRole("button", { name: "Refresh usage", exact: true })).click();
    await expect(
      visible(page.getByText("Work hub: The hub answered with HTTP 500.", { exact: true })),
    ).toHaveCount(0);

    // Chat footer card shows Claude limits; /usage-limits appends a live timeline card.
    await page.locator('[aria-label="Close plugin"]:visible').last().click();
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: E2E_PROJECTS.alpha, exact: true }).first().click();
    const composer = page.getByRole("textbox", { name: "Message agent..." });
    await expect(composer).toBeVisible();
    await expect(visible(page.getByText(/20% used/)).first()).toBeVisible();
    await expect(visible(page.getByText(/55% used/)).first()).toBeVisible();
    await composer.fill("/usage-limits");
    await page.waitForTimeout(1_000);
    await page.keyboard.press("Enter");
    await expect
      .poll(async () => visible(page.getByText(/20% used/)).count())
      .toBeGreaterThanOrEqual(2);
    await expect
      .poll(async () => visible(page.getByText(/55% used/)).count())
      .toBeGreaterThanOrEqual(2);
    expect(pageErrors).toEqual([]);
  } finally {
    await new Promise<void>((resolve) => quota.server.close(() => resolve()));
    await new Promise<void>((resolve) => hub.server.close(() => resolve()));
    await daemon.stop();
  }
});
