// Component tests render outside the host, which is what supplies the app's translation runtime, so
// they resolve every message in English through the same resource the plugin ships.
import { vi } from "vitest";
import { english } from "../translations.js";

vi.mock("@getpaseo/plugin/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@getpaseo/plugin/client")>();
  return { ...actual, useTranslation: () => ({ locale: "en", t: english }) };
});
