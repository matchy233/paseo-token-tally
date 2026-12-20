// FORK: the Paseo fork's app supplies this SDK member to plugin bundles; the official app does
// not, and its published SDK types do not declare it. The read goes through this file so the
// plugin typechecks against the official SDK and degrades at runtime.
import * as client from "@getpaseo/plugin/client";
import type { ZodType, input, output } from "zod";

type PluginRpcContract<In extends ZodType, Out extends ZodType> = {
  readonly name: string;
  readonly input: In;
  readonly output: Out;
};

export type HostRpc = <In extends ZodType, Out extends ZodType>(
  contract: PluginRpcContract<In, Out>,
  input: input<In>,
) => Promise<output<Out>>;

export const getPluginRpc = (
  client as typeof client & { getPluginRpc?: (serverId: string) => HostRpc }
).getPluginRpc;
