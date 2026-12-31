import { expect, it } from "vitest";
import { CURSOR_TOKEN, cursorApi, cursorEvents } from "./cursor.fixtures.js";
import { readCursorUsage } from "./cursor.js";
import { createCursorScanner } from "./sources.js";

const DAY = 86_400_000;

it("asks Cursor again only for days it has not read, or 30 s after a failure", async () => {
  let now = Date.parse("2026-11-26T12:00:00Z");
  let requests = 0;
  let isUp = true;
  const api = cursorApi(async () => cursorEvents(now - 3_600_000, "claude-opus-5-5", 1));
  const scan = createCursorScanner(
    async (url, init) => {
      requests += 1;
      return isUp ? api(url, init) : new Response("boom", { status: 500 });
    },
    () => now,
  );
  const thisWeek = now - 7 * DAY;
  /** How many requests a read made, and whether it failed. */
  const read = async (since: number, refresh = false) => {
    const before = requests;
    const machine = { environment: { CURSOR_TOKEN }, home: "/home" };
    const [scanned] = await scan(machine, since, refresh);
    return { asked: requests > before, failed: scanned!.unreadPaths > 0 };
  };

  expect(await read(thisWeek)).toEqual({ asked: true, failed: false });
  expect(await read(thisWeek - 7 * DAY)).toEqual({ asked: true, failed: false });
  for (const since of [thisWeek, thisWeek - 7 * DAY, thisWeek]) {
    expect(await read(since)).toEqual({ asked: false, failed: false });
  }
  isUp = false;
  expect(await read(thisWeek, true)).toEqual({ asked: true, failed: true });
  now += 29_999;
  expect(await read(thisWeek)).toMatchObject({ asked: false });
  isUp = true;
  now += 1;
  expect(await read(thisWeek)).toEqual({ asked: true, failed: false });
});

it("stops reading the user's own usage as soon as that of a team fails, and waits for it", async () => {
  let isReadingOwn = false;
  const api = cursorApi(
    async (_, { body, signal }) => {
      if (JSON.parse(String(body)).teamId === 42) return new Response("no", { status: 500 });
      isReadingOwn = true;
      await new Promise((resolve) => {
        signal!.addEventListener("abort", () => setTimeout(resolve, 5), { once: true });
      });
      isReadingOwn = false;
      throw signal!.reason;
    },
    [{ id: 42 }],
  );
  expect(await readCursorUsage(CURSOR_TOKEN, 1_000, 2_000, api)).toMatchObject({
    status: "failed",
  });
  expect(isReadingOwn).toBe(false);
});
