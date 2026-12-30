import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { asObject, nonEmptyString } from "./json.js";

const expandHome = (path: string, home: string) => path.replace(/^~(?=$|[\\/])/, () => home);

/** Plugin processes inherit the daemon's environment, `PASEO_HOME` included. */
export function paseoHome(environment: NodeJS.ProcessEnv, home: string): string {
  const configured = environment["PASEO_HOME"]?.trim();
  return configured ? expandHome(configured, home) : NodePath.join(home, ".paseo");
}

function readJson(...path: string[]): unknown {
  try {
    return JSON.parse(NodeFS.readFileSync(NodePath.join(...path), "utf8"));
  } catch {
    return null;
  }
}

/** The folders Paseo makes worktrees in: the configured one, then the default. */
export function paseoWorktreeRoots(paseoDir: string, home: string): string[] {
  const worktrees = asObject(asObject(readJson(paseoDir, "config.json"))?.["worktrees"]);
  const configured = expandHome((nonEmptyString(worktrees?.["root"]) ?? "").trim(), home);
  const roots = [NodePath.join(paseoDir, "worktrees")];
  if (configured === "") return roots;
  // As Paseo does: `join` cannot follow a Windows path like `C:trees`.
  const root = NodePath.isAbsolute(configured)
    ? configured
    : NodePath.resolve(paseoDir, configured);
  return [...new Set([NodePath.resolve(root), ...roots])];
}

export function paseoProjectRoots(paseoDir: string): string[] {
  const projects = readJson(paseoDir, "projects", "projects.json");
  return (Array.isArray(projects) ? projects : []).flatMap(
    (project) => nonEmptyString(asObject(project)?.["rootPath"])?.trim() || [],
  );
}
