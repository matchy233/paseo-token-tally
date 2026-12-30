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
const savedRow: PriceDraft = { id: `model:${MODEL}`, model: MODEL, isNew: false, values: {} };
const automatic: PriceSettings = { priceOverrides: {}, modelAliases: {} };
const mapped: PriceSettings = { ...automatic, modelAliases: { [MODEL]: "other-model" } };
const priced: PriceSettings = {
  ...automatic,
  priceOverrides: {
    [MODEL]: {
      inputCostPerMillionTokens: 3,
      outputCostPerMillionTokens: 15,
      cacheReadCostPerMillionTokens: 0.3,
    },
  },
};
const errorsOn = (settings: PriceSettings, drafts: readonly PriceDraft[], machine: string) => [
  ...applyDrafts(settings, drafts, machine).errors.values(),
];

describe("custom model prices", () => {
  it("rejects underflowing tiny positive prices while accepting explicit zeros and small finite values", () => {
    const withInput = (input: string): PriceDraft[] => [
      {
        id: "new:0",
        model: MODEL,
        isNew: true,
        values: { inputCostPerMillionTokens: input, outputCostPerMillionTokens: "2" },
      },
    ];
    for (const bad of ["1e-400", "0.5e-400", "1,5e-999"]) {
      expect(errorsOn(automatic, withInput(bad), "laptop")).toEqual([
        "Use non-negative numbers for prices.",
      ]);
    }
    const inputs = [
      ["0", 0],
      ["0.00", 0],
      [".0", 0],
      ["0e5", 0],
      ["0.000e-400", 0],
      ["1e-300", 1e-300],
    ] as const;
    for (const [text, inputCostPerMillionTokens] of inputs) {
      const { next, errors } = applyDrafts(automatic, withInput(text), "laptop");
      expect(errors.size).toBe(0);
      expect(next.priceOverrides[MODEL]).toEqual({
        inputCostPerMillionTokens,
        outputCostPerMillionTokens: 2,
      });
    }
  });

  it("clears cache prices or mappings only on machines that have them, leaving automatic machines untouched", () => {
    const cacheCleared = [withPrice(savedRow, "cacheReadCostPerMillionTokens", "", "0.3")];
    expect(applyDrafts(priced, cacheCleared, "priced")).toEqual({
      errors: new Map(),
      next: {
        ...priced,
        priceOverrides: {
          [MODEL]: { inputCostPerMillionTokens: 3, outputCostPerMillionTokens: 15 },
        },
      },
    });
    const aliasCleared = [withAlias(savedRow, "", "other-model")];
    expect(applyDrafts(mapped, aliasCleared, "mapped")).toEqual({
      errors: new Map(),
      next: automatic,
    });
    for (const drafts of [cacheCleared, aliasCleared]) {
      const { next, errors } = applyDrafts(automatic, drafts, "automatic");
      expect(errors.size).toBe(0);
      expect(next).toBe(automatic);
    }
  });

  it("still requires an input price when typing a cache price on an automatic machine or clearing input on a custom machine", () => {
    const typedCache = [withPrice(savedRow, "cacheReadCostPerMillionTokens", "0.1", "")];
    expect(errorsOn(automatic, typedCache, "automatic")).toEqual([
      "Input is required on automatic.",
    ]);
    expect(errorsOn(priced, typedCache, "priced")).toEqual([]);

    const clearedInput = [withPrice(savedRow, "inputCostPerMillionTokens", "", "3")];
    expect(errorsOn(priced, clearedInput, "priced")).toEqual(["Input is required on priced."]);
  });

  it("does not lock Apply to on a Set price prefill row and retargets cleanly when switching machines", () => {
    const opened = initialDrafts(MODEL, automatic);
    expect(opened).toHaveLength(1);
    expect(locksMachine(opened)).toBe(false);

    const onPriced = retargetDrafts(opened, MODEL, priced);
    expect(onPriced).toEqual([]);
    expect(retargetDrafts(onPriced, MODEL, automatic)).toEqual(opened);

    const [row] = opened;
    const renamed = [{ ...row!, model: "renamed-model" }];
    expect(retargetDrafts(renamed, MODEL, null)).toEqual(renamed);
    expect(retargetDrafts(renamed, MODEL, automatic)).toEqual(renamed);

    expect(locksMachine([withPrice(row!, "inputCostPerMillionTokens", "1", "")])).toBe(true);
    expect(locksMachine([withAlias(row!, "other-model", "")])).toBe(true);
  });
});
