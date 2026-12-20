/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { forwardRef, useImperativeHandle, type ComponentProps, type ReactNode } from "react";
import type { TextStyle } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawsSvgImages } from "./platform.js";
import { FilterMenu, SelectMenu, singleLineInputStyle } from "./ui.js";

class ReactNativeElement {
  focus(): void {}
}

const modalCaptures: { title: string; scrollable?: boolean }[] = [];
const scrollViewCaptures: { keyboardShouldPersistTaps?: string }[] = [];
const textInputCaptures: { underlineColorAndroid?: string; style?: TextStyle }[] = [];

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
    ({ title, open, children }: { title: string; open: boolean; children: ReactNode }) => {
      if (!open) return null;
      modalCaptures.push({ title });
      return (
        <div role="dialog" aria-label={title}>
          {children}
        </div>
      );
    },
    {
      Content: ({ scrollable, children }: { scrollable?: boolean; children: ReactNode }) => {
        const last = modalCaptures.at(-1);
        if (last) last.scrollable = scrollable;
        return <div>{children}</div>;
      },
    },
  );
  const ScrollView = ({ keyboardShouldPersistTaps, children }: { keyboardShouldPersistTaps?: string; children: ReactNode }) => {
    scrollViewCaptures.push({ keyboardShouldPersistTaps });
    return <div data-testid="sheet-scroll-view">{children}</div>;
  };
  const TextInput = ({ accessibilityLabel, value, underlineColorAndroid, style, onChangeText }: {
    accessibilityLabel?: string;
    value?: string;
    underlineColorAndroid?: string;
    style?: TextStyle;
    onChangeText?: (value: string) => void;
  }) => {
    textInputCaptures.push({ underlineColorAndroid, style });
    return (
      <input
        aria-label={accessibilityLabel}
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

const originalHTMLElement = globalThis.HTMLElement;

beforeEach(() => {
  modalCaptures.length = 0;
  scrollViewCaptures.length = 0;
  textInputCaptures.length = 0;
  Object.defineProperty(globalThis, "HTMLElement", {
    configurable: true,
    writable: true,
    value: ReactNativeElement,
  });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(globalThis, "HTMLElement", {
    configurable: true,
    writable: true,
    value: originalHTMLElement,
  });
});

describe("native mobile menus, Android text input, and SVG charts", () => {
  it("opens SelectMenu and FilterMenu in host Modal sheets with sheet-aware scrolling and Android-safe input styles", () => {
    const onSelect = vi.fn();
    const { unmount } = render(
      <SelectMenu
        theme={theme}
        label="Usage period"
        value="7d"
        options={[
          { value: "24h", label: "Past 24 hours" },
          { value: "7d", label: "7 days" },
        ]}
        onChange={onSelect}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Usage period" }));
    expect(screen.getByRole("dialog", { name: "Usage period" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Past 24 hours" }));
    expect(onSelect).toHaveBeenCalledWith("24h");
    unmount();

    render(
      <FilterMenu
        theme={theme}
        accessibilityLabel="Filter projects"
        label="All projects"
        searchable="Search projects"
        all={{ label: "All projects", checked: true, onPress: () => {} }}
        options={[
          { key: "alpha", label: "alpha", checked: true, onPress: () => {} },
          { key: "beta", label: "beta", checked: true, onPress: () => {} },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Filter projects" }));
    expect(modalCaptures.at(-1)?.scrollable).toBe(false);
    expect(scrollViewCaptures.at(-1)?.keyboardShouldPersistTaps).toBe("handled");
    expect(textInputCaptures.at(-1)?.underlineColorAndroid).toBe("transparent");

    fireEvent.change(screen.getByLabelText("Search projects"), { target: { value: "beta" } });
    expect(screen.queryByText("alpha")).toBeNull();
    expect(screen.getByText("beta")).toBeTruthy();

    expect(singleLineInputStyle(13, 18)).toEqual({
      fontSize: 13,
      paddingVertical: 0,
      includeFontPadding: false,
      textAlignVertical: "center",
    });
    expect(drawsSvgImages).toBe(true);
  });
});
