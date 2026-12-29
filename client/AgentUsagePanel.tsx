import type {
  AgentMetric,
  AgentUsage,
  PluginAgentSnapshot,
  PluginTheme,
} from "@getpaseo/plugin";
import { type PluginAgentPanelProps, useAgent, useSettings } from "@getpaseo/plugin/client";
import { ScrollView, Text, View } from "react-native";
import { formatPercent, formatTokens, formatUsd } from "./format.js";
import { RedactionProvider, SensitiveText } from "./RedactedText.js";
import { RADIUS, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { textStyles } from "./ui.js";
import { storedPreferences, USAGE_PREFERENCES } from "./usagePreferences.js";

export const AGENT_USAGE_PANEL_ID = "agent-usage";

interface Row {
  readonly label: string;
  readonly value: string;
  readonly tone?: AgentMetric["tone"];
}

function tokenCount(value: number): string {
  return `${formatTokens(value)} tokens`;
}

function reportedCost(usd: number): string {
  if (usd >= 0.01) return formatUsd(usd);
  return usd >= 0.0001 ? `$${usd.toFixed(4)}` : "<$0.0001";
}

type Context = { readonly used: number; readonly max: number; readonly share: number } | { readonly row: Row };

function contextFigures(usage: AgentUsage): Context | null {
  const used = usage.contextWindowUsedTokens;
  const max = usage.contextWindowMaxTokens;
  if (max !== undefined && max > 0) {
    if (used !== undefined) return { used, max, share: used / max };
    return { row: { label: "Window size", value: tokenCount(max) } };
  }
  return used === undefined ? null : { row: { label: "In use", value: tokenCount(used) } };
}

/** Providers without a figure report 0 for it, so counts that are all zero are not shown. */
function tokenRows(usage: AgentUsage): Row[] {
  const counts = [
    ["Input", usage.inputTokens],
    ["Cached input", usage.cachedInputTokens],
    ["Output", usage.outputTokens],
  ] as const;
  if (!counts.some(([, count]) => (count ?? 0) > 0)) return [];
  return counts.flatMap(([label, count]) =>
    count === undefined ? [] : [{ label, value: formatTokens(count) }],
  );
}

/** A provider's own cost row replaces the snapshot's figure, as in Paseo's context meter. */
function sessionRows(usage: AgentUsage, metrics: readonly Readonly<AgentMetric>[]): Row[] {
  const cost = usage.totalCostUsd;
  const shown = metrics.some((metric) => metric.label.toLowerCase() === "cost");
  if (shown || cost === undefined || cost <= 0) return [...metrics];
  return [{ label: "Reported cost", value: reportedCost(cost) }, ...metrics];
}

function Section({
  theme,
  title,
  note,
  children,
}: {
  readonly theme: PluginTheme;
  readonly title: string;
  readonly note?: string;
  readonly children: React.ReactNode;
}) {
  const styles = textStyles(theme);
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: roles(theme).border,
        borderRadius: RADIUS.lg,
        padding: space(3),
        gap: space(2),
      }}
    >
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {title}
      </Text>
      {children}
      {note ? <Text style={styles.label}>{note}</Text> : null}
    </View>
  );
}

function Rows({ theme, rows }: { readonly theme: PluginTheme; readonly rows: readonly Row[] }) {
  const tones = {
    default: theme.colors.foreground,
    ok: theme.colors.statusSuccess,
    warning: theme.colors.statusWarning,
    danger: theme.colors.statusDanger,
  };
  const styles = textStyles(theme);
  return rows.map((row, index) => (
    <View
      key={`${index}:${row.label}`}
      style={{ flexDirection: "row", flexWrap: "wrap", columnGap: space(3) }}
    >
      <Text style={[styles.muted, { flexShrink: 1, minWidth: 0 }]}>
        <SensitiveText text={row.label} />
      </Text>
      <Text
        style={[
          styles.body,
          {
            marginLeft: "auto",
            maxWidth: "100%",
            minWidth: 0,
            textAlign: "right",
            fontVariant: TABULAR,
            color: tones[row.tone ?? "default"],
          },
        ]}
      >
        <SensitiveText text={row.value} />
      </Text>
    </View>
  ));
}

function ContextWindow({
  theme,
  context,
}: {
  readonly theme: PluginTheme;
  readonly context: Context;
}) {
  if ("row" in context) return <Rows theme={theme} rows={[context.row]} />;
  const { used, max, share } = context;
  const filled = Math.min(100, Math.max(0, share * 100));
  const styles = textStyles(theme);
  const color =
    filled > 90
      ? theme.colors.statusDanger
      : filled >= 70
        ? theme.colors.statusWarning
        : theme.colors.foreground;
  return (
    <>
      <Text style={{ ...TEXT["2xl"], fontWeight: WEIGHT.semibold, color: theme.colors.foreground }}>
        {formatPercent(share, 0)}
      </Text>
      <View
        accessibilityRole="progressbar"
        aria-label="Context window used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(filled)}
        style={{
          height: space(1.5),
          borderRadius: RADIUS.full,
          backgroundColor: roles(theme).track,
          overflow: "hidden",
        }}
      >
        <View style={{ width: `${filled}%`, height: "100%", backgroundColor: color }} />
      </View>
      <Text style={styles.muted}>{`${formatTokens(used)} of ${tokenCount(max)}`}</Text>
    </>
  );
}

type ShownAgent = Pick<
  PluginAgentSnapshot,
  "title" | "provider" | "model" | "lastUsage" | "sessionMetrics"
>;

function AgentFigures({ theme, agent }: { readonly theme: PluginTheme; readonly agent: ShownAgent }) {
  const styles = textStyles(theme);
  const usage = agent.lastUsage ?? {};
  const context = contextFigures(usage);
  const tokens = tokenRows(usage);
  const session = sessionRows(usage, agent.sessionMetrics);

  return (
    <>
      <View>
        <Text style={styles.sectionTitle}>
          <SensitiveText text={agent.title ?? "Untitled agent"} />
        </Text>
        <Text style={styles.label}>{[agent.provider, agent.model].filter(Boolean).join(" · ")}</Text>
      </View>
      {!context && tokens.length === 0 && session.length === 0 ? (
        <Text style={styles.muted}>
          No usage reported yet. Figures appear when the provider sends them.
        </Text>
      ) : null}
      {context ? (
        <Section theme={theme} title="Context window">
          <ContextWindow theme={theme} context={context} />
        </Section>
      ) : null}
      {tokens.length > 0 ? (
        <Section
          theme={theme}
          title="Latest report"
          note="Some providers count one turn or request here, others the whole session."
        >
          <Rows theme={theme} rows={tokens} />
        </Section>
      ) : null}
      {session.length > 0 ? (
        <Section theme={theme} title="Session" note="As reported by the provider.">
          <Rows theme={theme} rows={session} />
        </Section>
      ) : null}
    </>
  );
}

export function AgentUsagePanel({ theme, layout, params }: PluginAgentPanelProps) {
  const agent = useAgent(
    params.agentId,
    ({ title, provider, model, lastUsage, sessionMetrics }) => ({
      title,
      provider,
      model,
      lastUsage,
      sessionMetrics,
    }),
  );
  const masked = storedPreferences(useSettings(USAGE_PREFERENCES))?.maskEmails ?? true;

  return (
    <RedactionProvider masked={masked}>
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
        contentContainerStyle={{ padding: space(layout.compact ? 4 : 6) }}
      >
        <View style={{ width: "100%", maxWidth: 560, alignSelf: "center", gap: space(3) }}>
          {agent ? (
            <AgentFigures theme={theme} agent={agent} />
          ) : (
            <Text style={textStyles(theme).muted}>This agent is unavailable.</Text>
          )}
        </View>
      </ScrollView>
    </RedactionProvider>
  );
}
