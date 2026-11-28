import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";
import { boundaryOverlap, cursorRateModel, readCursorToken, readCursorUsage } from "./cursor.js";

const jwt = (sub: string) => `h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;
const TOKEN = jwt("user-1");

const event = (n: number, over: object = {}) => ({
  timestamp: String(1_795_000_000_000 + n),
  model: "claude-4.6-sonnet-thinking",
  conversationId: "c1",
  tokenUsage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, totalCents: 12.5 },
  ...over,
});

interface Call {
  method: string;
  body: Record<string, unknown>;
}

/** A Cursor dashboard that answers each usage page from `pages[teamId ?? "me"]`. */
function dashboard(config: {
  teams?: number[];
  pages: Record<string, { total: number; events: unknown[] }[]>;
  status?: number;
}) {
  const calls: Call[] = [];
  const fetchApi = async (url: string, init: RequestInit) => {
    const method = url.split("/").pop()!;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ method, body });
    if (config.status !== undefined) return new Response("{}", { status: config.status });
    if (method === "GetTeams") {
      return Response.json({ teams: (config.teams ?? []).map((id) => ({ id })) });
    }
    if (method === "GetMe") return Response.json({ userId: 7 });
    const page = config.pages[String(body["teamId"] ?? "me")]?.[Number(body["page"]) - 1];
    return Response.json(
      page ? { totalUsageEventsCount: page.total, usageEventsDisplay: page.events } : {},
    );
  };
  return { fetchApi, calls };
}

const WINDOW = [1_794_000_000_000, 1_796_000_000_000] as const;

describe("readCursorUsage", () => {
  it("reads the account's billed events, priced at the cents Cursor recorded", async () => {
    const { fetchApi } = dashboard({ pages: { me: [{ total: 1, events: [event(1)] }] } });

    const read = await readCursorUsage(TOKEN, ...WINDOW, fetchApi);

    expect(read).toMatchObject({ status: "ok" });
    const records = read.status === "ok" ? read.records : [];
    expect(records).toEqual([
      expect.objectContaining({
        provider: "cursor",
        timestampMs: 1_795_000_000_001,
        model: "claude-4.6-sonnet-thinking",
        rateModel: "claude-4.6-sonnet",
        sessionId: "c1",
        totals: {
          uncachedInputTokens: 10,
          cachedInputTokens: 2,
          cacheCreationTokens: 0,
          outputTokens: 5,
          reasoningTokens: 0,
        },
        reportedCostUsd: 0.125,
        speed: "standard",
      }),
    ]);
  });

  it("keeps identical billed rows apart and drops events outside the window or without tokens", async () => {
    const { fetchApi } = dashboard({
      pages: {
        me: [
          {
            total: 4,
            events: [
              event(1),
              event(1),
              event(2, { tokenUsage: undefined }),
              event(-5_000_000_000),
            ],
          },
        ],
      },
    });

    const read = await readCursorUsage(TOKEN, ...WINDOW, fetchApi);

    const keys = read.status === "ok" ? read.records.map((record) => record.dedupeKey) : [];
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
  });

  it("counts an event shown on two pages once", async () => {
    const first = Array.from({ length: 1000 }, (_, index) => event(index));
    const { fetchApi } = dashboard({
      pages: {
        me: [
          { total: 1001, events: first },
          { total: 1001, events: [first[999], event(1000)] },
        ],
      },
    });

    const read = await readCursorUsage(TOKEN, ...WINDOW, fetchApi);

    expect(read.status === "ok" ? read.records : []).toHaveLength(1001);
  });

  it("also reads each team the account belongs to, as the current user", async () => {
    const { fetchApi, calls } = dashboard({
      teams: [42],
      pages: {
        me: [{ total: 1, events: [event(1)] }],
        "42": [{ total: 1, events: [event(2)] }],
      },
    });

    const read = await readCursorUsage(TOKEN, ...WINDOW, fetchApi);

    expect(read.status === "ok" ? read.records : []).toHaveLength(2);
    expect(calls.find((call) => call.body["teamId"] === 42)?.body).toMatchObject({ userId: 7 });
  });

  it("says the login was refused, not that usage is empty", async () => {
    const { fetchApi } = dashboard({ pages: {}, status: 401 });
    expect(await readCursorUsage(TOKEN, ...WINDOW, fetchApi)).toEqual({ status: "signed-out" });
  });

  it("fails on a token that is not a Cursor login and on pages that do not add up", async () => {
    const { fetchApi } = dashboard({ pages: { me: [{ total: 3, events: [event(1)] }] } });
    expect(await readCursorUsage("not-a-jwt", ...WINDOW, fetchApi)).toEqual({ status: "failed" });
    expect(await readCursorUsage(TOKEN, ...WINDOW, fetchApi)).toEqual({ status: "failed" });
  });
});

describe("cursorRateModel", () => {
  it("drops Cursor's effort and speed suffixes and prefixes Grok models with xai", () => {
    expect(cursorRateModel("gpt-5.2-high-fast")).toBe("gpt-5.2");
    expect(cursorRateModel("cursor-composer-2")).toBe("composer-2");
    expect(cursorRateModel("grok-4")).toBe("xai/grok-4");
  });
});

describe("boundaryOverlap", () => {
  it("is the run at the end of the previous page that opens the next", () => {
    expect(boundaryOverlap(["a", "b", "c"], ["c", "d"])).toBe(1);
    expect(boundaryOverlap(["a", "b", "c"], ["b", "c", "d"])).toBe(2);
    expect(boundaryOverlap(["a"], ["x"])).toBe(0);
  });
});

describe("readCursorToken", () => {
  it("prefers the environment, then ~/.config/cursor/auth.json", async () => {
    const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cursor-token-"));
    expect(await readCursorToken({}, home)).toBeNull();
    const dir = NodePath.join(home, ".config", "cursor");
    await NodeFS.mkdir(dir, { recursive: true });
    await NodeFS.writeFile(
      NodePath.join(dir, "auth.json"),
      JSON.stringify({ accessToken: " file-token " }),
    );
    expect(await readCursorToken({}, home)).toBe("file-token");
    expect(await readCursorToken({ CURSOR_TOKEN: "env-token" }, home)).toBe("env-token");
  });
});
