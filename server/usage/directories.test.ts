import { resolve } from "node:path";
import { expect, it } from "vitest";
import { antigravityRoots } from "./antigravity.js";
import { codexDirectories } from "./codex.js";
import { copilotDirectory } from "./copilot.js";
import { grokDirectories } from "./grok.js";
import { museDirectories } from "./muse.js";
import { kiloRoots, opencodeRoots } from "./opencode.js";
import { ompDirectories, piDirectories } from "./pi.js";

type Lookup = (environment: NodeJS.ProcessEnv, home: string) => string | readonly string[];

it.each<[string, Lookup, NodeJS.ProcessEnv, string[]]>([
  ["Antigravity", antigravityRoots, { ANTIGRAVITY_DATA_DIR: "/a, /b" }, ["/a", "/b"]],
  ["Codex", codexDirectories, { CODEX_HOME: "/c" }, ["/c/sessions", "/c/archived_sessions"]],
  ["Codex", codexDirectories, {}, ["/h/.codex/sessions", "/h/.codex/archived_sessions"]],
  ["Copilot", copilotDirectory, { COPILOT_HOME: "/c" }, ["/c/session-state"]],
  ["Copilot", copilotDirectory, {}, ["/h/.copilot/session-state"]],
  ["Grok", grokDirectories, { GROK_HOME: "/g" }, ["/g/sessions"]],
  ["Grok", grokDirectories, {}, ["/h/.grok/sessions"]],
  ["Kilo Code", kiloRoots, { KILO_DATA_DIR: "/a, /b", XDG_DATA_HOME: "/x" }, ["/a", "/b"]],
  ["Kilo Code", kiloRoots, { XDG_DATA_HOME: "/x" }, ["/x/kilo"]],
  ["Kilo Code", kiloRoots, {}, ["/h/.local/share/kilo"]],
  ["Muse", museDirectories, { XDG_DATA_HOME: "/x" }, ["/x/muse/sessions"]],
  ["Muse", museDirectories, {}, ["/h/.local/share/muse/sessions"]],
  ["OMP", ompDirectories, { OMP_CODING_AGENT_SESSION_DIR: "/s" }, ["/s"]],
  ["OMP", ompDirectories, { OMP_CODING_AGENT_DIR: "/a" }, ["/a/sessions"]],
  ["OMP", ompDirectories, {}, ["/h/.omp/agent/sessions"]],
  ["OpenCode", opencodeRoots, { OPENCODE_DATA_DIR: "/a, /b", XDG_DATA_HOME: "/x" }, ["/a", "/b"]],
  ["OpenCode", opencodeRoots, { XDG_DATA_HOME: "/x" }, ["/x/opencode"]],
  ["OpenCode", opencodeRoots, {}, ["/h/.local/share/opencode"]],
  [
    "Pi",
    piDirectories,
    { PI_CODING_AGENT_SESSION_DIR: "~/s", PI_CODING_AGENT_DIR: "/a" },
    ["/h/s"],
  ],
  ["Pi", piDirectories, { PI_CODING_AGENT_DIR: "~/a" }, ["/h/a/sessions"]],
  ["Pi", piDirectories, {}, ["/h/.pi/agent/sessions"]],
])("looks for the sessions of %s, %s with %o, in %j", (_, lookup, environment, expected) => {
  const absolute = (path: string) => resolve(path);
  expect([lookup(environment, "/h")].flat().map(absolute)).toEqual(expected.map(absolute));
});
