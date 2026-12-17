import { describe, expect, it } from "vitest";
import { createExternalUsageService } from "./service.js";

const NOW = Date.parse("2026-12-01T00:00:00Z");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Call {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

function hubHandler(options: { readonly failCodex?: boolean } = {}) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    const parsed = new URL(url);
    const method = init?.method ?? "GET";
    if (parsed.pathname === "/v0/management/auth-files") {
      return jsonResponse({
        files: [
          {
            id: "codex1.json",
            auth_index: "idx-c",
            provider: "codex",
            email: "me@example.com",
            id_token: { chatgpt_account_id: "ws-1", plan_type: "plus" },
          },
          {
            id: "claude1.json",
            auth_index: "idx-a",
            provider: "claude",
            email: "me@example.com",
          },
          {
            id: "grok1.json",
            auth_index: "idx-g",
            provider: "xai",
            email: "grok@example.com",
          },
          { id: "other.json", auth_index: "idx-o", provider: "gemini" },
          {
            id: "disabled.json",
            auth_index: "idx-d",
            provider: "codex",
            disabled: true,
          },
        ],
      });
    }
    if (parsed.pathname === "/v0/management/auth-files/models") {
      return jsonResponse({ models: [{ id: "gpt-5" }] });
    }
    if (parsed.pathname === "/v0/management/reset-quota") {
      return jsonResponse({ ok: true });
    }
    if (parsed.pathname === "/v0/management/api-call") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        auth_index: string;
        url: string;
        data?: string;
      };
      if (body.url.endsWith("/backend-api/wham/usage")) {
        if (options.failCodex) {
          return jsonResponse({ status_code: 500, body: "" });
        }
        return jsonResponse({
          status_code: 200,
          body: JSON.stringify({
            plan_type: "plus",
            rate_limit: {
              primary_window: {
                used_percent: 12.5,
                reset_at: Math.floor((NOW + 5 * 3600_000) / 1000),
                limit_window_seconds: 18000,
              },
              secondary_window: {
                used_percent: 40,
                reset_at: Math.floor((NOW + 7 * 86_400_000) / 1000),
                limit_window_seconds: 604800,
              },
            },
          }),
        });
      }
      if (body.url.endsWith("/rate-limit-reset-credits")) {
        return jsonResponse({
          status_code: 200,
          body: JSON.stringify({
            credits: [
              {
                id: "credit-1",
                status: "available",
                reset_type: "codex_rate_limits",
                expires_at: "2026-12-10T00:00:00Z",
              },
              {
                id: "credit-old",
                status: "available",
                reset_type: "codex_rate_limits",
                expires_at: "2026-01-01T00:00:00Z",
              },
            ],
          }),
        });
      }
      if (body.url.endsWith("/rate-limit-reset-credits/consume")) {
        return jsonResponse({ status_code: 200, body: JSON.stringify({ code: "reset" }) });
      }
      if (body.url === "https://api.anthropic.com/api/oauth/usage") {
        return jsonResponse({
          status_code: 200,
          body: JSON.stringify({
            five_hour: { utilization: 20, resets_at: "2026-12-01T05:00:00Z" },
            seven_day: { utilization: 55, resets_at: "2026-12-08T00:00:00Z" },
            limits: [
              {
                kind: "weekly_scoped",
                percent: 30,
                resets_at: "2026-12-08T00:00:00Z",
                scope: { model: { display_name: "Fable" } },
              },
            ],
            extra_usage: {
              is_enabled: true,
              monthly_limit: 100,
              used_credits: 25,
              utilization: 25,
            },
          }),
        });
      }
      if (body.url.includes("cli-chat-proxy.grok.com")) {
        return jsonResponse({
          status_code: 200,
          body: JSON.stringify({
            config: {
              creditUsagePercent: 10,
              currentPeriod: {
                type: "USAGE_PERIOD_TYPE_MONTHLY",
                start: "2026-12-01T00:00:00Z",
                end: "2026-12-31T00:00:00Z",
              },
            },
          }),
        });
      }
      return jsonResponse({ status_code: 404, body: "" });
    }
    return jsonResponse({}, 404);
  };
}

function recordingFetch(handler: (url: string, init?: RequestInit) => Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? "GET",
      authorization: headers.get("Authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url === "https://quota.example/data") {
      return jsonResponse({
        version: 1,
        accounts: [
          {
            id: "primary",
            label: "My coding plan",
            providerInstanceId: "work-codex",
            windows: [
              {
                id: "monthly",
                kind: "monthly",
                label: "Monthly budget",
                usedPercent: 35,
                resetsAt: "2026-12-31T00:00:00Z",
              },
            ],
          },
        ],
      });
    }
    return handler(url, init);
  };
  return { fetchImpl, calls };
}

const settings = {
  sources: [
    {
      id: "hub",
      kind: "cliproxy" as const,
      label: "Work hub",
      url: "https://hub.example/management.html",
      managementKey: "secret",
      enabled: true,
    },
    {
      id: "quota",
      kind: "http" as const,
      label: "Quota feed",
      url: "https://quota.example/data",
      managementKey: "token",
      enabled: true,
    },
  ],
};

const ALL_ALLOWED = {
  codex: true,
  claude: true,
  grok: true,
  cursor: true,
  opencode: true,
  antigravity: true,
  pi: true,
  muse: true,
};
type Allowed = typeof ALL_ALLOWED;

describe("external usage service", () => {
  it("contacts no hub or quota source before usage access is answered", async () => {
    const { fetchImpl, calls } = recordingFetch(hubHandler());
    const service = createExternalUsageService({
      readSettings: async () => ({ status: "ready", values: settings }),
      readAccess: async () => ({
        status: "ready",
        values: { answered: false, allowed: ALL_ALLOWED },
      }),
      now: () => NOW,
      fetch: fetchImpl,
      cacheTtlMs: 0,
    });

    await expect(service.read(true)).resolves.toEqual({ sources: [] });
    await expect(service.discoverHubTargets("codex")).resolves.toEqual([]);
    await expect(service.fetchHubAccount("hub", "codex", "codex1.json")).resolves.toEqual({
      error: "Codex usage access is not allowed.",
    });
    await expect(service.consumeResetCredit("hub", "codex1.json", "credit-1")).rejects.toThrow(
      "Codex usage access is not allowed.",
    );
    expect(calls).toEqual([]);
  });

  it("reads only allowed providers from hubs and never reuses cached access across changes", async () => {
    let answered = true;
    let allowed: Allowed = { ...ALL_ALLOWED, codex: false, grok: false };
    const { fetchImpl, calls } = recordingFetch(hubHandler());
    const service = createExternalUsageService({
      readSettings: async () => ({ status: "ready", values: settings }),
      readAccess: async () => ({
        status: "ready",
        values: { answered, allowed },
      }),
      now: () => NOW,
      fetch: fetchImpl,
      cacheTtlMs: 60_000,
    });
    const apiCallUrls = () =>
      calls
        .filter((call) => call.url.includes("/v0/management/api-call"))
        .map((call) => String((call.body as { url?: string } | undefined)?.url));

    const claudeOnly = await service.read(true);
    const firstHub = claudeOnly.sources.find((source) => source.id === "hub")!;
    expect(firstHub.accounts.map((account) => account.provider)).toEqual(["claude"]);
    expect(apiCallUrls()).toEqual(["https://api.anthropic.com/api/oauth/usage"]);
    expect(
      calls
        .filter((call) => call.url.includes("/v0/management/auth-files/models"))
        .map((call) => call.url),
    ).toEqual(["https://hub.example/v0/management/auth-files/models?name=claude1.json"]);
    expect(calls.some((call) => call.url === "https://quota.example/data")).toBe(true);

    // Widening access within the cache TTL must refetch instead of serving the filtered snapshot.
    allowed = { ...ALL_ALLOWED };
    calls.length = 0;
    const allAllowed = await service.read();
    const secondHub = allAllowed.sources.find((source) => source.id === "hub")!;
    expect(secondHub.accounts.map((account) => account.provider)).toEqual([
      "codex",
      "claude",
      "grok",
    ]);
    expect(apiCallUrls()).toEqual(
      expect.arrayContaining([
        "https://chatgpt.com/backend-api/wham/usage",
        "https://api.anthropic.com/api/oauth/usage",
      ]),
    );

    // An unanswered change cancels all reads and clears the cached snapshot/last-good data.
    answered = false;
    calls.length = 0;
    await expect(service.read()).resolves.toEqual({ sources: [] });
    expect(calls).toEqual([]);

    // With only non-hub providers allowed, the hub is not contacted and HTTP quotas stay available.
    answered = true;
    allowed = {
      ...ALL_ALLOWED,
      codex: false,
      claude: false,
      grok: false,
      cursor: true,
      opencode: false,
      antigravity: false,
      pi: false,
      muse: false,
    };
    calls.length = 0;
    const noHubProviders = await service.read(true);
    expect(noHubProviders.sources.find((source) => source.id === "hub")!.accounts).toEqual([]);
    expect(noHubProviders.sources.find((source) => source.id === "quota")!.quotaAccounts).toHaveLength(
      1,
    );
    expect(calls.some((call) => call.url.includes("hub.example"))).toBe(false);
  });

  it("keeps only allowed accounts when a hub outage falls back to last-good readings", async () => {
    let allowed: Allowed = { ...ALL_ALLOWED };
    let failHub = false;
    const base = hubHandler();
    const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
      if (failHub && new URL(url).pathname === "/v0/management/auth-files") {
        return jsonResponse({}, 500);
      }
      return base(url, init);
    };
    const service = createExternalUsageService({
      readSettings: async () => ({ status: "ready", values: settings }),
      readAccess: async () => ({
        status: "ready",
        values: { answered: true, allowed },
      }),
      now: () => NOW,
      fetch: fetchImpl,
      cacheTtlMs: 0,
    });
    const first = await service.read(true);
    expect(first.sources.find((source) => source.id === "hub")!.accounts).toHaveLength(3);

    allowed = { ...ALL_ALLOWED, codex: false, grok: false };
    failHub = true;
    const second = await service.read(true);
    const hub = second.sources.find((source) => source.id === "hub")!;
    expect(hub.error).toContain("HTTP 500");
    expect(hub.accounts.map((account) => account.provider)).toEqual(["claude"]);
  });

  it("blocks hub discovery, fetch, and reset redemption for denied providers", async () => {
    const allowed: Allowed = { ...ALL_ALLOWED, codex: false, grok: false };
    const { fetchImpl, calls } = recordingFetch(hubHandler());
    const service = createExternalUsageService({
      readSettings: async () => ({ status: "ready", values: settings }),
      readAccess: async () => ({
        status: "ready",
        values: { answered: true, allowed },
      }),
      now: () => NOW,
      fetch: fetchImpl,
      cacheTtlMs: 0,
    });

    await expect(service.discoverHubTargets("codex")).resolves.toEqual([]);
    await expect(service.fetchHubAccount("hub", "codex", "codex1.json")).resolves.toEqual({
      error: "Codex usage access is not allowed.",
    });
    await expect(service.consumeResetCredit("hub", "codex1.json", "credit-1")).rejects.toThrow(
      "Codex usage access is not allowed.",
    );
    expect(calls).toEqual([]);

    const targets = await service.discoverHubTargets("claude");
    expect(targets.map((target) => target.accountId)).toEqual(["claude1.json"]);
    const fetched = await service.fetchHubAccount("hub", "claude", "claude1.json");
    expect(fetched.account?.provider).toBe("claude");
    expect(fetched.account?.windows).toHaveLength(4);
    expect(calls.every((call) => call.url.includes("hub.example"))).toBe(true);
  });

  it("keeps last good hub accounts and HTTP quota cards through a full source outage", async () => {
    let failHub = false;
    let failQuota = false;
    const base = hubHandler();
    const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url === "https://quota.example/data") {
        if (failQuota) return jsonResponse({ error: "down" }, 500);
        return jsonResponse({
          version: 1,
          accounts: [
            {
              id: "primary",
              label: "My coding plan",
              windows: [
                {
                  id: "monthly",
                  kind: "monthly",
                  label: "Monthly budget",
                  usedPercent: 35,
                },
              ],
            },
          ],
        });
      }
      if (failHub && new URL(url).pathname === "/v0/management/auth-files") {
        return jsonResponse({}, 500);
      }
      return base(url, init);
    };
    const service = createExternalUsageService({
      readSettings: async () => ({ status: "ready", values: settings }),
      now: () => NOW,
      fetch: fetchImpl,
      cacheTtlMs: 0,
    });
    const first = await service.read(true);
    expect(first.sources.find((source) => source.id === "hub")!.accounts).toHaveLength(3);
    expect(first.sources.find((source) => source.id === "quota")!.quotaAccounts).toHaveLength(1);

    failHub = true;
    failQuota = true;
    const second = await service.read(true);
    const hubSource = second.sources.find((source) => source.id === "hub")!;
    expect(hubSource.error).toContain("HTTP 500");
    expect(hubSource.accounts).toHaveLength(3);
    expect(hubSource.accounts[0]).toMatchObject({
      provider: "codex",
      status: "available",
      windows: [{ id: "primary" }, { id: "secondary" }],
    });
    const quotaSource = second.sources.find((source) => source.id === "quota")!;
    expect(quotaSource.error).toContain("HTTP 500");
    expect(quotaSource.quotaAccounts?.[0]?.label).toBe("My coding plan");
  });

  it("reads hub accounts and HTTP quota sources into one snapshot", async () => {
    const { fetchImpl, calls } = recordingFetch(hubHandler());
    const service = createExternalUsageService({
      readSettings: async () => ({ status: "ready", values: settings }),
      now: () => NOW,
      fetch: fetchImpl,
      cacheTtlMs: 0,
    });

    const snapshot = await service.read();
    expect(snapshot.sources).toHaveLength(2);
    const hub = snapshot.sources.find((source) => source.id === "hub")!;
    expect(hub.error).toBeUndefined();
    expect(hub.label).toBe("Work hub");
    expect(hub.unreadProviders).toEqual(["gemini"]);
    expect(hub.accounts.map((account) => [account.provider, account.email])).toEqual([
      ["codex", "me@example.com"],
      ["claude", "me@example.com"],
      ["grok", "grok@example.com"],
    ]);

    const codex = hub.accounts[0]!;
    expect(codex).toMatchObject({
      status: "available",
      planLabel: "ChatGPT Plus Subscription",
      workspaceId: "ws-1",
      accountIdentity: "me@example.com",
      models: ["gpt-5"],
      resetCredits: {
        availableCount: 1,
        nextCreditId: "credit-1",
        nextExpiresAt: "2026-12-10T00:00:00.000Z",
      },
    });
    expect(codex.windows).toMatchObject([
      { id: "primary", kind: "session", label: "Session", usedPercent: 12.5, windowDurationMins: 300 },
      { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 40, windowDurationMins: 10080 },
    ]);

    const claude = hub.accounts[1]!;
    expect(claude.planLabel).toBe("Claude Subscription");
    expect(claude.windows.map((window) => [window.id, window.label, window.usedPercent])).toEqual([
      ["five_hour", "Session", 20],
      ["weekly", "Weekly", 55],
      ["weekly_model_fable", "Weekly · Fable", 30],
      ["monthly_spend", "Monthly spend", 25],
    ]);

    const grok = hub.accounts[2]!;
    expect(grok.windows).toEqual([
      {
        id: "subscription",
        kind: "monthly",
        label: "Monthly",
        usedPercent: 10,
        resetsAt: "2026-12-31T00:00:00.000Z",
        windowDurationMins: 43200,
      },
    ]);

    const quota = snapshot.sources.find((source) => source.id === "quota")!;
    expect(quota).toMatchObject({
      kind: "http",
      label: "Quota feed",
      accounts: [],
      quotaAccounts: [
        {
          id: "primary",
          label: "My coding plan",
          providerInstanceId: "work-codex",
          windows: [
            {
              id: "monthly",
              kind: "monthly",
              label: "Monthly budget",
              usedPercent: 35,
              resetsAt: "2026-12-31T00:00:00Z",
            },
          ],
        },
      ],
    });

    const hubCalls = calls.filter((call) => call.url.includes("hub.example"));
    expect(hubCalls.length).toBeGreaterThan(0);
    expect(hubCalls.every((call) => call.authorization === "Bearer secret")).toBe(true);
    expect(hubCalls.some((call) => call.url.includes("/v0/management/auth-files"))).toBe(true);
    const quotaCall = calls.find((call) => call.url === "https://quota.example/data")!;
    expect(quotaCall.authorization).toBe("Bearer token");
  });

  it("keeps a failed hub account's last good reading with the failure attached", async () => {
    let failing = false;
    const base = hubHandler();
    const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
      if (failing && url.endsWith("/v0/management/api-call") && init?.body) {
        const body = JSON.parse(String(init.body)) as { url: string };
        if (body.url.endsWith("/backend-api/wham/usage")) {
          return jsonResponse({ status_code: 500, body: "" });
        }
      }
      return base(url, init);
    };
    const service = createExternalUsageService({
      readSettings: async () => ({ status: "ready", values: settings }),
      now: () => NOW,
      fetch: fetchImpl,
      cacheTtlMs: 0,
    });
    const first = await service.read(true);
    const before = first.sources.find((source) => source.id === "hub")!.accounts[0]!;
    expect(before.windows.length).toBe(2);

    failing = true;
    const second = await service.read(true);
    const after = second.sources.find((source) => source.id === "hub")!.accounts[0]!;
    expect(after.status).toBe("available");
    expect(after.windows).toEqual(before.windows);
    expect(after.error).toContain("provider refused the hub request (HTTP 500)");
  });

  it("consumes a hub Codex reset credit and clears the hub cooldown", async () => {
    const { fetchImpl, calls } = recordingFetch(hubHandler());
    const service = createExternalUsageService({
      readSettings: async () => ({ status: "ready", values: settings }),
      now: () => NOW,
      fetch: fetchImpl,
      cacheTtlMs: 0,
    });
    await expect(service.consumeResetCredit("hub", "codex1.json", "credit-1")).resolves.toBe(
      "reset",
    );
    const consume = calls.find(
      (call) =>
        call.url.endsWith("/v0/management/api-call") &&
        typeof call.body === "object" &&
        call.body !== null &&
        String((call.body as { url?: string }).url).endsWith("/consume"),
    );
    expect(consume).toBeDefined();
    const data = JSON.parse(String((consume!.body as { data: string }).data)) as {
      redeem_request_id: string;
      credit_id: string;
    };
    expect(data.credit_id).toBe("credit-1");
    expect(data.redeem_request_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const reset = calls.find((call) => call.url.endsWith("/v0/management/reset-quota"));
    expect(reset?.body).toEqual({ auth_index: "idx-c" });
  });

  it("returns no sources and avoids network when settings are invalid or sources disabled", async () => {
    const { fetchImpl, calls } = recordingFetch(hubHandler());
    const service = createExternalUsageService({
      readSettings: async () => ({ status: "invalid", error: "bad" }),
      now: () => NOW,
      fetch: fetchImpl,
      cacheTtlMs: 0,
    });
    expect(await service.read()).toEqual({ sources: [] });
    expect(calls).toEqual([]);
  });

  it("discovers hub targets by provider and reads one target on fetch", async () => {
    const { fetchImpl } = recordingFetch(hubHandler());
    const service = createExternalUsageService({
      readSettings: async () => ({ status: "ready", values: settings }),
      now: () => NOW,
      fetch: fetchImpl,
      cacheTtlMs: 0,
    });
    const targets = await service.discoverHubTargets("codex");
    expect(targets).toEqual([
      {
        sourceId: "hub",
        sourceLabel: "Work hub",
        accountId: "codex1.json",
        label: "me@example.com",
        email: "me@example.com",
        workspaceId: "ws-1",
        accountIdentity: "me@example.com",
      },
    ]);
    const fetched = await service.fetchHubAccount("hub", "codex", "codex1.json");
    expect(fetched.account?.windows).toHaveLength(2);
    expect(await service.fetchHubAccount("missing", "codex", "codex1.json")).toEqual({
      error: "The usage provider source is missing or disabled.",
    });
  });
});
