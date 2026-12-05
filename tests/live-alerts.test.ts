import { describe, expect, it } from "vitest";
import {
  detectLiveAlerts,
  formatBeAlertRu,
  formatTpAlertRu,
  tpAlertKind,
} from "../src/alerts/live.js";
import type { StoredSignal } from "../src/db/store.js";
import { canonicalizeSymbol } from "../src/parse/signal.js";
import { isCryptoSymbol } from "../src/prices/symbols.js";
import { priceTagsLevel } from "../src/settle/settle.js";

function signal(partial: Partial<StoredSignal> & { takeProfits: number[] }): StoredSignal {
  return {
    id: partial.id ?? 1,
    chatId: partial.chatId ?? "-1001",
    messageId: partial.messageId ?? 1,
    side: partial.side ?? "LONG",
    symbol: partial.symbol ?? "BTCUSD",
    entry: partial.entry ?? 90_000,
    takeProfitsJson: JSON.stringify(partial.takeProfits),
    stopLoss: partial.stopLoss ?? 89_000,
    rawText: partial.rawText ?? "",
    receivedAt: partial.receivedAt ?? "2026-12-05T10:00:00.000+01:00",
    signalDay: partial.signalDay ?? "2026-12-05",
  };
}

describe("crypto symbol helpers", () => {
  it("maps BTC aliases and flags crypto vs gold", () => {
    expect(canonicalizeSymbol("BITCOIN")).toBe("BTCUSD");
    expect(canonicalizeSymbol("BTCUSDT")).toBe("BTCUSD");
    expect(isCryptoSymbol("BTCUSD")).toBe(true);
    expect(isCryptoSymbol("ETHUSD")).toBe(true);
    expect(isCryptoSymbol("XAUUSD")).toBe(false);
    expect(isCryptoSymbol("EURUSD")).toBe(false);
  });
});

describe("priceTagsLevel", () => {
  it("tags LONG TP above last and SHORT TP below last", () => {
    expect(priceTagsLevel("LONG", "tp", 100, 100)).toBe(true);
    expect(priceTagsLevel("LONG", "tp", 100, 99)).toBe(false);
    expect(priceTagsLevel("SHORT", "tp", 100, 100)).toBe(true);
    expect(priceTagsLevel("SHORT", "tp", 100, 101)).toBe(false);
  });
});

describe("detectLiveAlerts", () => {
  it("posts first TP + BE when only TP1 is tagged", () => {
    const row = signal({
      takeProfits: [91_000, 92_000, 93_000],
      entry: 90_000,
    });
    const events = detectLiveAlerts({
      signal: row,
      last: 91_500,
      already: new Set(),
    });
    expect(events.map((e) => e.kind)).toEqual(["tp1", "be"]);
    expect(events[0].text).toContain("Первый тейк-профит достигнут!");
    expect(events[1].text).toContain("Стоп-лосс в безубыток!");
  });

  it("posts 2nd/3rd ordinals and skips already-sent kinds", () => {
    const row = signal({
      takeProfits: [91_000, 92_000, 93_000],
    });
    const events = detectLiveAlerts({
      signal: row,
      last: 93_500,
      already: new Set(["tp1", "be"]),
    });
    expect(events.map((e) => e.kind)).toEqual(["tp2", "tp3"]);
    expect(events[0].text).toContain("Второй тейк-профит достигнут!");
    expect(events[1].text).toContain("Третий тейк-профит достигнут!");
  });

  it("skips gold / non-crypto signals", () => {
    const row = signal({
      symbol: "XAUUSD",
      takeProfits: [3600, 3590, 3580],
      side: "SHORT",
      entry: 3610,
    });
    expect(
      detectLiveAlerts({ signal: row, last: 3595, already: new Set() }),
    ).toEqual([]);
  });

  it("does not BE-alert when all TPs are already taken (no remaining)", () => {
    const row = signal({
      takeProfits: [91_000, 92_000, 93_000],
    });
    const events = detectLiveAlerts({
      signal: row,
      last: 94_000,
      already: new Set(),
    });
    expect(events.map((e) => e.kind)).toEqual(["tp1", "tp2", "tp3"]);
    expect(events.some((e) => e.kind === "be")).toBe(false);
  });

  it("formats Russian alert copy helpers", () => {
    expect(tpAlertKind(4)).toBe("tp4");
    expect(
      formatTpAlertRu(1, { side: "LONG", symbol: "BTCUSD", tpPrice: 1, last: 2 }),
    ).toMatch(/Первый тейк-профит достигнут!/);
    expect(
      formatBeAlertRu({ side: "LONG", symbol: "BTCUSD", afterTp: 1, last: 2 }),
    ).toMatch(/Стоп-лосс в безубыток!/);
  });
});
