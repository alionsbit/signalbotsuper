import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  canonicalizeSymbol,
  inferSideFromLevels,
  isMt5CopySignal,
  parseSignal,
  tpWeights,
} from "../src/parse/signal.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

describe("parseSignal", () => {
  it("parses the VIP SHORT gold fixture (3 TPs) via geometry → SHORT", () => {
    const text = readFileSync(join(fixtures, "sample-short.txt"), "utf8");
    const parsed = parseSignal(text);
    expect(parsed).not.toBeNull();
    expect(parsed!.side).toBe("SHORT");
    expect(parsed!.sideInferred).toBe(true);
    expect(parsed!.symbols).toEqual(["GOLD", "ZLATO", "XAUUSD"]);
    expect(parsed!.symbol).toBe("XAUUSD");
    expect(parsed!.entry).toBe(3649.85);
    expect(parsed!.takeProfits).toEqual([3646.2, 3642.55, 3638.9]);
    expect(parsed!.stopLoss).toBe(3655.32);
  });

  it("parses LONG with 4 TPs via geometry", () => {
    const text = readFileSync(join(fixtures, "sample-long-4tp.txt"), "utf8");
    const parsed = parseSignal(text);
    expect(parsed).not.toBeNull();
    expect(parsed!.side).toBe("LONG");
    expect(parsed!.takeProfits).toHaveLength(4);
    expect(parsed!.entry).toBe(3600);
    expect(parsed!.stopLoss).toBe(3590);
  });

  it("ignores ШОРТ label and infers LONG when TPs are above entry", () => {
    const text = readFileSync(join(fixtures, "sample-ru-short-soft.txt"), "utf8");
    const parsed = parseSignal(text);
    expect(parsed).not.toBeNull();
    // Numbers are long-style → buy, despite ШОРТ label
    expect(parsed!.side).toBe("LONG");
    expect(parsed!.symbol).toBe("BTCUSD");
    expect(parsed!.copyEligible).toBe(true);
    expect(isMt5CopySignal(text)).toBe(true);
  });

  it("parses RU LONG + #SOFT BTCUSD", () => {
    const text = readFileSync(join(fixtures, "sample-ru-long-soft.txt"), "utf8");
    const parsed = parseSignal(text);
    expect(parsed).not.toBeNull();
    expect(parsed!.side).toBe("LONG");
    expect(parsed!.symbol).toBe("BTCUSD");
    expect(parsed!.copyEligible).toBe(true);
  });

  it("rejects messages without entry / SL / geometry", () => {
    expect(parseSignal("just chat")).toBeNull();
    expect(parseSignal("SHORT\nGOLD\nZona ulaza: 1")).toBeNull();
  });

  it("maps GOLD/ZLATO aliases to XAUUSD", () => {
    expect(canonicalizeSymbol("GOLD")).toBe("XAUUSD");
    expect(canonicalizeSymbol("zlato")).toBe("XAUUSD");
    expect(canonicalizeSymbol("XAUUSD")).toBe("XAUUSD");
    expect(canonicalizeSymbol("BTCUSD")).toBe("BTCUSD");
  });

  it("tpWeights splits 3 and 4", () => {
    expect(tpWeights(3).map((w) => Number(w.toFixed(4)))).toEqual([0.3333, 0.3333, 0.3333]);
    expect(tpWeights(4)).toEqual([0.25, 0.25, 0.25, 0.25]);
  });

  it("inferSideFromLevels uses numbers only", () => {
    expect(inferSideFromLevels(100, [101, 102, 103], 99)).toBe("LONG");
    expect(inferSideFromLevels(100, [99, 98, 97], 101)).toBe("SHORT");
    expect(inferSideFromLevels(100, [101, 99, 102], 98)).toBeNull();
  });
});
