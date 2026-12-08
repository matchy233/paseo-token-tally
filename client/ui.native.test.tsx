/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { forwardRef, useImperativeHandle, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SelectMenu } from "./ui.js";

/**
 * React Native 0.86 on Android and iOS sets the global `HTMLElement` to `ReactNativeElement`: host
 * refs are instances of it, yet it has no `addEventListener` or `querySelectorAll`.
 */
class ReactNativeElement {
  focus(): void {}
}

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

vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: () => null, TextInput: () => null }));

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

describe("SelectMenu on Android", () => {
  beforeEach(() => {
    vi.stubGlobal("HTMLElement", ReactNativeElement);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("opens and picks a period although native refs pass `instanceof HTMLElement`", () => {
    const onChange = vi.fn();
    render(
      <SelectMenu theme={theme} label="Usage period" options={PERIODS} value="7d" onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Usage period" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "30 days" }));

    expect(onChange).toHaveBeenCalledWith("30d");
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
