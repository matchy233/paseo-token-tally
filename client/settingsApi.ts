import type { settingsRpc } from "@getpaseo/plugin";
import type { input, output, ZodType } from "zod";

/** The daemon's read, write and reset calls for one registered settings document. */
export type SettingsRpcs = ReturnType<typeof settingsRpc>;
type Answer<Name extends keyof SettingsRpcs> = output<SettingsRpcs[Name]["output"]>;
export type WireValues = input<SettingsRpcs["write"]["input"]>["values"];

/** The settings calls of the current daemon host. */
export interface SettingsTransport {
  read(): Promise<Answer<"read">>;
  write(input: { revision: string; values: WireValues }): Promise<Answer<"write">>;
  reset(input: { revision: string }): Promise<Answer<"reset">>;
}

type Refusal<Status extends string> = { readonly status: Status; readonly error: string };

/** One machine's settings, and the revision a reset must name. */
type SettingsRead<Values> =
  | { readonly status: "ready"; readonly revision: string; readonly values: Values }
  | (Refusal<"invalid"> & { readonly revision: string })
  | Refusal<"error">;

/** What became of a save or a reset. A `conflict` means another writer saved first. */
export type WriteResult =
  { readonly status: "saved" } | Refusal<"conflict"> | Refusal<"invalid"> | Refusal<"error">;

const failure = (error: unknown): Refusal<"error"> => ({
  status: "error",
  error: error instanceof Error ? error.message : String(error),
});

/** Talks to the daemon's settings RPCs of one machine. Never throws. */
export function settingsApi<Values extends WireValues>(
  transport: SettingsTransport,
  schema: ZodType<Values>,
) {
  const read = async (): Promise<SettingsRead<Values>> => {
    try {
      const answer = await transport.read();
      if (answer.status === "invalid") return answer;
      const { revision } = answer;
      const parsed = schema.safeParse(answer.values);
      return parsed.success
        ? { status: "ready", revision, values: parsed.data }
        : { status: "invalid", revision, error: parsed.error.message };
    } catch (error) {
      return failure(error);
    }
  };
  return {
    read,
    /**
     * Changes what is stored, read just before so that a concurrent save shows as a conflict.
     * `change` returns the same object when there is nothing to write, or why it cannot be changed.
     */
    async save(
      change: (values: Values) => Values | string,
      stored = "setting is",
    ): Promise<WriteResult> {
      const current = await read();
      if (current.status === "error") return current;
      if (current.status === "invalid")
        return failure(`its stored ${stored} invalid: ${current.error}`);
      const values = change(current.values);
      if (typeof values === "string") return failure(values);
      if (values === current.values) return { status: "saved" };
      return transport.write({ revision: current.revision, values }).catch(failure);
    },
    /** Replaces the stored document, even one that no longer parses, with the defaults. */
    reset: (revision: string): Promise<WriteResult> => transport.reset({ revision }).catch(failure),
  };
}

export function resultText(result: WriteResult, failed: string): string {
  if (result.status === "saved") return "Saved";
  return result.status === "conflict"
    ? `${failed} · changed elsewhere at the same time, try again`
    : `${failed} · ${result.error}`;
}
