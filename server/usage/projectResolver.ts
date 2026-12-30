import { createHash } from "node:crypto";
import * as NodePath from "node:path";

import { isSamePath, type ProjectFileSystem, type ProjectInfo } from "./projectRoots.js";

/** The project each working folder had when it was last seen, keyed by resolved path. */
export type ProjectMemory = Map<string, ProjectInfo>;

/** Folders other tools put worktrees in, named after the project they belong to. */
export interface ProjectConventions {
  readonly paseoWorktrees: readonly string[];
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

const sameProject = (a: ProjectInfo | null | undefined, b: ProjectInfo): boolean =>
  a?.key === b.key && a.name === b.name && a.root === b.root && a.remote === b.remote;

export function createProjectResolver({
  find,
  fs,
  memory,
  home,
  conventions,
}: ProjectResolverOptions): ProjectResolver {
  const byWorktreeId = new Map<string, ProjectInfo>();
  /** Null where several projects share the folder name. */
  const byName = new Map<string, ProjectInfo | null>();
  const resolved = new Map<string, ProjectInfo | null>();

  const isHome = (path: string) => isSamePath(path, home);
  const notHome = (project: ProjectInfo | null | undefined): ProjectInfo | null =>
    project && !isHome(project.root) ? project : null;

  /** Indexes where worktrees of a project go; true when that changes an answer. */
  function learn(project: ProjectInfo): boolean {
    let changed = false;
    for (const root of [project.root, otherDriveCase(project.root)]) {
      const id = paseoWorktreeId(root);
      if (sameProject(byWorktreeId.get(id), project)) continue;
      byWorktreeId.set(id, project);
      changed = true;
    }
    const name = NodePath.basename(project.root).toLowerCase();
    const known = byName.get(name);
    if (known === null || known?.key === project.key) return changed;
    byName.set(name, known === undefined ? project : null);
    return true;
  }

  /** The project a Paseo or T3 worktree path belongs to, when the project is known. */
  function worktreeProject(path: string): ProjectInfo | null {
    for (const base of conventions.paseoWorktrees) {
      const [id = "", name] = below(base, path);
      const project = name === undefined ? undefined : byWorktreeId.get(id);
      if (project !== undefined) return project;
    }
    const [kind, name] = below(conventions.t3Home, path);
    if ((kind !== "worktrees" && kind !== "projects") || name === undefined) return null;
    const root = NodePath.join(conventions.t3Home, kind, name);
    return byName.get(name.toLowerCase()) ?? { key: `dir:${name}`, name, root, remote: null };
  }

  function remembered(path: string): ProjectInfo | null {
    const project = notHome(memory.get(path));
    if (project === null) memory.delete(path);
    return project;
  }

  function existingFolder(path: string): ProjectInfo | null {
    try {
      if (!fs.statSync(path).isDirectory()) return null;
    } catch {
      return null;
    }
    const name = NodePath.basename(path) || path;
    return { key: `dir:${name}`, name, root: path, remote: null };
  }

  return {
    prime(cwds) {
      const paths = [...cwds].map((cwd) => NodePath.resolve(cwd));
      const projects = [
        ...[...memory].map(([path, project]) => (isHome(path) ? null : project)),
        ...paths.map((path) => (isHome(path) ? null : (find(path) ?? memory.get(path)))),
      ];
      const learned = projects.map(notHome).filter((project) => project !== null && learn(project));
      if (learned.length > 0) resolved.clear();
    },
    resolve(cwd) {
      const path = NodePath.resolve(cwd);
      let project = resolved.get(path);
      if (project === undefined) {
        project = isHome(path)
          ? null
          : (notHome(find(path)) ??
            remembered(path) ??
            worktreeProject(path) ??
            existingFolder(path));
        resolved.set(path, project);
      }
      return project;
    },
    remember(cwd) {
      const path = NodePath.resolve(cwd);
      if (isHome(path)) {
        memory.delete(path);
        return;
      }
      const held = remembered(path);
      const inferred = held !== null || worktreeProject(path) !== null;
      const project = notHome(find(path)) ?? (inferred ? null : existingFolder(path));
      if (project !== null && !sameProject(held, project)) memory.set(path, project);
    },
  };
}
