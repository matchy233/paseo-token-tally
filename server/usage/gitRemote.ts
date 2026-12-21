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

/** A repository path in one lower-case spelling, whichever way the remote escaped it. */
function canonicalRepositoryPath(path: string): string {
  return path.split("/").map(canonicalPathSegment).join("/");
}

function lowerCaseRemote(value: string): string {
  return stripGitSuffix(value.trim().replace(/\/+$/g, "")).toLowerCase();
}

function urlRepository(value: string): { host: string; path: string } | null {
  try {
    // Apply the suffix policy to the path: `.git` may sit before a query or fragment.
    const url = new URL(value.trim().toLowerCase());
    const path = canonicalRepositoryPath(url.pathname.replace(/\/+$/, ""));
    const segments = path.split("/").filter((segment) => segment.length > 0);
    if (url.hostname && segments.length > 1) {
      return { host: url.hostname, path: stripGitSuffix(segments.join("/")).replace(/\/+$/, "") };
    }
  } catch {
    return null;
  }
  return null;
}

const SCP_REMOTE =
  /^(?:[^-@/\\:\s][^/\\:\s]*@)?(\[[0-9a-f:.]+\]|[^@:/\\\s[\]]+):\/?((?:[^/\s]| )+(?:\/+(?:[^/\s]| )+)+)$/i;

function scpRepository(normalized: string): { host: string; path: string } | null {
  // A userless one-letter prefix is a Windows drive, not an SCP host.
  const match = /^[a-z]:/i.test(normalized) ? null : SCP_REMOTE.exec(normalized);
  if (match === null) return null;
  const host = match[1]!;
  const scpPath = match[2]!;
  const path = stripGitSuffix(canonicalRepositoryPath(scpPath.replace(/\/+/g, "/"))).replace(
    /\/+$/,
    "",
  );
  if (!host.startsWith("[")) return { host, path };
  try {
    // Spell an IPv6 host as the URL branch does, so `[::1]:a/b` and `ssh://[::1]/a/b` share a key.
    return { host: new URL(`ssh://${host}`).hostname, path };
  } catch {
    return null;
  }
}

function parseGitRemoteRepository(value: string): { host: string; path: string } | null {
  const normalized = value.trim().replace(/\/+$/g, "").toLowerCase();
  if (/^(?:ssh|https?|git):\/\//i.test(normalized)) {
    const repository = urlRepository(value);
    if (repository !== null) return repository;
  }
  return scpRepository(normalized);
}

/**
 * `host/path` for a remote that names a host, otherwise the remote itself, lower case. A URL it
 * cannot read as a repository keeps only what names it: no password, query or fragment, and a user
 * only over SSH, where it is a login name.
 */
export function normalizeGitRemoteUrl(value: string): string {
  const sanitized = sanitizeGitRemoteUrl(value);
  const repository = parseGitRemoteRepository(sanitized);
  if (repository !== null) return `${repository.host}/${repository.path}`;
  const remote = lowerCaseRemote(sanitized);
  const url = /^([a-z][a-z0-9+.-]*):\/\/(?:([^/?#]*)@)?([^?#]*)/.exec(remote);
  if (url === null) return remote;
  const [, scheme = "", userinfo = "", rest = ""] = url;
  const user = userinfo.split(":", 1)[0]!;
  return lowerCaseRemote(`${scheme}://${scheme === "ssh" && user ? `${user}@` : ""}${rest}`);
}

/** Strips embedded credentials, query strings, and fragments from a Git remote URL. */
export function sanitizeGitRemoteUrl(value: string): string {
  const trimmed = value.trim();
  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\/([^?#]*)/i.exec(trimmed);
  if (schemeMatch !== null) {
    const scheme = schemeMatch[1]!;
    const body = schemeMatch[2]!;
    const slash = body.indexOf("/");
    const authority = slash === -1 ? body : body.slice(0, slash);
    const path = slash === -1 ? "" : body.slice(slash);
    const at = authority.lastIndexOf("@");
    if (at === -1) return `${scheme}://${body}`;
    const user = authority.slice(0, at).split(":", 1)[0] ?? "";
    const host = authority.slice(at + 1);
    const keepUser = scheme.toLowerCase() === "ssh" && user ? `${user}@` : "";
    return `${scheme}://${keepUser}${host}${path}`;
  }
  for (let at = trimmed.lastIndexOf("@"); at > 0; at = trimmed.lastIndexOf("@", at - 1)) {
    const userinfo = trimmed.slice(0, at);
    const hostAndPath = trimmed.slice(at + 1);
    if (/^(?:\[[0-9a-f:.]+\]|[^@:/\\\s[\]]+):[^\r\n]+$/i.test(hostAndPath)) {
      const colon = userinfo.indexOf(":");
      if (colon !== -1) {
        const user = userinfo.slice(0, colon);
        return user ? `${user}@${hostAndPath}` : hostAndPath;
      }
      return trimmed;
    }
  }
  return trimmed;
}

const ENCODED_SCP_PROJECT_KEY = /^git:[^/]+\/.*%40([^/%]+)%3a(.+)$/i;

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Ensures a persisted `git:` project key never retains embedded credentials. */
export function sanitizeProjectKey(key: string): string {
  if (!key.startsWith("git:")) return key;
  const encodedScp = ENCODED_SCP_PROJECT_KEY.exec(key);
  if (encodedScp !== null) {
    const host = decodeSafe(encodedScp[1]!);
    const path = encodedScp[2]!.split("/").map(decodeSafe).join("/");
    return `git:${normalizeGitRemoteUrl(`${host}:${path}`)}`;
  }
  if (key.includes("@")) {
    return `git:${normalizeGitRemoteUrl(key.slice(4))}`;
  }
  return key;
}

// Git trims only ASCII whitespace; String#trim would also drop U+2028/U+2029 from a value.
const GIT_WHITESPACE = new Set([" ", "\t", "\n", "\r", "\f", "\v"]);

function trimGitWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && GIT_WHITESPACE.has(value[start]!)) start += 1;
  while (end > start && GIT_WHITESPACE.has(value[end - 1]!)) end -= 1;
  return value.slice(start, end);
}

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
  let out = "";
  let quoted = false;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (char === "\\" && index + 1 < raw.length) {
      out += raw[index + 1];
      index += 1;
      continue;
    }
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && (char === "#" || char === ";")) break;
    out += char;
  }
  return trimGitWhitespace(out);
}

function remoteHeader(line: string): { section: string | null; rest: string } | null {
  // Git preserves case in quoted remote subsections but lowercases legacy dotted ones,
  // and accepts the first setting on the section header's own line.
  const header = /^\[\s*remote(?:\s+"((?:\\.|[^"\\])+)"|\.([^\]\s]+))\s*\](.*)$/is.exec(line);
  if (header === null) return null;
  return {
    section:
      header[1] === undefined ? header[2]!.toLowerCase() : header[1].replace(/\\(.)/g, "$1"),
    rest: header[3]!,
  };
}

function remoteUrlSetting(line: string): string | null {
  const match = /^url\s*=\s*(.*)$/is.exec(line);
  if (match === null) return null;
  const url = parseGitConfigValue(match[1]!);
  return url.length === 0 ? null : url;
}

function remoteConfigLine(
  rawLine: string,
  currentSection: string | null,
): { section: string | null; url: string | null } {
  let line = trimGitWhitespace(rawLine);
  if (line.length === 0) return { section: currentSection, url: null };
  const header = remoteHeader(line);
  let section = currentSection;
  if (header !== null) {
    section = header.section;
    line = trimGitWhitespace(header.rest);
  } else if (line.startsWith("[")) {
    return { section: null, url: null };
  }
  return { section, url: section === null ? null : remoteUrlSetting(line) };
}

/** The `origin` remote's url, else the first remote's, from the text of a git config file. */
export function parseOriginUrlFromGitConfig(configText: string): string | null {
  let section: string | null = null;
  let originUrl: string | null = null;
  let firstRemoteUrl: string | null = null;
  for (const rawLine of gitConfigLines(configText)) {
    const parsed = remoteConfigLine(rawLine, section);
    section = parsed.section;
    if (parsed.url === null) continue;
    if (section === "origin") originUrl ??= parsed.url;
    else firstRemoteUrl ??= parsed.url;
  }
  return originUrl !== null ? originUrl : firstRemoteUrl;
}

/** The host an SSH config alias points at, or undefined when the alias names no `HostName`. */
export type SshHostNames = (alias: string) => string | undefined;

const unquote = (value: string) => value.replace(/^"(.*)"$/, "$1");

function sshKeywordLine(line: string): { key: string; value: string } | null {
  const match = /^([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/.exec(line.trim());
  return match === null ? null : { key: match[1]!.toLowerCase(), value: match[2]!.trim() };
}

function sshPatternMatches(pattern: string, host: string): boolean {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${source}$`, "i").test(host);
}

function sshPatternListMatches(patterns: readonly string[], host: string): boolean {
  const negated = patterns.filter((pattern) => pattern.startsWith("!"));
  if (negated.some((pattern) => sshPatternMatches(pattern.slice(1), host))) return false;
  return patterns.some((pattern) => !pattern.startsWith("!") && sshPatternMatches(pattern, host));
}

interface SshBlock {
  readonly patterns: readonly string[];
  hostName?: string;
}

function setSshHostName(block: SshBlock | null, value: string): void {
  if (block === null) return;
  const hostName = unquote(value);
  if (block.hostName === undefined && !hostName.includes("%")) block.hostName = hostName;
}

function updateSshBlock(blocks: SshBlock[], current: SshBlock | null, line: string): SshBlock | null {
  const keyword = sshKeywordLine(line);
  if (keyword === null || line.trim().startsWith("#")) return current;
  if (keyword.key === "host") {
    const block = { patterns: keyword.value.split(/\s+/).map(unquote).filter(Boolean) };
    blocks.push(block);
    return block;
  }
  if (keyword.key === "match") return null;
  if (keyword.key === "hostname") setSshHostName(current, keyword.value);
  return current;
}

/**
 * Reads `Host` blocks and their `HostName` from the text of an ssh config file. As in ssh, the first
 * `HostName` among the blocks that match an alias wins. `Match` blocks and `Include` are not read.
 */
export function parseSshHostNames(configText: string): SshHostNames {
  const blocks: SshBlock[] = [];
  let current: SshBlock | null = null;
  for (const line of configText.split(/\r?\n/)) {
    current = updateSshBlock(blocks, current, line);
  }
  return (alias) =>
    blocks.find(
      (block) => block.hostName !== undefined && sshPatternListMatches(block.patterns, alias),
    )?.hostName;
}

// Hosts whose SSH endpoint carries the same name as their web host.
const PUBLIC_FORGE_HOSTS = new Set(["github.com", "gitlab.com", "bitbucket.org", "codeberg.org", "git.cafe"]);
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
