// The quota history plots: a frame with its axes, and one account's history as a line or as bars.
import type { PluginTheme } from "@getpaseo/plugin";
import { Fragment, memo, type ReactNode, useMemo } from "react";
import { type LayoutChangeEvent, Text, View, type ViewStyle } from "react-native";
import type { QuotaWindowSeries } from "../shared/contracts/quota.js";
import { barGap, type ChartStyle } from "./chart.js";
import { multiCycleResetSummaries } from "./cycleChart.js";
import { withAlpha } from "./glass.js";
import { type LimitDisplayMode, limitDisplayPercent } from "./limits.js";
import {
  ChartTooltip,
  Dot,
  PlotArea,
  SvgPlotLayer,
  TooltipRow,
  UprightLine,
  useChartPointer,
} from "./plot.js";
import {
  presentResetReasons,
  QUOTA_PLOT_HEIGHT,
  QUOTA_PLOT_INSET_X,
  quotaChartGeometry,
  quotaChartSvg,
  type QuotaSlot,
  resetLabelPlacements,
  resetReasonByBucket,
  resetReasonVisual,
  slotRemainingPct,
} from "./quotaChart.js";
import { formatShortDateTime } from "./quotaSnapshots.js";
import { GAP, roles, space, TEXT } from "./scale.js";
import { figures, font, row } from "./style.js";
import { HatchFill } from "./SvgIconLeaf.js";

/** The measures of the plan history card. */
export const PLAN_LOOK = {
  inline: false,
  height: QUOTA_PLOT_HEIGHT,
  axis: 42,
  strip: 18,
  gap: GAP.related,
  grid: 0.45,
  dimmed: 0.5,
} as const;

/** The measures of the history inside a limit card. */
export const WINDOW_LOOK = {
  inline: true,
  height: 136,
  axis: 36,
  strip: 16,
  gap: GAP.inline,
  grid: 0.4,
  dimmed: 0.55,
} as const;

export type HistoryLook = typeof PLAN_LOOK | typeof WINDOW_LOOK;

const TICK_HEIGHT = TEXT["2xs"].lineHeight;

export const historyPlotHeight = ({ strip, height, gap }: HistoryLook) =>
  strip + height + TICK_HEIGHT + gap * 2;

/** The plot between a line of labels and its time axis, with the percent axis on the right. */
export function PlotFrame({
  theme,
  look,
  strip,
  ticks,
  legend,
  children,
}: {
  readonly theme: PluginTheme;
  readonly look: HistoryLook;
  readonly strip: ReactNode;
  readonly ticks: ReactNode;
  readonly legend?: ReactNode;
  readonly children: ReactNode;
}) {
  const beside = { flexDirection: "row", marginRight: look.axis } as const;
  return (
    <View style={{ gap: look.gap }}>
      <View style={{ ...beside, height: look.strip }}>{strip}</View>
      <View style={{ flexDirection: "row", height: look.height }}>
        {children}
        <View
          style={{
            width: look.axis,
            paddingLeft: space(2),
            justifyContent: "space-between",
            alignItems: "flex-end",
          }}
        >
          {["100%", "50%", "0%"].map((value) => (
            <Text key={value} style={figures(roles(theme).muted, "2xs")}>
              {value}
            </Text>
          ))}
        </View>
      </View>
      <View
        style={{
          ...beside,
          justifyContent: "space-between",
          ...(look.inline
            ? { height: TICK_HEIGHT }
            : { minHeight: TICK_HEIGHT, alignItems: "center" }),
        }}
      >
        {ticks}
      </View>
      {legend}
    </View>
  );
}

export const GridLines = memo(function GridLines({
  theme,
  look: { height, grid },
}: {
  readonly theme: PluginTheme;
  readonly look: HistoryLook;
}) {
  return [0, height / 2, height - 1].map((top, index) => (
    <View
      key={top}
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top,
        height: 1,
        backgroundColor: roles(theme).border,
        opacity: index === 2 ? 0.8 : grid,
      }}
    />
  ));
});

export interface BarState<Slot> {
  readonly slot: Slot;
  readonly width: number;
  readonly dimmed: boolean;
  readonly hovered: boolean;
}

/** Bars of equal width, one per slot. */
export function BarTrack<Slot>({
  width,
  slots,
  active,
  children,
}: {
  readonly width: number;
  readonly slots: readonly Slot[];
  readonly active: number | null;
  readonly children: (bar: BarState<Slot>) => ReactNode;
}) {
  const slotWidth = Math.ceil((width || 320) / Math.max(1, slots.length));
  return (
    <View
      pointerEvents="none"
      style={{ flex: 1, flexDirection: "row", gap: barGap(width, slots.length) }}
    >
      {slots.map((slot, index) => (
        <Fragment key={index}>
          {children({
            slot,
            width: slotWidth,
            dimmed: active !== null && active !== index,
            hovered: active === index,
          })}
        </Fragment>
      ))}
    </View>
  );
}

export const BAR_COLUMN = { flex: 1, justifyContent: "flex-end" } as const;
const BAR_TOP = { borderTopLeftRadius: 3, borderTopRightRadius: 3 };

export const SolidBar = ({
  color,
  height,
  opacity,
}: {
  readonly color: string;
  readonly height: number;
  readonly opacity: number;
}) => <View style={{ width: "100%", height, ...BAR_TOP, backgroundColor: color, opacity }} />;

/** A bar nobody measured: dashed edges and a light fill, hatched for an estimate. */
export function DashedBar({
  color,
  height,
  width,
  fill,
  hatch = 0,
  edges,
  testID,
}: {
  readonly color: string;
  readonly height: number;
  readonly width: number;
  readonly fill: number;
  readonly hatch?: number;
  readonly edges: ViewStyle;
  readonly testID?: string;
}) {
  return (
    <View
      testID={testID}
      style={{
        width: "100%",
        height,
        ...BAR_TOP,
        overflow: "hidden",
        borderStyle: "dashed",
        borderColor: withAlpha(color, 0.7),
        backgroundColor: withAlpha(color, fill),
        ...edges,
      }}
    >
      {hatch > 0 && height >= 4 ? (
        <HatchFill color={color} width={width} height={height} opacity={hatch} />
      ) : null}
    </View>
  );
}

const QuotaBar = memo(function QuotaBar({
  look,
  displayMode,
  color,
  slot,
  width,
  dimmed,
  hovered,
}: BarState<QuotaSlot> & {
  readonly look: HistoryLook;
  readonly displayMode: LimitDisplayMode;
  readonly color: string;
}) {
  const column = { ...BAR_COLUMN, opacity: dimmed ? look.dimmed : 1 };
  if (slot.kind === "empty") return <View style={column} />;
  const estimated = slot.kind === "estimated";
  if (look.inline) {
    const shown = limitDisplayPercent(slot.remainingPct, displayMode);
    const height = Math.max(4, Math.round((shown / 100) * look.height));
    return (
      <View style={column}>
        {estimated ? (
          <DashedBar
            color={color}
            height={height}
            width={width}
            fill={0.06}
            hatch={0.28}
            edges={{ borderTopWidth: 1.5 }}
          />
        ) : (
          <SolidBar color={color} height={height} opacity={hovered ? 1 : 0.85} />
        )}
      </View>
    );
  }
  const least = slot.remainingPct > 0 ? 3 : 2;
  const height = Math.max(
    estimated ? least + 1 : least,
    Math.round((slot.remainingPct / 100) * look.height),
  );
  return (
    <View style={{ ...column, alignItems: "center" }}>
      {estimated ? (
        <DashedBar
          testID="quota-estimated-bar"
          color={color}
          height={height}
          width={width}
          fill={0.08}
          hatch={0.25}
          edges={{ borderWidth: 1 }}
        />
      ) : (
        <SolidBar color={color} height={height} opacity={1} />
      )}
    </View>
  );
});

/** What a history plot draws of a series, worked out once for its size and settings. */
export function useQuotaPlot(
  series: QuotaWindowSeries | null,
  look: HistoryLook,
  width: number,
  mode: ChartStyle,
  color: string,
  compact: boolean,
  displayMode: LimitDisplayMode = "remaining",
) {
  return useMemo(() => {
    if (!series) return null;
    const { bars, resets, nextResetAtMs } = series;
    const geometry = quotaChartGeometry(
      bars,
      resets,
      width,
      look.height,
      nextResetAtMs,
      displayMode,
    );
    return {
      look,
      width,
      mode,
      color,
      compact,
      displayMode,
      bars,
      geometry,
      reasons: resetReasonByBucket(bars, resets),
      endNotes: look.inline ? multiCycleResetSummaries(bars, resets, displayMode) : null,
      labels: resetLabelPlacements({
        resetIndices: geometry.resetIndices,
        count: bars.length,
        mode,
        xs: geometry.xs,
        plotWidth: width,
        compact,
      }),
      svgs: mode === "line" && width > 0 ? [quotaChartSvg(geometry, color)] : [],
    };
  }, [series, look, width, mode, color, compact, displayMode]);
}

type QuotaPlotData = NonNullable<ReturnType<typeof useQuotaPlot>>;

interface QuotaPlotProps {
  readonly theme: PluginTheme;
  readonly data: QuotaPlotData;
  readonly label: string;
  readonly testID?: string;
  /** What the first and the middle of the time axis say. */
  readonly dates: readonly [string, string];
  readonly resetKey: string;
  readonly onLayout: (event: LayoutChangeEvent) => void;
}

const QuotaValues = memo(function QuotaValues({
  theme,
  data: { look, color, displayMode, bars, geometry, reasons, endNotes },
  index,
}: Pick<QuotaPlotProps, "theme" | "data"> & { readonly index: number }) {
  const role = roles(theme);
  const bar = bars[index]!;
  const slot = geometry.slots[index];
  const estimated = slot?.kind === "estimated";
  const remaining = slotRemainingPct(bar, slot);
  const shown = remaining === null ? null : limitDisplayPercent(remaining, displayMode);
  const reason = reasons.get(index);
  const reset = reason && resetReasonVisual(reason, theme);
  const resetText = font(reset?.color ?? "", "2xs", "medium");
  const note = endNotes?.get(index);
  const nothing = look.inline ? "—" : "No data";
  const value = (
    <Text style={figures(role.foreground, "xs", "semibold")}>
      {shown === null ? nothing : `${estimated ? "~" : ""}${shown}%`}
    </Text>
  );
  return (
    <>
      <Text style={font(role.muted, "2xs")}>
        {`${formatShortDateTime(bar.bucketStartMs)} – ${formatShortDateTime(bar.bucketEndMs)}`}
      </Text>
      <TooltipRow
        theme={theme}
        mark={<EstimateDot theme={theme} color={color} estimated={estimated} />}
        label={displayMode === "used" ? "Used" : "Remaining"}
        gap={look.inline ? GAP.related : GAP.group}
      >
        {look.inline && reset ? (
          <View style={row(GAP.inline)}>
            <Text style={resetText}>
              {note ? `${reset.shortLabel} · ${note}` : reset.shortLabel}
            </Text>
            {value}
          </View>
        ) : (
          value
        )}
      </TooltipRow>
      {estimated ? <EstimateNote theme={theme} /> : null}
      {!look.inline && reset ? <Text style={resetText}>{reset.legendLabel}</Text> : null}
    </>
  );
});

const QuotaBars = memo(function QuotaBars({
  data: { look, width, displayMode, color, geometry },
  active,
}: Pick<QuotaPlotProps, "data"> & { readonly active: number | null }) {
  return (
    <BarTrack width={width} slots={geometry.slots} active={active}>
      {(bar) => <QuotaBar {...bar} look={look} displayMode={displayMode} color={color} />}
    </BarTrack>
  );
});

/** The mark of a series in a tooltip, hollow where its value is an estimate. */
export const EstimateDot = ({
  theme,
  color,
  estimated,
}: {
  readonly theme: PluginTheme;
  readonly color: string;
  readonly estimated: boolean;
}) =>
  estimated ? (
    <Dot fill={roles(theme).background} edge={color} border={1.5} />
  ) : (
    <Dot fill={color} />
  );

export const EstimateNote = ({ theme }: { readonly theme: PluginTheme }) => (
  <Text style={font(roles(theme).muted, "2xs")}>Estimated · no snapshots in period</Text>
);

const ResetLines = memo(function ResetLines({
  theme,
  data: { look, width, mode, bars, geometry, reasons },
}: Pick<QuotaPlotProps, "theme" | "data">) {
  const line = mode === "line";
  return geometry.resetIndices.map((index) => {
    const reason = reasons.get(index) ?? "scheduled";
    const share = line ? (bars.length > 1 ? index / (bars.length - 1) : 0.5) : index / bars.length;
    return (
      <View
        key={index}
        testID={`${look.inline ? "" : "plan-"}reset-line-${reason}-${index}`}
        pointerEvents="none"
        style={{
          position: "absolute",
          left: line && width > 0 ? geometry.xs[index]! - 0.5 : `${share * 100}%`,
          top: -4,
          bottom: 0,
          borderLeftWidth: 1,
          borderStyle: "dashed",
          borderColor: resetReasonVisual(reason, theme).color,
        }}
      />
    );
  });
});

/** Only this part renders again while the pointer moves. */
const QuotaPlotBody = memo(function QuotaPlotBody({
  theme,
  data,
  label,
  testID,
  resetKey,
  onLayout,
}: QuotaPlotProps) {
  const { look, width, mode, color, bars, geometry, svgs } = data;
  const role = roles(theme);
  const line = mode === "line";
  const count = bars.length;
  const pointer = useChartPointer({
    width,
    count,
    layout: line ? "points" : "slots",
    insetX: line ? QUOTA_PLOT_INSET_X : 0,
    resetKey,
    onLayout,
  });
  const { shown } = pointer;
  // When the bars get fewer, a limit's chart goes to the last one and the plan chart lets go.
  const active = !shown ? null : shown.index < count ? shown.index : look.inline ? count - 1 : null;
  const slot = active === null ? null : geometry.slots[active];
  const estimated = slot?.kind === "estimated";
  const guideX = active !== null && !line ? ((active + 0.5) * width) / count : slot?.x;
  return (
    <PlotArea
      pointer={pointer}
      label={label}
      testID={testID}
      style={{ flex: 1 }}
      tooltip={
        shown && active !== null && width > 0 ? (
          <ChartTooltip
            theme={theme}
            pointer={shown}
            plot={{ width, height: look.height }}
            variant={look.inline ? "window" : "plan"}
          >
            <QuotaValues theme={theme} data={data} index={active} />
          </ChartTooltip>
        ) : null
      }
    >
      <GridLines theme={theme} look={look} />
      <ResetLines theme={theme} data={data} />
      {line ? (
        <SvgPlotLayer width={width} height={look.height} svgs={svgs} color={color} />
      ) : (
        <QuotaBars data={data} active={active} />
      )}
      {guideX !== undefined && width > 0 && (line || !look.inline) ? (
        <UprightLine x={guideX} color={look.inline ? withAlpha(role.muted, 0.45) : role.muted} />
      ) : null}
      {line && width > 0 && slot && slot.kind !== "empty" ? (
        <Dot
          at={slot}
          fill={estimated ? role.background : color}
          edge={estimated ? color : role.background}
          border={look.inline || estimated ? 2 : 1.5}
        />
      ) : null}
    </PlotArea>
  );
});

/** One account's quota history, with its resets named above the plot. */
export function QuotaPlot(props: QuotaPlotProps) {
  const { theme, data, dates } = props;
  const { look, width, compact, labels, reasons, endNotes } = data;
  const { muted } = roles(theme);
  const legend = useMemo(() => presentResetReasons(reasons), [reasons]);
  const tick = (look.inline ? figures : font)(muted, "2xs");
  const noteAt = (order: number) => {
    const { index, leftPx } = labels[order]!;
    if (!endNotes || compact || leftPx === undefined) return undefined;
    const room = (labels[order + 1]?.leftPx ?? width) - leftPx;
    return room >= 115 ? endNotes.get(index) : undefined;
  };
  return (
    <PlotFrame
      theme={theme}
      look={look}
      strip={labels.map(({ index, leftPx, leftPct }, order) => {
        const reason = reasons.get(index) ?? "scheduled";
        const { color, shortLabel } = resetReasonVisual(reason, theme);
        const note = noteAt(order);
        return (
          <Text
            key={index}
            numberOfLines={look.inline ? 1 : undefined}
            style={{
              position: "absolute",
              left: leftPx ?? `${leftPct}%`,
              ...(look.inline ? { top: 0 } : { bottom: 0 }),
              ...font(color, "2xs", reason === "scheduled" ? "normal" : "medium"),
            }}
          >
            {note ? `${shortLabel} · ${note}` : shortLabel}
          </Text>
        );
      })}
      ticks={[...dates, "Now"].map((text, index) => (
        <Text key={index} style={tick}>
          {text}
        </Text>
      ))}
      legend={
        legend.length > 0 ? (
          <View
            testID={look.inline ? "reset-reason-legend" : "plan-reset-reason-legend"}
            style={row(GAP.group, { flexWrap: "wrap", paddingTop: space(1) })}
          >
            {legend.map((reason) => {
              const { color, legendLabel } = resetReasonVisual(reason, theme);
              return (
                <View key={reason} style={row(GAP.inline)}>
                  <View
                    style={{
                      width: 10,
                      borderTopWidth: 1.5,
                      borderStyle: "dashed",
                      borderColor: color,
                    }}
                  />
                  <Text style={font(muted, "2xs")}>{legendLabel}</Text>
                </View>
              );
            })}
          </View>
        ) : null
      }
    >
      <QuotaPlotBody {...props} />
    </PlotFrame>
  );
}
