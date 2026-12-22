import { createHash } from "node:crypto";
import * as NodePath from "node:path";

import type { ProjectFileSystem, ProjectInfo } from "./projectRoots.js";

/** The project each working folder had when it was last seen, keyed by resolved path. */
export type ProjectMemory = Map<string, ProjectInfo>;

/** Folders other tools put worktrees in, named after the project they belong to. */
export interface ProjectConventions {
  readonly paseoWorktrees: string | readonly string[];
  readonly t3Home: string;
}

export interface ProjectResolverOptions {
  /** Walks up from a cwd to the git repository it belongs to. */
  readonly find: (cwd: string) => ProjectInfo | null;
  readonly fs: ProjectFileSystem;
  readonly memory: ProjectMemory;
  /** The home folder itself is never a project: sessions started there belong to no project. */
  readonly home: string;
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
  const value = createHash("sha256").update(root).digest().readBigUInt64BE(0);
  return value.toString(36).padStart(13, "0").slice(0, 8);
}

function otherDriveCase(path: string): string {
  const letter = path.charAt(0);
  if (!/^[a-zA-Z]:/.test(path)) return path;
  const flipped = letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase();
  return flipped + path.slice(1);
}

/** The folders of `path` under `base`; outside `base` the first one is `..` or a drive. */
function below(base: string, path: string): string[] {
  return NodePath.relative(base, path).split(NodePath.sep);
}

function isSamePath(a: string, b: string): boolean {
  const resolvedA = NodePath.resolve(a);
  const resolvedB = NodePath.resolve(b);
  if (process.platform === "darwin" || process.platform === "win32") {
    return resolvedA.toLowerCase() === resolvedB.toLowerCase();
  }
  return resolvedA === resolvedB;
}

function sameProject(a: ProjectInfo | undefined, b: ProjectInfo): boolean {
  return a?.key === b.key && a.name === b.name && a.root === b.root && a.remote === b.remote;
}

/** Where worktrees made by Paseo and T3 belong, learned from the projects seen so far. */
class WorktreeIndex {
  readonly #conventions: ProjectConventions;
  readonly #byWorktreeId = new Map<string, ProjectInfo>();
  readonly #byName = new Map<string, ProjectInfo | null>();

  constructor(conventions: ProjectConventions) {
    this.#conventions = conventions;
  }

  /** Learns a project; true when that changes what `find` answers. */
  add(project: ProjectInfo): boolean {
    const byId = this.#addById(project);
    return this.#addByName(project) || byId;
  }

  /** The project a Paseo or T3 worktree path belongs to, when the project is known. */
  find(path: string): ProjectInfo | null {
    return this.#paseoWorktree(path) ?? this.#t3Worktree(path);
  }

  #addById(project: ProjectInfo): boolean {
    let changed = false;
    for (const root of new Set([project.root, otherDriveCase(project.root)])) {
      const id = paseoWorktreeId(root);
      if (sameProject(this.#byWorktreeId.get(id), project)) continue;
      this.#byWorktreeId.set(id, project);
      changed = true;
    }
    return changed;
  }

  #addByName(project: ProjectInfo): boolean {
    const name = NodePath.basename(project.root).toLowerCase();
    const known = this.#byName.get(name);
    if (known === undefined) this.#byName.set(name, project);
    else if (known !== null && known.key !== project.key) this.#byName.set(name, null);
    else return false;
    return true;
  }

  #paseoWorktree(path: string): ProjectInfo | null {
    const roots =
      typeof this.#conventions.paseoWorktrees === "string"
        ? [this.#conventions.paseoWorktrees]
        : this.#conventions.paseoWorktrees;
    for (const base of roots) {
      const rel = NodePath.relative(base, path);
      if (!rel || rel.startsWith("..") || NodePath.isAbsolute(rel)) continue;
      const [id = "", ...rest] = rel.split(NodePath.sep);
      if (rest.length === 0) continue;
      const match = this.#byWorktreeId.get(id);
      if (match !== undefined) return match;
    }
    return null;
  }

  #t3Worktree(path: string): ProjectInfo | null {
    const home = this.#conventions.t3Home;
    const [kind, name] = below(home, path);
    if ((kind !== "worktrees" && kind !== "projects") || name === undefined) return null;
    const root = NodePath.join(home, kind, name);
    return this.#byName.get(name.toLowerCase()) ?? { key: `dir:${name}`, name, root, remote: null };
  }
}

class LayeredResolver implements ProjectResolver {
  readonly #options: ProjectResolverOptions;
  readonly #worktrees: WorktreeIndex;
  #resolved = new Map<string, ProjectInfo | null>();

  constructor(options: ProjectResolverOptions) {
    this.#options = options;
    this.#worktrees = new WorktreeIndex(options.conventions);
  }

  prime(cwds: Iterable<string>): void {
    const { find, home, memory } = this.#options;
    let learned = false;
    const projects = [
      ...memory.values(),
      ...[...cwds]
        .map((cwd) => NodePath.resolve(cwd))
        .filter((path) => !isSamePath(path, home))
        .map((path) => find(path) ?? memory.get(path)),
    ];
    for (const project of projects) {
      const kept = this.#dropHome(project ?? null);
      if (kept !== null) learned = this.#worktrees.add(kept) || learned;
    }
    if (learned) this.#resolved = new Map();
  }

  resolve(cwd: string): ProjectInfo | null {
    const path = NodePath.resolve(cwd);
    const held = this.#resolved.get(path);
    if (held !== undefined) return held;
    const { find, home } = this.#options;
    if (isSamePath(path, home)) {
      this.#resolved.set(path, null);
      return null;
    }
    const project =
      this.#dropHome(find(path)) ??
      this.#validMemory(path) ??
      this.#worktrees.find(path) ??
      this.#existingFolder(path);
    this.#resolved.set(path, project);
    return project;
  }

  remember(cwd: string): void {
    const { find, home, memory } = this.#options;
    const path = NodePath.resolve(cwd);
    if (isSamePath(path, home)) {
      memory.delete(path);
      return;
    }
    const held = this.#validMemory(path);
    const inferred = held !== null || this.#worktrees.find(path) !== null;
    const project =
      this.#dropHome(find(path)) ?? (inferred ? null : this.#existingFolder(path));
    if (project !== null && !sameProject(held ?? undefined, project)) memory.set(path, project);
  }

  #validMemory(path: string): ProjectInfo | null {
    const { memory } = this.#options;
    const raw = memory.get(path);
    if (raw === undefined) return null;
    const kept = this.#dropHome(raw);
    if (kept === null) memory.delete(path);
    return kept;
  }

  #dropHome(project: ProjectInfo | null): ProjectInfo | null {
    if (project === null || project.root === null) return project;
    return isSamePath(project.root, this.#options.home) ? null : project;
  }

  #existingFolder(path: string): ProjectInfo | null {
    const { fs, home } = this.#options;
    return !isSamePath(path, home) && isDirectory(fs, path)
      ? folderProject(path)
      : null;
  }
}

export function createProjectResolver(options: ProjectResolverOptions): ProjectResolver {
  const resolver = new LayeredResolver(options);
  return {
    prime: (cwds) => resolver.prime(cwds),
    resolve: (cwd) => resolver.resolve(cwd),
    remember: (cwd) => resolver.remember(cwd),
  };
}

/** Drops what was remembered for folders that no saved record names any more. */
export function forgetProjects(memory: ProjectMemory, cwds: Iterable<string>): void {
  const kept = new Set<string>();
  const rawSeen = new Set<string>();
  for (const cwd of cwds) {
    if (rawSeen.has(cwd)) continue;
    rawSeen.add(cwd);
    kept.add(NodePath.resolve(cwd));
  }
  for (const path of memory.keys()) if (!kept.has(path)) memory.delete(path);
}
