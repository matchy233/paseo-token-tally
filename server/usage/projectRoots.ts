import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  parseOriginUrlFromGitConfig,
  parseSshHostNames,
  repositoryKeyFromRemote,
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
  const pointer = /^gitdir:\s*(.+)$/im.exec(readText(fs, dotGit) ?? "")?.[1]?.trim();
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

function findRepository(cwd: string, fs: ProjectFileSystem): RepositoryRoot | null {
  let folder = NodePath.resolve(cwd);
  for (;;) {
    const repository = repositoryAt(folder, fs);
    if (repository !== undefined) return repository;
    const parent = NodePath.dirname(folder);
    if (parent === folder) return null;
    folder = parent;
  }
}

function identifyRepository(
  repository: RepositoryRoot,
  fs: ProjectFileSystem,
  hostNames: ReturnType<typeof parseSshHostNames>,
): ProjectInfo {
  const config = readText(fs, NodePath.join(repository.gitDir, "config")) ?? "";
  const remote = parseOriginUrlFromGitConfig(config);
  const name = NodePath.basename(repository.root);
  return {
    key: remote === null ? `dir:${name}` : `git:${repositoryKeyFromRemote(remote, hostNames)}`,
    name,
    root: repository.root,
    remote,
  };
}

/** Creates one scan's resolver, with path results and SSH aliases held for that scan only. */
export function createProjectFinder(
  fs: ProjectFileSystem = NodeFS,
  sshConfigPath = NodePath.join(NodeOS.homedir(), ".ssh", "config"),
): (cwd: string) => ProjectInfo | null {
  const cache = new Map<string, ProjectInfo | null>();
  const hostNames = parseSshHostNames(readText(fs, sshConfigPath) ?? "");
  return function findProject(cwd: string): ProjectInfo | null {
    const path = NodePath.resolve(cwd);
    if (cache.has(path)) return cache.get(path) ?? null;
    const repository = findRepository(path, fs);
    const project = repository === null ? null : identifyRepository(repository, fs, hostNames);
    cache.set(path, project);
    return project;
  };
}
