import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { writeFileAtomically } from "./rates.js";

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
    if (this.#loaded !== null) return this.#loaded;
    const pending = this.#loadFromDisk().then((result) => {
      if (!result.cacheable && this.#loaded === pending) this.#loaded = null;
      return result.state;
    });
    this.#loaded = pending;
    return pending;
  }

  async #loadFromDisk(): Promise<{ readonly state: State; readonly cacheable: boolean }> {
    let primaryMissing = false;
    try {
      const text = await this.#readFile(this.#path, "utf8");
      const state = this.#codec.decode(text);
      this.#canWrite = true;
      this.#saved = this.#codec.copy(state);
      return { state, cacheable: true };
    } catch (error) {
      primaryMissing = (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
    }
    if (!primaryMissing) {
      // Transient read error (e.g. EBUSY/EACCES): keep the existing cache intact on disk and
      // allow later load() calls to retry instead of overwriting the file with empty state.
      this.#canWrite = false;
      this.#saved = null;
      return { state: this.#codec.empty(), cacheable: false };
    }
    for (const fallback of this.#fallbackPaths) {
      try {
        const text = await this.#readFile(fallback, "utf8");
        const state = this.#codec.decode(text);
        // Keep #saved null so the next save writes out the migrated primary cache file.
        this.#canWrite = true;
        this.#saved = null;
        return { state, cacheable: true };
      } catch (error) {
        if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") continue;
        this.#canWrite = false;
        this.#saved = null;
        return { state: this.#codec.empty(), cacheable: false };
      }
    }
    const empty = this.#codec.empty();
    this.#canWrite = true;
    this.#saved = this.#codec.copy(empty);
    return { state: empty, cacheable: true };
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
