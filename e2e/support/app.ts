import type { Page } from "@playwright/test";

const LOADING_TIMEOUT_MS = 30_000;
const ONBOARDING_TIMEOUT_MS = 8_000;

export interface AppSession {
  readonly pageErrors: string[];
}

/** Attaches a pageerror collector, skips Paseo onboarding if shown, and opens the Usage screen. */
export async function openUsageScreen(page: Page, baseUrl: string): Promise<AppSession> {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await dismissOnboardingIfShown(page);
  await allowPluginIfPrompted(page);
  await dismissLeftoverOverlay(page);
  const usage = page
    .getByRole("button", { name: "Token Tally", exact: true })
    .or(page.getByRole("menuitem", { name: "Token Tally", exact: true }))
    .and(page.locator(":visible"))
    .first();
  const visible = await usage
    .waitFor({ state: "visible", timeout: 5_000 })
    .then(
      () => true,
      () => false,
    );
  if (!visible) {
    await page.getByRole("button", { name: /open menu|open sidebar/i }).first().click();
    const inDrawer = await usage
      .waitFor({ state: "visible", timeout: 2_000 })
      .then(
        () => true,
        () => false,
      );
    if (!inDrawer) {
      const more = page.getByRole("button", { name: "More", exact: true }).first();
      if (await more.isVisible().catch(() => false)) {
        await more.click();
      }
    }
  }
  await usage.click();
  await waitForUsageLoaded(page);
  return { pageErrors };
}

async function allowPluginIfPrompted(page: Page): Promise<void> {
  const prompt = page.getByText("Allow plugin in this app?", { exact: true });
  const shown = await prompt.waitFor({ state: "visible", timeout: 4_000 }).then(
    () => true,
    () => false,
  );
  if (!shown) return;
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await prompt.waitFor({ state: "detached", timeout: 5_000 }).catch(() => undefined);
}

export async function waitForUsageLoaded(page: Page): Promise<void> {
  const loading = page.getByText("Loading usage…").or(page.getByText("Loading usage..."));
  await loading.waitFor({ state: "detached", timeout: LOADING_TIMEOUT_MS }).catch(() => undefined);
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
