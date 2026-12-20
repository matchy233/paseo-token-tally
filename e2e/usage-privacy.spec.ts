import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile, rm } from "node:fs/promises";
import * as NodePath from "node:path";

import { waitForUsageLoaded } from "./support/app.js";
import { startIsolatedDaemon, type IsolatedDaemon } from "./support/daemon.js";
import { E2E_MODELS } from "./support/fixtures.js";

const visible = (locator: Locator) => locator.filter({ visible: true });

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

test("usage access asks first and Don't allow hides all usage until agents are enabled", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const daemon: IsolatedDaemon = await startIsolatedDaemon();
  try {
    const accessFile = NodePath.join(
      daemon.paseoHome,
      "plugin-settings",
      "token-tally",
      "usage-access.json",
    );
    await rm(accessFile, { force: true });
    const pageErrors = await boot(page, daemon.baseUrl);
    await openPluginUsage(page);
    await expect(page.getByText("Show agent usage?", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Don't allow", exact: true }).click();
    await expect(page.getByText("Show agent usage?", { exact: true })).toHaveCount(0);
    await expect
      .poll(async () => {
        const parsed = JSON.parse(await readFile(accessFile, "utf8")) as {
          values?: { answered?: boolean; allowed?: Record<string, boolean> };
        };
        return [parsed.values?.answered, Object.values(parsed.values?.allowed ?? {})];
      })
      .toEqual([true, [false, false, false, false, false, false, false, false, false, false, false, false, false]]);
    await expect(visible(page.getByText("No activity in this window.", { exact: true }))).toBeVisible({
      timeout: 15_000,
    });
    await expect(visible(page.getByRole("button", { name: E2E_MODELS.claudePriced }))).toHaveCount(0);

    // Allow only Claude; its model appears while denied Codex stays hidden.
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Plugins", exact: true }).click();
    await visible(page.getByText("Token Tally", { exact: true })).last().click();
    await visible(page.getByRole("button", { name: "Usage history", exact: true })).waitFor();
    await visible(page.getByRole("button", { name: "Usage access", exact: true })).last().click();
    const claudeSwitch = visible(page.getByRole("switch", { name: "Claude Code", exact: true }));
    await expect(claudeSwitch).toHaveAttribute("aria-checked", "false");
    await claudeSwitch.click();
    await expect(claudeSwitch).toHaveAttribute("aria-checked", "true");

    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    const usage = page.getByTestId("plugin-sidebar-footer-token-tally-usage");
    if (!(await usage.isVisible().catch(() => false))) {
      await page.getByRole("button", { name: /menu|sidebar/i }).first().click();
    }
    await usage.click();
    await waitForUsageLoaded(page);
    await expect(visible(page.getByRole("button", { name: E2E_MODELS.claudePriced }))).toBeVisible();
    await expect(visible(page.getByRole("button", { name: E2E_MODELS.codexPriced }))).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await daemon.stop();
  }
});
