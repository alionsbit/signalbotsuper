import { tpWeights, type ParsedSignal, type Side } from "../parse/signal.js";

export type DailyOhlc = {
  date: string; // YYYY-MM-DD in report TZ
  open: number;
  high: number;
  low: number;
  close: number;
};

export type LegOutcome =
  | { kind: "tp"; index: number; price: number; weight: number; pips: number }
  | { kind: "be"; weight: number; pips: 0 }
  | { kind: "sl"; price: number; weight: number; pips: number };

export type SettlementResult = {
  side: Side;
  symbol: string;
  entry: number;
  pipSize: number;
  legs: LegOutcome[];
  /** Sum of weight * pips across legs. */
  totalPips: number;
  /** True when at least one TP was taken. */
  anyTpHit: boolean;
  /** True when the trade fully stopped out (no TP). */
  fullStop: boolean;
  /** Still open on the bar (neither TP nor SL tagged). */
  stillOpen: boolean;
  summary: string;
};

/** Default pip sizes for common VIP symbols. */
export function pipSizeFor(symbol: string): number {
  const s = symbol.toUpperCase();
  if (s === "XAUUSD" || s === "GOLD" || s === "ZLATO") return 0.1;
  if (s === "XAGUSD" || s === "SILVER" || s === "SREBRO") return 0.01;
  if (s === "BTCUSD" || s === "BTC" || s === "BITCOIN") return 1;
  if (s === "ETHUSD" || s === "ETH" || s === "ETHEREUM") return 0.1;
  if (s.endsWith("JPY")) return 0.01;
  return 0.0001;
}

/** True when `last` has tagged a TP or SL level for the given side. */
export function priceTagsLevel(
  side: Side,
  kind: "tp" | "sl",
  level: number,
  last: number,
): boolean {
  if (side === "LONG") {
    return kind === "tp" ? last >= level : last <= level;
  }
  return kind === "tp" ? last <= level : last >= level;
}

export function pipsBetween(side: Side, entry: number, exit: number, pipSize: number): number {
  const raw = side === "LONG" ? exit - entry : entry - exit;
  return raw / pipSize;
}

export function levelHit(side: Side, kind: "tp" | "sl", level: number, ohlc: DailyOhlc): boolean {
  if (side === "LONG") {
    return kind === "tp" ? ohlc.high >= level : ohlc.low <= level;
  }
  return kind === "tp" ? ohlc.low <= level : ohlc.high >= level;
}

function formatSettlementSummary(
  signal: ParsedSignal,
  legs: LegOutcome[],
  totalPips: number,
): string {
  const parts = legs.map((leg) => {
    if (leg.kind === "tp") {
      return `TP${leg.index}@${leg.price} ${(leg.weight * 100).toFixed(0)}% (${leg.pips.toFixed(1)}p)`;
    }
    if (leg.kind === "sl") {
      return `SL@${leg.price} 100% (${leg.pips.toFixed(1)}p)`;
    }
    return `BE ${(leg.weight * 100).toFixed(0)}%`;
  });
  const sign = totalPips > 0 ? "+" : "";
  return `${signal.side} ${signal.symbol}: ${parts.join(", ")} → ${sign}${totalPips.toFixed(1)} pips`;
}

/**
 * Settle one signal against daily OHLC.
 *
 * Rules:
 * - Equal weight per TP (3 → ~33%, 4 → 25%)
 * - Contiguous TPs from TP1 close at their prices when the bar extreme tags them
 * - After a hit TP, remaining size → BE (0 pips) if the next TP is not hit
 * - If no TP hits and SL hits → full SL
 * - If neither TP nor SL hits → still open / flat 0 for the daily book
 */
export function settleSignal(
  signal: ParsedSignal,
  ohlc: DailyOhlc,
  pipSize = pipSizeFor(signal.symbol),
): SettlementResult {
  const weights = tpWeights(signal.takeProfits.length);
  const legs: LegOutcome[] = [];
  let lastHitIndex = -1;

  for (let i = 0; i < signal.takeProfits.length; i++) {
    const tp = signal.takeProfits[i];
    if (!levelHit(signal.side, "tp", tp, ohlc)) break;
    lastHitIndex = i;
    legs.push({
      kind: "tp",
      index: i + 1,
      price: tp,
      weight: weights[i],
      pips: pipsBetween(signal.side, signal.entry, tp, pipSize),
    });
  }

  const remainingWeight = weights.slice(lastHitIndex + 1).reduce((s, w) => s + w, 0);
  const anyTpHit = lastHitIndex >= 0;
  const slHit = levelHit(signal.side, "sl", signal.stopLoss, ohlc);
  let stillOpen = false;

  if (anyTpHit) {
    if (remainingWeight > 0) {
      legs.push({ kind: "be", weight: remainingWeight, pips: 0 });
    }
  } else if (slHit) {
    legs.push({
      kind: "sl",
      price: signal.stopLoss,
      weight: 1,
      pips: pipsBetween(signal.side, signal.entry, signal.stopLoss, pipSize),
    });
  } else {
    stillOpen = true;
    legs.push({ kind: "be", weight: 1, pips: 0 });
  }

  const fullStop = !anyTpHit && slHit;
  const totalPips = legs.reduce((sum, leg) => sum + leg.weight * leg.pips, 0);

  return {
    side: signal.side,
    symbol: signal.symbol,
    entry: signal.entry,
    pipSize,
    legs,
    totalPips,
    anyTpHit,
    fullStop,
    stillOpen,
    summary: formatSettlementSummary(signal, legs, totalPips),
  };
}
