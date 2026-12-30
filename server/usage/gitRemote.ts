// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/shared/src/git.ts (remote normalisation and the git config reader),
// packages/shared/src/sourceControl.ts (isSshRemoteUrl) and, for SSH host aliases,
// apps/server/src/project/RepositoryIdentityResolver.ts (T3 commit 44431935c5).
// T3 asks `ssh -G` for an alias's host name; this reads ~/.ssh/config instead and spawns nothing.

const stripGitSuffix = (path: string) => path.replace(/\.git$/i, "");

function canonicalPathSegment(segment: string): string {
  try {
    // Lowercase before encoding: lowercasing the escape `%C3%84` never reaches the `Ä` it names.
    return encodeURIComponent(decodeURIComponent(segment).toLowerCase()).toLowerCase();
  } catch {
    return segment.toLowerCase();
  }
}

function lowerCaseRemote(value: string): string {
  return stripGitSuffix(value.trim().replace(/\/+$/g, "")).toLowerCase();
}

/** Every spelling and escaping of a repository's address gives one lower-case `host/path`. */
function hostAndPath(host: string, path: string): string | null {
  const segments = path.split("/").filter(Boolean).map(canonicalPathSegment);
  if (!host || segments.length < 2) return null;
  // `.git` may be a folder of its own.
  return `${host}/${stripGitSuffix(segments.join("/")).replace(/\/+$/, "")}`;
}

function parseUrl(url: string): Partial<URL> {
  try {
    return new URL(url);
  } catch {
    return {};
  }
}

const SCP_REMOTE =
  /^(?:[^-@/\\:\s][^/\\:\s]*@)?(\[[0-9a-f:.]+\]|[^@:/\\\s[\]]+):\/?((?:[^/\s]| )+(?:\/+(?:[^/\s]| )+)+)$/;

function parseGitRemoteRepository(value: string): string | null {
  const lowered = value.trim().toLowerCase();
  const remote = lowered.replace(/\/+$/, "");
  if (/^(?:ssh|https?|git):\/\//.test(remote)) {
    const { hostname = "", pathname = "" } = parseUrl(lowered);
    const repository = hostAndPath(hostname, pathname);
    if (repository !== null) return repository;
  }
  // A userless one-letter prefix is a Windows drive, not an SCP host.
  const scp = /^[a-z]:/.test(remote) ? null : SCP_REMOTE.exec(remote);
  const [, host = "", path = ""] = scp ?? [];
  // Spell an IPv6 host as the URL branch does, so `[::1]:a/b` and `ssh://[::1]/a/b` share a key.
  return hostAndPath(
    host.startsWith("[") ? (parseUrl(`ssh://${host}`).hostname ?? "") : host,
    path,
  );
}

/**
 * `host/path` for a remote that names a host, otherwise the remote itself, lower case. A URL it
 * cannot read as a repository keeps only what names it: no password, query or fragment, and a user
 * only over SSH, where it is a login name.
 */
export function normalizeGitRemoteUrl(value: string): string {
  const sanitized = sanitizeGitRemoteUrl(value);
  const repository = parseGitRemoteRepository(sanitized);
  if (repository !== null) return repository;
  const remote = lowerCaseRemote(sanitized);
  // Taking the user off an SCP address can leave a URL that has credentials of its own.
  return URL_REMOTE.test(remote) ? lowerCaseRemote(sanitizeGitRemoteUrl(remote)) : remote;
}

const URL_REMOTE = /^([a-z][a-z0-9+.-]*):\/\/(?:([^/?#]*)@)?([^?#]*)/i;
const SCP_REMOTE_WITH_USER = /^([\s\S]+)@((?:\[[0-9a-f:.]+\]|[^@:/\\\s[\]]+):[^\r\n]+)$/i;

/** Strips embedded credentials, query strings, and fragments from a Git remote URL. */
export function sanitizeGitRemoteUrl(value: string): string {
  const trimmed = value.trim();
  const withUser = (userinfo: string, rest: string) => {
    const [user] = userinfo.split(":", 1);
    return user ? `${user}@${rest}` : rest;
  };
  const url = URL_REMOTE.exec(trimmed);
  if (url !== null) {
    const [, scheme = "", userinfo = "", rest = ""] = url;
    return `${scheme}://${withUser(scheme.toLowerCase() === "ssh" ? userinfo : "", rest)}`;
  }
  const [, userinfo = "", rest = trimmed] = SCP_REMOTE_WITH_USER.exec(trimmed) ?? [];
  return withUser(userinfo, rest);
}

const ENCODED_SCP_PROJECT_KEY = /^git:[^/]+\/.*%40([^/%]+)%3a(.+)$/i;

export function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Ensures a persisted `git:` project key never retains embedded credentials. */
export function sanitizeProjectKey(key: string): string {
  if (!key.startsWith("git:")) return key;
  const [, host, path] = ENCODED_SCP_PROJECT_KEY.exec(key) ?? [];
  if (host !== undefined && path !== undefined) {
    const decoded = path.split("/").map(decodeSafe).join("/");
    return `git:${normalizeGitRemoteUrl(`${decodeSafe(host)}:${decoded}`)}`;
  }
  return key.includes("@") ? `git:${normalizeGitRemoteUrl(key.slice("git:".length))}` : key;
}

// Git trims only ASCII whitespace; String#trim would also drop U+2028/U+2029 from a value.
const trimGitWhitespace = (value: string): string =>
  value.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, "");

function* gitConfigLines(configText: string) {
  let pending = "";
  let quoted = false;
  for (const line of configText.split(/\r?\n/)) {
    let continued = false;
    if (line.endsWith("\\") || pending.length > 0) {
      for (const [token] of line.matchAll(/\\[\s\S]?|["#;]/g)) {
        if (token === '"') quoted = !quoted;
        else if (!quoted && (token === "#" || token === ";")) break;
        else if (token === "\\") continued = true;
      }
    }
    if (continued) {
      pending += line.slice(0, -1);
      continue;
    }
    if (!quoted) yield pending + line;
    pending = "";
    quoted = false;
  }
  if (pending.length > 0 && !quoted) yield pending;
}

function parseGitConfigValue(raw: string): string {
  let value = "";
  let quoted = false;
  for (const [token] of raw.matchAll(/\\[\s\S]|[\s\S]/g)) {
    if (token === '"') quoted = !quoted;
    else if (!quoted && (token === "#" || token === ";")) break;
    else value += token.at(-1);
  }
  return trimGitWhitespace(value);
}

/** The `origin` remote's url, else the first remote's, from the text of a git config file. */
export function parseOriginUrlFromGitConfig(configText: string): string | null {
  let remote: string | undefined;
  let firstUrl: string | null = null;
  for (const configLine of gitConfigLines(configText)) {
    let line = trimGitWhitespace(configLine);
    // Git preserves case in quoted remote subsections but lowercases legacy dotted ones,
    // and accepts the first setting on the section header's own line.
    const header = /^\[\s*remote(?:\s+"((?:\\.|[^"\\])+)"|\.([^\]\s]+))\s*\](.*)$/is.exec(line);
    if (header !== null) {
      const [, quoted, dotted, rest = ""] = header;
      remote = quoted?.replace(/\\(.)/g, "$1") ?? dotted?.toLowerCase();
      line = trimGitWhitespace(rest);
    } else if (line.startsWith("[")) {
      remote = undefined;
    }
    if (remote === undefined) continue;
    const url = parseGitConfigValue(/^url\s*=\s*(.*)$/is.exec(line)?.[1] ?? "") || null;
    if (url !== null && remote === "origin") return url;
    firstUrl ??= url;
  }
  return firstUrl;
}

/** The host an SSH config alias points at, or undefined when the alias names no `HostName`. */
export type SshHostNames = (alias: string) => string | undefined;

const unquote = (value: string) => value.replace(/^"(.*)"$/, "$1");

function sshPatternMatches(pattern: string, host: string): boolean {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${source}$`, "i").test(host);
}

function sshPatternListMatches(patterns: readonly string[], host: string): boolean {
  const negated = patterns.filter((pattern) => pattern.startsWith("!"));
  if (negated.some((pattern) => sshPatternMatches(pattern.slice(1), host))) return false;
  return patterns.some((pattern) => !pattern.startsWith("!") && sshPatternMatches(pattern, host));
}

/**
 * Reads `Host` blocks and their `HostName` from the text of an ssh config file. As in ssh, the first
 * `HostName` among the blocks that match an alias wins. `Match` blocks and `Include` are not read.
 */
export function parseSshHostNames(configText: string): SshHostNames {
  const blocks: { readonly patterns: readonly string[]; hostName?: string }[] = [];
  let current: (typeof blocks)[number] | undefined;
  for (const line of configText.split(/\r?\n/)) {
    const setting = /^([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/.exec(line.trim());
    const value = setting?.[2]?.trim() ?? "";
    switch (setting?.[1]?.toLowerCase()) {
      case "host":
        current = { patterns: value.split(/\s+/).map(unquote).filter(Boolean) };
        blocks.push(current);
        break;
      case "match":
        current = undefined;
        break;
      case "hostname":
        if (current && !value.includes("%")) current.hostName ??= unquote(value);
    }
  }
  return (alias) =>
    blocks.find(
      (block) => block.hostName !== undefined && sshPatternListMatches(block.patterns, alias),
    )?.hostName;
}

// Hosts whose SSH endpoint carries the same name as their web host.
const PUBLIC_FORGE_HOSTS = new Set([
  "github.com",
  "gitlab.com",
  "bitbucket.org",
  "codeberg.org",
  "git.cafe",
]);
// A leading `-` on the user or host would be read by ssh as an option.
const SSH_REMOTE = /^((?:ssh:\/\/)?)((?:[^-@/:][^@/:]*@)?)([A-Za-z0-9][A-Za-z0-9._-]*)([:/].*)$/su;
const SCP_SSH_REMOTE = /^[^-@/\\:\s][^/\\:\s]*@[^@:/]+:/;
const USERLESS_SCP_SSH_REMOTE = /^([^@:/\\\s]{2,}):(?!:)\/?(?:[^/\s]| )+(?:\/+(?:[^/\s]| )+)*\/*$/u;
const SSH_HOST_NAME = /^[a-z0-9][a-z0-9.-]*$/u;
const IPV4 = /^[\d.]+$/u;

function isSshRemoteUrl(remoteUrl: string): boolean {
  const trimmed = remoteUrl.trim();
  return (
    SCP_SSH_REMOTE.test(trimmed) ||
    trimmed.toLowerCase().startsWith("ssh://") ||
    USERLESS_SCP_SSH_REMOTE.test(trimmed)
  );
}

function canResolveSshHost(host: string, hostName: string | undefined): hostName is string {
  return (
    hostName !== undefined &&
    SSH_HOST_NAME.test(hostName) &&
    !IPV4.test(hostName) &&
    hostName !== host.toLowerCase() &&
    (!host.includes(".") || PUBLIC_FORGE_HOSTS.has(hostName))
  );
}

/**
 * Keys an SSH remote by the host its ssh config alias (`Host github.com-personal`) points at. A
 * dotted host may be a forge whose SSH endpoint has another name, so only a public forge replaces it.
 */
function resolveSshAlias(remoteUrl: string, hostNames: SshHostNames): string {
  const match = isSshRemoteUrl(remoteUrl) ? SSH_REMOTE.exec(remoteUrl.trim()) : null;
  if (!match) return remoteUrl;
  const [, scheme = "", user = "", host = "", rest = ""] = match;
  if (PUBLIC_FORGE_HOSTS.has(host.toLowerCase())) return remoteUrl;
  const hostName = hostNames(host)?.toLowerCase();
  if (!canResolveSshHost(host, hostName)) return remoteUrl;
  return `${scheme}${user}${hostName}${rest}`;
}

const NO_SSH_ALIASES: SshHostNames = () => undefined;

/** `host/owner/repo` in lower case: equal for every spelling of one repository's remote. */
export function repositoryKeyFromRemote(
  remoteUrl: string,
  hostNames: SshHostNames = NO_SSH_ALIASES,
): string {
  return normalizeGitRemoteUrl(resolveSshAlias(remoteUrl, hostNames));
}
