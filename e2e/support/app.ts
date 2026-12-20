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
  await dismissLeftoverOverlay(page);
  const usage = page.getByText("Token Tally", { exact: true }).first();
  if (!(await usage.isVisible().catch(() => false))) {
    await page.getByRole("button", { name: /menu|sidebar/i }).first().click();
  }
  await usage.click();
  await waitForUsageLoaded(page);
  return { pageErrors };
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
