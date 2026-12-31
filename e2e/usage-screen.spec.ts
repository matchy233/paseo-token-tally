import { expect, type Locator, type Page } from "@playwright/test";
import { E2E_MODELS, E2E_PROJECTS } from "./support/fixtures.js";
import { boxOf, usageTest } from "./support/usage.js";

const test = usageTest();
const { claudePriced, claudeUnpriced, codexPriced } = E2E_MODELS;
const { alpha, beta } = E2E_PROJECTS;
const SELECTED = ["aria-selected", "true"] as const;

test("shows usage by provider, model, project and hour, for each metric and period", async ({
  page,
  usage,
}) => {
  await usage.open();
  await expect(page.getByRole("heading", { name: "Usage" })).toBeVisible();
  for (const text of [/^Claude Code\b/, /^Codex\b/, /vs the previous/i]) {
    await expect(page.getByText(text).first()).toBeVisible();
  }
  for (const model of Object.values(E2E_MODELS)) await expect(usage.button(model)).toBeVisible();
  const unpriced = usage.button(claudeUnpriced).getByText("Unpriced", { exact: true });
  await expect(unpriced).toBeVisible();
  await expect(page.getByRole("tab", { name: "Agent" })).toHaveCount(0);

  await usage.tab("Project").click();
  for (const project of [alpha, beta]) {
    await expect(page.getByText(project, { exact: true }).first()).toBeVisible();
  }
  await usage.tab("Hour").click();
  await expect(page.getByText("Total", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("tablist", { name: "Rows per page" })).toHaveCount(0);
  await usage.tab("Model").click();
  await expect(usage.button(claudePriced)).toBeVisible();

  await usage.tab("Tokens").click();
  await expect(page.getByText("Tokens by type", { exact: true })).toBeVisible();
  await usage.tab("Limits").click();
  await expect(page.getByRole("tablist", { name: "Usage period" })).toHaveCount(0);
  await usage.tab("Cost").click();
  await expect(page.getByText("Cost by type", { exact: true })).toBeVisible();

  await usage.selectRange("7 days");
  await expect(usage.tab("Day")).toBeVisible();
  await usage.selectRange("30 days");
  await expect(usage.button(claudePriced)).toBeVisible();
  await usage.selectRange("Past 24h");
  await expect(usage.tab("Hour")).toBeVisible();

  // Leaves for the workspace and comes back through the Command Center.
  await page.getByText(alpha, { exact: true }).nth(1).click();
  await expect(usage.button("Filter providers")).toHaveCount(0);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
  await page.getByPlaceholder(/Search workspaces/).fill("Open usage");
  await page.getByText("Open usage", { exact: true }).first().click();
  await usage.loaded();
  await expect(page.getByRole("heading", { name: "Usage" })).toBeVisible();
});

test("divides days into pages, and remembers their size", async ({ page, usage }) => {
  const rows = (count: number | string) => usage.tab(String(count), "Rows per page");
  const showing = (from: number, to: string) =>
    expect(page.getByText(new RegExp(`^Showing ${from}–${to} of 1[345]$`))).toBeVisible();
  await usage.open();
  await usage.tab("Hour").click();
  await usage.selectRange("30 days");
  await showing(1, "10");
  // Sizes that would show all rows anyway are left out.
  for (const size of [20, 50]) await expect(rows(size)).toHaveCount(0);
  await rows(5).click();
  await showing(1, "5");
  await usage.button("Next page").click();
  await showing(6, "10");

  await usage.selectRange("90 days");
  await rows(20).click();
  await showing(1, "1[345]");
  await expect(usage.button("Next page")).toBeDisabled();
  await expect(rows(20)).toHaveAttribute(...SELECTED);

  // Paseo writes preferences a moment later.
  await page.waitForTimeout(400);
  await usage.open();
  await expect(usage.tab("Day")).toHaveAttribute(...SELECTED);
  await expect(rows(20)).toHaveAttribute(...SELECTED);
  await showing(1, "1[345]");
  await rows(10).click();
  await showing(1, "10");
});

test("filters by provider, project and model", async ({ page, usage }) => {
  const shows = async (model: string, hidden: string) => {
    await expect(usage.button(model)).toBeVisible();
    await expect(usage.button(hidden)).toHaveCount(0);
  };
  await usage.open();
  await usage.button("Filter providers").click();
  const all = page.getByRole("checkbox", { name: "All providers" });
  await all.click();
  await expect(page.getByText("No providers", { exact: true })).toBeVisible();
  await expect(page.getByText("No activity in this window.", { exact: true })).toBeVisible();
  await all.click();
  await expect(usage.button("Filter providers")).toHaveText("All providers");
  await page.getByRole("checkbox", { name: "Claude Code" }).click();
  await page.keyboard.press("Escape");
  await shows(codexPriced, claudePriced);
  await usage.filter("providers", "All providers");
  await expect(usage.button(claudePriced)).toBeVisible();

  await usage.filter("projects", beta);
  await shows(claudePriced, claudeUnpriced);
  await usage.filter("projects", beta, alpha);
  await shows(claudeUnpriced, claudePriced);
  await usage.filter("projects", "All projects");

  // With one machine on a wide screen the models are part of the breadcrumb.
  const breadcrumb = page.getByRole("navigation", { name: "Usage breadcrumb" });
  await expect(breadcrumb.getByRole("button", { name: "Filter models" })).toBeVisible();
  await usage.filter("models", "All models", codexPriced);
  await shows(codexPriced, claudePriced);
  await usage.filter("models", "All models");
  await expect(usage.button(claudePriced)).toBeVisible();
});

/** A point on a ring, some degrees clockwise from its top, and its center. */
async function pointsOf(ring: Locator, degrees: number) {
  await ring.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await boxOf(ring);
  const center = [x + width / 2, y + height / 2] as const;
  const radius = (width / 2 - 4) * 0.83;
  const angle = (degrees * Math.PI) / 180;
  const slice = [
    center[0] + radius * Math.sin(angle),
    center[1] - radius * Math.cos(angle),
  ] as const;
  return { center, slice };
}

test("draws the breakdown beside its table, and opens details from both", async ({
  page,
  usage,
}) => {
  await usage.open();
  await usage.tab("Bar", "Chart style").click();
  await expect(usage.tab("Bar", "Chart style")).toHaveAttribute(...SELECTED);
  await usage.tab("Line", "Chart style").click();

  const ring = usage.donut("Model");
  await expect(ring).toBeVisible();
  await expect(ring).toHaveAttribute("tabindex", "-1");
  await expect(page.getByRole("tablist", { name: "Breakdown display" })).toHaveCount(0);
  const row = await boxOf(usage.button(claudePriced));
  expect((await boxOf(ring)).right).toBeLessThanOrEqual(row.x + 4);

  // A model without a price has no cost, but tokens. The breakdown stays where it is.
  const models = usage.list("Model share breakdown");
  const unpriced = models.getByRole("listitem", { name: new RegExp(claudeUnpriced) });
  const breakdown = page.getByRole("heading", { name: "Breakdown", exact: true });
  await expect(unpriced).toHaveCount(0);
  const position = await boxOf(breakdown);
  await usage.tab("Tokens").click();
  await expect(unpriced).toBeVisible();
  expect(await boxOf(breakdown)).toEqual(position);
  await usage.tab("Cost").click();
  await expect(unpriced).toHaveCount(0);
  expect(await boxOf(breakdown)).toEqual(position);
  await usage.button(claudeUnpriced).hover();
  await expect(ring).toContainText("Total cost");

  const { slice, center } = await pointsOf(ring, 10);
  await page.mouse.move(...slice);
  await expect(ring).toContainText(claudePriced);
  await page.mouse.click(...slice);
  await expect(usage.dialog(claudePriced)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(usage.dialog(claudePriced)).toHaveCount(0);
  await page.mouse.move(...center);
  await page.mouse.click(...center);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await models.getByRole("listitem").first().focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("dialog").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await usage.tab("Project").click();
  await expect(usage.donut("Project")).toBeVisible();
  await usage
    .list("Project share breakdown")
    .getByRole("listitem", { name: new RegExp(alpha) })
    .click();
  await expect(usage.dialog(alpha)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(usage.dialog(alpha)).toHaveCount(0);
});

test("draws hours and days as bars, with times of day the user can move", async ({
  page,
  usage,
}) => {
  const pager = page.getByRole("tablist", { name: "Rows per page" });
  await usage.open();
  await usage.tab("Hour").click();
  await expect(usage.donut("Time of day")).toHaveCount(0);
  await expect(usage.list("Time of day share breakdown")).toBeVisible();
  await expect(pager).toHaveCount(0);
  await usage.button("Edit time ranges").click();
  await usage.button("Earlier Night start").click();
  await expect(usage.button("Reset time ranges")).toBeVisible();
  await usage.button("Reset time ranges").click();
  await usage.button("Close time ranges").click();

  await usage.selectRange("7 days");
  const weekdays = usage.list("Day of week share breakdown");
  const [highest, lowest] = [/, highest$/, /, lowest$/].map((name) =>
    weekdays.getByRole("listitem", { name }).locator("svg"),
  ) as [Locator, Locator];
  await expect(highest).toBeVisible();
  await expect(lowest).toBeVisible();
  const offset = (await boxOf(highest)).x - (await boxOf(lowest)).x;
  expect(Math.abs(offset)).toBeLessThanOrEqual(1);
  await expect(pager).toHaveCount(0);
});

test("closes a dialog on Escape pressed the moment it opens", async ({ page, usage }) => {
  await usage.open();
  // Escape lands as soon as the dialog is in the page, before the browser paints it.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const dialog = document.querySelector('[role="dialog"]');
      if (!dialog) return;
      observer.disconnect();
      document.body.dataset["escapedDialog"] = dialog.getAttribute("aria-label") ?? "";
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    observer.observe(document, { subtree: true, childList: true });
  });
  const first = usage.list("Model share breakdown").getByRole("listitem").first();
  const model = (await first.getAttribute("aria-label"))?.split(",")[0];
  expect(model).toBeTruthy();
  await first.focus();
  await page.keyboard.press("Space");
  await expect(page.locator("body")).toHaveAttribute("data-escaped-dialog", model!);
  await page.waitForTimeout(500);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test.describe("on a phone", () => {
  const width = 375;
  test.use({
    colorScheme: "dark",
    viewport: { width, height: 812 },
    hasTouch: true,
    isMobile: true,
  });

  test("switches between table and chart, and opens details on the second tap", async ({
    page,
    usage,
  }) => {
    const display = (name: "Table" | "Chart") => usage.tab(name, "Breakdown display");
    await usage.open();
    await page.mouse.move(0, 0);
    await usage.tab("Model").tap();
    await expect(display("Chart")).toBeVisible();

    // The first tap on a bar lights it up, the second one ends that.
    await usage.tab("Hour").tap();
    await display("Chart").tap();
    const hours = usage.list("Time of day share breakdown");
    await expect(hours).toBeVisible();
    const bar = hours.locator('[role="listitem"]:not([aria-disabled="true"])').first();
    const color = () => bar.evaluate((node) => getComputedStyle(node).backgroundColor);
    const before = await color();
    await bar.tap();
    await expect.poll(color).not.toBe(before);
    await bar.tap();
    await expect.poll(color).toBe(before);

    await usage.tab("Bar").tap();
    await usage.chart.tap();
    await expect(usage.chart.getByText("Claude Code", { exact: true })).toBeVisible();
    await usage.tab("Line").tap();

    await usage.tab("Model").tap();
    await display("Chart").tap();
    const ring = usage.donut("Model");
    await expect(ring).toBeVisible();
    const { slice } = await pointsOf(ring, 340);
    await page.touchscreen.tap(...slice);
    await expect(ring).toContainText(codexPriced);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.touchscreen.tap(...slice);
    await expect(usage.button("Close").first()).toBeVisible();
    await expect(page.getByText(/Codex · /).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await display("Table").tap();
    await expect(usage.button(codexPriced)).toBeVisible();
  });

  test("keeps its controls and names inside a narrow window", async ({ page, usage }) => {
    const choose = async (menu: string, entry: string) => {
      await usage.button(menu).tap();
      await page.getByRole("menuitem", { name: entry }).tap();
    };
    await usage.open();
    await expectCompactHeader(page, width);
    await choose("Usage metric", "Tokens");
    await expect(page.getByText("Tokens by type", { exact: true })).toBeVisible();
    await choose("Usage metric", "Cost");

    await usage.tab("Project").tap();
    const row = usage.button(alpha);
    await expect(row).toBeVisible();
    const name = await boxOf(row.getByText(alpha, { exact: true }));
    expect(name.width).toBeGreaterThan(50);
    const cost = await boxOf(row.getByText(/^\$/).first());
    expect(name.right).toBeLessThanOrEqual(cost.x + 1);

    await page.setViewportSize({ width: 320, height: 812 });
    await usage.button("Filter projects").tap();
    await expect(page.getByRole("checkbox", { name: "All projects", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await choose("Usage period", "90 days");
    await usage.loaded();
    await usage.tab("Day").tap();
    expect((await boxOf(usage.button("Next page"))).right).toBeLessThanOrEqual(321);
  });
});

async function expectCompactHeader(page: Page, width: number) {
  for (const name of ["Usage period", "Usage metric", "Refresh usage"]) {
    const { right } = await boxOf(page.getByRole("button", { name }));
    expect(right).toBeLessThanOrEqual(width + 1);
  }
}

/** Has the page throw an error when a part of the screen moves after it was first shown. */
async function watchUsageLayout(page: Page) {
  await page.addInitScript((model) => {
    const first = new Map<string, string>();
    function check(label: string, element: Element | null | undefined) {
      const box = element?.getBoundingClientRect();
      if (!box?.width) return;
      const bounds = [box.x, box.y, box.width, box.height].join();
      if (!first.has(label)) first.set(label, bounds);
      if (first.get(label) !== bounds) {
        throw new Error(`${label} moved from ${first.get(label)} to ${bounds}`);
      }
    }
    const labels = ["Refresh usage", "Usage chart.", "Model share donut", "Model share breakdown"];
    function sample() {
      for (const label of labels) {
        check(label, document.querySelector(`[aria-label^="${label}"]`));
      }
      const row = document.querySelectorAll(`[role="button"][aria-label="${model}"] *`);
      const isTitle = (part: Element) => !part.childElementCount && part.textContent === model;
      check(model, Array.from(row).find(isTitle));
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  }, codexPriced);
}

for (const width of [1080, 1100]) {
  test(`moves nothing while it opens in a window of ${width}px`, async ({ page, usage }) => {
    await page.setViewportSize({ width, height: 1000 });
    await watchUsageLayout(page);
    await usage.open();
    await expect(usage.button(codexPriced)).toBeVisible();
    await expect(usage.list("Model share breakdown")).toBeVisible();
    await usage.button("Refresh usage").click();
    await expect(usage.button(codexPriced)).toBeVisible();
    await expect(usage.button("Refresh usage")).toBeEnabled();
  });
}

test.describe("beside the sidebar in a small window", () => {
  const width = 800;
  test.use({ colorScheme: "dark", viewport: { width, height: 900 } });

  test("stacks its parts and moves nothing while it opens", async ({ page, usage }) => {
    await watchUsageLayout(page);
    await usage.open();
    await expect(page.getByRole("tablist", { name: "Usage period" })).toHaveCount(0);
    await expectCompactHeader(page, width);

    await expect(usage.chart).toBeVisible();
    const chart = await boxOf(usage.chart);
    expect(chart.right).toBeLessThanOrEqual(width + 1);
    expect(chart.width).toBeGreaterThan(300);

    // The totals stand in two columns, and the next section is as wide as theirs.
    const processed = await boxOf(page.getByText("Processed tokens", { exact: true }));
    const uncached = await boxOf(page.getByText("Uncached input", { exact: true }));
    expect(uncached.y).toBeGreaterThan(processed.y + 20);
    const [totals, byType] = await Promise.all(
      ["Totals", "Cost by type"].map((name) =>
        boxOf(page.getByRole("heading", { name }).locator("xpath=..")),
      ),
    );
    expect(byType!.width).toBeGreaterThan(totals!.width * 0.85);

    const legend = await boxOf(usage.list("Model share breakdown"));
    expect(legend.x).toBeGreaterThanOrEqual((await boxOf(usage.donut("Model"))).right);
  });
});

test("marks each day of a week, and the one under the mouse", async ({ page, usage }) => {
  const { chart } = usage;
  const [dot, activeDot, activeBand] = ["static-dot", "active-dot", "active-band"].map((part) =>
    chart.getByTestId(`usage-chart-${part}`),
  ) as [Locator, Locator, Locator];
  await usage.open();
  await usage.selectRange("7 days");
  await expect(dot.first()).toBeVisible();
  const count = await dot.count();
  expect(count).toBeGreaterThanOrEqual(7);
  expect(count % 7).toBe(0);
  const { x, y, width, height } = await boxOf(chart);
  await page.mouse.move(x + width * 0.55, y + height * 0.45);
  await expect(activeBand).toBeVisible();
  await expect(activeDot.first()).toBeVisible();
  await expect(chart.getByText("Total", { exact: true })).toBeVisible();

  await usage.selectRange("30 days");
  await expect(dot).toHaveCount(0);
  await page.mouse.move(x + width * 0.45, y + height * 0.45);
  await expect(activeBand).toHaveCount(0);
  await expect(activeDot.first()).toBeVisible();
});

test("opens again on the days picked in the calendar with mouse and keyboard", async ({
  page,
  usage,
}) => {
  await usage.open();
  await usage.tab("Custom").click();
  const calendar = usage.dialog("Custom period");
  const days = calendar.getByRole("group").getByRole("button");
  // The title leads to the months of a year, which take the same room as the days.
  const { width, height } = await boxOf(calendar);
  await calendar.getByRole("button", { expanded: false }).press("Enter");
  await expect(days).toHaveCount(12);
  expect(await boxOf(calendar)).toMatchObject({ width, height });
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await expect(days.first()).toBeFocused();
  await days.nth(2).click();
  await days.nth(5).hover();
  await expect(calendar.getByText(/ · 4 days$/)).toBeVisible();
  // The focus follows the arrow keys into the month before and back.
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(":focus")).toHaveAccessibleName(/ 2[4-7], /);
  await page.keyboard.press("ArrowDown");
  await expect(days.nth(2)).toBeFocused();
  for (const key of ["ArrowDown", "ArrowRight", "ArrowRight"]) await page.keyboard.press(key);
  await expect(days.nth(11)).toBeFocused();
  await page.keyboard.press("Enter");
  await usage.button("Apply").click();
  const picked = page
    .getByRole("tablist", { name: "Usage period" })
    .getByRole("tab", { name: /^[A-Z][a-z]{2} 3 – [A-Z][a-z]{2} 12/ });
  await expect(picked).toHaveAttribute(...SELECTED);
  await expect(page.getByText("Daily cost", { exact: true })).toBeVisible();

  await page.waitForTimeout(400);
  await usage.open();
  await expect(picked).toHaveAttribute(...SELECTED);

  // On the narrowest phone the long label gives way, and the buttons stay on the screen.
  await usage.tab("Tokens").click();
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(usage.button("Usage period")).toBeVisible();
  expect((await boxOf(usage.button("Refresh usage"))).right).toBeLessThanOrEqual(320);
});
