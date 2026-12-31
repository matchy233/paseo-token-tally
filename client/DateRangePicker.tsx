import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { webElement } from "./dom.js";
import { formatDayLong, formatDayRange, formatMonth } from "./format.js";
import { IconButton } from "./IconButton.js";
import { GAP, ICON, RADIUS, roles, space, TYPE } from "./scale.js";
import { figures, NOT_OFFERED_OPACITY, row, spread } from "./style.js";
import { Button, CENTERED_STATE, textStyles } from "./ui.js";
import { periodWeekday, WEEKDAY_ORDER } from "./weekday.js";
import { addDays, type DayRange, daysOf } from "./window.js";

const WEEKDAY_INITIALS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;
/** Every month fits in six weeks, so the panel keeps its height from month to month. */
const WEEKS = 6;
const CELL_HEIGHT = Platform.OS === "web" ? space(8) : space(10);
/** The weeks and the names of the weekdays; the months of a year take the same room. */
const DAYS_HEIGHT = TYPE.label.lineHeight + space(1) + WEEKS * CELL_HEIGHT;
/** How many cells an arrow key moves, in a grid of `columns`. */
const ARROWS: Readonly<Record<string, (columns: number) => number>> = {
  ArrowLeft: () => -1,
  ArrowRight: () => 1,
  ArrowUp: (columns) => -columns,
  ArrowDown: (columns) => columns,
};

// A year is `YYYY`, a month `YYYY-MM` and a day `YYYY-MM-DD`, so each starts with the one before.
const yearOf = (date: string) => date.slice(0, 4);
const monthOf = (date: string) => date.slice(0, 7);

/** The month `count` months after that of a day or a month. */
function addMonths(date: string, count: number): string {
  const [year = 0, month = 1] = date.split("-").map(Number);
  return monthOf(new Date(Date.UTC(year, month - 1 + count, 1)).toISOString());
}

const monthsOf = (year: string) =>
  Array.from({ length: 12 }, (_, index) => addMonths(`${year}-01`, index));

/** The month's days on a Monday-first grid; null in the cells around them. */
function daysOfMonth(month: string): readonly (string | null)[] {
  const first = `${month}-01`;
  const lead = WEEKDAY_ORDER.indexOf(periodWeekday(first) ?? "mon");
  return Array.from({ length: WEEKS * 7 }, (_, index) => {
    const day = addDays(first, index - lead);
    return monthOf(day) === month ? day : null;
  });
}

const between = (one: string, other: string): DayRange =>
  one <= other ? { start: one, end: other } : { start: other, end: one };

/** A day or a month that can be picked. */
function DateCell({
  theme,
  date,
  shown,
  hovered,
  disabled,
  tabbable,
  onPress,
  onHoverChange,
}: {
  readonly theme: PluginTheme;
  readonly date: string;
  readonly shown: DayRange;
  readonly hovered: boolean;
  readonly disabled: boolean;
  readonly tabbable: boolean;
  readonly onPress: () => void;
  readonly onHoverChange: (hovered: boolean) => void;
}) {
  const role = roles(theme);
  const isMonth = date === monthOf(date);
  const start = shown.start.slice(0, date.length);
  const end = shown.end.slice(0, date.length);
  const isEnd = date === start || date === end;
  const inside = date >= start && date <= end;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={isMonth ? formatMonth(date) : formatDayLong(date)}
      aria-selected={inside}
      disabled={disabled}
      // Android's screen reader cannot press what the Tab key leaves out.
      tabIndex={tabbable || Platform.OS !== "web" ? 0 : -1}
      onPress={onPress}
      // `onHoverIn` also comes when the calendar scrolls under a pointer that rests.
      onPointerMove={({ nativeEvent }) => {
        if (!disabled && nativeEvent.pointerType !== "touch") onHoverChange(true);
      }}
      onPointerLeave={() => onHoverChange(false)}
      style={{
        ...CENTERED_STATE,
        flex: 1,
        height: CELL_HEIGHT,
        borderRadius: isEnd || !inside ? RADIUS.md : 0,
        backgroundColor: isEnd ? role.accent : inside || hovered ? role.highlight : "transparent",
        opacity: disabled ? NOT_OFFERED_OPACITY : 1,
      }}
    >
      <Text
        style={figures(isEnd ? role.onAccent : role.foreground, isEnd ? "labelStrong" : "label")}
      >
        {isMonth ? formatMonth(date).slice(0, 3) : Number(date.slice(8))}
      </Text>
    </Pressable>
  );
}

/**
 * A calendar for a first and last day. `min` and `max` are the outermost days it offers. Its title
 * opens the months of a year.
 */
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
  const offers = (date: string) =>
    date >= min.slice(0, date.length) && date <= max.slice(0, date.length);
  /** A day, or the first one that a month offers. */
  const dayIn = (date: string) => {
    const day = date === monthOf(date) ? `${date}-01` : date;
    return day < min ? min : day > max ? max : day;
  };
  const [days, setDays] = useState(value);
  /** The first day tapped, until a second one closes the range. */
  const [anchor, setAnchor] = useState<string | null>(null);
  /** The cell the pointer moved to, until a key is pressed, a day picked or the page turned. */
  const [hovered, setHovered] = useState<string | null>(null);
  /** The day Tab and the arrow keys start from; its month or year is the page on show. */
  const [cursor, setCursor] = useState(() => dayIn(value.end));
  const [showsMonths, setShowsMonths] = useState(false);
  const gridRef = useRef<View>(null);
  const cursorTakesFocus = useRef(true);
  const columns = showsMonths ? 3 : 7;
  const page = showsMonths ? yearOf(cursor) : monthOf(cursor);
  const cells = showsMonths ? monthsOf(page) : daysOfMonth(page);
  const title = showsMonths ? page : formatMonth(page);
  // The pointer may rest on a month, which is no day to end at.
  const shown = anchor && hovered && !showsMonths ? between(anchor, hovered) : days;
  const count = daysOf(shown).length;
  const text = textStyles(theme);

  // A cell that goes away with its page does not say that the pointer left it.
  useLayoutEffect(() => setHovered(null), [page, anchor]);

  useEffect(() => {
    if (!cursorTakesFocus.current) return;
    cursorTakesFocus.current = false;
    webElement(gridRef.current)?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [cursor, showsMonths]);

  const showMonths = (shows: boolean) => {
    cursorTakesFocus.current = true;
    setShowsMonths(shows);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const step = ARROWS[event.key]?.(columns);
    if (step === undefined) return;
    event.preventDefault();
    const next = showsMonths ? addMonths(cursor, step) : addDays(cursor, step);
    if (!offers(next)) return;
    cursorTakesFocus.current = true;
    setCursor(dayIn(next));
  };

  const pick = (date: string) => {
    setCursor(dayIn(date));
    if (showsMonths) return showMonths(false);
    setDays(anchor === null ? { start: date, end: date } : between(anchor, date));
    setAnchor(anchor === null ? date : null);
  };

  const turnButton = (direction: 1 | -1) => {
    const after = (date: string) => addMonths(date, showsMonths ? direction * 12 : direction);
    const offered = (date: string) => offers(showsMonths ? yearOf(date) : date);
    const next = after(cursor);
    return (
      <IconButton
        theme={theme}
        variant="month"
        icon={direction < 0 ? "ChevronLeft" : "ChevronRight"}
        label={`${direction < 0 ? "Previous" : "Next"} ${showsMonths ? "year" : "month"}`}
        disabled={!offered(next)}
        onPress={() => {
          // Where the days on offer end this button goes off, which drops its focus onto the page.
          cursorTakesFocus.current = !offered(after(next));
          setCursor(dayIn(next));
        }}
      />
    );
  };

  return (
    <View onKeyDown={() => setHovered(null)} style={{ padding: space(2), gap: GAP.related }}>
      <View style={spread(0)}>
        {turnButton(-1)}
        <View accessibilityLiveRegion="polite">
          <Button
            theme={theme}
            variant="ghost"
            size="sm"
            label={title}
            expanded={showsMonths}
            after={
              <Icon
                name={showsMonths ? "ChevronUp" : "ChevronDown"}
                size={ICON["3.5"]}
                color={roles(theme).muted}
              />
            }
            onPress={() => showMonths(!showsMonths)}
          />
        </View>
        {turnButton(1)}
      </View>
      <View>
        {showsMonths ? null : (
          <View aria-hidden style={row(0, { paddingBottom: space(1) })}>
            {WEEKDAY_INITIALS.map((initials) => (
              <Text key={initials} style={[text.label, { flex: 1, textAlign: "center" }]}>
                {initials}
              </Text>
            ))}
          </View>
        )}
        <View
          ref={gridRef}
          role="group"
          aria-label={title}
          onKeyDown={onKeyDown}
          style={showsMonths && { height: DAYS_HEIGHT, justifyContent: "space-around" }}
        >
          {Array.from({ length: cells.length / columns }, (_, line) => (
            <View key={line} style={{ flexDirection: "row" }}>
              {cells
                .slice(line * columns, (line + 1) * columns)
                .map((date, index) =>
                  date === null ? (
                    <View key={index} style={{ flex: 1, height: CELL_HEIGHT }} />
                  ) : (
                    <DateCell
                      key={date}
                      theme={theme}
                      date={date}
                      shown={shown}
                      hovered={date === hovered}
                      disabled={!offers(date)}
                      tabbable={cursor.startsWith(date)}
                      onPress={() => pick(date)}
                      onHoverChange={(over) =>
                        setHovered((current) => (over ? date : current === date ? null : current))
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
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: GAP.related }}>
        <Button theme={theme} label="Cancel" variant="ghost" onPress={onCancel} />
        <Button theme={theme} label="Apply" onPress={() => onApply(shown)} />
      </View>
    </View>
  );
}
