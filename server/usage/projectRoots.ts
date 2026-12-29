import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  parseOriginUrlFromGitConfig,
  parseSshHostNames,
  repositoryKeyFromRemote,
  sanitizeGitRemoteUrl,
} from "./gitRemote.js";

export interface ProjectInfo {
  readonly key: string;
  readonly name: string;
  readonly root: string;
  readonly remote: string | null;
}

export interface ProjectFileSystem {
  statSync(path: string): { isDirectory(): boolean; isFile(): boolean };
  readFileSync(path: string, encoding: "utf8"): string;
}

interface RepositoryRoot {
  readonly root: string;
  readonly gitDir: string;
}

function readText(fs: ProjectFileSystem, path: string): string | null {
  try {
    return fs.readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function statOrUndefined(
  fs: ProjectFileSystem,
  path: string,
): ReturnType<ProjectFileSystem["statSync"]> | undefined {
  try {
    return fs.statSync(path);
  } catch {
    return undefined;
  }
}

function worktreeRepository(
  folder: string,
  dotGit: string,
  fs: ProjectFileSystem,
): RepositoryRoot | null {
  const pointer = /^gitdir:\s*(.+)$/im.exec(readText(fs, dotGit) ?? "")?.[1].trim();
  if (!pointer) return null;
  const gitDir = NodePath.resolve(folder, pointer);
  const commonDir = readText(fs, NodePath.join(gitDir, "commondir"))?.trim();
  const commonGitDir = commonDir ? NodePath.resolve(gitDir, commonDir) : gitDir;
  return { root: NodePath.dirname(commonGitDir), gitDir: commonGitDir };
}

function repositoryAt(folder: string, fs: ProjectFileSystem): RepositoryRoot | null | undefined {
  const dotGit = NodePath.join(folder, ".git");
  const stat = statOrUndefined(fs, dotGit);
  if (stat === undefined) return undefined;
  if (stat.isDirectory()) return { root: folder, gitDir: dotGit };
  if (!stat.isFile()) return null;
  return worktreeRepository(folder, dotGit, fs);
}

export function isWithinDirectory(filePath: string, dir: string): boolean {
  const relative = NodePath.relative(dir, filePath);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
}

/** Compares resolved paths, ignoring case on macOS and Windows. */
export function isSamePath(a: string, b: string): boolean {
  const resolvedA = NodePath.resolve(a);
  const resolvedB = NodePath.resolve(b);
  if (process.platform === "darwin" || process.platform === "win32") {
    return resolvedA.toLowerCase() === resolvedB.toLowerCase();
  }
  return resolvedA === resolvedB;
}

function findRepositoryCached(
  cwd: string,
  fs: ProjectFileSystem,
  repoByFolder: Map<string, RepositoryRoot | null>,
  home?: string,
): RepositoryRoot | null {
  let folder = NodePath.resolve(cwd);
  const visited: string[] = [];
  let found: RepositoryRoot | null = null;
  for (;;) {
    if (home !== undefined && isSamePath(folder, home)) break;
    if (repoByFolder.has(folder)) {
      found = repoByFolder.get(folder) ?? null;
      break;
    }
    visited.push(folder);
    const repository = repositoryAt(folder, fs);
    if (repository !== undefined) {
      found = repository;
      break;
    }
    const parent = NodePath.dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  for (const dir of visited) repoByFolder.set(dir, found);
  return found;
}

const OPAQUE_WORKSPACE_DIR = /^wks_[0-9a-f]+$/i;

function remoteRepositoryName(remote: string): string | null {
  const withoutQuery = remote.trim().split(/[?#]/, 1)[0] ?? "";
  const cleaned = withoutQuery.replace(/\/+$/, "").replace(/\.git$/i, "");
  const segment = cleaned.split(/[/:\\]/).filter(Boolean).at(-1);
  if (!segment) return null;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function identifyRepository(
  repository: RepositoryRoot,
  fs: ProjectFileSystem,
  hostNames: ReturnType<typeof parseSshHostNames>,
): ProjectInfo {
  const config = readText(fs, NodePath.join(repository.gitDir, "config")) ?? "";
  const rawRemote = parseOriginUrlFromGitConfig(config);
  const remote = rawRemote === null ? null : sanitizeGitRemoteUrl(rawRemote);
  const folderName = NodePath.basename(repository.root);
  const name =
    remote !== null && OPAQUE_WORKSPACE_DIR.test(folderName)
      ? (remoteRepositoryName(remote) ?? folderName)
      : folderName;
  return {
    key: remote === null ? `dir:${folderName}` : `git:${repositoryKeyFromRemote(remote, hostNames)}`,
    name,
    root: repository.root,
    remote,
  };
}

/** Creates one scan's resolver, with path results and SSH aliases held for that scan only. */
export function createProjectFinder(
  fs: ProjectFileSystem = NodeFS,
  sshConfigPath = NodePath.join(NodeOS.homedir(), ".ssh", "config"),
  home?: string,
): (cwd: string) => ProjectInfo | null {
  const cache = new Map<string, ProjectInfo | null>();
  const repoByFolder = new Map<string, RepositoryRoot | null>();
  const infoByGitDir = new Map<string, ProjectInfo>();
  const hostNames = parseSshHostNames(readText(fs, sshConfigPath) ?? "");
  return function findProject(cwd: string): ProjectInfo | null {
    const path = NodePath.resolve(cwd);
    if (cache.has(path)) return cache.get(path) ?? null;
    const repository = findRepositoryCached(path, fs, repoByFolder, home);
    let project: ProjectInfo | null = null;
    if (repository !== null) {
      project = infoByGitDir.get(repository.gitDir) ?? null;
      if (project === null) {
        project = identifyRepository(repository, fs, hostNames);
        infoByGitDir.set(repository.gitDir, project);
      }
    }
    cache.set(path, project);
    return project;
  };
}
