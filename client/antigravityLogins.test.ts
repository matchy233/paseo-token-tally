import { describe, expect, it } from "vitest";

import type { AntigravityLoginLimits } from "../shared/contracts/antigravityLimits.js";
import { withAntigravityLogins } from "./antigravityLogins.js";
import type { ProviderUsage } from "./usageReports.js";

const WINDOW = {
  id: "gemini-weekly",
  label: "Gemini · Weekly",
  usedPct: 20,
  resetsAt: "2026-12-26T00:00:00Z",
  durationSeconds: 7 * 24 * 3600,
};

function agyLogin(overrides: Partial<AntigravityLoginLimits> & { email: string }): AntigravityLoginLimits {
  return {
    planLabel: null,
    windows: [WINDOW],
    fetchedAt: "2026-12-20T06:00:00Z",
    error: null,
    ...overrides,
  };
}

describe("withAntigravityLogins", () => {
  it("enriches Paseo's bare Antigravity entry with the default login without duplicating it and appends extra accounts", () => {
    const providers: ProviderUsage[] = [
      {
        providerId: "antigravity",
        displayName: "Antigravity",
        sourceLabel: "Antigravity",
        status: "available",
        planLabel: null,
        fetchedAt: "2026-12-20T05:00:00Z",
        windows: [{ ...WINDOW, usedPct: 10 }],
        error: null,
      },
    ];
    const merged = withAntigravityLogins(providers, [
      agyLogin({ email: "main@example.com", isDefault: true, fetchedAt: "2026-12-20T06:00:00Z" }),
      agyLogin({ email: "alt@example.com", isDefault: false, fetchedAt: "2026-12-20T06:00:00Z" }),
    ]);

    expect(merged).toHaveLength(2);
    expect(merged[0]?.displayName).toBe("Antigravity (main@example.com)");
    // Prefers our newer reading (usedPct 20) over Paseo's older one (usedPct 10).
    expect(merged[0]?.windows[0]?.usedPct).toBe(20);
    expect(merged[1]?.displayName).toBe("Antigravity (alt@example.com)");
  });

  it("keeps Paseo's working bare windows while still attaching the default email when our read errored", () => {
    const providers: ProviderUsage[] = [
      {
        providerId: "antigravity",
        displayName: "Antigravity",
        sourceLabel: "Antigravity",
        status: "available",
        planLabel: null,
        fetchedAt: "2026-12-20T06:05:00Z",
        windows: [{ ...WINDOW, usedPct: 33 }],
        error: null,
      },
    ];
    const merged = withAntigravityLogins(providers, [
      agyLogin({
        email: "main@example.com",
        isDefault: true,
        windows: [],
        fetchedAt: null,
        error: "timeout",
      }),
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.displayName).toBe("Antigravity (main@example.com)");
    expect(merged[0]?.windows[0]?.usedPct).toBe(33);
  });

  it("matches email-bearing Antigravity reports by email", () => {
    const providers: ProviderUsage[] = [
      {
        providerId: "antigravity",
        displayName: "Antigravity (alt@example.com)",
        sourceLabel: "Antigravity",
        status: "available",
        planLabel: null,
        fetchedAt: "2026-12-20T06:10:00Z",
        windows: [{ ...WINDOW, usedPct: 40 }],
        error: null,
      },
    ];
    const merged = withAntigravityLogins(providers, [
      agyLogin({ email: "alt@example.com", isDefault: false, fetchedAt: "2026-12-20T06:00:00Z" }),
    ]);

    expect(merged).toHaveLength(1);
    // Keeps Paseo's fresher reading.
    expect(merged[0]?.windows[0]?.usedPct).toBe(40);
  });
});
