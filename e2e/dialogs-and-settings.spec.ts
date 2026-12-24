import { expect, test } from "@playwright/test";

import { openUsageScreen, waitForUsageLoaded } from "./support/app.js";
import { startIsolatedDaemon, type IsolatedDaemon } from "./support/daemon.js";
import { E2E_MODELS, E2E_PROJECTS } from "./support/fixtures.js";

let daemon: IsolatedDaemon;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  daemon = await startIsolatedDaemon();
});

test.afterAll(async () => {
  if (daemon) await daemon.stop();
});

test("model dialog opens price editor, aligns footer buttons, and persists custom model prices across reload", async ({
  page,
}) => {
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);

  const unpricedRow = page.getByRole("button", { name: E2E_MODELS.claudeUnpriced });
  await expect(unpricedRow.getByText("Unpriced", { exact: true })).toBeVisible();
  await unpricedRow.click();

  const modelDialog = page.getByRole("dialog", { name: E2E_MODELS.claudeUnpriced });
  await expect(modelDialog).toBeVisible();
  await modelDialog.getByRole("button", { name: "Set price" }).click();

  const pricesDialog = page.getByRole("dialog", { name: "Custom model prices" });
  await expect(pricesDialog).toBeVisible();

  await pricesDialog
    .getByLabel(`Input price for ${E2E_MODELS.claudeUnpriced}`)
    .fill("2");
  await pricesDialog
    .getByLabel(`Output price for ${E2E_MODELS.claudeUnpriced}`)
    .fill("8");

  const discardButton = pricesDialog.getByRole("button", { name: "Discard changes" });
  const saveButton = pricesDialog.getByRole("button", { name: "Save changes" });
  await expect(discardButton).toBeVisible();
  await expect(saveButton).toBeEnabled();

  const discardBox = await discardButton.boundingBox();
  const saveBox = await saveButton.boundingBox();
  expect(discardBox).not.toBeNull();
  expect(saveBox).not.toBeNull();
  expect(Math.abs(discardBox!.y - saveBox!.y)).toBeLessThanOrEqual(2);

  await saveButton.click();
  await expect(pricesDialog.getByText("Saved", { exact: true }).first()).toBeVisible();
  await pricesDialog.getByRole("button", { name: "Close" }).click();
  await expect(pricesDialog).toHaveCount(0);

  // Reload and verify the unpriced model is now priced in $.
  const reloadSession = await openUsageScreen(page, daemon.baseUrl);
  const pricedRow = page.getByRole("button", { name: E2E_MODELS.claudeUnpriced });
  await expect(pricedRow).toBeVisible();
  await expect(pricedRow.getByText("Unpriced", { exact: true })).toHaveCount(0);
  await expect(pricedRow.getByText(/^\$/).first()).toBeVisible();

  expect([...pageErrors, ...reloadSession.pageErrors]).toEqual([]);
});

test("enforces Escape ordering and Tab focus trapping inside Custom model prices dialog", async ({
  page,
}) => {
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);

  await page.getByRole("button", { name: "Custom model prices" }).click();
  const pricesDialog = page.getByRole("dialog", { name: "Custom model prices" });
  await expect(pricesDialog).toBeVisible();

  // Open "Apply to" menu: first Esc closes menu only; second Esc closes dialog.
  await pricesDialog.getByRole("button", { name: /^Apply to:/ }).click();
  const allMachinesItem = pricesDialog.getByRole("checkbox", { name: "All machines" });
  await expect(allMachinesItem).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(allMachinesItem).toHaveCount(0);
  await expect(pricesDialog).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(pricesDialog).toHaveCount(0);

  // Reopen and verify Tab / Shift+Tab focus stays inside the dialog.
  await page.getByRole("button", { name: "Custom model prices" }).click();
  await expect(pricesDialog).toBeVisible();

  const focusInside = () =>
    pricesDialog.evaluate((dialogEl) => dialogEl.contains(document.activeElement));

  for (let step = 0; step < 10; step += 1) {
    await page.keyboard.press("Tab");
    expect(await focusInside()).toBe(true);
  }
  for (let step = 0; step < 10; step += 1) {
    await page.keyboard.press("Shift+Tab");
    expect(await focusInside()).toBe(true);
  }

  await page.keyboard.press("Escape");
  await expect(pricesDialog).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("persists Usage history retention days across reload in Plugin settings", async ({
  page,
}) => {
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);

  const openTokenTallySettings = async () => {
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByText("Plugins", { exact: true }).first().click();
    await page
      .getByText("Token Tally", { exact: true })
      .and(page.locator(":visible"))
      .last()
      .click();
  };

  await openTokenTallySettings();
  await expect(page.getByText("Usage history", { exact: true }).first()).toBeVisible();

  await page.getByRole("tab", { name: "Days", exact: true }).click();
  const daysInput = page.getByLabel(/Days of history on/);
  await expect(daysInput).toBeVisible();
  await daysInput.fill("120");

  await page.getByRole("button", { name: /Save history on/ }).click();
  await expect(page.getByText(/Keeps 120 days/i)).toBeVisible();

  const reloadSession = await openUsageScreen(page, daemon.baseUrl);
  await openTokenTallySettings();
  await expect(page.getByLabel(/Days of history on/)).toHaveValue("120");

  expect([...pageErrors, ...reloadSession.pageErrors]).toEqual([]);
});

test("opens Usage history from the note on the change, also on a narrow screen", async ({ page }) => {
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);
  await page.getByRole("tab", { name: "90 days" }).click();
  await waitForUsageLoaded(page);
  const note = page.getByRole("link", { name: /^Keep at least 180 days of history/ });
  const daysInput = page.getByLabel(/Days of history on/);

  await note.click();
  await expect(daysInput).toBeVisible();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Usage history", { exact: true })).toHaveCount(1);
  await expect(dialog.getByText(/^Each machine keeps the usage it has read/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(daysInput).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await note.click();
  await expect(daysInput).toBeVisible();
  await daysInput.fill("400");
  await page.getByRole("button", { name: /Save history on/ }).click();
  await expect(page.getByText(/Keeps 400 days/i)).toBeVisible();
  await expect(note).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});

test("project dialog shows headline stats and Models breakdown and closes on Escape", async ({
  page,
}) => {
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);

  await page.getByRole("tab", { name: "Project" }).click();
  await page.getByRole("button", { name: E2E_PROJECTS.alpha, exact: true }).last().click();

  const projectDialog = page.getByRole("dialog", { name: E2E_PROJECTS.alpha });
  await expect(projectDialog).toBeVisible();

  for (const statLabel of ["Cost", "Tokens", "Per 1M tokens", "Cache hit"]) {
    await expect(projectDialog.getByText(statLabel, { exact: true }).first()).toBeVisible();
  }
  await expect(projectDialog.getByText("Models", { exact: true })).toBeVisible();
  await expect(projectDialog.getByText(E2E_MODELS.claudePriced, { exact: true })).toBeVisible();
  await expect(projectDialog.getByText(E2E_MODELS.codexPriced, { exact: true })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(projectDialog).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});
