/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShareBar } from "./ShareBar.js";

vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: () => null, TextInput: () => null }));

const theme = {
  colors: { foreground: "#111111", foregroundMuted: "#666666" },
} as unknown as PluginTheme;

afterEach(cleanup);

function barGrowth(container: HTMLElement): number[] {
  const bar = container.querySelector('[aria-hidden="true"]')!;
  return Array.from(bar.children, (segment) =>
    Number(getComputedStyle(segment as HTMLElement).flexGrow),
  );
}

describe("ShareBar", () => {
  it("fills the whole track when the segments add up to less than one", () => {
    const { container } = render(
      <ShareBar
        theme={theme}
        title="Cost by type"
        segments={[
          { label: "Input", value: 0.15, ink: 0.6 },
          { label: "Output", value: 0.1, ink: 1 },
          { label: "Cache read", value: 0, ink: 0.3 },
        ]}
        format={(value) => value.toFixed(2)}
      />,
    );

    const growth = barGrowth(container);
    expect(growth).toHaveLength(2);
    expect(growth[0]).toBeCloseTo(60);
    expect(growth[1]).toBeCloseTo(40);
  });
});
