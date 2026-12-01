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
  #loaded: Promise<State> | null = null;
  #saved: State | null = null;
  #writing: Promise<void> = Promise.resolve();

  constructor(path: string, codec: CacheCodec<State>) {
    this.#path = path;
    this.#codec = codec;
  }

  load(): Promise<State> {
    return (this.#loaded ??= NodeFS.readFile(this.#path, "utf8")
      .then(
        (text) => this.#codec.decode(text),
        () => this.#codec.empty(),
      )
      .then((state) => {
        this.#saved = this.#codec.copy(state);
        return state;
      }));
  }

  /** Writes the state once the answer has gone out; `flush` waits for it. */
  saveLater(state: State, settle: (state: State) => void = () => undefined): void {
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
