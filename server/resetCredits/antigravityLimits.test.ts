import { describe, expect, it } from "vitest";
import {
  antigravityUsageEnv,
  createAntigravityLimitsReader,
  formatAntigravityUsageError,
  parseAntigravityTokenEmail,
  parseAntigravityUsageJson,
} from "./antigravityLimits.js";

const usageJson = (remaining: number) => {
  const bucket = {
    id: "gemini-weekly",
    name: "Weekly Limit Remaining",
    window: "weekly",
    remaining_fraction: remaining,
    reset_time: "2026-12-26T16:40:10Z",
  };
  const groups = [{ name: "Gemini Models", buckets: [bucket] }];
  return JSON.stringify({ status: "SUCCESS", command: { data: { groups } } });
};

it("takes the email of a personal Google login only", () => {
  const emailOf = (auth_method: string) =>
    parseAntigravityTokenEmail(JSON.stringify({ auth_method, id_token_email: "Me@Example.COM" }));
  expect(emailOf("consumer")).toBe("me@example.com");
  expect(emailOf("api_key")).toBeNull();
});

it("reads limits from the answer of agy, and from the text of older versions", () => {
  const gemini = {
    id: "gemini-weekly",
    label: "Gemini · Weekly",
    usedPct: 54.1,
    resetsAt: "2026-12-26T16:40:10.000Z",
    durationSeconds: 7 * 24 * 3600,
  };
  expect(parseAntigravityUsageJson(usageJson(0.459))).toEqual([gemini]);
  const response = [
    "Model quota",
    "Gemini Models\tWeekly Limit Remaining\t45.9%\t2026-12-26T16:40:10Z",
    "Claude and GPT models\tFive Hour Limit Remaining\t100%",
  ].join("\n");
  expect(parseAntigravityUsageJson(JSON.stringify({ response }))).toEqual([
    gemini,
    {
      id: "3p-5h",
      label: "Claude and GPT · 5h",
      usedPct: 0,
      resetsAt: null,
      durationSeconds: 5 * 3600,
    },
  ]);
});

const failed = (message: string, more: object = {}) => Object.assign(new Error(message), more);
const command = "Command failed: agy.exe --gemini_dir=/x usage --json";
const timedOut = "Antigravity usage command timed out after 30s.";
const noWindows = "Antigravity returned no quota windows.";
it.each<[string, unknown, string]>([
  ["a command that was stopped", failed(command, { killed: true, signal: "SIGTERM" }), timedOut],
  ["a command out of time", failed("timed out", { code: "ETIMEDOUT" }), timedOut],
  [
    "a missing program",
    failed("spawn agy.exe ENOENT", { code: "ENOENT" }),
    "Antigravity CLI (agy) was not found in PATH.",
  ],
  [
    "what agy wrote",
    failed(command, { stderr: "\n  not signed in  \nstack line\n" }),
    "not signed in",
  ],
  ["a failure without a reason", failed(command), "Antigravity usage command failed."],
  ["an error of ours", failed(noWindows), noWindows],
  ["a text", "  quota api unavailable  ", "quota api unavailable"],
  ["nothing", null, "Antigravity usage command failed."],
])("explains %s without the command line", (_, error, message) => {
  expect(formatAntigravityUsageError(error)).toBe(message);
});

it("has agy use the login in the folder, not one in the environment, and not update", () => {
  const inherited = {
    PATH: "/usr/bin",
    AGY_CLI_DISABLE_AUTO_UPDATE: "false",
    GEMINI_API_KEY: "secret",
    AGY_LLM_GATEWAY_URL: "https://example.invalid",
  };
  expect(antigravityUsageEnv(inherited)).toEqual({
    PATH: "/usr/bin",
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  });
});

describe("the limits of all logins", () => {
  const [a, b] = ["a@example.com", "b@example.com"];

  /** Folders "/a", the default, and "/b", signed in with these emails. Asking takes `takesMs`. */
  function start({ overallDeadlineMs = 60_000, takesMs = 0 } = {}) {
    const clock = { now: 1_000_000 };
    const homes = [
      { geminiDir: "/a", isDefault: true },
      { geminiDir: "/b", isDefault: false },
    ];
    const asked: string[] = [];
    const failures: Record<string, Error> = {};
    /** Folders asked for while another command was running. */
    const overlapping: string[] = [];
    let isRunning = false;
    const read = createAntigravityLimitsReader(
      {
        now: () => clock.now,
        overallDeadlineMs,
        async readText(path) {
          const name = /(\w)[\\/]antigravity-cli[\\/]antigravity-oauth-token$/.exec(path)?.[1];
          const email = { auth_method: "consumer", id_token_email: `${name}@example.com` };
          return name === undefined ? null : JSON.stringify(email);
        },
        async runUsage(folder) {
          asked.push(folder);
          if (isRunning) overlapping.push(folder);
          isRunning = true;
          await new Promise((resolve) => setTimeout(resolve, 5));
          isRunning = false;
          clock.now += takesMs;
          if (failures[folder]) throw failures[folder];
          return usageJson(0.8);
        },
      },
      async () => [...homes],
    );
    const accounts = async (target?: string | null) => (await read(undefined, target)).accounts;
    return { accounts, asked, clock, failures, homes, overlapping };
  }
  const [forA, forB] = [a, b].map((email) => ({ email, error: null, windows: [{ usedPct: 20 }] }));

  it("come from agy every 5 minutes, or 30 s after an error, which keeps the last ones", async () => {
    const { accounts, asked, clock, failures } = start();
    expect(await accounts()).toMatchObject([forA, forB]);
    clock.now += 5 * 60_000 - 1;
    await accounts();
    expect(asked).toEqual(["/a", "/b"]);

    failures["/b"] = failed(command, { killed: true });
    clock.now += 1;
    expect(await accounts()).toMatchObject([forA, { ...forB, error: timedOut }]);
    delete failures["/b"];
    clock.now += 29_999;
    await accounts();
    expect(asked).toHaveLength(4);
    clock.now += 1;
    expect(await accounts()).toMatchObject([forA, forB]);
    expect(asked.slice(4)).toEqual(["/b"]);
  });

  it("can be asked for by email, or for the default folder", async () => {
    const { accounts, asked } = start();
    expect(await accounts(b)).toMatchObject([{ email: b }]);
    expect(await accounts(null)).toMatchObject([{ email: a }]);
    expect(asked).toEqual(["/b", "/a"]);
  });

  it("are asked for one after the other, also by requests that name them in another order", async () => {
    const { accounts, homes, overlapping } = start();
    const first = accounts();
    homes.reverse();
    const second = accounts();
    expect(await first).toMatchObject([forA, forB]);
    expect(await second).toMatchObject([forB, forA]);
    expect(overlapping).toEqual([]);
  });

  it("leave out new ones once the time for all is up", async () => {
    const { accounts, asked } = start({ overallDeadlineMs: 50, takesMs: 60 });
    expect(await accounts()).toMatchObject([
      { email: a, error: null },
      { email: b, error: expect.stringContaining("timed out"), windows: [] },
    ]);
    expect(asked).toEqual(["/a"]);
  });
});
