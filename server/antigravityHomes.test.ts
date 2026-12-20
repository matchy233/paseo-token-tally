import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { antigravityHomes, geminiDirFromCommand } from "./antigravityHomes.js";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-agy-homes-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => NodeFS.rm(dir, { recursive: true, force: true })));
});

describe("geminiDirFromCommand", () => {
  it("extracts inline and two-arg --gemini_dir and --gemini-dir flags", () => {
    const home = NodePath.resolve("/home/tester");
    expect(geminiDirFromCommand(["agy", "--gemini_dir=~/.gemini.work", "acp"], home)).toBe(
      NodePath.join(home, ".gemini.work"),
    );
    expect(geminiDirFromCommand(["agy", "--gemini-dir", "/opt/agy-dir", "acp"], home)).toBe(
      "/opt/agy-dir",
    );
    expect(geminiDirFromCommand(["agy", "acp"], home)).toBeUndefined();
  });
});

describe("antigravityHomes", () => {
  it("combines default ~/.gemini, Paseo provider commands (standalone & inherited), and zerosub homes", async () => {
    const root = await makeTempDir();
    const home = NodePath.join(root, "home");
    const defaultGemini = NodePath.join(home, ".gemini");
    const customProviderDir = NodePath.join(home, ".gemini.work");
    const inheritedDir = NodePath.join(home, ".gemini.base");
    const zerosubRoot = NodePath.join(root, "paseo", "zerosub");
    const zerosubStdHome = NodePath.join(zerosubRoot, "homes", "antigravity-one");
    const zerosubDirectHome = NodePath.join(zerosubRoot, "homes", "antigravity-direct");
    const zerosubGatewayHome = NodePath.join(zerosubRoot, "homes", "antigravity-gw");

    await NodeFS.mkdir(defaultGemini, { recursive: true });
    await NodeFS.mkdir(customProviderDir, { recursive: true });
    await NodeFS.mkdir(inheritedDir, { recursive: true });
    await NodeFS.mkdir(NodePath.join(zerosubStdHome, ".gemini", "antigravity-cli"), { recursive: true });
    await NodeFS.mkdir(NodePath.join(zerosubDirectHome, "antigravity-cli"), { recursive: true });
    await NodeFS.mkdir(zerosubGatewayHome, { recursive: true });
    await NodeFS.writeFile(
      NodePath.join(zerosubGatewayHome, "zerosub-gateway.json"),
      JSON.stringify({ key: "gw-secret" }),
    );
    await NodeFS.writeFile(
      NodePath.join(zerosubRoot, "state.json"),
      JSON.stringify({
        version: 1,
        accounts: [
          { family: "antigravity", home: null },
          { family: "antigravity", home: zerosubStdHome },
          { family: "antigravity", home: zerosubDirectHome },
          { family: "antigravity", home: zerosubGatewayHome },
          { family: "claude", home: NodePath.join(zerosubRoot, "homes", "claude-1") },
        ],
      }),
    );

    const paseo = {
      config: {
        get: async () => ({
          config: {
            providers: {
              "better-paseo-antigravity-work": {
                command: ["agy", `--gemini_dir=${customProviderDir}`, "acp"],
              },
              "agy-base": {
                command: ["agy", "--gemini_dir", inheritedDir],
              },
              "agy-child": {
                extends: "agy-base",
              },
              "agy-dup-default": {
                command: ["agy", `--gemini_dir=${defaultGemini}`],
              },
            },
          },
        }),
      },
    };

    const homes = await antigravityHomes({
      environment: { PASEO_HOME: NodePath.join(root, "paseo") },
      home,
      paseo,
    });

    expect(homes).toEqual([
      { geminiDir: NodePath.resolve(defaultGemini), isDefault: true },
      { geminiDir: NodePath.resolve(customProviderDir), isDefault: false },
      { geminiDir: NodePath.resolve(inheritedDir), isDefault: false },
      { geminiDir: NodePath.resolve(NodePath.join(zerosubStdHome, ".gemini")), isDefault: false },
      { geminiDir: NodePath.resolve(zerosubDirectHome), isDefault: false },
    ]);
  });
});
