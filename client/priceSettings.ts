import type { ZodType, output } from "zod";
import {
  type ModelPriceOverride,
  PriceSettings,
  priceSettingsRpc,
} from "../shared/priceSettings.js";
import type { HostRpc } from "./forkSdk.js";

type Rpcs = typeof priceSettingsRpc;
type Answer<Name extends keyof Rpcs> = Rpcs[Name] extends { output: infer Out extends ZodType }
  ? output<Out>
  : never;

/** The two settings calls of one machine; either the app's own channel or a host's RPC. */
export interface PriceSettingsTransport {
  read(): Promise<Answer<"read">>;
  write(input: { revision: string; values: PriceSettings }): Promise<Answer<"write">>;
}

export function hostTransport(rpc: HostRpc): PriceSettingsTransport {
  return {
    read: () => rpc(priceSettingsRpc.read, {}),
    write: (input) => rpc(priceSettingsRpc.write, input),
  };
}

export function transportFor(
  serverId: string,
  localServerId: string,
  local: PriceSettingsTransport,
  rpcFor?: (serverId: string) => HostRpc,
): PriceSettingsTransport | null {
  if (serverId === localServerId) return local;
  return rpcFor === undefined ? null : hostTransport(rpcFor(serverId));
}

/** One machine's price settings and the revision a write must name. */
export type PriceSettingsReadResult =
  | { status: "ready"; revision: string; values: PriceSettings }
  | { status: "invalid"; revision: string; error: string }
  | { status: "error"; error: string };

export type PriceSettingsWriteResult =
  | { status: "saved"; revision: string; values: PriceSettings }
  | { status: "conflict"; error: string }
  | { status: "invalid"; error: string }
  | { status: "error"; error: string };

export interface PriceSettingsApi {
  read(): Promise<PriceSettingsReadResult>;
  /** Replaces the whole document. A `conflict` means another writer saved first: read again. */
  write(revision: string, values: PriceSettings): Promise<PriceSettingsWriteResult>;
}

const failure = (error: unknown) => ({
  status: "error" as const,
  error: error instanceof Error ? error.message : String(error),
});

/** Talks to the daemon's settings RPCs of one machine. Never throws. */
export function priceSettingsApi(transport: PriceSettingsTransport): PriceSettingsApi {
  return {
    async read() {
      try {
        const answer = await transport.read();
        if (answer.status === "invalid") return answer;
        const values = PriceSettings.safeParse(answer.values);
        return values.success
          ? { status: "ready", revision: answer.revision, values: values.data }
          : { status: "invalid", revision: answer.revision, error: values.error.message };
      } catch (error) {
        return failure(error);
      }
    },
    async write(revision, values) {
      try {
        const answer = await transport.write({ revision, values });
        if (answer.status !== "saved") return answer;
        const saved = PriceSettings.safeParse(answer.values);
        return saved.success
          ? { status: "saved", revision: answer.revision, values: saved.data }
          : { status: "invalid", error: saved.error.message };
      } catch (error) {
        return failure(error);
      }
    },
  };
}

function without<Value>(record: Record<string, Value>, model: string): Record<string, Value> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== model.trim()));
}

export function setOverride(
  settings: PriceSettings,
  model: string,
  price: ModelPriceOverride,
): PriceSettings {
  return {
    ...settings,
    priceOverrides: { ...without(settings.priceOverrides, model), [model.trim()]: price },
  };
}

export function removeOverride(settings: PriceSettings, model: string): PriceSettings {
  return { ...settings, priceOverrides: without(settings.priceOverrides, model) };
}

export function setAlias(settings: PriceSettings, model: string, target: string): PriceSettings {
  return {
    ...settings,
    modelAliases: { ...without(settings.modelAliases, model), [model.trim()]: target.trim() },
  };
}

export function removeAlias(settings: PriceSettings, model: string): PriceSettings {
  return { ...settings, modelAliases: without(settings.modelAliases, model) };
}
