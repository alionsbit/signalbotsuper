import { describe, expect, it } from "vitest";
import { buildLimitLegs, equalLimitVolumes, limitOrderType } from "../src/mt5/limits.js";

describe("mt5 limit legs", () => {
  it("splits equal volumes across N TPs", () => {
    expect(equalLimitVolumes(0.09, 3, 0.01)).toEqual([0.03, 0.03, 0.03]);
    expect(equalLimitVolumes(0.1, 4, 0.01)).toEqual([0.02, 0.02, 0.02, 0.04]);
  });

  it("builds one limit leg per TP with shared SL", () => {
    const legs = buildLimitLegs({
      side: "LONG",
      entry: 90000,
      takeProfits: [91000, 92000, 93000],
      stopLoss: 89000,
      totalLots: 0.03,
      volumeStep: 0.01,
    });
    expect(legs).toHaveLength(3);
    expect(legs.map((l) => l.takeProfit)).toEqual([91000, 92000, 93000]);
    expect(legs.every((l) => l.stopLoss === 89000)).toBe(true);
    expect(legs.every((l) => l.entry === 90000)).toBe(true);
    expect(legs.reduce((s, l) => s + l.volume, 0)).toBeCloseTo(0.03, 8);
  });

  it("maps side to limit order type", () => {
    expect(limitOrderType("LONG")).toBe("BUY_LIMIT");
    expect(limitOrderType("SHORT")).toBe("SELL_LIMIT");
  });
});
