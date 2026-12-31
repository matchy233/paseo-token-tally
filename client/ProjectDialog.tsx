import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { metricValue, type UsageMetric } from "./aggregate.js";
import type { ProjectRow } from "./breakdown.js";
import { ModelBreakdownTable } from "./BreakdownTables.js";
import type { ProjectAgentRow } from "./figures.js";
import { formatMetric, formatPercent } from "./format.js";
import { counted, isAllUnpriced } from "./modelDetails.js";
import { ProviderMark } from "./providers.js";
import { GAP, ICON, RADIUS, roles, space } from "./scale.js";
import { figures, font, row, spread } from "./style.js";
import { rowStyle } from "./table.js";
import { HoverRow, Section, textStyles } from "./ui.js";
import { UsageDialog, type UsageDialogProps } from "./UsageDialog.js";

const MAX_AGENTS = 8;

export interface ProjectDialogProps extends UsageDialogProps {
  readonly project: ProjectRow;
  readonly agents?: readonly ProjectAgentRow[];
  readonly multiHost: boolean;
  readonly onOpenAgent?: (agentId: string) => void;
}

function AgentRow({
  theme,
  agent,
  metric,
  last,
  onOpen,
}: {
  readonly theme: PluginTheme;
  readonly agent: ProjectAgentRow;
  readonly metric: UsageMetric;
  readonly last: boolean;
  readonly onOpen?: (agentId: string) => void;
}) {
  const { foreground, muted } = roles(theme);
  const name = agent.title?.trim() || agent.agentId;
  const amount = (shown: UsageMetric) => formatMetric(shown, metricValue(agent, shown));
  const style = spread(GAP.group, { ...rowStyle(theme), ...(last && { borderBottomWidth: 0 }) });
  const content = (
    <>
      <View style={row(GAP.related, { flex: 1 })}>
        <ProviderMark provider={agent.provider} size={ICON["3.5"]} theme={theme} />
        <Text numberOfLines={1} style={font(foreground, "bodyStrong", { flexShrink: 1 })}>
          {name}
        </Text>
        {agent.archived ? (
          <Text style={font(muted, "caption", { flexShrink: 0 })}>Archived</Text>
        ) : null}
      </View>
      <View style={row(GAP.related)}>
        <View style={{ alignItems: "flex-end", gap: space(0.5) }}>
          <Text style={figures(foreground, "bodyStrong")}>{amount(metric)}</Text>
          <Text style={figures(muted, "caption")}>
            {amount(metric === "cost" ? "tokens" : "cost")}
          </Text>
        </View>
        {onOpen ? <Icon name="ChevronRight" size={ICON["3"]} color={muted} /> : null}
      </View>
    </>
  );
  if (!onOpen) return <View style={style}>{content}</View>;
  return (
    <HoverRow theme={theme} style={{ borderRadius: RADIUS.md }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open agent ${name}`}
        onPress={() => onOpen(agent.agentId)}
        style={style}
      >
        {content}
      </Pressable>
    </HoverRow>
  );
}

export function ProjectDialog({
  project,
  agents = [],
  multiHost,
  onOpenAgent,
  ...props
}: ProjectDialogProps) {
  const { theme, compact, usage, metric } = props;
  const { name, tokenShare, costShare, sessions, machines } = project;
  const unpriced = isAllUnpriced(usage);
  const shown = agents.slice(0, MAX_AGENTS);
  const hidden = agents.length - shown.length;
  return (
    <UsageDialog
      {...props}
      providers={usage.providers.map(({ provider }) => provider)}
      title={name}
      description={[
        unpriced ? `${formatPercent(tokenShare)} of tokens` : `${formatPercent(costShare)} of cost`,
        sessions === null ? null : counted(sessions, "session"),
        multiHost && machines.length > 0 ? counted(machines.length, "machine") : null,
      ]
        .filter(Boolean)
        .join(" · ")}
    >
      {shown.length > 0 ? (
        <Section theme={theme} title="Agents">
          <View>
            {shown.map((agent) => (
              <AgentRow
                key={agent.key}
                theme={theme}
                agent={agent}
                metric={unpriced ? "tokens" : metric}
                last={agent === shown.at(-1)}
                onOpen={onOpenAgent}
              />
            ))}
            {hidden > 0 ? (
              <Text
                style={[
                  textStyles(theme).label,
                  { paddingHorizontal: space(2), paddingTop: space(2) },
                ]}
              >
                {`+${counted(hidden, "more agent")}`}
              </Text>
            ) : null}
          </View>
        </Section>
      ) : null}
      <Section theme={theme} title="Models">
        <ModelBreakdownTable
          theme={theme}
          compact={compact}
          metric={metric}
          models={usage.models}
        />
      </Section>
    </UsageDialog>
  );
}
