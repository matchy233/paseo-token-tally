/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { forwardRef, useImperativeHandle, type ComponentProps, type ReactNode } from "react";
import type { TextStyle } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawsSvgImages } from "./platform.js";
import { FilterMenu, SelectMenu, singleLineInputStyle } from "./ui.js";

/**
 * React Native 0.86 on Android and iOS sets the global `HTMLElement` to `ReactNativeElement`: host
 * refs are instances of it, yet it has no `addEventListener` or `querySelectorAll`.
 */
class ReactNativeElement {
  focus(): void {}
}

const modalCaptures: {
  title: string;
  onOpenChange: (open: boolean) => void;
  scrollable?: boolean;
}[] = [];

const scrollViewCaptures: {
  keyboardShouldPersistTaps?: string;
}[] = [];

const textInputCaptures: {
  accessibilityLabel?: string;
  underlineColorAndroid?: string;
  style?: TextStyle;
}[] = [];

vi.mock("react-native", async (importOriginal) => {
  const web = await importOriginal<typeof import("react-native")>();
  const Pressable = forwardRef<unknown, ComponentProps<typeof web.Pressable>>(
    function NativePressable(props, ref) {
      useImperativeHandle(ref, () => new ReactNativeElement());
      return <web.Pressable {...props} />;
    },
  );
  const View = forwardRef<unknown, ComponentProps<typeof web.View>>(function NativeView(props, ref) {
    useImperativeHandle(ref, () => new ReactNativeElement());
    return <web.View {...props} />;
  });
  return { ...web, Platform: { ...web.Platform, OS: "android" }, Pressable, View };
});

vi.mock("@getpaseo/plugin/client/ui", () => {
  const Modal = Object.assign(
    ({
      title,
      open,
      onOpenChange,
      children,
    }: {
      readonly title: string;
      readonly open: boolean;
      readonly onOpenChange: (open: boolean) => void;
      readonly children: ReactNode;
    }) => {
      if (!open) return null;
      modalCaptures.push({ title, onOpenChange });
      return (
        <div role="dialog" aria-label={title}>
          <button type="button" onClick={() => onOpenChange(false)}>
            Dismiss modal
          </button>
          {children}
        </div>
      );
    },
    {
      Content: ({
        scrollable,
        children,
      }: {
        readonly scrollable?: boolean;
        readonly children: ReactNode;
      }) => {
        const last = modalCaptures.at(-1);
        if (last) last.scrollable = scrollable;
        return <div>{children}</div>;
      },
    },
  );

  const ScrollView = ({
    keyboardShouldPersistTaps,
    children,
  }: {
    readonly keyboardShouldPersistTaps?: string;
    readonly children: ReactNode;
  }) => {
    scrollViewCaptures.push({ keyboardShouldPersistTaps });
    return <div data-testid="sheet-scroll-view">{children}</div>;
  };

  const TextInput = ({
    accessibilityLabel,
    value,
    placeholder,
    underlineColorAndroid,
    style,
    onChangeText,
  }: {
    readonly accessibilityLabel?: string;
    readonly value?: string;
    readonly placeholder?: string;
    readonly underlineColorAndroid?: string;
    readonly style?: TextStyle;
    readonly onChangeText?: (value: string) => void;
  }) => {
    textInputCaptures.push({ accessibilityLabel, underlineColorAndroid, style });
    return (
      <input
        aria-label={accessibilityLabel}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChangeText?.(event.target.value)}
      />
    );
  };

  return { Icon: () => null, Modal, ScrollView, TextInput };
});

const theme: PluginTheme = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f5f5f5",
    surface2: "#e8e8e8",
    border: "#d0d0d0",
    foreground: "#111111",
    foregroundMuted: "#666666",
    accent: "#6b4ce6",
    accentForeground: "#ffffff",
    statusSuccess: "#15803d",
    statusWarning: "#b45309",
    statusDanger: "#b91c1c",
  },
};

const PERIODS = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
] as const;

describe("Menus and single-line inputs on Android", () => {
  beforeEach(() => {
    vi.stubGlobal("HTMLElement", ReactNativeElement);
    modalCaptures.length = 0;
    scrollViewCaptures.length = 0;
    textInputCaptures.length = 0;
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("opens SelectMenu in a host Modal and picks a period although native refs pass `instanceof HTMLElement`", () => {
    const onChange = vi.fn();
    render(
      <SelectMenu theme={theme} label="Usage period" options={PERIODS} value="7d" onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Usage period" }));
    expect(screen.getByRole("dialog", { name: "Usage period" })).toBeTruthy();
    expect(modalCaptures.at(-1)?.scrollable).toBe(true);

    fireEvent.click(screen.getByRole("menuitem", { name: "30 days" }));

    expect(onChange).toHaveBeenCalledWith("30d");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens FilterMenu in a host Modal with a sheet-aware ScrollView and Android-safe search input", () => {
    const toggleAll = vi.fn();
    const toggleAlpha = vi.fn();
    const toggleTally = vi.fn();

    render(
      <FilterMenu
        theme={theme}
        label="All projects"
        accessibilityLabel="Filter projects"
        searchable="Search projects"
        all={{ label: "All projects", checked: true, onPress: toggleAll }}
        options={[
          { key: "alpha", label: "alpha", checked: true, onPress: toggleAlpha },
          { key: "tally", label: "paseo-token-tally", checked: true, onPress: toggleTally },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Filter projects" }));
    expect(screen.getByRole("dialog", { name: "Filter projects" })).toBeTruthy();
    expect(modalCaptures.at(-1)?.scrollable).toBe(false);
    expect(scrollViewCaptures.at(-1)?.keyboardShouldPersistTaps).toBe("handled");

    const searchCapture = textInputCaptures.at(-1);
    expect(searchCapture?.accessibilityLabel).toBe("Search projects");
    expect(searchCapture?.underlineColorAndroid).toBe("transparent");
    expect(searchCapture?.style?.paddingVertical).toBe(0);
    expect(searchCapture?.style?.paddingHorizontal).toBe(0);
    expect(searchCapture?.style?.textAlignVertical).toBe("center");
    expect(searchCapture?.style?.includeFontPadding).toBe(false);
    expect(searchCapture?.style?.lineHeight).toBeUndefined();

    fireEvent.change(screen.getByLabelText("Search projects"), { target: { value: "tally" } });
    expect(screen.queryByRole("checkbox", { name: "alpha" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "paseo-token-tally" })).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: "paseo-token-tally" }));
    expect(toggleTally).toHaveBeenCalledOnce();
    expect(screen.getByRole("dialog", { name: "Filter projects" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss modal" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("clears Android vertical and font padding without setting lineHeight in singleLineInputStyle", () => {
    const style = singleLineInputStyle(14, 26);
    expect(style).toEqual({
      fontSize: 14,
      paddingVertical: 0,
      textAlignVertical: "center",
      includeFontPadding: false,
    });
  });

  it("enables SVG charts on Android via host Icon SvgXml", () => {
    expect(drawsSvgImages).toBe(true);
  });
});
