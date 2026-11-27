import { describe, expect, it } from "vitest";

import { windowlessLaunch } from "./daemon.js";

describe("windowlessLaunch", () => {
  it("starts the Windows executable itself, without a shell that could open a console", () => {
    expect(windowlessLaunch("codex", "win32")).toEqual({ command: "codex.exe", shell: false });
  });

  it("leaves other platforms' commands as they are", () => {
    expect(windowlessLaunch("codex", "linux")).toEqual({ command: "codex", shell: false });
    expect(windowlessLaunch("claude", "darwin")).toEqual({ command: "claude", shell: false });
  });
});
