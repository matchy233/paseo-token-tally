import * as NodePath from "node:path";

import type { ProjectFileSystem, ProjectInfo } from "./projectRoots.js";

/** The project each working folder had when it was last seen, keyed by resolved path. */
export type ProjectMemory = Map<string, ProjectInfo>;

export interface ProjectResolverOptions {
  /** Walks up from a cwd to the git repository it belongs to. */
  readonly find: (cwd: string) => ProjectInfo | null;
  readonly fs: ProjectFileSystem;
  readonly memory: ProjectMemory;
}

export interface ProjectResolver {
  /** The project a cwd belongs to: a git repository, else the one remembered, else the folder itself. */
  resolve(cwd: string): ProjectInfo | null;
  /** Saves the project of a folder that exists now, so its deletion later keeps the project. */
  remember(cwd: string): void;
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

function sameProject(a: ProjectInfo | undefined, b: ProjectInfo): boolean {
  return a?.key === b.key && a.name === b.name && a.root === b.root && a.remote === b.remote;
}

export function createProjectResolver(options: ProjectResolverOptions): ProjectResolver {
  const { find, fs, memory } = options;
  const resolved = new Map<string, ProjectInfo | null>();
  const existingFolder = (path: string) => (isDirectory(fs, path) ? folderProject(path) : null);
  return {
    resolve(cwd) {
      const path = NodePath.resolve(cwd);
      if (resolved.has(path)) return resolved.get(path) ?? null;
      const project = find(path) ?? memory.get(path) ?? existingFolder(path);
      resolved.set(path, project);
      return project;
    },
    remember(cwd) {
      const path = NodePath.resolve(cwd);
      const project = find(path) ?? (memory.has(path) ? null : existingFolder(path));
      if (project !== null && !sameProject(memory.get(path), project)) memory.set(path, project);
    },
  };
}

/** Drops what was remembered for folders that no saved record names any more. */
export function forgetProjects(memory: ProjectMemory, cwds: Iterable<string>): void {
  const kept = new Set([...cwds].map((cwd) => NodePath.resolve(cwd)));
  for (const path of memory.keys()) if (!kept.has(path)) memory.delete(path);
}
