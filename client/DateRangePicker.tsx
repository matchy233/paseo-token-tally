import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { webElement } from "./dom.js";
import { formatDayLong, formatDayRange, formatMonth } from "./format.js";
import { ICON, RADIUS, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { Button, textStyles } from "./ui.js";
import { periodWeekday, WEEKDAY_ORDER } from "./weekday.js";
import { addDays, type DayRange, daysOf } from "./window.js";

const WEEKDAY_INITIALS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;
/** Every month fits in six weeks, so the panel keeps its height from month to month. */
const CELL_COUNT = 42;
const CELL_HEIGHT = Platform.OS === "web" ? space(8) : space(10);
const ARROW_DAYS: Readonly<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -7,
  ArrowDown: 7,
};

const monthOf = (day: string) => day.slice(0, 7);

function addMonths(month: string, count: number): string {
  const [year = 0, number = 1] = month.split("-").map(Number);
  return monthOf(new Date(Date.UTC(year, number - 1 + count, 1)).toISOString());
}

/** The month's days on a Monday-first grid; null in the cells around them. */
function monthCells(month: string): readonly (string | null)[] {
  const first = `${month}-01`;
  const lead = WEEKDAY_ORDER.indexOf(periodWeekday(first) ?? "mon");
  return Array.from({ length: CELL_COUNT }, (_, index) => {
    const day = addDays(first, index - lead);
    return monthOf(day) === month ? day : null;
  });
}

const between = (one: string, other: string): DayRange =>
  one <= other ? { start: one, end: other } : { start: other, end: one };

function MonthButton({
  theme,
  direction,
  disabled,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly direction: "previous" | "next";
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const role = roles(theme);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={direction === "previous" ? "Previous month" : "Next month"}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      hitSlop={4}
      style={{
        width: space(7),
        height: space(7),
        alignItems: "center",
        justifyContent: "center",
        borderRadius: RADIUS.md,
        backgroundColor: hovered && !disabled ? role.highlight : "transparent",
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Icon
        name={direction === "previous" ? "ChevronLeft" : "ChevronRight"}
        size={ICON["4"]}
        color={role.muted}
      />
    </Pressable>
  );
}

function DayCell({
  theme,
  day,
  shown,
  disabled,
  tabbable,
  onPress,
  onHoverChange,
}: {
  readonly theme: PluginTheme;
  readonly day: string;
  readonly shown: DayRange;
  readonly disabled: boolean;
  readonly tabbable: boolean;
  readonly onPress: () => void;
  readonly onHoverChange: (hovered: boolean) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const role = roles(theme);
  const isEnd = day === shown.start || day === shown.end;
  const inside = day >= shown.start && day <= shown.end;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={formatDayLong(day)}
      aria-selected={inside}
      disabled={disabled}
      tabIndex={tabbable ? 0 : -1}
      onPress={onPress}
      onHoverIn={() => {
        setHovered(true);
        onHoverChange(true);
      }}
      onHoverOut={() => {
        setHovered(false);
        onHoverChange(false);
      }}
      style={{
        flex: 1,
        height: CELL_HEIGHT,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: isEnd || !inside ? RADIUS.md : 0,
        backgroundColor: isEnd
          ? theme.colors.accent
          : inside || (hovered && !disabled)
            ? role.highlight
            : "transparent",
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Text
        style={{
          ...TEXT.xs,
          fontVariant: TABULAR,
          fontWeight: isEnd ? WEIGHT.medium : WEIGHT.normal,
          color: isEnd ? theme.colors.accentForeground : role.foreground,
        }}
      >
        {Number(day.slice(8))}
      </Text>
    </Pressable>
  );
}

/** A calendar for a first and last day. `min` and `max` are the outermost days it offers. */
export function DateRangePicker({
  theme,
  value,
  min,
  max,
  onApply,
  onCancel,
}: {
  readonly theme: PluginTheme;
  readonly value: DayRange;
  readonly min: string;
  readonly max: string;
  readonly onApply: (days: DayRange) => void;
  readonly onCancel: () => void;
}) {
  const clamp = (day: string) => (day < min ? min : day > max ? max : day);
  const [days, setDays] = useState(value);
  /** The first day tapped, until a second one closes the range. */
  const [anchor, setAnchor] = useState<string | null>(null);
  const [hoveredDay, setHoveredDay] = useState<string | null>(null);
  /** The day Tab and the arrow keys start from; its month is the one on show. */
  const [cursor, setCursor] = useState(() => clamp(value.end));
  const gridRef = useRef<View>(null);
  const cursorTakesFocus = useRef(true);
  const month = monthOf(cursor);
  const cells = monthCells(month);
  const shown = anchor !== null && hoveredDay !== null ? between(anchor, hoveredDay) : days;
  const count = daysOf(shown).length;
  const text = textStyles(theme);

  useEffect(() => {
    if (!cursorTakesFocus.current) return;
    cursorTakesFocus.current = false;
    webElement(gridRef.current)?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [cursor]);

  useEffect(() => {
    const grid = webElement(gridRef.current);
    if (!grid) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const step = ARROW_DAYS[event.key];
      if (step === undefined) return;
      event.preventDefault();
      cursorTakesFocus.current = true;
      setCursor((current) => {
        const next = addDays(current, step);
        return next < min || next > max ? current : next;
      });
    };
    grid.addEventListener("keydown", onKeyDown);
    return () => grid.removeEventListener("keydown", onKeyDown);
  }, [min, max]);

  const pick = (day: string) => {
    setCursor(day);
    setDays(anchor === null ? { start: day, end: day } : between(anchor, day));
    setAnchor(anchor === null ? day : null);
  };

  return (
    <View style={{ padding: space(2), gap: space(2) }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <MonthButton
          theme={theme}
          direction="previous"
          disabled={month <= monthOf(min)}
          onPress={() => setCursor(clamp(`${addMonths(month, -1)}-01`))}
        />
        <Text accessibilityLiveRegion="polite" style={text.sectionTitle}>
          {formatMonth(month)}
        </Text>
        <MonthButton
          theme={theme}
          direction="next"
          disabled={month >= monthOf(max)}
          onPress={() => setCursor(clamp(`${addMonths(month, 1)}-01`))}
        />
      </View>
      <View>
        <View aria-hidden style={{ flexDirection: "row", paddingBottom: space(1) }}>
          {WEEKDAY_INITIALS.map((initials) => (
            <Text key={initials} style={[text.label, { flex: 1, textAlign: "center" }]}>
              {initials}
            </Text>
          ))}
        </View>
        <View ref={gridRef} role="group" aria-label={formatMonth(month)}>
          {Array.from({ length: CELL_COUNT / 7 }, (_, week) => (
            <View key={week} style={{ flexDirection: "row" }}>
              {cells.slice(week * 7, week * 7 + 7).map((day, index) =>
                day === null ? (
                  <View key={index} style={{ flex: 1, height: CELL_HEIGHT }} />
                ) : (
                  <DayCell
                    key={day}
                    theme={theme}
                    day={day}
                    shown={shown}
                    disabled={day < min || day > max}
                    tabbable={day === cursor}
                    onPress={() => pick(day)}
                    onHoverChange={(hovered) =>
                      setHoveredDay((current) =>
                        hovered ? day : current === day ? null : current,
                      )
                    }
                  />
                ),
              )}
            </View>
          ))}
        </View>
      </View>
      <Text accessibilityLiveRegion="polite" style={text.label}>
        {`${formatDayRange(shown, max)} · ${count} ${count === 1 ? "day" : "days"}`}
      </Text>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space(2) }}>
        <Button theme={theme} label="Cancel" variant="ghost" onPress={onCancel} />
        <Button theme={theme} label="Apply" onPress={() => onApply(days)} />
      </View>
    </View>
  );
}
