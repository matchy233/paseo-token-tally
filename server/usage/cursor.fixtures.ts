import type { FetchApi } from "./cursor.js";

const claims = Buffer.from(JSON.stringify({ sub: "u1" })).toString("base64url");
export const CURSOR_TOKEN = `h.${claims}.s`;

/** Cursor's dashboard for a user in `teams`; `events` answers what asks for usage. */
export const cursorApi =
  (events: FetchApi, teams: readonly { id: number }[] = []): FetchApi =>
  async (url, init) => {
    if (url.endsWith("GetTeams")) return Response.json({ teams });
    if (url.endsWith("GetMe")) return Response.json({ userId: 1 });
    return events(url, init);
  };

export const cursorEvents = (at: number, model: string, totalCents: number) =>
  Response.json({
    totalUsageEventsCount: 1,
    usageEventsDisplay: [
      {
        timestamp: String(at),
        model,
        tokenUsage: { inputTokens: 100, outputTokens: 10, totalCents },
      },
    ],
  });
