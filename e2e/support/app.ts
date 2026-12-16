import type { Page } from "@playwright/test";

const LOADING_TIMEOUT_MS = 30_000;
const ONBOARDING_TIMEOUT_MS = 500;
const TRUST_TIMEOUT_MS = 2_500;

export interface AppSession {
  readonly pageErrors: string[];
}

/** Attaches a pageerror collector, skips Paseo onboarding/plugin trust, and opens Token Tally. */
export async function openUsageScreen(page: Page, baseUrl: string): Promise<AppSession> {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await dismissOnboardingIfShown(page);
  await allowPluginIfAsked(page);
  await dismissLeftoverOverlay(page);
  const usage = page.getByTestId("plugin-sidebar-footer-token-tally-usage");
  if (!(await usage.isVisible().catch(() => false))) {
    await page.getByRole("button", { name: /menu|sidebar/i }).first().click();
    await page.waitForTimeout(300);
  }
  if (await usage.isVisible().catch(() => false)) {
    await usage.click();
  } else {
    // On a compact/mobile sidebar, plugin footer rows live in the More sheet.
    const more = page.getByTestId("sidebar-more");
    await more.waitFor({ state: "visible", timeout: 5_000 });
    await more.click();
    await page.getByText("Token Tally", { exact: true }).last().click();
  }
  const accessPrompt = page.getByText("Show agent usage?", { exact: true });
  if (await accessPrompt.isVisible().catch(() => false)) {
    await page.getByRole("button", { name: "Allow", exact: true }).click();
  }
  await waitForUsageLoaded(page);
  return { pageErrors };
}

export async function waitForUsageLoaded(page: Page): Promise<void> {
  const loading = page.getByText("Loading usage…").or(page.getByText("Loading usage..."));
  await loading.waitFor({ state: "detached", timeout: LOADING_TIMEOUT_MS }).catch(() => undefined);
}

async function allowPluginIfAsked(page: Page): Promise<void> {
  const prompt = page.getByText("Allow plugin in this app?", { exact: true });
  const plugin = page.getByTestId("plugin-sidebar-footer-token-tally-usage");
  const outcome = await Promise.race([
    prompt.waitFor({ state: "visible", timeout: TRUST_TIMEOUT_MS }).then(() => "prompt" as const),
    plugin.waitFor({ state: "attached", timeout: TRUST_TIMEOUT_MS }).then(() => "plugin" as const),
  ]).catch(() => "none" as const);
  if (outcome !== "prompt" && !(await prompt.isVisible().catch(() => false))) return;
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await page.waitForTimeout(400);
}

async function dismissOnboardingIfShown(page: Page): Promise<void> {
  const skip = page.getByText("Skip setup", { exact: true });
  const shown = await skip.waitFor({ timeout: ONBOARDING_TIMEOUT_MS }).then(
    () => true,
    () => false,
  );
  if (!shown) return;
  await page.getByText("Dark", { exact: true }).first().click();
  await skip.click();
}

async function dismissLeftoverOverlay(page: Page): Promise<void> {
  const dismiss = page.locator('#overlay-root [aria-label="Dismiss"]');
  if ((await dismiss.count()) > 0) {
    await page.keyboard.press("Escape");
  }
}
