import { describe, expect, it } from "vitest";
import { displaySourceUrl, UsageSourcesSettings } from "./usageSourcesSettings.js";

describe("usage source URLs", () => {
  it("rejects credentials embedded in a source URL", () => {
    const parsed = UsageSourcesSettings.safeParse({
      sources: [
        {
          id: "quota",
          kind: "http",
          label: "",
          url: "https://user:secret@example.com/quota",
          managementKey: "",
          enabled: true,
        },
      ],
    });
    expect(parsed.success).toBe(false);
  });

  it("hides credentials from a legacy stored URL", () => {
    const safe = displaySourceUrl("https://user:secret@example.com/quota?x=1");
    expect(safe).not.toContain("user");
    expect(safe).not.toContain("secret");
    expect(displaySourceUrl("https://example.com/quota")).toBe("https://example.com/quota");
  });
});
