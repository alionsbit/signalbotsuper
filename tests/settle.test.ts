import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseSignal } from "../src/parse/signal.js";
import { pipsBetween, settleSignal, type DailyOhlc } from "../src/settle/settle.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const shortText = readFileSync(join(fixtures, "sample-short.txt"), "utf8");
const longText = readFileSync(join(fixtures, "sample-long-4tp.txt"), "utf8");

describe("settleSignal", () => {
  const short = parseSignal(shortText)!;
  const long4 = parseSignal(longText)!;

  it("full SL when no TP is tagged (SHORT)", () => {
    // Price only went against the short — high tags SL, low never reaches TP1
    const ohlc: DailyOhlc = {
      date: "2026-12-05",
      open: 3649.85,
      high: 3656.0,
      low: 3648.0,
      close: 3654.0,
    };
    const result = settleSignal(short, ohlc);
    expect(result.fullStop).toBe(true);
    expect(result.anyTpHit).toBe(false);
    expect(result.legs).toHaveLength(1);
    expect(result.legs[0].kind).toBe("sl");
    // SHORT: (3649.85 - 3655.32) / 0.1 = -54.7
    expect(result.totalPips).toBeCloseTo(pipsBetween("SHORT", 3649.85, 3655.32, 0.1));
  });

  it("TP1 only → 33% at TP1, remaining 67% at BE", () => {
    const ohlc: DailyOhlc = {
      date: "2026-12-05",
      open: 3649.85,
      high: 3651.0,
      low: 3645.0, // tags TP1 3646.2, not TP2 3642.55
      close: 3647.0,
    };
    const result = settleSignal(short, ohlc);
    expect(result.anyTpHit).toBe(true);
    expect(result.fullStop).toBe(false);
    expect(result.legs.map((l) => l.kind)).toEqual(["tp", "be"]);
    const tpLeg = result.legs[0];
    expect(tpLeg.kind).toBe("tp");
    if (tpLeg.kind === "tp") {
      expect(tpLeg.index).toBe(1);
      expect(tpLeg.weight).toBeCloseTo(1 / 3);
    }
    expect(result.legs[1].weight).toBeCloseTo(2 / 3);
    const expected =
      (1 / 3) * pipsBetween("SHORT", 3649.85, 3646.2, 0.1) + (2 / 3) * 0;
    expect(result.totalPips).toBeCloseTo(expected);
  });

  it("all 3 TPs hit → weighted sum, no BE remainder", () => {
    const ohlc: DailyOhlc = {
      date: "2026-12-05",
      open: 3649.85,
      high: 3650.0,
      low: 3638.0, // through TP3
      close: 3639.0,
    };
    const result = settleSignal(short, ohlc);
    expect(result.legs.every((l) => l.kind === "tp")).toBe(true);
    expect(result.legs).toHaveLength(3);
    const expected =
      (1 / 3) * pipsBetween("SHORT", 3649.85, 3646.2, 0.1) +
      (1 / 3) * pipsBetween("SHORT", 3649.85, 3642.55, 0.1) +
      (1 / 3) * pipsBetween("SHORT", 3649.85, 3638.9, 0.1);
    expect(result.totalPips).toBeCloseTo(expected);
  });

  it("4 TPs → 25% each; TP1+TP2 then BE on remainder", () => {
    const ohlc: DailyOhlc = {
      date: "2026-12-05",
      open: 3600,
      high: 3611, // TP1 + TP2, not TP3
      low: 3595,
      close: 3608,
    };
    const result = settleSignal(long4, ohlc);
    expect(result.legs.map((l) => l.kind)).toEqual(["tp", "tp", "be"]);
    expect(result.legs[0].weight).toBeCloseTo(0.25);
    expect(result.legs[1].weight).toBeCloseTo(0.25);
    expect(result.legs[2].weight).toBeCloseTo(0.5);
    const expected =
      0.25 * pipsBetween("LONG", 3600, 3605, 0.1) +
      0.25 * pipsBetween("LONG", 3600, 3610, 0.1);
    expect(result.totalPips).toBeCloseTo(expected);
  });

  it("neither TP nor SL → still open / flat 0", () => {
    const ohlc: DailyOhlc = {
      date: "2026-12-05",
      open: 3649.85,
      high: 3652.0, // below SL 3655.32
      low: 3647.0, // above TP1 3646.2
      close: 3649.0,
    };
    const result = settleSignal(short, ohlc);
    expect(result.stillOpen).toBe(true);
    expect(result.totalPips).toBe(0);
  });
});
