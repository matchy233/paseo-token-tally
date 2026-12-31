import { join } from "node:path";
import { expect, it } from "vitest";
import { geminiDirFromCommand } from "./antigravityHomes.js";

it("finds the folder an instance's command names", () => {
  const folderOf = (...args: string[]) => geminiDirFromCommand(["agy", ...args], "/home/u");
  expect(folderOf("--gemini_dir=~/agy-a")).toBe(join("/home/u", "agy-a"));
  expect(folderOf("--gemini-dir", "/b")).toBe("/b");
});
