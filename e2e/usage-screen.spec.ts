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

  // Pagination defaults to 10 rows per page, advances on Next, and persists page size across reload.
  await expect(page.getByText(/^Showing 1\u201310 of 1[12]$/)).toBeVisible();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByText(/^Showing 11\u20131[12] of 1[12]$/)).toBeVisible();

  const rowsPerPage = page.getByRole("tablist", { name: "Rows per page" });
  await rowsPerPage.getByRole("tab", { name: "20" }).click();
  await expect(page.getByText(/^Showing 1\u20131[12] of 1[12]$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();
  await expect(rowsPerPage.getByRole("tab", { name: "20" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // Give device preference write a moment to settle, then verify pageSize=20 persists across reload.
  await page.waitForTimeout(400);
  const reloadSession = await openUsageScreen(page, daemon.baseUrl);
  await expect(page.getByRole("tab", { name: "Hour" })).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("tablist", { name: "Rows per page" }).getByRole("tab", { name: "20" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText(/^Showing 1\u20131[12] of 1[12]$/)).toBeVisible();

  // Restore default page size 10 so later checks stay clean.
  await page.getByRole("tablist", { name: "Rows per page" }).getByRole("tab", { name: "10" }).click();
  await expect(page.getByText(/^Showing 1\u201310 of 1[12]$/)).toBeVisible();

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

  // Model menu: filter to a single model, then restore All models.
  await page.getByRole("button", { name: "Filter models" }).click();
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
