import { describe, expect, it } from "vitest";
import { redactedPlaceholder, sensitiveParts } from "./redaction.js";

describe("redactedPlaceholder", () => {
  it.each([
    ["me@example.com", "bm@wgxgqxd.gm8"],
    ["first.last-x_y@mail.example.org", "3rh8c.pj3a-q_r@y87g.gmhp8qj.q6d"],
    ["Work@Example.com", "ju32b@857kqu2.jgr"],
    ["", ""],
  ])("hides %j as %j", (value, expected) => {
    expect(redactedPlaceholder(value)).toBe(expected);
  });
});

describe("sensitiveParts", () => {
  it("returns no parts for empty text", () => {
    expect(sensitiveParts("")).toEqual([]);
  });

  it.each(["Claude", "Codex (work)", "team @ work", "@handle"])(
    "keeps %j as one plain part",
    (text) => {
      expect(sensitiveParts(text)).toEqual([{ text, sensitive: false }]);
    },
  );

  it("marks a bare email as sensitive", () => {
    expect(sensitiveParts("me@x.com")).toEqual([{ text: "me@x.com", sensitive: true }]);
  });

  it("splits an email out of an account name", () => {
    expect(sensitiveParts("Claude (Me@X.com)")).toEqual([
      { text: "Claude (", sensitive: false },
      { text: "Me@X.com", sensitive: true },
      { text: ")", sensitive: false },
    ]);
  });

  it("splits an email out of a notice sentence", () => {
    expect(sensitiveParts("Claude (a@x.com): Login expired 2h ago. Sign in again.")).toEqual([
      { text: "Claude (", sensitive: false },
      { text: "a@x.com", sensitive: true },
      { text: "): Login expired 2h ago. Sign in again.", sensitive: false },
    ]);
  });
});
