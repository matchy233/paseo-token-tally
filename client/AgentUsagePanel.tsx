import type { AgentMetric, AgentUsage, PluginAgentSnapshot, PluginTheme } from "@getpaseo/plugin";
import { type PluginAgentPanelProps, useAgent, useSettings } from "@getpaseo/plugin/client";
import type { ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { formatPercent, formatTokens, formatUsd } from "./format.js";
import { RedactionProvider, SensitiveText } from "./RedactedText.js";
import { GAP, RADIUS, roles, space } from "./scale.js";
import { figures, font } from "./style.js";
import { cardSurface } from "./surfaces.js";
import { textStyles } from "./ui.js";
import { storedPreferences, USAGE_PREFERENCES } from "./usagePreferences.js";

export const AGENT_USAGE_PANEL_ID = "agent-usage";

type Row = Readonly<AgentMetric>;

const tokens = (value: number) => `${formatTokens(value)} tokens`;

/** Providers without a figure report 0 for it, so counts that are all zero are not shown. */
function tokenRows({ inputTokens, cachedInputTokens, outputTokens }: AgentUsage): readonly Row[] {
  const counts = { Input: inputTokens, "Cached input": cachedInputTokens, Output: outputTokens };
  if (!Object.values(counts).some((count = 0) => count > 0)) return [];
  return Object.entries(counts).flatMap(([label, count]) =>
    count === undefined ? [] : [{ label, value: formatTokens(count) }],
  );
}

/** A provider's own cost row replaces the snapshot's figure, as in Paseo's context meter. */
function sessionRows({ totalCostUsd: cost = 0 }: AgentUsage, metrics: readonly Row[]) {
  if (!(cost > 0) || metrics.some(({ label }) => label.toLowerCase() === "cost")) return metrics;
  const small = cost < 0.0001 ? "<$0.0001" : `$${cost.toFixed(4)}`;
  return [{ label: "Reported cost", value: cost < 0.01 ? small : formatUsd(cost) }, ...metrics];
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
  readonly children: ReactNode;
}) {
  const styles = textStyles(theme);
  return (
    <View style={{ ...cardSurface(roles(theme), "inner"), padding: space(3), gap: GAP.related }}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        {title}
      </Text>
      {children}
      {note ? <Text style={styles.label}>{note}</Text> : null}
    </View>
  );
}

function Rows({ theme, rows }: { readonly theme: PluginTheme; readonly rows: readonly Row[] }) {
  const { foreground, muted, success, warning, destructive } = roles(theme);
  const tones = { default: foreground, ok: success, warning, danger: destructive };
  return rows.map(({ label, value, tone = "default" }, index) => (
    <View
      key={`${index}:${label}`}
      style={{ flexDirection: "row", flexWrap: "wrap", columnGap: GAP.group }}
    >
      <Text style={font(muted, "sm", undefined, { flexShrink: 1, minWidth: 0 })}>
        <SensitiveText text={label} />
      </Text>
      <Text
        style={figures(tones[tone], "sm", undefined, {
          marginLeft: "auto",
          minWidth: 0,
          maxWidth: "100%",
          textAlign: "right",
        })}
      >
        <SensitiveText text={value} />
      </Text>
    </View>
  ));
}

/** Null without a figure. A window whose size is unknown has no meter, only what is in use. */
function contextWindow(theme: PluginTheme, usage: AgentUsage): ReactNode {
  const { contextWindowUsedTokens: used, contextWindowMaxTokens: max = 0 } = usage;
  if (!(max > 0)) {
    return used === undefined ? null : (
      <Rows theme={theme} rows={[{ label: "In use", value: tokens(used) }]} />
    );
  }
  if (used === undefined) {
    return <Rows theme={theme} rows={[{ label: "Window size", value: tokens(max) }]} />;
  }
  const role = roles(theme);
  const filled = Math.min(100, Math.max(0, (used / max) * 100));
  const color = filled > 90 ? role.destructive : filled >= 70 ? role.warning : role.foreground;
  return (
    <>
      <Text style={font(role.foreground, "2xl", "semibold")}>{formatPercent(used / max, 0)}</Text>
      <View
        accessibilityRole="progressbar"
        aria-label="Context window used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(filled)}
        style={{
          height: space(1.5),
          borderRadius: RADIUS.full,
          backgroundColor: role.track,
          overflow: "hidden",
        }}
      >
        <View style={{ width: `${filled}%`, height: "100%", backgroundColor: color }} />
      </View>
      <Text style={font(role.muted, "sm")}>{`${formatTokens(used)} of ${tokens(max)}`}</Text>
    </>
  );
}

function AgentFigures({
  theme,
  agent,
}: {
  readonly theme: PluginTheme;
  readonly agent: Pick<
    PluginAgentSnapshot,
    "title" | "provider" | "model" | "lastUsage" | "sessionMetrics"
  >;
}) {
  const styles = textStyles(theme);
  const usage = agent.lastUsage ?? {};
  const context = contextWindow(theme, usage);
  const latest = tokenRows(usage);
  const session = sessionRows(usage, agent.sessionMetrics);
  return (
    <>
      <View>
        <Text style={styles.sectionTitle}>
          <SensitiveText text={agent.title ?? "Untitled agent"} />
        </Text>
        <Text style={styles.label}>
          {[agent.provider, agent.model].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {context || latest.length > 0 || session.length > 0 ? null : (
        <Text style={styles.muted}>
          No usage reported yet. Figures appear when the provider sends them.
        </Text>
      )}
      {context ? (
        <Section theme={theme} title="Context window">
          {context}
        </Section>
      ) : null}
      {latest.length > 0 ? (
        <Section
          theme={theme}
          title="Latest report"
          note="Some providers count one turn or request here, others the whole session."
        >
          <Rows theme={theme} rows={latest} />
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
    <RedactionProvider value={masked}>
      <ScrollView
        style={{ flex: 1, backgroundColor: roles(theme).background }}
        contentContainerStyle={{ padding: space(layout.compact ? 4 : 6) }}
      >
        <View style={{ width: "100%", maxWidth: 560, alignSelf: "center", gap: GAP.group }}>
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
