import { describe, expect, it } from "vitest";
import {
  formatDepositFooter,
  formatPctOfDeposit,
  usdFromPips,
} from "../src/report/pnl.js";
import { effectiveUsdPnl } from "../src/report/stats.js";

describe("usdFromPips", () => {
  it("maps full SL distance to 1R risk dollars", () => {
    // BTC: pip=1, entry 43094, SL 42189 → 905 pips = 1R
    // 849 pips ≈ 0.938R × $10 (1% of 1000) ≈ $9.38
    const usd = usdFromPips({
      totalPips: 849,
      entry: 43094,
      stopLoss: 42189,
      symbol: "BTCUSD",
      startingBalanceUsd: 1000,
      riskPercentPerSignal: 1,
    });
    expect(usd).toBeCloseTo((849 / 905) * 10, 5);
  });

  it("returns 0 for zero SL distance", () => {
    expect(
      usdFromPips({
        totalPips: 10,
        entry: 100,
        stopLoss: 100,
        symbol: "BTCUSD",
        startingBalanceUsd: 1000,
        riskPercentPerSignal: 1,
      }),
    ).toBe(0);
  });
});

describe("effectiveUsdPnl", () => {
  it("recomputes when closed pips exist but usd_pnl is 0", () => {
    const usd = effectiveUsdPnl({
      totalPips: 849,
      usdPnl: 0,
      stillOpen: 0,
      entry: 43094,
      stopLoss: 42189,
      symbol: "BTCUSD",
      startingBalanceUsd: 1000,
      riskPercentPerSignal: 1,
    });
    expect(usd).toBeCloseTo((849 / 905) * 10, 5);
  });

  it("keeps stored usd when already set", () => {
    expect(
      effectiveUsdPnl({
        totalPips: 849,
        usdPnl: 12.5,
        stillOpen: false,
        entry: 43094,
        stopLoss: 42189,
        symbol: "BTCUSD",
        startingBalanceUsd: 1000,
        riskPercentPerSignal: 1,
      }),
    ).toBe(12.5);
  });
});

describe("formatDepositFooter", () => {
  it("matches VIP account block labels", () => {
    const text = formatDepositFooter({
      dayUsd: 250,
      monthUsd: 3440,
      allTimeUsd: 244,
      startingBalanceUsd: 1000,
    });
    expect(text).toContain("Баланс:      $1,244");
    expect(text).toContain("За день:     +25.00% (+$250)");
    expect(text).toContain("За месяц:    +344.00%");
    expect(text).toContain("За всё время: +24.40% (+$244)");
  });
});

describe("formatPctOfDeposit", () => {
  it("formats signed percent", () => {
    expect(formatPctOfDeposit(250, 1000)).toBe("+25%");
    expect(formatPctOfDeposit(-10, 1000)).toBe("-1%");
  });
});
