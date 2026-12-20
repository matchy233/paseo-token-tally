import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  unavailable,
  type UsageAccount,
  type UsageDetail,
  type UsageReport,
  type UsageScope,
  type UsageSourceRegistration,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";

interface Endpoint {
  readonly label: string;
  readonly url: string;
  details(body: unknown): UsageDetail[];
}

const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = { CNY: "¥", USD: "$" };

function money(currency: string, amount: number | string): string {
  const value = Number(amount).toFixed(2);
  return `${CURRENCY_SYMBOLS[currency] ?? `${currency} `}${value}`;
}

function balanceDetail(currency: string, amount: number | string): UsageDetail {
  return {
    id: `balance:${currency}`,
    label: "Balance",
    value: money(currency, amount),
    tone: Number(amount) > 0 ? "ok" : "danger",
  };
}

const deepseekResponse = z.object({
  balance_infos: z.array(
    z.object({
      currency: z.string(),
      total_balance: z.string(),
      granted_balance: z.string(),
      topped_up_balance: z.string(),
    }),
  ),
});

const moonshotResponse = z.object({
  data: z.object({
    available_balance: z.number(),
    voucher_balance: z.number(),
    cash_balance: z.number(),
  }),
});

function moonshotDetails(currency: string) {
  return (body: unknown): UsageDetail[] => {
    const { data } = moonshotResponse.parse(body);
    return [
      balanceDetail(currency, data.available_balance),
      { id: `cash:${currency}`, label: "Cash", value: money(currency, data.cash_balance) },
      { id: `voucher:${currency}`, label: "Voucher", value: money(currency, data.voucher_balance) },
    ];
  };
}

/** Pi provider ids that have a balance endpoint, keyed as they appear in Pi's auth.json. */
const ENDPOINTS: Readonly<Record<string, Endpoint>> = {
  deepseek: {
    label: "DeepSeek",
    url: "https://api.deepseek.com/user/balance",
    details: (body) =>
      deepseekResponse.parse(body).balance_infos.flatMap((info) => [
        balanceDetail(info.currency, info.total_balance),
        {
          id: `granted:${info.currency}`,
          label: "Granted",
          value: money(info.currency, info.granted_balance),
        },
        {
          id: `topped_up:${info.currency}`,
          label: "Topped up",
          value: money(info.currency, info.topped_up_balance),
        },
      ]),
  },
  "moonshotai-cn": {
    label: "Moonshot (CN)",
    url: "https://api.moonshot.cn/v1/users/me/balance",
    details: moonshotDetails("CNY"),
  },
  moonshotai: {
    label: "Moonshot",
    url: "https://api.moonshot.ai/v1/users/me/balance",
    details: moonshotDetails("USD"),
  },
};

export const piUsageInputSchema = z.strictObject({
  provider: z.enum(["deepseek", "moonshotai-cn", "moonshotai"]),
});

const authFileSchema = z.record(
  z.string(),
  z.object({ type: z.string(), key: z.string().optional() }).passthrough(),
);

async function readPiAuth(env: NodeJS.ProcessEnv): Promise<z.infer<typeof authFileSchema>> {
  const dir = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  try {
    return authFileSchema.parse(JSON.parse(await readFile(join(dir, "auth.json"), "utf8")));
  } catch {
    return {};
  }
}

export async function discoverPiBalances(
  scope: UsageScope,
  env: NodeJS.ProcessEnv = process.env,
): Promise<UsageAccount[]> {
  if (scope.kind !== "global") return [];
  const auth = await readPiAuth(env);
  return Object.entries(ENDPOINTS).flatMap(([provider, endpoint]) =>
    auth[provider]?.type === "api_key"
      ? [
          {
            key: provider,
            label: endpoint.label,
            harness: "Pi",
            provider: "pi",
            input: { provider },
          },
        ]
      : [],
  );
}

/** Pi runs a key that starts with "!" as a command; the plugin never executes it. */
function literalKey(key: string | undefined): string | null {
  const value = key?.trim();
  return value && !value.startsWith("!") ? value : null;
}

export async function fetchPiBalance(
  value: unknown,
  fetchApi: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<UsageReport> {
  const { provider } = piUsageInputSchema.parse(value);
  const endpoint = ENDPOINTS[provider]!;
  const key = literalKey((await readPiAuth(env))[provider]?.key);
  if (!key) {
    return unavailable({
      kind: "no_quota",
      detail: `Pi gets the ${endpoint.label} key from a command, so Paseo cannot check the balance.`,
    });
  }
  const response = await fetchApi(endpoint.url, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 401 || response.status === 403) {
    return unavailable({ kind: "rejected", status: response.status });
  }
  if (!response.ok) throw new Error(`${endpoint.label} balance API returned ${response.status}`);
  return { status: "available", windows: [], details: endpoint.details(await response.json()) };
}

export function createPiUsageSource(options?: {
  readonly isEnabled?: () => boolean | Promise<boolean>;
}): UsageSourceRegistration {
  const isEnabled = options?.isEnabled ?? (() => true);
  return {
    id: "token-tally-pi",
    label: "Pi",
    icon: "assets/pi-usage-icon.svg",
    providers: ["pi"],
    input: piUsageInputSchema,
    discover: async (scope) => ((await isEnabled()) ? discoverPiBalances(scope) : []),
    fetch: async (input) => {
      if (!(await isEnabled())) {
        return unavailable({
          kind: "no_quota",
          detail: "Pi API-key balance checking is disabled in Token Tally settings.",
        });
      }
      return fetchPiBalance(input);
    },
  };
}
