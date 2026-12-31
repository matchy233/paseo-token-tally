import { join, resolve } from "node:path";
import type { ClaudeDeps } from "./claude.js";

export const HOME = resolve("/home/user");
export const DEFAULT = join(HOME, ".claude");
export const WORK = join(HOME, "work");

interface SignIn {
  readonly email?: string;
  readonly organization?: string;
  /** More of what the CLI keeps in its credentials and account files. */
  readonly credentials?: object;
  readonly account?: object;
}

/** A computer whose Claude logins, clock and answers from Anthropic a test changes. */
export function claudeComputer(platform: NodeJS.Platform = "linux") {
  const files: Record<string, string> = {};
  /** By token: the usage Anthropic answers, or the status it fails with. */
  const answers: Record<string, unknown> = {};
  /** The tokens usage was asked for with, and the organization and token of each redemption. */
  const asked: string[] = [];
  const redeemed: string[] = [];
  const clock = { now: Date.parse("2026-12-08T10:00:00.000Z") };
  const deps: ClaudeDeps = {
    platform,
    now: () => clock.now,
    version: async () => "2.1.0",
    readText: async (path) => files[path] ?? null,
    readKeychain: async () => null,
    async fetch(url, init) {
      const token = new Headers(init?.headers).get("authorization")!.replace("Bearer ", "");
      if (init?.method === "POST") {
        redeemed.push(`${url.split("/").at(-2)} ${token}`);
        return Response.json({ result: "reset" });
      }
      asked.push(token);
      const answer = answers[token] ?? resets();
      return typeof answer === "number"
        ? new Response("", { status: answer })
        : Response.json(answer);
    },
  };
  function signIn(configDir: string, token: string, about: SignIn = {}) {
    const { email = "me@example.com", organization } = about;
    files[join(configDir, ".credentials.json")] = JSON.stringify({
      claudeAiOauth: { accessToken: token, ...about.credentials },
    });
    files[join(configDir === DEFAULT ? HOME : configDir, ".claude.json")] = JSON.stringify({
      oauthAccount: { emailAddress: email, organizationUuid: organization, ...about.account },
    });
  }
  return { files, answers, asked, redeemed, clock, deps, signIn };
}

/** Usage that offers one reset for each of these grants. */
export const resets = (...grants: string[]) => ({
  cedar_ember: {
    eligible: true,
    grants: grants.map((id) => ({ id, resets_left: 1, usable_now: true })),
    next_grant_id: grants[0] ?? null,
  },
});
