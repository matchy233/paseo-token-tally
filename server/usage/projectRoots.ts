import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  decodeSafe,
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

/** The repository whose `.git` sits in `folder`: undefined without one, null when it leads nowhere. */
function repositoryAt(folder: string, fs: ProjectFileSystem): RepositoryRoot | null | undefined {
  const dotGit = NodePath.join(folder, ".git");
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) return { root: folder, gitDir: dotGit };
    return stat.isFile() ? worktreeRepository(folder, dotGit, fs) : null;
  } catch {
    return undefined;
  }
}

export function isWithinDirectory(filePath: string, dir: string): boolean {
  const relative = NodePath.relative(dir, filePath);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
}

const FOLDS_CASE = process.platform === "darwin" || process.platform === "win32";

/** Compares resolved paths, ignoring case on macOS and Windows. */
export function isSamePath(a: string, b: string): boolean {
  const left = NodePath.resolve(a);
  const right = NodePath.resolve(b);
  return FOLDS_CASE ? left.toLowerCase() === right.toLowerCase() : left === right;
}

const OPAQUE_WORKSPACE_DIR = /^wks_[0-9a-f]+$/i;

function remoteRepositoryName(remote: string): string | null {
  const withoutQuery = remote.trim().split(/[?#]/, 1)[0] ?? "";
  const cleaned = withoutQuery.replace(/\/+$/, "").replace(/\.git$/i, "");
  const segment = cleaned
    .split(/[/:\\]/)
    .filter(Boolean)
    .at(-1);
  return segment ? decodeSafe(segment) : null;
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
    key:
      remote === null ? `dir:${folderName}` : `git:${repositoryKeyFromRemote(remote, hostNames)}`,
    name,
    root: repository.root,
    remote,
  };
}

/** Creates one scan's finder, with folders, repositories and SSH aliases held for that scan only. */
export function createProjectFinder(
  fs: ProjectFileSystem = NodeFS,
  sshConfigPath = NodePath.join(NodeOS.homedir(), ".ssh", "config"),
  home?: string,
): (cwd: string) => ProjectInfo | null {
  const repositories = new Map<string, RepositoryRoot | null>();
  const projects = new Map<string, ProjectInfo>();
  const hostNames = parseSshHostNames(readText(fs, sshConfigPath) ?? "");

  /** Walks up from `folder`, stopping below the home folder. */
  function repositoryOf(folder: string): RepositoryRoot | null {
    if (home !== undefined && isSamePath(folder, home)) return null;
    let repository = repositories.get(folder);
    if (repository !== undefined) return repository;
    const parent = NodePath.dirname(folder);
    repository = repositoryAt(folder, fs);
    if (repository === undefined) repository = parent === folder ? null : repositoryOf(parent);
    repositories.set(folder, repository);
    return repository;
  }

  return (cwd) => {
    const repository = repositoryOf(NodePath.resolve(cwd));
    if (repository === null) return null;
    let project = projects.get(repository.gitDir);
    if (project === undefined) {
      project = identifyRepository(repository, fs, hostNames);
      projects.set(repository.gitDir, project);
    }
    return project;
  };
}
