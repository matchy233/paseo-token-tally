import { act, fireEvent, screen } from "@testing-library/react";
import { expect, onTestFinished, vi } from "vitest";

type Name = string | RegExp;

export function shows(...texts: Name[]) {
  for (const text of texts) screen.getByText(text);
}

export function hides(...texts: Name[]) {
  for (const text of texts) expect(screen.queryAllByText(text), String(text)).toEqual([]);
}

export const press = (role: string, name: Name) =>
  fireEvent.click(screen.getByRole(role, { name }));

export const isSelected = (tab: string) =>
  screen.getByRole("tab", { name: tab }).getAttribute("aria-selected") === "true";

export const moveMouse = (over: Element, clientX: number) =>
  fireEvent.pointerMove(over, { pointerType: "mouse", clientX, clientY: 100 });

const observers: { report: ResizeObserverCallback; targets: Set<Element> }[] = [];

class FakeResizeObserver implements ResizeObserver {
  readonly #targets = new Set<Element>();
  constructor(report: ResizeObserverCallback) {
    observers.push({ report, targets: this.#targets });
  }
  observe(target: Element) {
    this.#targets.add(target);
  }
  unobserve(target: Element) {
    this.#targets.delete(target);
  }
  disconnect() {
    this.#targets.clear();
  }
}

/** Gives every element one box until the test ends. The answer reports it to `onLayout`. */
export function mockLayout(width: number, height = 224, left = 0, top = 0) {
  // React Native Web keeps the first observer it creates, so this one stays.
  globalThis.ResizeObserver = FakeResizeObserver;
  const rect = { x: left, y: top, left, top, right: left + width, bottom: top + height };
  const { prototype } = HTMLElement;
  vi.spyOn(prototype, "offsetWidth", "get").mockReturnValue(width);
  vi.spyOn(prototype, "offsetHeight", "get").mockReturnValue(height);
  vi.spyOn(prototype, "getBoundingClientRect").mockReturnValue({
    ...rect,
    width,
    height,
    toJSON: () => rect,
  });
  onTestFinished(() => void vi.restoreAllMocks());
  return () =>
    act(async () => {
      for (const { report, targets } of observers) {
        const entries = Array.from(targets, (target) => ({ target }) as ResizeObserverEntry);
        if (entries.length > 0) report(entries, {} as ResizeObserver);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

/** One reset of each kind on a month of history: its line, its label and the legend. */
export function expectResetReasons(prefix: "" | "plan-") {
  const colors = ["scheduled-8", "rebound-28", "credit_redeemed-48"].map(
    (line) => getComputedStyle(screen.getByTestId(`${prefix}reset-line-${line}`)).borderLeftColor,
  );
  expect(colors).toEqual(["rgb(102, 102, 102)", "rgb(21, 128, 61)", "rgb(107, 76, 230)"]);
  shows("Reset", "Bonus", "Credit");
  expect(screen.getByTestId(`${prefix}reset-reason-legend`).textContent).toBe(
    "Scheduled resetProvider / early resetReset credit",
  );
}

/** A promise the test settles. */
export function deferred<Value = void>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((settle) => (resolve = settle));
  return { promise, resolve };
}
