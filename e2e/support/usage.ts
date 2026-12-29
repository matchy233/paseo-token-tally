import { test, type Page } from "@playwright/test";
import { openUsageScreen, waitForUsageLoaded } from "./app.js";
import { startIsolatedDaemon, type IsolatedDaemon } from "./daemon.js";

export function usageSuite() {
  let daemon: IsolatedDaemon;

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    daemon = await startIsolatedDaemon();
  });

  test.afterAll(async () => {
    if (daemon) await daemon.stop();
  });

  return (page: Page) => openUsageScreen(page, daemon.baseUrl);
}

export async function selectRange(page: Page, name: string, options?: { exact: boolean }) {
  await page.getByRole("tab", { name, ...options }).click();
  await waitForUsageLoaded(page);
}
