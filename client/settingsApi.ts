import type { settingsRpc } from "@getpaseo/plugin";
import type { ZodType, input, output } from "zod";
import type { HostRpc } from "./forkSdk.js";
import { english, type MessageKey, type Translate } from "./translations.js";

/** The daemon's read, write and reset calls for one registered settings document. */
export type SettingsRpcs = ReturnType<typeof settingsRpc>;
type Answer<Name extends keyof SettingsRpcs> = output<SettingsRpcs[Name]["output"]>;
export type WireValues = input<SettingsRpcs["write"]["input"]>["values"];

/** The settings calls of one machine; either the app's own channel or a host's RPC. */
export interface SettingsTransport {
  read(): Promise<Answer<"read">>;
  write(input: { revision: string; values: WireValues }): Promise<Answer<"write">>;
  reset(input: { revision: string }): Promise<Answer<"reset">>;
}

export function hostTransport(rpcs: SettingsRpcs, rpc: HostRpc): SettingsTransport {
  return {
    read: () => rpc(rpcs.read, {}),
    write: (input) => rpc(rpcs.write, input),
    reset: (input) => rpc(rpcs.reset, input),
  };
}

export function transportFor(
  rpcs: SettingsRpcs,
  serverId: string,
  localServerId: string,
  local: SettingsTransport,
  rpcFor?: (serverId: string) => HostRpc,
): SettingsTransport | null {
  if (serverId === localServerId) return local;
  return rpcFor === undefined ? null : hostTransport(rpcs, rpcFor(serverId));
}

/** One machine's settings and the revision a write must name. */
export type SettingsReadResult<Values> =
  | { status: "ready"; revision: string; values: Values }
  | { status: "invalid"; revision: string; error: string }
  | { status: "error"; error: string };

export type SettingsWriteResult<Values> =
  | { status: "saved"; revision: string; values: Values }
  | { status: "conflict"; error: string }
  | { status: "invalid"; error: string }
  | { status: "error"; error: string };

export interface SettingsApi<Values> {
  read(): Promise<SettingsReadResult<Values>>;
  /** Replaces the whole document. A `conflict` means another writer saved first: read again. */
  write(revision: string, values: Values): Promise<SettingsWriteResult<Values>>;
  /** Replaces the stored document, even one that no longer parses, with the defaults. */
  reset(revision: string): Promise<SettingsWriteResult<Values>>;
}

const failure = (error: unknown) => ({
  status: "error" as const,
  error: error instanceof Error ? error.message : String(error),
});

/** Talks to the daemon's settings RPCs of one machine. Never throws. */
export function settingsApi<Values extends WireValues>(
  transport: SettingsTransport,
  schema: ZodType<Values>,
): SettingsApi<Values> {
  const settle = async (answer: Promise<Answer<"write">>): Promise<SettingsWriteResult<Values>> => {
    try {
      const settled = await answer;
      if (settled.status !== "saved") return settled;
      const saved = schema.safeParse(settled.values);
      return saved.success
        ? { status: "saved", revision: settled.revision, values: saved.data }
        : { status: "invalid", error: saved.error.message };
    } catch (error) {
      return failure(error);
    }
  };
  return {
    async read() {
      try {
        const answer = await transport.read();
        if (answer.status === "invalid") return answer;
        const values = schema.safeParse(answer.values);
        return values.success
          ? { status: "ready", revision: answer.revision, values: values.data }
          : { status: "invalid", revision: answer.revision, error: values.error.message };
      } catch (error) {
        return failure(error);
      }
    },
    write: (revision, values) => settle(transport.write({ revision, values })),
    reset: (revision) => settle(transport.reset({ revision })),
  };
}

/** A machine whose stored settings no longer parse, and the revision a reset must name. */
export interface InvalidMachine {
  readonly serverId: string;
  readonly label: string;
  readonly revision: string;
}

export type MachineWrite =
  | { readonly status: "saved" }
  | { readonly status: "conflict"; readonly error: string }
  | { readonly status: "failed"; readonly error: string };

export function machineWrite(written: SettingsWriteResult<unknown>): MachineWrite {
  if (written.status === "saved") return { status: "saved" };
  if (written.status === "conflict") return { status: "conflict", error: written.error };
  return { status: "failed", error: written.error };
}

/** Puts back the defaults on a machine whose stored document no longer parses. */
export async function resetMachine(
  api: Pick<SettingsApi<unknown>, "reset">,
  revision: string,
): Promise<MachineWrite> {
  return machineWrite(await api.reset(revision));
}

export function writeResultText(result: MachineWrite | null, t: Translate = english): string {
  return resultText(result, t, {
    pending: "history.saving",
    done: "history.saved",
    failed: "history.notSaved",
  });
}

export function resetResultText(result: MachineWrite | null, t: Translate = english): string {
  return resultText(result, t, {
    pending: "history.resetting",
    done: "history.reset",
    failed: "history.notReset",
  });
}

function resultText(
  result: MachineWrite | null,
  t: Translate,
  keys: { readonly pending: MessageKey; readonly done: MessageKey; readonly failed: MessageKey },
): string {
  if (result === null) return t(keys.pending);
  if (result.status === "saved") return t(keys.done);
  const failed = t(keys.failed);
  if (result.status === "conflict") return t("history.conflict", { failed });
  return t("history.failedWith", { failed, error: result.error });
}
