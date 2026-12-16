import { describe, expect, it } from "vitest";
import {
  normalizeSourceUsage,
  readingToProviderUsage,
  reportToProviderUsage,
  type UsageReportEntry,
} from "./usageReports.js";

const NOW = Date.parse("2026-11-27T12:00:00Z");

function entry(
  overrides: Partial<UsageReportEntry> & Pick<UsageReportEntry, "report">,
): UsageReportEntry {
  return {
    id: "claude:abc",
    account: { label: "me@example.com" },
    fetchedAt: "2026-11-27T11:59:00Z",
    sourceId: "claude",
    sourceLabel: "Claude",
    ...overrides,
  };
}

const WINDOW = {
  id: "weekly",
  label: "Weekly",
  usedPct: 40,
  remainingPct: 60,
  resetsAt: "2026-12-01T00:00:00Z",
};

describe("normalizeSourceUsage", () => {
  it("maps Paseo's bridged hub labels back to provider names with and without sourceLabel", () => {
    expect(
      normalizeSourceUsage({
        providerId: "token-tally-codex",
        displayName: "Token Tally Codex (me@example.com)",
        status: "available",
        planLabel: null,
        sourceLabel: null,
        fetchedAt: null,
        windows: [],
        error: null,
      }),
    ).toMatchObject({
      providerId: "codex",
      sourceLabel: "Codex",
      displayName: "Codex (me@example.com)",
    });
    expect(
      normalizeSourceUsage({
        providerId: "claude",
        displayName: "Token Tally Claude (me@example.com)",
        status: "available",
        planLabel: null,
        sourceLabel: "Token Tally Claude",
        fetchedAt: null,
        windows: [],
        error: null,
      }),
    ).toMatchObject({
      providerId: "claude",
      sourceLabel: "Claude Code",
      displayName: "Claude Code (me@example.com)",
    });
  });

  it("leaves native provider readings unchanged", () => {
    const usage = {
      providerId: "codex",
      displayName: "Codex (me@example.com)",
      status: "available" as const,
      planLabel: null,
      sourceLabel: "Codex",
      fetchedAt: null,
      windows: [],
      error: null,
    };
    expect(normalizeSourceUsage(usage)).toBe(usage);
  });
});

describe("reportToProviderUsage", () => {
  it("names an account the way the legacy list does: source, then the account in brackets", () => {
    const usage = reportToProviderUsage(
      entry({ report: { status: "available", windows: [WINDOW], planLabel: "Max 5x" } }),
      NOW,
    );
    expect(usage).toMatchObject({
      providerId: "claude",
      displayName: "Claude (me@example.com)",
      status: "available",
      planLabel: "Max 5x",
      sourceLabel: "Claude",
      fetchedAt: "2026-11-27T11:59:00Z",
      error: null,
    });
    expect(usage.windows).toEqual([WINDOW]);
  });

  it("uses the source label alone when the account has no label", () => {
    const usage = reportToProviderUsage(
      entry({ account: {}, report: { status: "available", windows: [] } }),
      NOW,
    );
    expect(usage.displayName).toBe("Claude");
    expect(usage.planLabel).toBeNull();
  });

  it("carries a failed read as its error text and no windows", () => {
    const usage = reportToProviderUsage(
      entry({ report: { status: "error", error: "HTTP 500" } }),
      NOW,
    );
    expect(usage).toMatchObject({ status: "error", error: "HTTP 500", windows: [] });
  });

  it("shows the last successful read under the latest failure, dated when it was read", () => {
    const usage = reportToProviderUsage(
      entry({
        report: { status: "error", error: "Rate limited by Claude." },
        lastSuccessful: {
          fetchedAt: "2026-11-27T11:40:00Z",
          report: {
            status: "available",
            windows: [WINDOW],
            planLabel: "Max 5x",
            details: [{ id: "extra_usage", label: "Extra usage", value: "Disabled" }],
          },
        },
      }),
      NOW,
    );
    expect(usage).toMatchObject({
      status: "available",
      planLabel: "Max 5x",
      fetchedAt: "2026-11-27T11:40:00Z",
      details: [{ id: "extra_usage", label: "Extra usage", value: "Disabled" }],
      error: "Rate limited by Claude.",
    });
    expect(usage.windows).toEqual([WINDOW]);
  });

  it("ignores the last successful read once the latest read succeeds", () => {
    const usage = reportToProviderUsage(
      entry({
        report: { status: "available", windows: [] },
        lastSuccessful: {
          fetchedAt: "2026-11-27T11:40:00Z",
          report: { status: "available", windows: [WINDOW] },
        },
      }),
      NOW,
    );
    expect(usage).toMatchObject({ fetchedAt: "2026-11-27T11:59:00Z", windows: [], error: null });
  });

  it("explains an unavailable report from its problem", () => {
    const noQuota = reportToProviderUsage(
      entry({
        report: { status: "unavailable", problem: { kind: "no_quota", detail: "No plan." } },
      }),
      NOW,
    );
    expect(noQuota.error).toBe("No plan.");

    const rejected = reportToProviderUsage(
      entry({
        report: {
          status: "unavailable",
          problem: { kind: "rejected", status: 401, refreshedBy: "claude login" },
        },
      }),
      NOW,
    );
    expect(rejected.error).toBe("Login rejected (HTTP 401). Run claude login to refresh it.");

    const expired = reportToProviderUsage(
      entry({
        report: {
          status: "unavailable",
          problem: { kind: "expired", expiresAt: "2026-11-27T09:00:00Z" },
        },
      }),
      NOW,
    );
    expect(expired.error).toBe("Login expired 3h ago. Sign in again.");
  });
});

describe("readingToProviderUsage", () => {
  it("takes the list's check time when the reading has none of its own", () => {
    const usage = readingToProviderUsage(
      {
        providerId: "claude",
        displayName: "Claude (me@example.com)",
        status: "available",
        planLabel: "Max 5x",
        windows: [WINDOW],
      },
      "2026-11-27T11:58:00Z",
    );
    expect(usage).toEqual({
      providerId: "claude",
      displayName: "Claude (me@example.com)",
      status: "available",
      planLabel: "Max 5x",
      sourceLabel: null,
      fetchedAt: "2026-11-27T11:58:00Z",
      windows: [WINDOW],
      details: [],
      error: null,
    });
  });

  it("keeps the reading's own source, check time, details and error", () => {
    const usage = readingToProviderUsage(
      {
        providerId: "pi",
        displayName: "Pi (deepseek)",
        status: "error",
        planLabel: null,
        sourceLabel: "Pi",
        fetchedAt: "2026-11-27T11:59:30Z",
        windows: [],
        details: [{ id: "balance", label: "Balance", value: "$4.20" }],
        error: "Key rejected.",
      },
      "2026-11-27T11:58:00Z",
    );
    expect(usage).toMatchObject({
      sourceLabel: "Pi",
      fetchedAt: "2026-11-27T11:59:30Z",
      details: [{ id: "balance", label: "Balance", value: "$4.20" }],
      error: "Key rejected.",
    });
  });
});
