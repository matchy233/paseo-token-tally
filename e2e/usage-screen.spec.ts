import { expect, test, type Page } from "@playwright/test";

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

test("opens Usage via sidebar and Command Center and renders providers, breakdowns, tabs, and ranges", async ({
  page,
}) => {
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);

  await expect(page.getByRole("heading", { name: "Usage" })).toBeVisible();
  await expect(page.getByText(/^Claude Code\b/).first()).toBeVisible();
  await expect(page.getByText(/^Codex\b/).first()).toBeVisible();
  await expect(page.getByText(/vs the previous/i).first()).toBeVisible();

  // Default Model breakdown shows priced models and the unpriced custom model.
  const pricedClaudeRow = page.getByRole("button", { name: E2E_MODELS.claudePriced });
  const pricedCodexRow = page.getByRole("button", { name: E2E_MODELS.codexPriced });
  const unpricedRow = page.getByRole("button", { name: E2E_MODELS.claudeUnpriced });
  await expect(pricedClaudeRow).toBeVisible();
  await expect(pricedCodexRow).toBeVisible();
  await expect(unpricedRow).toBeVisible();
  await expect(unpricedRow.getByText("Unpriced", { exact: true })).toBeVisible();

  // Breakdown switches: Project -> Hour (with pagination) -> Model, and Agent tab is absent.
  await expect(page.getByRole("tab", { name: "Agent" })).toHaveCount(0);

  await page.getByRole("tab", { name: "Project" }).click();
  await expect(page.getByText(E2E_PROJECTS.alpha, { exact: true }).first()).toBeVisible();
  await expect(page.getByText(E2E_PROJECTS.beta, { exact: true }).first()).toBeVisible();

  await page.getByRole("tab", { name: "Hour" }).click();
  await expect(page.getByText("Total", { exact: true }).first()).toBeVisible();
  // Past 24h Hour breakdown shows all active hours without a pager.
  await expect(page.getByRole("tablist", { name: "Rows per page" })).toHaveCount(0);

  // 30 days Day breakdown restricts pager options to 5/10/All (no 20 or 50).
  await page.getByRole("tab", { name: "30 days" }).click();
  await waitForUsageLoaded(page);
  await expect(page.getByText(/^Showing 1\u201310 of 1[345]$/)).toBeVisible();
  const rowsPerPage30 = page.getByRole("tablist", { name: "Rows per page" });
  await expect(rowsPerPage30.getByRole("tab", { name: "20" })).toHaveCount(0);
  await expect(rowsPerPage30.getByRole("tab", { name: "50" })).toHaveCount(0);
  await rowsPerPage30.getByRole("tab", { name: "5", exact: true }).click();
  await expect(page.getByText(/^Showing 1\u20135 of 1[345]$/)).toBeVisible();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByText(/^Showing 6\u201310 of 1[345]$/)).toBeVisible();

  // 90 days Day breakdown offers full 5/10/20/50/All options and persists pageSize=20 across reload.
  await page.getByRole("tab", { name: "90 days" }).click();
  await waitForUsageLoaded(page);
  const rowsPerPage90 = page.getByRole("tablist", { name: "Rows per page" });
  await rowsPerPage90.getByRole("tab", { name: "20" }).click();
  await expect(page.getByText(/^Showing 1\u20131[345] of 1[345]$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();
  await expect(rowsPerPage90.getByRole("tab", { name: "20" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // Give device preference write a moment to settle, then verify Day + pageSize=20 persist across reload.
  await page.waitForTimeout(400);
  const reloadSession = await openUsageScreen(page, daemon.baseUrl);
  await expect(page.getByRole("tab", { name: "Day", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("tablist", { name: "Rows per page" }).getByRole("tab", { name: "20" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText(/^Showing 1\u20131[345] of 1[345]$/)).toBeVisible();

  // Restore default page size 10 and Past 24h so later checks stay clean.
  await page.getByRole("tablist", { name: "Rows per page" }).getByRole("tab", { name: "10" }).click();
  await expect(page.getByText(/^Showing 1\u201310 of 1[345]$/)).toBeVisible();
  await page.getByRole("tab", { name: "Past 24h" }).click();
  await waitForUsageLoaded(page);

  await page.getByRole("tab", { name: "Model" }).click();
  await expect(pricedClaudeRow).toBeVisible();

  // Metric tabs: Cost -> Tokens -> Limits -> Cost.
  await page.getByRole("tab", { name: "Tokens" }).click();
  await expect(page.getByText("Tokens by type", { exact: true })).toBeVisible();

  await page.getByRole("tab", { name: "Limits" }).click();
  await expect(page.getByRole("tablist", { name: "Usage period" })).toHaveCount(0);

  await page.getByRole("tab", { name: "Cost" }).click();
  await expect(page.getByText("Cost by type", { exact: true })).toBeVisible();

  // Time range switches: 7 days -> 30 days -> Past 24h.
  await page.getByRole("tab", { name: "7 days" }).click();
  await waitForUsageLoaded(page);
  await expect(page.getByRole("tab", { name: "Day", exact: true })).toBeVisible();

  await page.getByRole("tab", { name: "30 days" }).click();
  await waitForUsageLoaded(page);
  await expect(pricedClaudeRow).toBeVisible();

  await page.getByRole("tab", { name: "Past 24h" }).click();
  await waitForUsageLoaded(page);
  await expect(page.getByRole("tab", { name: "Hour" })).toBeVisible();

  // Navigate to the alpha-app workspace, then reopen Usage via Command Center.
  await page.getByText(E2E_PROJECTS.alpha, { exact: true }).nth(1).click();
  await expect(page.getByRole("button", { name: "Filter providers" })).toHaveCount(0);

  const shortcut = process.platform === "darwin" ? "Meta+k" : "Control+k";
  await page.keyboard.press(shortcut);
  await page.getByPlaceholder(/Search workspaces/).fill("Open usage");
  await page.getByText("Open usage", { exact: true }).first().click();
  await waitForUsageLoaded(page);
  await expect(page.getByRole("heading", { name: "Usage" })).toBeVisible();

  expect([...pageErrors, ...reloadSession.pageErrors]).toEqual([]);
});

test("filters by provider, project, and model via breadcrumb and filter bar menus", async ({
  page,
}) => {
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);

  // Provider menu: toggle All providers <-> none ("No providers"), then isolate Codex.
  await page.getByRole("button", { name: "Filter providers" }).click();
  await page.getByRole("checkbox", { name: "All providers" }).click();
  await expect(page.getByText("No providers", { exact: true })).toBeVisible();
  await expect(page.getByText("No activity in this window.", { exact: true })).toBeVisible();

  await page.getByRole("checkbox", { name: "All providers" }).click();
  await expect(page.getByRole("button", { name: "Filter providers" })).toHaveText("All providers");

  await page.getByRole("checkbox", { name: "Claude Code" }).click();
  await page.keyboard.press("Escape");

  await expect(page.getByRole("button", { name: E2E_MODELS.codexPriced })).toBeVisible();
  await expect(page.getByRole("button", { name: E2E_MODELS.claudePriced })).toHaveCount(0);

  // Restore All providers.
  await page.getByRole("button", { name: "Filter providers" }).click();
  await page.getByRole("checkbox", { name: "All providers" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: E2E_MODELS.claudePriced })).toBeVisible();

  // Project menu: filter to alpha-app, then beta-lib, then restore All projects.
  await page.getByRole("button", { name: "Filter projects" }).click();
  await page.getByRole("checkbox", { name: E2E_PROJECTS.beta }).click();
  await page.keyboard.press("Escape");

  await expect(page.getByRole("button", { name: E2E_MODELS.claudePriced })).toBeVisible();
  await expect(page.getByRole("button", { name: E2E_MODELS.claudeUnpriced })).toHaveCount(0);

  await page.getByRole("button", { name: "Filter projects" }).click();
  await page.getByRole("checkbox", { name: E2E_PROJECTS.beta }).click();
  await page.getByRole("checkbox", { name: E2E_PROJECTS.alpha }).click();
  await page.keyboard.press("Escape");

  await expect(page.getByRole("button", { name: E2E_MODELS.claudeUnpriced })).toBeVisible();
  await expect(page.getByRole("button", { name: E2E_MODELS.claudePriced })).toHaveCount(0);

  await page.getByRole("button", { name: "Filter projects" }).click();
  await page.getByRole("checkbox", { name: "All projects" }).click();
  await page.keyboard.press("Escape");

  // Model menu lives inside the breadcrumb on single-host wide screens: filter to a single model, then restore All models.
  const breadcrumb = page.getByRole("navigation", { name: "Usage breadcrumb" });
  await expect(breadcrumb.getByRole("button", { name: "Filter models" })).toBeVisible();
  await breadcrumb.getByRole("button", { name: "Filter models" }).click();
  await page.getByRole("checkbox", { name: "All models" }).click();
  await page.getByRole("checkbox", { name: E2E_MODELS.codexPriced }).click();
  await page.keyboard.press("Escape");

  await expect(page.getByRole("button", { name: E2E_MODELS.codexPriced })).toBeVisible();
  await expect(page.getByRole("button", { name: E2E_MODELS.claudePriced })).toHaveCount(0);

  await page.getByRole("button", { name: "Filter models" }).click();
  await page.getByRole("checkbox", { name: "All models" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: E2E_MODELS.claudePriced })).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test("renders Breakdown charts side-by-side on wide screens, supports Line/Bar toggle, Hour daypart editor, and Day weekday bars", async ({
  page,
}) => {
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);
  await page.getByRole("tab", { name: "Model", exact: true }).click();
  await page.getByRole("tab", { name: "Cost", exact: true }).click();

  // Top UsageChart toggles between Line and Bar cleanly.
  const chartStyleToggle = page.getByRole("tablist", { name: "Chart style" });
  await expect(chartStyleToggle).toBeVisible();
  await chartStyleToggle.getByRole("tab", { name: "Bar", exact: true }).click();
  await expect(chartStyleToggle.getByRole("tab", { name: "Bar", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await chartStyleToggle.getByRole("tab", { name: "Line", exact: true }).click();

  const ring = page.getByRole("img", { name: /Model share donut chart/ });
  const legend = page.getByRole("list", { name: "Model share breakdown" });
  const topModelRow = page.getByRole("button", { name: E2E_MODELS.claudePriced });
  await expect(ring).toBeVisible();
  await expect(ring).toHaveAttribute("tabindex", "-1");
  await expect(page.getByRole("tablist", { name: "Breakdown display" })).toHaveCount(0);

  const ringBox = await ring.boundingBox();
  const rowBox = await topModelRow.boundingBox();
  expect(ringBox).not.toBeNull();
  expect(rowBox).not.toBeNull();
  expect(ringBox!.x + ringBox!.width).toBeLessThanOrEqual(rowBox!.x + 4);

  // Hovering the last row can scroll the pane. Switching metrics returns it to the top.
  const unpricedItem = legend.getByRole("listitem", { name: new RegExp(E2E_MODELS.claudeUnpriced) });
  await expect(unpricedItem).toHaveCount(0);
  const breakdown = page.getByRole("heading", { name: "Breakdown", exact: true });
  const initialPosition = await breakdown.boundingBox();
  expect(initialPosition).not.toBeNull();
  await page.getByRole("tab", { name: "Tokens", exact: true }).click();
  await expect(unpricedItem).toBeVisible();
  expect(await breakdown.boundingBox()).toEqual(initialPosition);
  await page.getByRole("tab", { name: "Cost", exact: true }).click();
  await expect(unpricedItem).toHaveCount(0);
  expect(await breakdown.boundingBox()).toEqual(initialPosition);

  await page.getByRole("button", { name: E2E_MODELS.claudeUnpriced }).hover();
  await expect(ring).toContainText("Total cost");

  // Hovering and clicking the top slice (10 deg clockwise from 12 o'clock) opens that exact model.
  await ring.scrollIntoViewIfNeeded();
  const activeBox = await ring.boundingBox();
  expect(activeBox).not.toBeNull();
  const cx = activeBox!.x + activeBox!.width / 2;
  const cy = activeBox!.y + activeBox!.height / 2;
  const radius = (activeBox!.width / 2 - 4) * 0.83;
  const angle = (10 * Math.PI) / 180;
  const sliceX = cx + radius * Math.sin(angle);
  const sliceY = cy - radius * Math.cos(angle);
  await page.mouse.move(sliceX, sliceY);
  await expect(ring).toContainText(E2E_MODELS.claudePriced);
  await page.mouse.click(sliceX, sliceY);
  const modelDialog = page.getByRole("dialog", { name: E2E_MODELS.claudePriced });
  await expect(modelDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modelDialog).toHaveCount(0);

  // Clicking the center hole does not open any dialog.
  await page.mouse.move(cx, cy);
  await page.mouse.click(cx, cy);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Project tab shows Project donut and opens Project dialog from legend.
  await page.getByRole("tab", { name: "Project", exact: true }).click();
  const projectRing = page.getByRole("img", { name: /Project share donut chart/ });
  await expect(projectRing).toBeVisible();
  await page
    .getByRole("list", { name: "Project share breakdown" })
    .getByRole("listitem", { name: new RegExp(E2E_PROJECTS.alpha) })
    .click();
  const projectDialog = page.getByRole("dialog", { name: E2E_PROJECTS.alpha });
  await expect(projectDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(projectDialog).toHaveCount(0);

  // Hour tab shows the Time of day horizontal bar chart (no donut, no pager) and editable time ranges.
  await page.getByRole("tab", { name: "Hour", exact: true }).click();
  await expect(page.getByRole("img", { name: /Time of day share donut chart/ })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Time of day share breakdown" })).toBeVisible();
  await expect(page.getByRole("tablist", { name: "Rows per page" })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit time ranges" }).click();
  await page.getByRole("button", { name: "Earlier Night start" }).click();
  await expect(page.getByRole("button", { name: "Reset time ranges" })).toBeVisible();
  await page.getByRole("button", { name: "Reset time ranges" }).click();
  await page.getByRole("button", { name: "Close time ranges" }).click();

  // 7 days Day tab shows the weekday horizontal bar chart with peak/lowest icons and no pager; restore Past 24h + Model tab.
  await page.getByRole("tab", { name: "7 days" }).click();
  await waitForUsageLoaded(page);
  const weekdayList = page.getByRole("list", { name: "Day of week share breakdown" });
  await expect(weekdayList).toBeVisible();
  const peakBadge = weekdayList.getByRole("listitem", { name: /, highest$/ }).locator("svg");
  const lowestBadge = weekdayList.getByRole("listitem", { name: /, lowest$/ }).locator("svg");
  await expect(peakBadge).toBeVisible();
  await expect(lowestBadge).toBeVisible();
  const peakBadgeBox = await peakBadge.boundingBox();
  const lowestBadgeBox = await lowestBadge.boundingBox();
  expect(peakBadgeBox).not.toBeNull();
  expect(lowestBadgeBox).not.toBeNull();
  expect(Math.abs(peakBadgeBox!.x - lowestBadgeBox!.x)).toBeLessThanOrEqual(1);
  await expect(page.getByRole("tablist", { name: "Rows per page" })).toHaveCount(0);
  await page.getByRole("tab", { name: "Past 24h" }).click();
  await waitForUsageLoaded(page);
  await page.getByRole("tab", { name: "Model", exact: true }).click();

  // Model legend opens details with Space as well as Enter.
  const firstModelLegend = page
    .getByRole("list", { name: "Model share breakdown" })
    .getByRole("listitem")
    .first();
  await firstModelLegend.focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("dialog").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});

test("closes a dialog on Escape pressed the moment it opens", async ({ page }) => {
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);
  await page.getByRole("tab", { name: "Model", exact: true }).click();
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
  const firstLegend = page
    .getByRole("list", { name: "Model share breakdown" })
    .getByRole("listitem")
    .first();
  const model = (await firstLegend.getAttribute("aria-label"))?.split(",")[0];
  expect(model).toBeTruthy();
  await firstLegend.focus();
  await page.keyboard.press("Space");
  await expect(page.locator("body")).toHaveAttribute("data-escaped-dialog", model!);
  await page.waitForTimeout(500);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});

test("toggles Table and Chart on compact mobile viewports and opens details on two-tap touch", async ({
  browser,
}) => {
  const context = await browser.newContext({
    colorScheme: "dark",
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  try {
    const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);
    await page.mouse.move(0, 0);

    await page.getByRole("tab", { name: "Model", exact: true }).tap();
    const displayToggle = page.getByRole("tablist", { name: "Breakdown display" });
    await expect(displayToggle).toBeVisible();

    await page.getByRole("tab", { name: "Hour", exact: true }).tap();
    await expect(displayToggle).toBeVisible();
    await displayToggle.getByRole("tab", { name: "Chart", exact: true }).tap();
    const daypartList = page.getByRole("list", { name: "Time of day share breakdown" });
    await expect(daypartList).toBeVisible();
    // First touch tap on a positive daypart bar row highlights it instead of toggling back off.
    const activeDaypart = daypartList.locator('[role="listitem"]:not([aria-disabled="true"])').first();
    const beforeBg = await activeDaypart.evaluate((node) => getComputedStyle(node).backgroundColor);
    await activeDaypart.tap();
    await expect
      .poll(() => activeDaypart.evaluate((node) => getComputedStyle(node).backgroundColor))
      .not.toBe(beforeBg);
    await activeDaypart.tap();
    await expect
      .poll(() => activeDaypart.evaluate((node) => getComputedStyle(node).backgroundColor))
      .toBe(beforeBg);

    // Touch tap on the Bar plot opens its tooltip.
    await page.getByRole("tab", { name: "Bar", exact: true }).tap();
    const usagePlot = page.getByRole("img", { name: /Usage chart\. Point at or tap/ });
    await usagePlot.tap();
    await expect(usagePlot.getByText("Claude Code", { exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "Line", exact: true }).tap();

    await page.getByRole("tab", { name: "Model", exact: true }).tap();
    await displayToggle.getByRole("tab", { name: "Chart", exact: true }).tap();

    const ring = page.getByRole("img", { name: /Model share donut chart/ });
    await expect(ring).toBeVisible();
    await ring.scrollIntoViewIfNeeded();
    const ringBox = await ring.boundingBox();
    expect(ringBox).not.toBeNull();

    // Tap the smaller codex slice (340 deg): first tap highlights only, second tap opens its dialog.
    const cx = ringBox!.x + ringBox!.width / 2;
    const cy = ringBox!.y + ringBox!.height / 2;
    const radius = (ringBox!.width / 2 - 4) * 0.83;
    const angle = (340 * Math.PI) / 180;
    const tapX = cx + radius * Math.sin(angle);
    const tapY = cy - radius * Math.cos(angle);

    await page.touchscreen.tap(tapX, tapY);
    await expect(ring).toContainText(E2E_MODELS.codexPriced);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.touchscreen.tap(tapX, tapY);
    await expect(page.getByRole("button", { name: "Close" }).first()).toBeVisible();
    await expect(page.getByText(/Codex · /).first()).toBeVisible();
    await page.keyboard.press("Escape");

    // Compact header uses T3-style dropdown menus without overflowing the 375px viewport.
    for (const label of ["Usage period", "Usage metric", "Refresh usage"]) {
      const box = await page.getByRole("button", { name: label }).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(376);
    }
    await page.getByRole("button", { name: "Usage metric" }).tap();
    await page.getByRole("menuitem", { name: "Tokens" }).tap();
    await expect(page.getByText("Tokens by type", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Usage metric" }).tap();
    await page.getByRole("menuitem", { name: "Cost" }).tap();

    // Project table stacks figures in a single narrow right column with readable project names.
    await page.getByRole("tab", { name: "Project", exact: true }).tap();
    await displayToggle.getByRole("tab", { name: "Table", exact: true }).tap();
    const projectRow = page.getByRole("button", { name: E2E_PROJECTS.alpha });
    await expect(projectRow).toBeVisible();
    const projectNameBox = await projectRow
      .getByText(E2E_PROJECTS.alpha, { exact: true })
      .boundingBox();
    const projectCostBox = await projectRow.getByText(/^\$/).first().boundingBox();
    expect(projectNameBox).not.toBeNull();
    expect(projectCostBox).not.toBeNull();
    expect(projectNameBox!.width).toBeGreaterThan(50);
    expect(projectNameBox!.x + projectNameBox!.width).toBeLessThanOrEqual(projectCostBox!.x + 1);

    // Even at 320px, Filter projects is clickable and Pager controls stay within the viewport.
    await page.setViewportSize({ width: 320, height: 812 });
    await page.getByRole("button", { name: "Filter projects" }).tap();
    await expect(page.getByRole("checkbox", { name: "All projects", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    // Switch to 90 days Day table so the full 5/10/20/50/All Pager renders and stays within 320px.
    await page.getByRole("button", { name: "Usage period" }).tap();
    await page.getByRole("menuitem", { name: "90 days" }).tap();
    await waitForUsageLoaded(page);
    await page.getByRole("tab", { name: "Day", exact: true }).tap();
    await displayToggle.getByRole("tab", { name: "Table", exact: true }).tap();
    const nextPageBox = await page.getByRole("button", { name: "Next page" }).boundingBox();
    expect(nextPageBox).not.toBeNull();
    expect(nextPageBox!.x + nextPageBox!.width).toBeLessThanOrEqual(321);

    expect(pageErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

async function watchUsageLayout(page: Page) {
  await page.addInitScript((model) => {
    const first = new Map<string, string>();
    function check(label: string, element: Element | null) {
      const box = element?.getBoundingClientRect();
      if (!box?.width) return;
      const bounds = [box.x, box.y, box.width, box.height].join(",");
      if (!first.has(label)) first.set(label, bounds);
      if (first.get(label) !== bounds) throw new Error(`${label} moved from ${first.get(label)} to ${bounds}`);
    }
    function sample() {
      for (const label of ["Refresh usage", "Usage chart.", "Model share donut", "Model share breakdown"]) {
        check(label, document.querySelector(`[aria-label^="${label}"]`));
      }
      const row = document.querySelector(`[role="button"][aria-label="${model}"]`);
      const title = Array.from(row?.querySelectorAll("*") ?? []).find(
        (el) => el.childElementCount === 0 && el.textContent === model,
      );
      check(model, title ?? null);
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  }, E2E_MODELS.codexPriced);
}

for (const width of [1080, 1100]) {
  test(`keeps the breakdown still while opening a ${width}px window with the sidebar`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await watchUsageLayout(page);
    const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);
    const row = page.getByRole("button", { name: E2E_MODELS.codexPriced });
    await expect(row).toBeVisible();
    await expect(page.getByRole("list", { name: "Model share breakdown" })).toBeVisible();
    await page.getByRole("button", { name: "Refresh usage" }).click();
    await expect(row).toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh usage" })).toBeEnabled();
    expect(pageErrors).toEqual([]);
  });
}

test("adapts header, hero chart, Totals, and ShareBar to narrow desktop panes with sidebar open", async ({
  browser,
}) => {
  const context = await browser.newContext({
    colorScheme: "dark",
    viewport: { width: 800, height: 900 },
  });
  const page = await context.newPage();
  try {
    await watchUsageLayout(page);
    const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);

    // Narrow desktop pane (< 896px) uses T3-style Select dropdowns in a single non-overflowing row.
    await expect(page.getByRole("tablist", { name: "Usage period" })).toHaveCount(0);
    for (const label of ["Usage period", "Usage metric", "Refresh usage"]) {
      const box = await page.getByRole("button", { name: label }).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(801);
    }

    // Hero stacks vertically so the chart stays fully visible inside the pane.
    const chartPlot = page.getByRole("img", { name: /Usage chart\. Point at or tap/ });
    await expect(chartPlot).toBeVisible();
    const chartBox = await chartPlot.boundingBox();
    expect(chartBox).not.toBeNull();
    expect(chartBox!.x + chartBox!.width).toBeLessThanOrEqual(801);
    expect(chartBox!.width).toBeGreaterThan(300);

    // Totals wraps to 2 columns instead of squeezing 5 columns into one row.
    const processedBox = await page.getByText("Processed tokens", { exact: true }).boundingBox();
    const uncachedBox = await page.getByText("Uncached input", { exact: true }).boundingBox();
    expect(processedBox).not.toBeNull();
    expect(uncachedBox).not.toBeNull();
    expect(uncachedBox!.y).toBeGreaterThan(processedBox!.y + 20);

    // Cost by type expands to full pane width rather than stopping at 50%.
    const totalsHeaderBox = await page
      .getByRole("heading", { name: "Totals" })
      .locator("xpath=..")
      .boundingBox();
    const costByTypeHeaderBox = await page
      .getByRole("heading", { name: "Cost by type" })
      .locator("xpath=..")
      .boundingBox();
    expect(totalsHeaderBox).not.toBeNull();
    expect(costByTypeHeaderBox).not.toBeNull();
    expect(costByTypeHeaderBox!.width).toBeGreaterThan(totalsHeaderBox!.width * 0.85);

    // When the donut sits stacked above the table in a 440..719px pane, its legend renders beside it on the right.
    const modelRingBox = await page
      .getByRole("img", { name: /Model share donut chart/ })
      .boundingBox();
    const modelLegendBox = await page
      .getByRole("list", { name: "Model share breakdown" })
      .boundingBox();
    expect(modelRingBox).not.toBeNull();
    expect(modelLegendBox).not.toBeNull();
    expect(modelLegendBox!.x).toBeGreaterThanOrEqual(modelRingBox!.x + modelRingBox!.width);

    expect(pageErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("shows 7 days sparse line node dots, day band on hover, active dots across ranges, and 7 day ticks", async ({
  page,
}) => {
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);
  await page.getByRole("tab", { name: "7 days", exact: true }).click();
  await waitForUsageLoaded(page);

  const usagePlot = page.getByRole("img", { name: /Usage chart\. Point at or tap/ });
  await expect(usagePlot).toBeVisible();

  // 7 days renders static hollow dots for each active provider (multiple of 7).
  const staticDots = usagePlot.getByTestId("usage-chart-static-dot");
  await expect(staticDots.first()).toBeVisible();
  const staticDotCount = await staticDots.count();
  expect(staticDotCount).toBeGreaterThanOrEqual(7);
  expect(staticDotCount % 7).toBe(0);

  // Hovering the 7d plot reveals the day band, 8px active dots, and tooltip.
  const plotBox = await usagePlot.boundingBox();
  expect(plotBox).not.toBeNull();
  await page.mouse.move(plotBox!.x + plotBox!.width * 0.55, plotBox!.y + plotBox!.height * 0.45);
  await expect(usagePlot.getByTestId("usage-chart-active-band")).toBeVisible();
  await expect(usagePlot.getByTestId("usage-chart-active-dot").first()).toBeVisible();
  await expect(usagePlot.getByText("Total", { exact: true })).toBeVisible();

  // Switching to 30 days removes static dots and the day band while keeping hover active dots.
  await page.getByRole("tab", { name: "30 days", exact: true }).click();
  await waitForUsageLoaded(page);
  await expect(usagePlot.getByTestId("usage-chart-static-dot")).toHaveCount(0);
  await page.mouse.move(plotBox!.x + plotBox!.width * 0.45, plotBox!.y + plotBox!.height * 0.45);
  await expect(usagePlot.getByTestId("usage-chart-active-band")).toHaveCount(0);
  await expect(usagePlot.getByTestId("usage-chart-active-dot").first()).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test("opens again on the days picked in the calendar with mouse and keyboard", async ({ page }) => {
  const { pageErrors } = await openUsageScreen(page, daemon.baseUrl);
  await page.getByRole("tab", { name: "Custom" }).click();
  await page.getByRole("button", { name: "Previous month" }).click();
  const calendar = page.getByRole("dialog", { name: "Custom period" });
  const days = calendar.getByRole("group").getByRole("button");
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
  await page.getByRole("button", { name: "Apply" }).click();
  const picked = page
    .getByRole("tablist", { name: "Usage period" })
    .getByRole("tab", { name: /^[A-Z][a-z]{2} 3 – [A-Z][a-z]{2} 12/ });
  await expect(picked).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Daily cost", { exact: true })).toBeVisible();

  await page.waitForTimeout(400);
  const reloadSession = await openUsageScreen(page, daemon.baseUrl);
  await expect(picked).toHaveAttribute("aria-selected", "true");
  expect([...pageErrors, ...reloadSession.pageErrors]).toEqual([]);
});
