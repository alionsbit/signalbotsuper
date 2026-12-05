import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { canonicalizeSymbol, parseSignal, tpWeights } from "../src/parse/signal.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

describe("parseSignal", () => {
  it("parses the VIP SHORT gold fixture (3 TPs)", () => {
    const text = readFileSync(join(fixtures, "sample-short.txt"), "utf8");
    const parsed = parseSignal(text);
    expect(parsed).not.toBeNull();
    expect(parsed!.side).toBe("SHORT");
    expect(parsed!.symbols).toEqual(["GOLD", "ZLATO", "XAUUSD"]);
    expect(parsed!.symbol).toBe("XAUUSD");
    expect(parsed!.entry).toBe(3649.85);
    expect(parsed!.takeProfits).toEqual([3646.2, 3642.55, 3638.9]);
    expect(parsed!.stopLoss).toBe(3655.32);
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

  it("rejects messages without side / entry / SL", () => {
    expect(parseSignal("just chat")).toBeNull();
    expect(parseSignal("SHORT\nGOLD\nZona ulaza: 1")).toBeNull();
  });

  it("maps GOLD/ZLATO aliases to XAUUSD", () => {
    expect(canonicalizeSymbol("GOLD")).toBe("XAUUSD");
    expect(canonicalizeSymbol("zlato")).toBe("XAUUSD");
    expect(canonicalizeSymbol("XAUUSD")).toBe("XAUUSD");
  });

  it("uses equal TP weights (3→1/3, 4→1/4)", () => {
    expect(tpWeights(3).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(tpWeights(3)[0]).toBeCloseTo(1 / 3);
    expect(tpWeights(4)).toEqual([0.25, 0.25, 0.25, 0.25]);
  });
});
