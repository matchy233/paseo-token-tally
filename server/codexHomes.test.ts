import * as NodeFS from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { codexAccountHomes, codexHomes, codexRedemptionHomes } from "./codexHomes.js";
import { type Files, tempFolder, writeFiles } from "./files.fixtures.js";
import { codexInstance, paseoWithProviders } from "./instanceHomes.fixtures.js";
import type { ProviderConfigClient } from "./instanceHomes.js";

const ZEROSUB = ".paseo/zerosub/state.json";
const zerosub = (...accounts: object[]) => ({ [ZEROSUB]: { version: 1, accounts } });
const managed = { codexHome: { mode: "managed" } };

let home: string;
beforeEach(async () => {
  home = await tempFolder();
});
const inHome = (...names: string[]) => names.map((name) => join(home, name));

it("are those each instance and ZeroSub account selects, and of these the ones signed in", async () => {
  const dir = (name: string) => join(home, name);
  const providers = {
    codex: { env: { CODEX_HOME: dir("shared-env") } },
    managed: codexInstance(managed),
    custom: codexInstance({ codexHome: { mode: "custom", path: "~/custom" } }),
    overridden: codexInstance(managed, { env: { CODEX_HOME: dir("own-env") } }),
    inherits: codexInstance({}),
    keyed: codexInstance({
      codexHome: { mode: "custom", path: dir("keyed") },
      credentialSource: "api_key",
    }),
    "keyed-default": codexInstance({ credentialSource: "api_key" }),
    other: { extends: "claude", env: { CODEX_HOME: dir("claude-only") } },
  };
  // Paseo names a managed folder for every configurable instance, selected or not.
  const paseo = paseoWithProviders(providers, {
    managed: dir("managed-home"),
    custom: dir("unselected"),
    overridden: dir("unused"),
  });
  await writeFiles(
    home,
    zerosub(
      { family: "codex", home: null },
      { family: "codex", home: dir("zerosub"), auth: "subscription" },
      { family: "codex", home: dir("zerosub-api"), auth: "api" },
      { family: "codex", home: dir(".codex") },
      { family: "claude", home: dir("zerosub-claude") },
    ),
  );
  const source = { environment: {}, home, paseo };
  const configured = [".codex", "shared-env", "managed-home", "custom", "own-env"];
  const signedIn = inHome(...configured, "zerosub");
  expect(await codexHomes(source)).toEqual(signedIn);
  expect(await codexRedemptionHomes(source)).toEqual(signedIn);
  expect((await codexAccountHomes(source)).map((entry) => entry.dir)).toEqual(
    inHome(...configured, "keyed", "zerosub", "zerosub-api"),
  );
});

it("start with the CODEX_HOME of the daemon, and count a linked folder once", async () => {
  const [real, link] = inHome("real", "link") as [string, string];
  await NodeFS.mkdir(real);
  await NodeFS.symlink(real, link, "junction");
  const codexHome = { mode: "custom", path: link };
  const alias = codexInstance({ codexHome, credentialSource: "api_key" });
  const paseo = paseoWithProviders({ alias });
  expect(await codexHomes({ environment: { CODEX_HOME: real }, home, paseo })).toEqual([real]);
});

describe("for a redemption", () => {
  const fails = async () => Promise.reject(new Error(`cannot read ${home}`));
  const withProvider = (broken: unknown) => paseoWithProviders({ broken });

  it.each<[string, ProviderConfigClient | undefined, Files?]>([
    ["there is no config client", undefined],
    ["the config read fails", { config: { get: fails } }],
    ["the providers are a list", { config: { get: async () => ({ config: { providers: [] } }) } }],
    ["a provider is a text", withProvider("codex")],
    ["an env is a text", withProvider({ extends: "codex", env: "CODEX_HOME" })],
    ["CODEX_HOME is a number", withProvider({ extends: "codex", env: { CODEX_HOME: 1 } })],
    ["the settings of an instance are a number", withProvider(codexInstance(1))],
    ["a custom folder has no path", withProvider(codexInstance({ codexHome: { mode: "custom" } }))],
    ["a credential source is a number", withProvider(codexInstance({ credentialSource: 1 }))],
    ["Paseo does not name a managed folder", withProvider(codexInstance(managed))],
    [
      "Paseo cannot say what it manages",
      { ...withProvider(codexInstance(managed)), providers: { snapshot: fails } },
    ],
    ["ZeroSub's state is no JSON", paseoWithProviders({}), { [ZEROSUB]: "{" }],
    ["ZeroSub's state has another version", paseoWithProviders({}), { [ZEROSUB]: { version: 2 } }],
    ["a ZeroSub account has no family", paseoWithProviders({}), zerosub({ home: null })],
    ["a ZeroSub account has no home", paseoWithProviders({}), zerosub({ family: "codex" })],
    ["ZeroSub's state is a folder", paseoWithProviders({}), { [`${ZEROSUB}/.keep`]: "" }],
  ])("are refused if %s", async (_, paseo, files = {}) => {
    await writeFiles(home, files);
    const source = { environment: {}, home, paseo };
    // The message names no path: every one here has a separator.
    const message = /^Could not list every Codex sign-in on this host[^\\/]*$/;
    await Promise.all([
      expect(codexRedemptionHomes(source)).rejects.toThrow(message),
      expect(codexHomes(source)).resolves.toEqual(inHome(".codex")),
    ]);
  });

  it("are listed whatever is wrong with what holds no Codex sign-in", async () => {
    const keyed = codexInstance({ ...managed, credentialSource: "api_key" });
    const claude = { instanceSettings: { configDir: { mode: "custom" } } };
    const configs = [
      { config: { get: async () => ({ config: {} }) } },
      paseoWithProviders({ keyed, claude }),
    ];
    for (const paseo of configs) {
      expect(await codexRedemptionHomes({ environment: {}, home, paseo })).toEqual(
        inHome(".codex"),
      );
      await writeFiles(home, zerosub({ family: "claude" }, { family: "codex", home: null }));
    }
  });
});
