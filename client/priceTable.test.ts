import { describe, expect, it } from "vitest";
import type { PriceSettings } from "../shared/priceSettings.js";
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

describe("price table across machines", () => {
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

  it("clears cache prices on the machine that has them and leaves an automatic one alone", () => {
    const selected = [priced, automatic];
    const drafts = editCell([], selected, savedRow, "cacheReadCostPerMillionTokens", "");

    expect(tableErrors(selected, drafts)).toEqual(new Map());
    expect(tableChanges(priced, drafts).changes).toEqual([
      {
        model: MODEL,
        price: { inputCostPerMillionTokens: 3, outputCostPerMillionTokens: 15 },
      },
    ]);
    expect(tableChanges(automatic, drafts).changes).toEqual([]);
  });

  it("clears a mapping on the machine that has it and leaves an automatic one alone", () => {
    const selected = [mapped, automatic];
    const drafts = editAlias([], selected, savedRow, "");

    expect(tableErrors(selected, drafts)).toEqual(new Map());
    expect(tableChanges(mapped, drafts).changes).toEqual([{ model: MODEL, alias: null }]);
    expect(tableChanges(automatic, drafts).changes).toEqual([]);
  });

  it("still asks for the input price when a typed cache price lands on an automatic machine", () => {
    const selected = [priced, automatic];
    const drafts = editCell([], selected, savedRow, "cacheReadCostPerMillionTokens", "0.1");

    expect([...tableErrors(selected, drafts).values()]).toEqual([
      "Input is required on automatic.",
    ]);
  });

  it("still asks for the input price when it is cleared on the machine that has one", () => {
    const drafts = editCell([], [priced], savedRow, "inputCostPerMillionTokens", "");

    expect([...tableErrors([priced], drafts).values()]).toEqual(["Input is required on priced."]);
  });

  it("keeps a new row that names only a model from saving", () => {
    const drafts: PriceDraft[] = [{ id: "new:0", model: MODEL, isNew: true, values: {} }];

    expect([...tableErrors([automatic], drafts).values()]).toEqual([
      "Input is required on automatic.",
    ]);
  });
});

describe("price table opened from a model's Set price", () => {
  const priced = machine("priced", {
    priceOverrides: { [MODEL]: { inputCostPerMillionTokens: 3, outputCostPerMillionTokens: 15 } },
  });
  const automatic = machine("automatic");

  it("lets the machines change while the new row names only the model", () => {
    const drafts = initialDrafts(MODEL, [automatic]);

    expect(drafts).toHaveLength(1);
    expect(locksTargets(drafts)).toBe(false);
  });

  it("locks the machines once the new row has a price or a mapping", () => {
    const [row] = initialDrafts(MODEL, [automatic]);

    expect(locksTargets(editCell([row!], [automatic], row!, "inputCostPerMillionTokens", "1"))).toBe(
      true,
    );
    expect(locksTargets(editAlias([row!], [automatic], row!, "other-model"))).toBe(true);
    expect(locksTargets(editCell([], [priced], savedRow, "inputCostPerMillionTokens", "4"))).toBe(
      true,
    );
  });

  it("drops the new row on a machine that already lists the model and brings it back after", () => {
    const opened = initialDrafts(MODEL, [automatic]);
    const onPriced = retargetDrafts(opened, MODEL, [priced]);

    expect(onPriced).toEqual([]);
    expect(retargetDrafts(onPriced, MODEL, [automatic])).toEqual(opened);
  });

  it("keeps rows with typed prices and other models when the machines change", () => {
    const typed: PriceDraft = {
      id: "new:0",
      model: MODEL,
      isNew: true,
      values: { inputCostPerMillionTokens: "1" },
    };
    const other: PriceDraft = { id: "new:1", model: "other-model", isNew: true, values: {} };

    expect(retargetDrafts([typed, other], MODEL, [priced])).toEqual([typed, other]);
    expect(retargetDrafts([other], undefined, [automatic])).toEqual([other]);
  });
});
