import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { type IsolatedDaemon, startIsolatedDaemon } from "./daemon.js";

const LOADING_TIMEOUT_MS = 30_000;

function usageScreen(page: Page, baseUrl: string) {
  const loading = page.getByText("Loading usage…").or(page.getByText("Loading usage..."));
  const loaded = () =>
    loading.waitFor({ state: "detached", timeout: LOADING_TIMEOUT_MS }).catch(() => undefined);
  const button = (name: string | RegExp) => page.getByRole("button", { name });
  const tab = (name: string, group?: string) =>
    (group ? page.getByRole("tablist", { name: group }) : page).getByRole("tab", {
      name,
      exact: true,
    });

  return {
    button,
    tab,
    loaded,
    /** Loads the app, also a second time, and goes to the Usage screen. */
    async open() {
      await page.goto(baseUrl);
      const usage = page
        .getByRole("button", { name: "Token Tally", exact: true })
        .or(page.getByRole("menuitem", { name: "Token Tally", exact: true }))
        .and(page.locator(":visible"))
        .first();
      // On a phone the button is in the menu, under "More".
      for (const name of [/^open (menu|sidebar)$/i, /^More$/]) {
        const step = button(name).first();
        await expect(usage.or(step).first()).toBeVisible();
        if (await usage.isVisible()) break;
        await step.click();
      }
      await usage.click();
      await loaded();
    },
    dialog: (name: string) => page.getByRole("dialog", { name }),
    list: (name: string) => page.getByRole("list", { name }),
    /** A ring by what it divides, like "Model". */
    donut: (what: string) =>
      page.getByRole("img", { name: new RegExp(`^${what} share donut chart`) }),
    chart: page.getByRole("img", { name: /Usage chart\. Point at or tap/ }),
    /** Goes to Paseo's settings, checks that its keys work there, and comes back. */
    async visitSettings() {
      // By key: a click would close a menu.
      await page.keyboard.press("ControlOrMeta+,");
      await expect(button("Back")).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const focused = await page.evaluateHandle(() => document.activeElement);
      await page.keyboard.press("Tab");
      expect(await focused.evaluate((node) => node === document.activeElement)).toBe(false);
      await page.goBack();
      await expect(button("Refresh usage")).toBeVisible();
    },
    async selectRange(name: string) {
      await tab(name).click();
      await loaded();
    },
    /** Opens a filter menu, clicks its entries in turn and closes it. */
    async filter(what: "providers" | "projects" | "models", ...entries: string[]) {
      await button(`Filter ${what}`).click();
      for (const name of entries) await page.getByRole("checkbox", { name }).click();
      await page.keyboard.press("Escape");
    },
  };
}

/** Tests that share one daemon per file. Each fails if the page threw an error. */
export function usageTest() {
  let daemon: IsolatedDaemon | undefined;
  const test = base.extend<{ usage: ReturnType<typeof usageScreen> }>({
    async usage({ page }, use) {
      const errors: string[] = [];
      page.on("pageerror", ({ message }) => errors.push(message));
      // A new browser is asked once the daemon has named its plugins, which may be at any moment.
      const question = page.getByText("Allow plugin in this app?", { exact: true });
      await page.addLocatorHandler(question, () =>
        page.getByRole("button", { name: "Allow", exact: true }).click(),
      );
      await use(usageScreen(page, daemon!.baseUrl));
      expect(errors).toEqual([]);
    },
  });
  test.beforeAll(async () => {
    test.setTimeout(90_000);
    daemon = await startIsolatedDaemon();
  });
  test.afterAll(() => daemon?.stop());
  return test;
}

/** Where a shown element is. */
export async function boxOf(element: Locator) {
  const box = await element.boundingBox();
  if (!box) throw new Error(`${element} is not shown`);
  return { ...box, right: box.x + box.width };
}
