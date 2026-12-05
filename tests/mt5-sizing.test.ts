import { describe, expect, it } from "vitest";
import {
  lotsFromBalance,
  notionalFromBalance,
  normalizeLots,
  partialVolumes,
  rawLotsForNotional,
} from "../src/mt5/sizing.js";

describe("mt5 sizing", () => {
  it("uses 10% of balance as notional", () => {
    expect(notionalFromBalance(10_000)).toBe(1000);
    expect(notionalFromBalance(10_000, 0.1)).toBe(1000);
  });

  it("computes forex lots for ~10k balance", () => {
    // EURUSD ≈ 1.08, contract 100000 → raw ≈ 0.00926 → min 0.01
    const lots = lotsFromBalance({
      balance: 10_000,
      price: 1.08,
      constraints: {
        contractSize: 100_000,
        volumeMin: 0.01,
        volumeStep: 0.01,
        volumeMax: 100,
      },
    });
    expect(lots).toBe(0.01);
  });

  it("computes gold lots", () => {
    const raw = rawLotsForNotional(1000, 2650, 100);
    expect(raw).toBeCloseTo(0.003773, 5);
    const lots = normalizeLots(raw, {
      contractSize: 100,
      volumeMin: 0.01,
      volumeStep: 0.01,
      volumeMax: 100,
    });
    // Below min → clamped up to broker minimum.
    expect(lots).toBe(0.01);
  });

  it("computes BTC lots near 0.01", () => {
    const lots = lotsFromBalance({
      balance: 10_000,
      price: 90_000,
      constraints: {
        contractSize: 1,
        volumeMin: 0.01,
        volumeStep: 0.01,
        volumeMax: 50,
      },
    });
    expect(lots).toBe(0.01);
  });

  it("bumps BTC lots to N×min so 3 limit legs fit", () => {
    const lots = lotsFromBalance({
      balance: 10_000,
      price: 90_000,
      legCount: 3,
      constraints: {
        contractSize: 1,
        volumeMin: 0.01,
        volumeStep: 0.01,
        volumeMax: 50,
      },
    });
    expect(lots).toBe(0.03);
  });

  it("splits partial volumes for 3 and 4 TPs", () => {
    expect(partialVolumes(0.09, 3, 0.01)).toEqual([0.03, 0.03, 0.03]);
    expect(partialVolumes(0.08, 4, 0.01)).toEqual([0.02, 0.02, 0.02, 0.02]);
    const parts = partialVolumes(0.01, 3, 0.01);
    expect(parts.reduce((a, b) => a + b, 0)).toBeCloseTo(0.01, 8);
  });
});
