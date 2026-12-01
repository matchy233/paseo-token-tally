import { createHash } from "node:crypto";
import * as NodePath from "node:path";

import type { ProjectFileSystem, ProjectInfo } from "./projectRoots.js";

/** The project each working folder had when it was last seen, keyed by resolved path. */
export type ProjectMemory = Map<string, ProjectInfo>;

/** Folders other tools put worktrees in, named after the project they belong to. */
export interface ProjectConventions {
  readonly paseoWorktrees: string;
  readonly t3Home: string;
}

export interface ProjectResolverOptions {
  /** Walks up from a cwd to the git repository it belongs to. */
  readonly find: (cwd: string) => ProjectInfo | null;
  readonly fs: ProjectFileSystem;
  readonly memory: ProjectMemory;
  readonly conventions: ProjectConventions;
}

export interface ProjectResolver {
  /**
   * Learns the projects of these folders and of everything remembered, so a worktree folder that is
   * gone can be matched to its project by name. Call it before `resolve`.
   */
  prime(cwds: Iterable<string>): void;
  /**
   * The project a cwd belongs to: a git repository, else the one remembered, else the one its
   * Paseo or T3 worktree path names, else the folder itself.
   */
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

/** Paseo names a repository's worktrees folder after this hash of its root path. */
export function paseoWorktreeId(root: string): string {
  const digest = createHash("sha256").update(root).digest();
  let value = 0n;
  for (let index = 0; index < 8; index += 1) value = (value << 8n) | BigInt(digest[index] ?? 0);
  return value.toString(36).padStart(13, "0").slice(0, 8);
}

function otherDriveCase(path: string): string {
  const letter = path.charAt(0);
  if (!/^[a-zA-Z]:/.test(path)) return path;
  const flipped = letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase();
  return flipped + path.slice(1);
}

function below(base: string, path: string): string[] | null {
  const relative = NodePath.relative(base, path);
  if (relative === "" || relative === ".." || relative.startsWith(`..${NodePath.sep}`)) return null;
  if (NodePath.isAbsolute(relative)) return null;
  return relative.split(NodePath.sep);
}

function sameProject(a: ProjectInfo | undefined, b: ProjectInfo): boolean {
  return a?.key === b.key && a.name === b.name && a.root === b.root && a.remote === b.remote;
}

interface WorktreeIndex {
  /** Learns a project; true when that changes what `find` answers. */
  add(project: ProjectInfo): boolean;
  /** The project a Paseo or T3 worktree path belongs to, when the project is known. */
  find(path: string): ProjectInfo | null;
}

function createWorktreeIndex(conventions: ProjectConventions): WorktreeIndex {
  const byWorktreeId = new Map<string, ProjectInfo>();
  const byName = new Map<string, ProjectInfo | null>();

  const addById = (project: ProjectInfo): boolean => {
    let changed = false;
    for (const root of new Set([project.root, otherDriveCase(project.root)])) {
      const id = paseoWorktreeId(root);
      if (sameProject(byWorktreeId.get(id), project)) continue;
      byWorktreeId.set(id, project);
      changed = true;
    }
    return changed;
  };

  const addByName = (project: ProjectInfo): boolean => {
    const name = NodePath.basename(project.root).toLowerCase();
    const known = byName.get(name);
    if (known === undefined) byName.set(name, project);
    else if (known !== null && known.key !== project.key) byName.set(name, null);
    else return false;
    return true;
  };

  const paseoWorktree = (path: string): ProjectInfo | null => {
    const segments = below(conventions.paseoWorktrees, path);
    return segments !== null && segments.length >= 2
      ? (byWorktreeId.get(segments[0] ?? "") ?? null)
      : null;
  };

  const t3Worktree = (path: string): ProjectInfo | null => {
    const segments = below(conventions.t3Home, path);
    if (segments === null || segments.length < 2) return null;
    const [kind, name = ""] = segments;
    if (kind !== "worktrees" && kind !== "projects") return null;
    const root = NodePath.join(conventions.t3Home, kind, name);
    return byName.get(name.toLowerCase()) ?? { key: `dir:${name}`, name, root, remote: null };
  };

  return {
    add(project) {
      const byId = addById(project);
      return addByName(project) || byId;
    },
    find: (path) => paseoWorktree(path) ?? t3Worktree(path),
  };
}

export function createProjectResolver(options: ProjectResolverOptions): ProjectResolver {
  const { find, fs, memory } = options;
  const worktrees = createWorktreeIndex(options.conventions);
  let resolved = new Map<string, ProjectInfo | null>();
  const existingFolder = (path: string) => (isDirectory(fs, path) ? folderProject(path) : null);

  return {
    prime(cwds) {
      let learned = false;
      const learn = (project: ProjectInfo | null | undefined) => {
        if (project !== null && project !== undefined) learned = worktrees.add(project) || learned;
      };
      for (const project of memory.values()) learn(project);
      for (const cwd of cwds) {
        const path = NodePath.resolve(cwd);
        learn(find(path) ?? memory.get(path));
      }
      if (learned) resolved = new Map();
    },
    resolve(cwd) {
      const path = NodePath.resolve(cwd);
      if (resolved.has(path)) return resolved.get(path) ?? null;
      const project =
        find(path) ?? memory.get(path) ?? worktrees.find(path) ?? existingFolder(path);
      resolved.set(path, project);
      return project;
    },
    remember(cwd) {
      const path = NodePath.resolve(cwd);
      const inferred = memory.has(path) || worktrees.find(path) !== null;
      const project = find(path) ?? (inferred ? null : existingFolder(path));
      if (project !== null && !sameProject(memory.get(path), project)) memory.set(path, project);
    },
  };
}

/** Drops what was remembered for folders that no saved record names any more. */
export function forgetProjects(memory: ProjectMemory, cwds: Iterable<string>): void {
  const kept = new Set([...cwds].map((cwd) => NodePath.resolve(cwd)));
  for (const path of memory.keys()) if (!kept.has(path)) memory.delete(path);
}
