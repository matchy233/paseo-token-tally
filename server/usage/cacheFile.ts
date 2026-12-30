import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { errorCode, writeFileAtomically } from "../files.js";
import { asObject } from "../json.js";

/** How a cache file's state is read, copied, compared and written. */
export interface CacheCodec<State> {
  readonly empty: () => State;
  /** Never throws: text that cannot be read decodes to the empty state. */
  readonly decode: (text: string) => State;
  readonly encode: (state: State) => string;
  /** A snapshot that later changes to `state` do not reach. */
  readonly copy: (state: State) => State;
  readonly same: (a: State, b: State) => boolean;
}

export function sameEntries(
  a: ReadonlyMap<string, unknown>,
  b: ReadonlyMap<string, unknown>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}

export function unreadable(): never {
  throw new TypeError("Unreadable cache entry");
}

/** Drops an entry whole when `read` throws: a partial survivor would look warm and hide usage. */
export function keepReadable<T>(saved: unknown, read: (entry: unknown) => T): Map<string, T> {
  const kept = new Map<string, T>();
  for (const [key, entry] of Object.entries(asObject(saved) ?? {})) {
    try {
      kept.set(key, read(entry));
    } catch {
      continue;
    }
  }
  return kept;
}

/**
 * A cache file loaded once and written in the background. Scans replace entries rather than edit
 * them, so a write is needed only when the state differs from the last one loaded or written.
 */
export class CacheFile<State> {
  readonly #path: string;
  readonly #codec: CacheCodec<State>;
  readonly #fallbackPaths: readonly string[];
  readonly #readFile: (path: string, encoding: BufferEncoding) => Promise<string>;
  #loaded: Promise<State> | null = null;
  #saved: State | null = null;
  #canWrite = true;
  #writing: Promise<void> = Promise.resolve();

  constructor(
    path: string,
    codec: CacheCodec<State>,
    fallbackPaths: readonly string[] = [],
    readFile: (path: string, encoding: BufferEncoding) => Promise<string> = NodeFS.readFile,
  ) {
    this.#path = path;
    this.#codec = codec;
    this.#fallbackPaths = fallbackPaths;
    this.#readFile = readFile;
  }

  load(): Promise<State> {
    return (this.#loaded ??= this.#loadFromDisk());
  }

  async #loadFromDisk(): Promise<State> {
    for (const path of [this.#path, ...this.#fallbackPaths]) {
      try {
        const state = this.#codec.decode(await this.#readFile(path, "utf8"));
        this.#canWrite = true;
        // A fallback counts as unsaved, so the next save writes the migrated primary file.
        this.#saved = path === this.#path ? this.#codec.copy(state) : null;
        return state;
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        // Transient read error (e.g. EBUSY/EACCES): keep the existing cache intact on disk and
        // allow later load() calls to retry instead of overwriting the file with empty state.
        this.#canWrite = false;
        this.#loaded = null;
        return this.#codec.empty();
      }
    }
    this.#canWrite = true;
    this.#saved = this.#codec.empty();
    return this.#codec.empty();
  }

  /** Writes the state once the answer has gone out; `flush` waits for it. */
  saveLater(state: State, settle: (state: State) => void = () => undefined): void {
    if (!this.#canWrite) return;
    this.#writing = this.#writing.then(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await this.#save(state, settle);
    });
  }

  flush(): Promise<void> {
    return this.#writing;
  }

  async #save(state: State, settle: (state: State) => void): Promise<void> {
    settle(state);
    if (!this.#canWrite) return;
    const saved = this.#saved;
    if (saved !== null && this.#codec.same(state, saved)) return;
    this.#saved = this.#codec.copy(state);
    try {
      const text = this.#codec.encode(state);
      await NodeFS.mkdir(NodePath.dirname(this.#path), { recursive: true });
      await writeFileAtomically(this.#path, text);
    } catch {
      this.#saved = null;
    }
  }
}
