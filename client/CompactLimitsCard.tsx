import type { PluginTheme } from "@getpaseo/plugin";
import { type ReactNode, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ExternalQuotaSource } from "./externalUsage.js";
import type { LimitBalance, LimitProblem } from "./limitAccounts.js";
import { displayLimitWindows, type LimitPool } from "./limits.js";
import { formatResetsIn } from "./limitsCopy.js";
import { knownProvider, ProviderMark, providerColors } from "./providers.js";
import { RADIUS, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { textStyles } from "./ui.js";

function barColor(theme: PluginTheme, driver: string): string {
  const provider = knownProvider(driver);
  return provider ? providerColors(theme)[provider] : theme.colors.foreground;
}

function ProblemLine({ theme, problem }: { readonly theme: PluginTheme; readonly problem: LimitProblem }) {
  return (
    <Text style={{ color: theme.colors.statusWarning, ...TEXT.xs }}>
      {problem.displayName}: {problem.message}
    </Text>
  );
}

function BalanceLine({ theme, balance }: { readonly theme: PluginTheme; readonly balance: LimitBalance }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: space(4), rowGap: 2 }}>
      {balance.details.map((detail) => (
        <Text key={detail.id} style={{ color: theme.colors.foregroundMuted, ...TEXT.xs }}>
          {detail.label}:{" "}
          <Text
            style={{
              color:
                detail.tone === "danger" ? theme.colors.statusDanger : theme.colors.foreground,
              fontWeight: WEIGHT.medium,
              fontVariant: TABULAR,
            }}
          >
            {detail.value}
          </Text>
        </Text>
      ))}
    </View>
  );
}

/** The compact cards used by the chat footer and `/usage-limits` timeline rows. */
export function CompactLimitsCard({
  theme,
  title,
  subtitle,
  pools,
  balances,
  problems,
  notices = [],
  quotas = [],
  now,
  showUsed,
  onPress,
  trailing,
}: {
  readonly theme: PluginTheme;
  readonly title: string;
  readonly subtitle?: string | null;
  readonly pools: readonly LimitPool[];
  readonly balances: readonly LimitBalance[];
  readonly problems: readonly LimitProblem[];
  readonly notices?: readonly string[];
  readonly quotas?: readonly ExternalQuotaSource[];
  readonly now: number;
  readonly showUsed: boolean;
  readonly onPress?: () => void;
  readonly trailing?: ReactNode;
}) {
  const text = textStyles(theme);
  const content = (
    <View style={{ gap: space(2) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
        <ProviderMark
          provider={pools.length === 1 ? knownProvider(pools[0]!.driver) : null}
          size={16}
          theme={theme}
        />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.colors.foreground, ...TEXT.sm, fontWeight: WEIGHT.medium }}>
            {title}
          </Text>
          {subtitle ? <Text style={text.label}>{subtitle}</Text> : null}
        </View>
        {trailing}
      </View>
      {pools.map((pool) => {
        const color = barColor(theme, pool.driver);
        return (
          <View key={pool.driver} style={{ gap: space(1.5) }}>
            {pools.length > 1 ? (
              <Text style={{ color: theme.colors.foregroundMuted, ...TEXT.xs, fontWeight: WEIGHT.medium }}>
                {pool.label}
                {pool.accounts.length > 1 ? ` · ${pool.accounts.length} accounts` : ""}
              </Text>
            ) : pool.accounts.length > 1 ? (
              <Text style={text.label}>{pool.accounts.length} accounts pooled</Text>
            ) : null}
            {displayLimitWindows(pool).map((window) => {
              const remaining = Math.max(0, Math.min(100, window.remainingPercent));
              const shown = showUsed ? 100 - remaining : remaining;
              const resets = formatResetsIn(
                { resetsAt: window.members[0]?.window.resetsAt },
                now,
                "full",
              );
              return (
                <View key={`${window.kind}:${window.id}`} style={{ gap: 3 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(2) }}>
                    <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, ...TEXT.xs, flexShrink: 1 }}>
                      {window.label}
                    </Text>
                    <Text style={{ color: theme.colors.foreground, ...TEXT.xs, fontWeight: WEIGHT.medium, fontVariant: TABULAR }}>
                      {Math.round(shown)}% {showUsed ? "used" : "left"}
                      {resets ? ` · ${resets}` : ""}
                    </Text>
                  </View>
                  <View style={{ height: 5, borderRadius: 3, backgroundColor: theme.colors.surface2, overflow: "hidden" }}>
                    <View
                      style={{
                        height: 5,
                        width: `${Math.max(0, Math.min(100, shown))}%`,
                        borderRadius: 3,
                        backgroundColor: color,
                      }}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        );
      })}
      {balances.map((balance) => (
        <BalanceLine key={balance.key} theme={theme} balance={balance} />
      ))}
      {quotas.map((source) => (
        <View key={source.id} style={{ gap: 2 }}>
          <Text style={{ color: theme.colors.foregroundMuted, ...TEXT.xs, fontWeight: WEIGHT.medium }}>
            {source.label}
          </Text>
          {source.accounts.map((account) => (
            <View key={account.id} style={{ gap: 2 }}>
              <Text style={{ color: theme.colors.foreground, ...TEXT.xs }}>{account.label}</Text>
              {account.windows.map((window) => {
                const remaining = Math.max(0, Math.min(100, Math.round(100 - window.usedPercent)));
                const shown = showUsed ? 100 - remaining : remaining;
                const resets = formatResetsIn(window, now, "full");
                return (
                  <View
                    key={window.id}
                    style={{ flexDirection: "row", justifyContent: "space-between", gap: space(2) }}
                  >
                    <Text style={{ color: theme.colors.foregroundMuted, ...TEXT.xs }}>
                      {window.label}
                    </Text>
                    <Text style={{ color: theme.colors.foreground, ...TEXT.xs, fontVariant: TABULAR }}>
                      {Math.round(shown)}% {showUsed ? "used" : "left"}
                      {resets ? ` · ${resets}` : ""}
                    </Text>
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      ))}
      {problems.map((problem) => (
        <ProblemLine key={`${problem.driver}:${problem.displayName}:${problem.message}`} theme={theme} problem={problem} />
      ))}
      {notices.map((notice, index) => (
        <Text key={`${index}:${notice}`} style={{ color: theme.colors.statusWarning, ...TEXT.xs }}>
          {notice}
        </Text>
      ))}
    </View>
  );
  const frame = {
    marginTop: space(2),
    padding: space(3),
    borderRadius: RADIUS.xl,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  } as const;
  return onPress ? (
    <Pressable accessibilityRole="button" onPress={onPress} style={frame}>
      {content}
    </Pressable>
  ) : (
    <View style={frame}>{content}</View>
  );
}

export function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
