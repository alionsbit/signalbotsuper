import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  canonicalizeSymbol,
  inferSideFromLevels,
  parseSignal,
  tpWeights,
} from "../src/parse/signal.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

describe("parseSignal", () => {
  it("parses gold fixture; side SHORT inferred from TPs below entry", () => {
    const text = readFileSync(join(fixtures, "sample-short.txt"), "utf8");
    const parsed = parseSignal(text);
    expect(parsed).not.toBeNull();
    expect(parsed!.side).toBe("SHORT");
    expect(parsed!.symbol).toBe("XAUUSD");
    expect(parsed!.entry).toBe(3649.85);
    expect(parsed!.takeProfits).toEqual([3646.2, 3642.55, 3638.9]);
    expect(parsed!.stopLoss).toBe(3655.32);
    expect(parsed!.warnings).toEqual([]);
  });

  it("parses RU #SOFT bitcoin as written; infers LONG despite ШОРТ label", () => {
    const text = readFileSync(join(fixtures, "sample-soft-short-btc.txt"), "utf8");
    const parsed = parseSignal(text);
    expect(parsed).not.toBeNull();
    // TPs above entry, SL below → LONG from numbers; levels unchanged
    expect(parsed!.side).toBe("LONG");
    expect(parsed!.entry).toBe(43094);
    expect(parsed!.takeProfits).toEqual([43943, 44792, 45641]);
    expect(parsed!.stopLoss).toBe(42189);
    expect(parsed!.symbol).toBe("BTCUSD");
    expect(parsed!.warnings.some((w) => /ignored|inferred LONG/i.test(w))).toBe(true);
  });

  it("parses LONG with 4 TPs", () => {
    const text = readFileSync(join(fixtures, "sample-long-4tp.txt"), "utf8");
    const parsed = parseSignal(text);
    expect(parsed).not.toBeNull();
    expect(parsed!.side).toBe("LONG");
    expect(parsed!.takeProfits).toHaveLength(4);
    expect(parsed!.entry).toBe(3600);
    expect(parsed!.stopLoss).toBe(3590);
  });

  it("rejects messages without #SOFT / side line / entry / SL", () => {
    expect(parseSignal("just chat")).toBeNull();
    expect(
      parseSignal(
        "ШОРТ\nBTC\nЗона входа: 1\nЦели: TP1 2 TP2 3 TP3 4\nСтоп: 0",
      ),
    ).toBeNull();
  });

  it("maps aliases", () => {
    expect(canonicalizeSymbol("BITCOIN")).toBe("BTCUSD");
    expect(canonicalizeSymbol("GOLD")).toBe("XAUUSD");
  });

  it("uses equal TP weights", () => {
    expect(tpWeights(3)[0]).toBeCloseTo(1 / 3);
    expect(tpWeights(4)).toEqual([0.25, 0.25, 0.25, 0.25]);
  });

  it("inferSideFromLevels uses TP majority vs entry", () => {
    expect(
      inferSideFromLevels({
        entry: 100,
        takeProfits: [90, 80, 70],
        stopLoss: 110,
      }),
    ).toBe("SHORT");
    expect(
      inferSideFromLevels({
        entry: 100,
        takeProfits: [110, 120, 130],
        stopLoss: 90,
      }),
    ).toBe("LONG");
  });
});
