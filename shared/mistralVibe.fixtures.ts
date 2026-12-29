/**
 * Paseo 0.23.0 wire shapes for the `mistral-vibe` usage source
 * (`plugins/mistral-vibe-provider/server/usage.ts`). Vibe reports monthly allowances without
 * `durationSeconds`, `planLabel` or `observedAt`.
 */
export const VIBE_ACCOUNT = "dev@example.com";

export const vibeWindows = [
  {
    id: "monthly",
    label: "Monthly",
    shortLabel: "mo",
    summary: true,
    usedPct: 42,
    remainingPct: 58,
    resetsAt: "2027-01-01T00:00:00Z",
    tone: "ok" as const,
  },
  {
    id: "api_monthly",
    label: "API · Monthly",
    shortLabel: "API",
    summary: true,
    usedPct: 110,
    remainingPct: 0,
    resetsAt: null,
    tone: "danger" as const,
  },
];

export const vibeDetails = [
  { id: "extra_usage", label: "Extra usage", value: "Disabled" },
  { id: "api_extra_usage", label: "API extra usage", value: "Enabled" },
];

/** A pushed `status.usage_report_changed` message. */
export function vibeReportChangedEvent(fetchedAt: string) {
  return {
    type: "status" as const,
    payload: {
      status: "usage_report_changed" as const,
      report: {
        id: "mistral-vibe:0f3a9c2e",
        sourceId: "mistral-vibe",
        sourceLabel: "Mistral Vibe",
        account: { label: VIBE_ACCOUNT },
        fetchedAt,
        report: { status: "available" as const, windows: vibeWindows, details: vibeDetails },
      },
    },
  };
}

/** The same account after normalizing a `usage.list()` report for a limit card. */
export const vibeListedUsage = {
  providerId: "mistral-vibe",
  displayName: `Mistral Vibe (${VIBE_ACCOUNT})`,
  status: "available" as const,
  planLabel: null,
  windows: vibeWindows,
  details: vibeDetails,
};
