import type { PluginTheme } from "@getpaseo/plugin";
import { useEffect, useRef } from "react";
import { View } from "react-native";
import { DateRangePicker } from "./DateRangePicker.js";
import { webDocument, webElement } from "./dom.js";
import { formatDayRange } from "./format.js";
import { space } from "./scale.js";
import { PopupSurface, Segmented, SelectMenu, usePopup } from "./ui.js";
import {
  addDays,
  type DayRange,
  localDay,
  type PresetRange,
  RANGE_OPTIONS,
  rangeDays,
  type UsageRange,
} from "./window.js";

/** One line of the chart is an image of about 36 bytes a day, and Paseo's limit is 64 KiB. */
const MAX_DAYS_BACK = 3 * 365;
const LABEL = "Usage period";

function DaysPopup({
  theme,
  value,
  today,
  onApply,
  onClose,
}: {
  readonly theme: PluginTheme;
  readonly value: DayRange;
  readonly today: string;
  readonly onApply: (days: DayRange) => void;
  readonly onClose: () => void;
}) {
  const surfaceRef = useRef<View>(null);
  const opener = useRef(webElement(webDocument()?.activeElement));
  useEffect(() => {
    const page = webDocument();
    return () => {
      // The focused day left the page with the popup; a press elsewhere has taken focus already.
      if (page && page.activeElement === page.body) opener.current?.focus();
    };
  }, []);
  return (
    <PopupSurface
      theme={theme}
      label="Custom period"
      role="dialog"
      align="end"
      minWidth={space(8) * 7 + space(6)}
      surfaceRef={surfaceRef}
      onClose={onClose}
    >
      <DateRangePicker
        theme={theme}
        value={value}
        min={addDays(today, -MAX_DAYS_BACK)}
        max={today}
        onApply={onApply}
        onCancel={onClose}
      />
    </PopupSurface>
  );
}

/** The fixed periods and one of chosen days; `compact` puts them in a menu. */
export function UsageRangeControl({
  theme,
  compact,
  value,
  remembered,
  timeZone,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly value: UsageRange;
  /** The days chosen last, for the calendar to open on while a fixed period is shown. */
  readonly remembered: DayRange | null;
  readonly timeZone: string;
  readonly onChange: (range: UsageRange) => void;
}) {
  const { open, setOpen, close, containerRef } = usePopup();
  const now = new Date();
  const today = localDay(now, timeZone);
  const custom = typeof value !== "string";
  const Options = compact ? SelectMenu : Segmented;
  return (
    <View ref={containerRef} style={{ zIndex: open ? 60 : undefined, flexShrink: 1, minWidth: 0 }}>
      <Options<PresetRange | "custom">
        theme={theme}
        label={LABEL}
        options={[
          ...RANGE_OPTIONS,
          { value: "custom", label: custom ? formatDayRange(value, today) : "Custom" },
        ]}
        value={custom ? "custom" : value}
        onChange={(next) => {
          if (next === "custom") {
            setOpen((wasOpen) => !wasOpen);
            return;
          }
          setOpen(false);
          onChange(next);
        }}
      />
      {open ? (
        <DaysPopup
          theme={theme}
          value={custom ? value : (remembered ?? rangeDays(value, now, timeZone))}
          today={today}
          onApply={(days) => {
            setOpen(false);
            onChange(days);
          }}
          onClose={close}
        />
      ) : null}
    </View>
  );
}
