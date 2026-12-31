/** @vitest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { type ComponentType, forwardRef, useImperativeHandle } from "react";
import { expect, it, vi } from "vitest";
import { FilterMenu, SelectMenu } from "./menu.js";
import { hides, press, shows } from "./screen.fixtures.js";
import { theme } from "./theme.fixtures.js";
import { singleLineInputStyle } from "./ui.js";

/** What a ref holds in React Native: no element of a page, so nothing to measure. */
class NativeElement {
  focus(): void {}
}

vi.mock("react-native", async (importOriginal) => {
  const web = await importOriginal<typeof import("react-native")>();
  const native = <Props extends object>(Component: ComponentType<Props>) =>
    forwardRef<unknown, Props>(function Native(props, ref) {
      useImperativeHandle(ref, () => new NativeElement());
      return <Component {...(props as Props)} />;
    });
  return {
    ...web,
    Platform: { ...web.Platform, OS: "android" },
    Pressable: native(web.Pressable),
    View: native(web.View),
  };
});

it("opens menus in Paseo's sheets on a phone and filters them there", () => {
  vi.stubGlobal("HTMLElement", NativeElement);
  const onSelect = vi.fn();
  render(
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
  press("button", "Usage period");
  screen.getByRole("dialog", { name: "Usage period" });
  press("menuitem", "Past 24 hours");
  expect(onSelect).toHaveBeenCalledWith("24h");

  const option = { checked: true, onPress: () => {} };
  render(
    <FilterMenu
      theme={theme}
      accessibilityLabel="Filter projects"
      label="All projects"
      searchable="Search projects"
      all={{ label: "All projects", ...option }}
      options={["alpha", "beta"].map((name) => ({ key: name, label: name, ...option }))}
    />,
  );
  press("button", "Filter projects");
  const sheet = screen.getByRole("dialog", { name: "Filter projects" });
  const read = (name: string) =>
    sheet.querySelector(`[data-${name}]`)?.getAttribute(`data-${name}`);
  // The list scrolls inside the sheet, below the search, and takes taps while the keyboard is up.
  expect([read("scrollable"), read("taps"), read("underline")]).toEqual([
    "false",
    "handled",
    "transparent",
  ]);
  fireEvent.change(screen.getByLabelText("Search projects"), { target: { value: "beta" } });
  hides("alpha");
  shows("beta");
  // Android pads and aligns text on its own unless told not to.
  expect(singleLineInputStyle(13, 18)).toEqual({
    fontSize: 13,
    paddingVertical: 0,
    includeFontPadding: false,
    textAlignVertical: "center",
  });
});
