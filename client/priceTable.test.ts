import { describe, expect, it } from "vitest";
import type { PriceSettings } from "../shared/priceSettings.js";
import { parsePriceForm, priceForm } from "./priceForm.js";
import {
  editAlias,
  editCell,
  initialDrafts,
  locksTargets,
  retargetDrafts,
  type PriceDraft,
  type TableTarget,
  tableChanges,
  tableErrors,
} from "./priceTable.js";

const MODEL = "example-model";
const machine = (serverId: string, settings: Partial<PriceSettings> = {}): TableTarget => ({
  serverId,
  label: serverId,
  settings: { priceOverrides: {}, modelAliases: {}, ...settings },
  unavailable: null,
});
const savedRow: PriceDraft = { id: `saved:${MODEL}`, model: MODEL, isNew: false, values: {} };

describe("price form & multi-machine price table", () => {
  it("rejects underflowing tiny positive prices while accepting explicit zeros and small finite values", () => {
    const withInput = (input: string) => ({
      ...priceForm(MODEL),
      inputCostPerMillionTokens: input,
      outputCostPerMillionTokens: "2",
    });
    for (const bad of ["1e-400", "0.5e-400", "1,5e-999"]) {
      expect(parsePriceForm(withInput(bad))).toEqual({
        ok: false,
        errors: { inputCostPerMillionTokens: "invalid" },
      });
    }
    for (const zero of ["0", "0.00", ".0", "0e5", "0.000e-400"]) {
      expect(parsePriceForm(withInput(zero))).toMatchObject({
        ok: true,
        price: { inputCostPerMillionTokens: 0 },
      });
    }
    expect(parsePriceForm(withInput("1e-300"))).toMatchObject({
      ok: true,
      price: { inputCostPerMillionTokens: 1e-300 },
    });
  });

  const priced = machine("priced", {
    priceOverrides: {
      [MODEL]: {
        inputCostPerMillionTokens: 3,
        outputCostPerMillionTokens: 15,
        cacheReadCostPerMillionTokens: 0.3,
      },
    },
  });
  const mapped = machine("mapped", { modelAliases: { [MODEL]: "other-model" } });
  const automatic = machine("automatic");

  it("clears cache prices or mappings only on machines that have them, leaving automatic machines untouched", () => {
    const cacheCleared = editCell(
      [],
      [priced, automatic],
      savedRow,
      "cacheReadCostPerMillionTokens",
      "",
    );
    expect(tableErrors([priced, automatic], cacheCleared)).toEqual(new Map());
    expect(tableChanges(priced, cacheCleared).changes).toEqual([
      {
        model: MODEL,
        price: { inputCostPerMillionTokens: 3, outputCostPerMillionTokens: 15 },
      },
    ]);
    expect(tableChanges(automatic, cacheCleared).changes).toEqual([]);

    const aliasCleared = editAlias([], [mapped, automatic], savedRow, "");
    expect(tableErrors([mapped, automatic], aliasCleared)).toEqual(new Map());
    expect(tableChanges(mapped, aliasCleared).changes).toEqual([{ model: MODEL, alias: null }]);
    expect(tableChanges(automatic, aliasCleared).changes).toEqual([]);
  });

  it("still requires an input price when typing a cache price on an automatic machine or clearing input on a custom machine", () => {
    const typedCache = editCell(
      [],
      [priced, automatic],
      savedRow,
      "cacheReadCostPerMillionTokens",
      "0.1",
    );
    expect([...tableErrors([priced, automatic], typedCache).values()]).toEqual([
      "Input is required on automatic.",
    ]);

    const clearedInput = editCell([], [priced], savedRow, "inputCostPerMillionTokens", "");
    expect([...tableErrors([priced], clearedInput).values()]).toEqual([
      "Input is required on priced.",
    ]);
  });

  it("does not lock Apply to on a Set price prefill row and retargets cleanly when switching machines", () => {
    const opened = initialDrafts(MODEL, [automatic]);
    expect(opened).toHaveLength(1);
    expect(locksTargets(opened)).toBe(false);

    const onPriced = retargetDrafts(opened, MODEL, [priced]);
    expect(onPriced).toEqual([]);
    expect(retargetDrafts(onPriced, MODEL, [automatic])).toEqual(opened);

    expect(
      locksTargets(editCell(opened, [automatic], opened[0]!, "inputCostPerMillionTokens", "1")),
    ).toBe(true);
    expect(locksTargets(editAlias(opened, [automatic], opened[0]!, "other-model"))).toBe(true);
  });
});
