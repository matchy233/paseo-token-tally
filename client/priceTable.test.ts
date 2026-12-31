import { describe, expect, it } from "vitest";
import type { PriceSettings } from "../shared/priceSettings.js";
import {
  applyDrafts,
  initialDrafts,
  locksMachine,
  type PriceDraft,
  retargetDrafts,
  withAlias,
  withPrice,
} from "./priceTable.js";

const MODEL = "example-model";
const saved: PriceDraft = { id: `model:${MODEL}`, model: MODEL, isNew: false, values: {} };
const automatic: PriceSettings = { priceOverrides: {}, modelAliases: {} };
const mapped: PriceSettings = { ...automatic, modelAliases: { [MODEL]: "other-model" } };
const inAndOut = { inputCostPerMillionTokens: 3, outputCostPerMillionTokens: 15 };
const priced: PriceSettings = {
  ...automatic,
  priceOverrides: { [MODEL]: { ...inAndOut, cacheReadCostPerMillionTokens: 0.3 } },
};

/** What saving `drafts` over `settings` stores, or the texts that say why it cannot. */
function save(settings: PriceSettings, ...drafts: PriceDraft[]) {
  const { next, errors } = applyDrafts(settings, drafts, "laptop");
  return errors.size > 0 ? [...errors.values()] : next;
}

describe("custom model prices", () => {
  const withInput = (input: string): PriceDraft => ({
    id: "new:0",
    model: MODEL,
    isNew: true,
    values: { inputCostPerMillionTokens: input, outputCostPerMillionTokens: "2" },
  });

  it.each(["1e-400", "0.5e-400", "1,5e-999"])("refuse %s, which would become zero", (input) => {
    expect(save(automatic, withInput(input))).toEqual(["Use non-negative numbers for prices."]);
  });

  it.each([
    ["0", 0],
    ["0.00", 0],
    [".0", 0],
    ["0e5", 0],
    ["0.000e-400", 0],
    ["1e-300", 1e-300],
  ])("take %s", (input, inputCostPerMillionTokens) => {
    const prices = { inputCostPerMillionTokens, outputCostPerMillionTokens: 2 };
    expect(save(automatic, withInput(input))).toEqual({
      ...automatic,
      priceOverrides: { [MODEL]: prices },
    });
  });

  it("are cleared where they are set and leave a machine with automatic prices alone", () => {
    const noCache = withPrice(saved, "cacheReadCostPerMillionTokens", "", "0.3");
    expect(save(priced, noCache)).toEqual({ ...priced, priceOverrides: { [MODEL]: inAndOut } });
    const noAlias = withAlias(saved, "", "other-model");
    expect(save(mapped, noAlias)).toEqual(automatic);
    expect(save(automatic, noCache)).toBe(automatic);
    expect(save(automatic, noAlias)).toBe(automatic);
  });

  it("need an input price beside any other", () => {
    const cache = withPrice(saved, "cacheReadCostPerMillionTokens", "0.1", "");
    expect(save(automatic, cache)).toEqual(["Input is required on laptop."]);
    expect(save(priced, cache)).toMatchObject({
      priceOverrides: { [MODEL]: { ...inAndOut, cacheReadCostPerMillionTokens: 0.1 } },
    });
    const noInput = withPrice(saved, "inputCostPerMillionTokens", "", "3");
    expect(save(priced, noInput)).toEqual(["Input is required on laptop."]);
  });

  it("follow the machine they are for until something was typed", () => {
    const opened = initialDrafts(MODEL, automatic);
    const [row] = opened;
    expect(opened).toHaveLength(1);
    expect(retargetDrafts(opened, MODEL, priced)).toEqual([]);
    expect(retargetDrafts([], MODEL, automatic)).toEqual(opened);
    const renamed = [{ ...row!, model: "renamed-model" }];
    expect(retargetDrafts(renamed, MODEL, null)).toEqual(renamed);
    expect(retargetDrafts(renamed, MODEL, automatic)).toEqual(renamed);

    expect(locksMachine(opened)).toBe(false);
    expect(locksMachine([withPrice(row!, "inputCostPerMillionTokens", "1", "")])).toBe(true);
    expect(locksMachine([withAlias(row!, "other-model", "")])).toBe(true);
  });
});
