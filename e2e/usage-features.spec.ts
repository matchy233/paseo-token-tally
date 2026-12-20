import { expect, test, type Locator, type Page } from "@playwright/test";

import { openUsageScreen, waitForUsageLoaded } from "./support/app.js";
import { startIsolatedDaemon, type IsolatedDaemon } from "./support/daemon.js";
import { E2E_MODELS } from "./support/fixtures.js";

let daemon: IsolatedDaemon;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  daemon = await startIsolatedDaemon();
});

test.afterAll(async () => {
  if (daemon) await daemon.stop();
});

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

test("access toggles refresh Usage, model filter saves, and Mod+U opens Token Tally", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);
  await expect(page.getByTestId("plugin-sidebar-footer-token-tally-usage")).toHaveAccessibleName(
    "Token Tally",
  );

  // Turning an agent off in Usage access immediately removes it from Usage; turning it on restores it.
  await openTokenTallySettings(page);
  await openSettingsTab(page, "Usage access");
  const claudeSwitch = visible(page.getByRole("switch", { name: "Claude Code", exact: true }));
  await expect(claudeSwitch).toHaveAttribute("aria-checked", "true");
  await claudeSwitch.click();
  await expect(claudeSwitch).toHaveAttribute("aria-checked", "false");
  await closeSettingsAndOpenUsage(page);
  await expect(visible(page.getByRole("button", { name: E2E_MODELS.claudePriced }))).toHaveCount(0);
  await expect(visible(page.getByRole("button", { name: E2E_MODELS.codexPriced }))).toBeVisible();

  await openTokenTallySettings(page);
  await openSettingsTab(page, "Usage access");
  await visible(page.getByRole("switch", { name: "Claude Code", exact: true })).click();
  await expect(
    visible(page.getByRole("switch", { name: "Claude Code", exact: true })),
  ).toHaveAttribute("aria-checked", "true");
  await closeSettingsAndOpenUsage(page);
  await expect(visible(page.getByRole("button", { name: E2E_MODELS.claudePriced }))).toBeVisible();

  // Model filter validates empty rules, shows Saved, and hides excluded models in Usage across reload.
  await openTokenTallySettings(page);
  await openSettingsTab(page, "Model filter");
  await visible(page.getByRole("button", { name: "Add exclude" })).click();
  await visible(page.getByRole("button", { name: "Save filter" })).click();
  await expect(visible(page.getByText("Every rule needs a model ID."))).toBeVisible();
  await visible(page.getByLabel("Exclude rule 1 model")).fill(E2E_MODELS.codexPriced);
  await visible(page.getByRole("button", { name: "Exclude rule 1 provider" })).click();
  await visible(page.getByRole("menuitem", { name: "Codex", exact: true })).click();
  await expect(
    visible(page.getByRole("button", { name: "Exclude rule 1 provider" })),
  ).toContainText("Codex");
  await visible(page.getByRole("button", { name: "Save filter" })).click();
  await expect(visible(page.getByText("Saved.", { exact: true }))).toBeVisible();
  await closeSettingsAndOpenUsage(page);
  await expect(visible(page.getByRole("button", { name: E2E_MODELS.codexPriced }))).toHaveCount(0);
  await expect(visible(page.getByRole("button", { name: E2E_MODELS.claudePriced }))).toBeVisible();

  // Settings has no Display or Usage providers tab once limits are gone.
  await openTokenTallySettings(page);
  await expect(visible(page.getByRole("button", { name: "Display", exact: true }))).toHaveCount(0);
  await expect(
    visible(page.getByRole("button", { name: "Usage providers", exact: true })),
  ).toHaveCount(0);
  await expect(visible(page.getByRole("button", { name: "Usage access", exact: true }))).toBeVisible();

  // Pressing Mod+U from the main workspace opens Token Tally.
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+u" : "Control+u");
  await expect(visible(page.getByRole("heading", { name: "Usage", exact: true }))).toBeVisible();
  expect(pageErrors).toEqual([]);
});
