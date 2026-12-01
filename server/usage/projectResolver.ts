import * as NodePath from "node:path";

import type { ProjectFileSystem, ProjectInfo } from "./projectRoots.js";

export interface ProjectResolverOptions {
  /** Walks up from a cwd to the git repository it belongs to. */
  readonly find: (cwd: string) => ProjectInfo | null;
  readonly fs: ProjectFileSystem;
}

function isDirectory(fs: ProjectFileSystem, path: string): boolean {
  try {
    return fs.statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function folderProject(path: string): ProjectInfo {
  const name = NodePath.basename(path) || path;
  return { key: `dir:${name}`, name, root: path, remote: null };
}

/** Resolves a session's cwd to its project: a git repository, else the folder itself. */
export function createProjectResolver(
  options: ProjectResolverOptions,
): (cwd: string) => ProjectInfo | null {
  const resolved = new Map<string, ProjectInfo | null>();
  return function resolveProject(cwd: string): ProjectInfo | null {
    const path = NodePath.resolve(cwd);
    if (resolved.has(path)) return resolved.get(path) ?? null;
    const project =
      options.find(path) ?? (isDirectory(options.fs, path) ? folderProject(path) : null);
    resolved.set(path, project);
    return project;
  };
}
