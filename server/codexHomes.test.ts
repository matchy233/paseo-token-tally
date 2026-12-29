import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { codexAccountHomes, codexHomes } from "./codexHomes.js";
import type { ProviderConfigClient } from "./instanceHomes.js";

let home: string;
beforeEach(async () => {
  home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "codex-homes-"));
});
afterEach(async () => {
  await NodeFS.rm(home, { recursive: true, force: true });
});

/** A daemon that, like Paseo 0.23, answers its first snapshot before reading instance settings. */
function daemon(
  providers: Record<string, unknown>,
  managedDirPaths: Record<string, string> = {},
): ProviderConfigClient {
  let snapshots = 0;
  return {
    config: { get: async () => ({ config: { providers } }) },
    providers: {
      snapshot: async () => {
        snapshots += 1;
        return {
          entries: Object.entries(managedDirPaths).map(([provider, managedDirPath]) =>
            snapshots === 1 ? { provider } : { provider, instanceSettings: { managedDirPath } },
          ),
        };
      },
    },
  };
}

const instance = (instanceSettings: object, env?: Record<string, string>) => ({
  extends: "codex",
  label: "Codex",
  instanceSettings,
  ...(env ? { env } : {}),
});

describe("Codex homes", () => {
  it("follows each instance's folder selection and env, and lists CLI sign-ins only", async () => {
    const dir = (name: string) => NodePath.join(home, name);
    const paseo = daemon(
      {
        codex: { env: { CODEX_HOME: dir("shared-env") } },
        managed: instance({ codexHome: { mode: "managed" } }),
        custom: instance({ codexHome: { mode: "custom", path: "~/custom" } }),
        overridden: instance(
          { codexHome: { mode: "managed" } },
          { CODEX_HOME: dir("own-env") },
        ),
        inherits: instance({}),
        keyed: instance({ codexHome: { mode: "custom", path: dir("keyed") }, credentialSource: "api_key" }),
        "keyed-default": instance({ credentialSource: "api_key" }),
        other: { extends: "claude", env: { CODEX_HOME: dir("claude-only") } },
      },
      // Paseo names a managed folder for every configurable instance, selected or not.
      { managed: dir("managed-home"), custom: dir("unselected"), overridden: dir("unused") },
    );
    await NodeFS.mkdir(NodePath.join(home, ".paseo", "zerosub"), { recursive: true });
    await NodeFS.writeFile(
      NodePath.join(home, ".paseo", "zerosub", "state.json"),
      JSON.stringify({
        version: 1,
        accounts: [
          { family: "codex", home: null },
          { family: "codex", home: dir("zerosub"), auth: "subscription" },
          { family: "codex", home: dir("zerosub-api"), auth: "api" },
          { family: "codex", home: dir(".codex") },
          { family: "claude", home: dir("zerosub-claude") },
        ],
      }),
    );
    const source = { environment: {}, home, paseo };

    const signedIn = [".codex", "shared-env", "managed-home", "custom", "own-env", "zerosub"];
    expect(await codexHomes(source)).toEqual(signedIn.map(dir));
    expect((await codexAccountHomes(source)).map((entry) => entry.dir)).toEqual(
      [".codex", "shared-env", "managed-home", "custom", "own-env", "keyed", "zerosub", "zerosub-api"].map(
        dir,
      ),
    );
  });

  it("starts from the daemon's CODEX_HOME and counts a linked folder once", async () => {
    const real = NodePath.join(home, "real");
    const link = NodePath.join(home, "link");
    await NodeFS.mkdir(real);
    await NodeFS.symlink(real, link, "junction");
    const paseo = daemon({
      alias: instance({ codexHome: { mode: "custom", path: link }, credentialSource: "api_key" }),
    });

    expect(await codexHomes({ environment: { CODEX_HOME: real }, home, paseo })).toEqual([real]);
  });
});
