import { describe, expect, it } from "vitest";
import {
  formatDepositFooter,
  formatPctOfDeposit,
  usdFromPips,
} from "../src/report/pnl.js";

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

describe("formatDepositFooter", () => {
  it("matches the VIP DM style", () => {
    const text = formatDepositFooter({
      dayUsd: 250,
      monthUsd: 3440,
      allTimeUsd: 244,
      startingBalanceUsd: 1000,
    });
    expect(text).toContain("1000$ баланс");
    expect(text).toContain("за день +25% к депо");
    expect(text).toContain("за месяц +344%");
    expect(text).toContain("за все время +24% к депо (+244$)");
  });
});

describe("formatPctOfDeposit", () => {
  it("formats signed percent", () => {
    expect(formatPctOfDeposit(250, 1000)).toBe("+25%");
    expect(formatPctOfDeposit(-10, 1000)).toBe("-1%");
  });
});
