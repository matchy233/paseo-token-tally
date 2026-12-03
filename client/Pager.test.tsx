/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Pager } from "./Pager.js";
import { paginate, PERIOD_30D_PAGE_SIZES } from "./pagination.js";

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
}));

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

afterEach(cleanup);

describe("Pager", () => {
  it("renders nothing when total rows do not exceed 5", () => {
    const slice = paginate([1, 2, 3, 4, 5], 1, 5);
    const { container } = render(
      <Pager
        theme={theme}
        page={1}
        slice={slice}
        pageSize={5}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );
    expect(container.textContent).toBe("");
  });

  it("renders 5/10/20/50/All options when total is 6 and handles size and page changes", () => {
    const onPageChange = vi.fn();
    const onPageSizeChange = vi.fn();
    const slice = paginate([1, 2, 3, 4, 5, 6], 1, 5);
    render(
      <Pager
        theme={theme}
        page={1}
        slice={slice}
        pageSize={5}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />,
    );

    expect(screen.getByText("Showing 1\u20135 of 6")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "5" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "10" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "20" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "50" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "All" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "20" }));
    expect(onPageSizeChange).toHaveBeenCalledWith(20);

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(onPageChange).toHaveBeenCalledWith(2);

    const prev = screen.getByRole("button", { name: "Previous page" });
    expect(prev.getAttribute("aria-disabled")).toBe("true");
  });

  it("clamps a stale out-of-range page back to the slice page", () => {
    const onPageChange = vi.fn();
    const slice = paginate([1, 2, 3, 4, 5, 6], 5, 5);
    render(
      <Pager
        theme={theme}
        page={5}
        slice={slice}
        pageSize={5}
        onPageChange={onPageChange}
        onPageSizeChange={vi.fn()}
      />,
    );
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it("restricts page-size tabs when options are passed and highlights All for unsupported sizes", () => {
    const slice = paginate(Array.from({ length: 12 }, (_, i) => i), 1, "all");
    render(
      <Pager
        theme={theme}
        page={1}
        slice={slice}
        pageSize={20}
        options={PERIOD_30D_PAGE_SIZES}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("tab", { name: "5" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "10" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "20" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "50" })).toBeNull();
    expect(screen.getByRole("tab", { name: "All" }).getAttribute("aria-selected")).toBe("true");
  });
});
