import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { claudeHomes, type ProviderConfigClient } from "./claudeHomes.js";
import { transcriptSources } from "./usage/sources.js";

let home: string;
const at = (...parts: string[]) => NodePath.join(home, ...parts);

beforeEach(async () => {
  home = await NodeFS.realpath(await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "homes-")));
});
afterEach(async () => {
  await NodeFS.rm(home, { recursive: true, force: true });
});

const configured = (providers: unknown): ProviderConfigClient => ({
  config: { get: async () => ({ config: { providers } }) },
});

async function writeZerosub(content: string, paseoHome = at(".paseo")) {
  const dir = NodePath.join(paseoHome, "zerosub");
  await NodeFS.mkdir(dir, { recursive: true });
  await NodeFS.writeFile(NodePath.join(dir, "state.json"), content);
}

const zerosub = (accounts: readonly unknown[], version = 1) =>
  JSON.stringify({ version, accounts });
const managed = (accountHome: string) => ({ family: "claude", kind: "managed", home: accountHome });

const homes = (paseo?: ProviderConfigClient, environment: NodeJS.ProcessEnv = {}) =>
  claudeHomes({ environment, home, paseo });

describe("claudeHomes", () => {
  it("is only the default home when nothing names another, whatever sits beside it", async () => {
    await NodeFS.mkdir(at(".claude.old"));
    expect(await homes()).toEqual([at(".claude")]);
    expect(await homes(configured({}))).toEqual([at(".claude")]);
  });

  it("takes CLAUDE_CONFIG_DIR as the default home", async () => {
    expect(await homes(undefined, { CLAUDE_CONFIG_DIR: ` ${at("own")} ` })).toEqual([at("own")]);
    expect(await homes(undefined, { CLAUDE_CONFIG_DIR: " " })).toEqual([at(".claude")]);
  });

  it("adds the homes of providers extending Claude, a child's env over its parent's", async () => {
    const paseo = configured({
      work: { extends: "claude", env: { CLAUDE_CONFIG_DIR: at("work") } },
      "work-fast": { extends: "work" },
      team: { extends: "work", env: { CLAUDE_CONFIG_DIR: at("team") } },
      plain: { extends: "claude" },
      codexish: { extends: "codex", env: { CLAUDE_CONFIG_DIR: at("codex") } },
      loop: { extends: "pool", env: { CLAUDE_CONFIG_DIR: at("loop") } },
      pool: { extends: "loop" },
      garbled: "claude",
    });
    expect(await homes(paseo)).toEqual([at(".claude"), at("work"), at("team")]);
  });

  it("hands the built-in provider's own home to the providers extending it", async () => {
    const paseo = configured({
      claude: { env: { CLAUDE_CONFIG_DIR: at("main") } },
      quick: { extends: "claude" },
    });
    expect(await homes(paseo)).toEqual([at(".claude"), at("main")]);
  });

  it("goes without provider homes when the config cannot be read", async () => {
    const failing: ProviderConfigClient = {
      config: { get: () => Promise.reject(new Error("not permitted")) },
    };
    expect(await homes(failing)).toEqual([at(".claude")]);
    expect(await homes(configured("garbled"))).toEqual([at(".claude")]);
  });

  it("adds zerosub's managed Claude homes, not its default account or other families", async () => {
    await writeZerosub(
      zerosub([
        { family: "claude", kind: "main", home: null },
        managed(at("accounts", "work")),
        { family: "codex", kind: "managed", home: at("codex") },
        "not an account",
      ]),
    );
    expect(await homes()).toEqual([at(".claude"), at("accounts", "work")]);
  });

  it("reads zerosub's state under PASEO_HOME, also when written with a tilde", async () => {
    await writeZerosub(zerosub([managed(at("work"))]), at("custom"));
    for (const PASEO_HOME of [at("custom"), "~/custom"]) {
      expect(await homes(undefined, { PASEO_HOME })).toEqual([at(".claude"), at("work")]);
    }
    expect(await homes()).toEqual([at(".claude")]);
  });

  it("ignores a garbled zerosub state or another format of it", async () => {
    for (const content of ["{", "null", zerosub([managed(at("work"))], 2), '{"version":1}']) {
      await writeZerosub(content);
      expect(await homes()).toEqual([at(".claude")]);
    }
  });

  it("lists a directory once however it is named", async () => {
    await NodeFS.mkdir(at("work"));
    await NodeFS.symlink(at("work"), at("link"), "junction");
    await writeZerosub(zerosub([managed(at("link")), managed(`${at("work")}${NodePath.sep}`)]));
    const paseo = configured({
      work: { extends: "claude", env: { CLAUDE_CONFIG_DIR: at("work") } },
    });
    expect(await homes(paseo)).toEqual([at(".claude"), at("work")]);
  });
});

describe("the usage scan", () => {
  it("reads the transcripts of every Claude home", async () => {
    await writeZerosub(zerosub([managed(at("accounts", "work"))]));
    const paseo = configured({
      team: { extends: "claude", env: { CLAUDE_CONFIG_DIR: at("team") } },
    });
    const sources = await transcriptSources({}, home, paseo);
    expect(
      sources.filter((source) => source.format.provider === "claude").map((source) => source.dir),
    ).toEqual([
      at(".claude", "projects"),
      at("team", "projects"),
      at("accounts", "work", "projects"),
    ]);
  });
});
