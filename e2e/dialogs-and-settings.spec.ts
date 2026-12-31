import { expect } from "@playwright/test";
import { E2E_MODELS, E2E_PROJECTS } from "./support/fixtures.js";
import { boxOf, usageTest } from "./support/usage.js";

const test = usageTest();
const { claudePriced, claudeUnpriced, codexPriced } = E2E_MODELS;
const PRICES = "Custom model prices";

test("prices a model from its dialog, for good", async ({ page, usage }) => {
  const row = usage.button(claudeUnpriced);
  const prices = usage.dialog(PRICES);
  await usage.open();
  await expect(row.getByText("Unpriced", { exact: true })).toBeVisible();
  await row.click();
  await usage.dialog(claudeUnpriced).getByRole("button", { name: "Set price" }).click();
  await prices.getByLabel(`Input price for ${claudeUnpriced}`).fill("2");
  await prices.getByLabel(`Output price for ${claudeUnpriced}`).fill("8");
  // A phone turns the dialog into a sheet, which draws its content anew.
  await page.setViewportSize({ width: 500, height: 900 });
  await expect(page.getByLabel("Close dialog")).toHaveCount(0);
  await expect(page.getByLabel(`Input price for ${claudeUnpriced}`)).toHaveValue("2");
  await page.setViewportSize({ width: 1280, height: 900 });

  const discard = prices.getByRole("button", { name: "Discard changes" });
  const save = prices.getByRole("button", { name: "Save changes" });
  await expect(discard).toBeVisible();
  await expect(save).toBeEnabled();
  const offset = (await boxOf(discard)).y - (await boxOf(save)).y;
  expect(Math.abs(offset)).toBeLessThanOrEqual(2);
  await save.click();
  await expect(prices.getByText("Saved", { exact: true }).first()).toBeVisible();
  await prices.getByRole("button", { name: "Close" }).click();
  await expect(prices).toHaveCount(0);

  await usage.open();
  await expect(row.getByText(/^\$/).first()).toBeVisible();
  await expect(row.getByText("Unpriced", { exact: true })).toHaveCount(0);
});

test("closes a menu before its dialog on Escape, and keeps the focus inside", async ({
  page,
  usage,
}) => {
  const prices = usage.dialog(PRICES);
  const applyTo = page.getByRole("button", { name: /^Apply to:/ });
  const machines = page.getByRole("checkbox", { name: "All machines" });
  await usage.open();
  // The dialog, and the sheet it is on a phone.
  for (const width of [1280, 500]) {
    await page.setViewportSize({ width, height: 900 });
    await usage.button(PRICES).click();
    await applyTo.click();
    await expect(machines).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(machines).toHaveCount(0);
    await expect(applyTo).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(applyTo).toHaveCount(0);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await usage.button(PRICES).click();
  await expect(prices).toBeVisible();
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let step = 0; step < 10; step += 1) {
      await page.keyboard.press(key);
      expect(await prices.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
    }
  }
  await page.keyboard.press("Escape");
  await expect(prices).toHaveCount(0);
});

test("leaves a menu and a dialog on their own page, and closes the dialog on Escape", async ({
  page,
  usage,
}) => {
  const prices = usage.dialog(PRICES);
  const model = page.getByLabel("New model ID");
  const providers = page.getByRole("menu", { name: "Filter providers" });
  await usage.open();
  await usage.button("Filter providers").click();
  await expect(providers).toBeVisible();
  await usage.visitSettings();
  await expect(providers).toHaveCount(0);

  await usage.button(PRICES).click();
  await prices.getByRole("button", { name: "Add model price" }).click();
  await model.fill("my-model");
  await usage.visitSettings();
  await expect(model).toHaveValue("my-model");
  // An input method drops what it composes on Escape, and the dialog stays.
  await model.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  await expect(model).toHaveValue("my-model");
  await model.press("Escape");
  await expect(prices).toHaveCount(0);
});

test("keeps what is set in the settings of the plugin", async ({ page, usage }) => {
  const days = page.getByLabel(/Days of history on/);
  const quotaHistory = page.getByRole("switch", { name: "Quota history" });
  const backfill = page.getByRole("switch", { name: "Backfill Codex local history" });
  const balances = page.getByRole("switch", { name: "Pi API-key balances" });
  const openSettings = async () => {
    await usage.button("Settings").click();
    await page.getByText("Plugins", { exact: true }).first().click();
    await page.getByTestId("plugin-row-token-tally").click();
  };
  await usage.open();
  await openSettings();
  await expect(page.getByText("Usage history", { exact: true }).first()).toBeVisible();
  await usage.tab("Days").click();
  await days.fill("120");
  await usage.button(/Save history on/).click();
  await expect(page.getByText(/Keeps 120 days/i)).toBeVisible();
  await expect(backfill).toBeEnabled();
  // The second is clicked while the first is being saved. Neither can be clicked again before
  // it is saved.
  const balancesWere = await balances.isChecked();
  const busy = await page
    .getByRole("switch", { name: /^(Pi API-key balances|Quota history)$/ })
    .evaluateAll(async (switches) => {
      for (const one of switches) (one as HTMLElement).click();
      await Promise.resolve();
      return switches.map((one) => one.getAttribute("aria-disabled"));
    });
  expect(busy).toEqual(["true", "true"]);
  await expect(balances).toBeChecked({ checked: !balancesWere });
  await expect(backfill).toBeDisabled();

  await usage.open();
  await openSettings();
  await expect(days).toHaveValue("120");
  await expect(quotaHistory).not.toBeChecked();
  await expect(balances).toBeChecked({ checked: !balancesWere });
  await expect(backfill).toBeDisabled();
});

test("sets the days of history from the note on a change, also on a narrow screen", async ({
  page,
  usage,
}) => {
  const note = page.getByRole("link", { name: /^Keep at least 180 days of history/ });
  const days = page.getByLabel(/Days of history on/);
  await usage.open();
  await usage.selectRange("90 days");
  await note.click();
  await days.fill("213");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Usage history", { exact: true })).toHaveCount(1);
  await expect(dialog.getByText(/^Each machine keeps the usage it has read/)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel("Close dialog")).toHaveCount(0);
  await expect(days).toHaveValue("213");
  await page.keyboard.press("Escape");
  await expect(days).toHaveCount(0);

  await note.click();
  await expect(days).not.toHaveValue("213");
  await days.fill("400");
  await usage.button(/Save history on/).click();
  await expect(page.getByText(/Keeps 400 days/i)).toBeVisible();
  await expect(note).toHaveCount(0);
});

test("shows the figures and models of a project in its dialog", async ({ page, usage }) => {
  const dialog = usage.dialog(E2E_PROJECTS.alpha);
  await usage.open();
  await usage.tab("Project").click();
  await page.getByRole("button", { name: E2E_PROJECTS.alpha, exact: true }).last().click();
  for (const label of ["Cost", "Tokens", "Per 1M tokens", "Cache hit"]) {
    await expect(dialog.getByText(label, { exact: true }).first()).toBeVisible();
  }
  for (const text of ["Models", claudePriced, codexPriced]) {
    await expect(dialog.getByText(text, { exact: true })).toBeVisible();
  }
  // It stays scrolled behind another page, such as an agent that was opened from it.
  await page.setViewportSize({ width: 1280, height: 420 });
  const last = dialog.getByText(codexPriced, { exact: true });
  await last.scrollIntoViewIfNeeded();
  const { y } = await boxOf(last);
  await usage.visitSettings();
  expect((await boxOf(last)).y).toBe(y);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
