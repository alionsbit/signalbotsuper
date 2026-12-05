import type { Side } from "../parse/signal.js";

export type LimitLeg = {
  index: number; // 1-based TP index
  volume: number;
  entry: number;
  takeProfit: number;
  stopLoss: number;
};

/**
 * Split total lots into N equal legs (one per TP). Last leg gets remainder.
 */
export function equalLimitVolumes(totalLots: number, n: number, volumeStep: number): number[] {
  if (n < 1) return [];
  if (volumeStep <= 0) throw new Error(`Invalid volumeStep: ${volumeStep}`);
  const parts: number[] = [];
  let allocated = 0;
  const each = Math.floor(totalLots / n / volumeStep + 1e-12) * volumeStep;
  for (let i = 0; i < n; i++) {
    if (i === n - 1) {
      parts.push(Number(Math.max(0, totalLots - allocated).toFixed(8)));
      break;
    }
    let part = Number(each.toFixed(8));
    if (part < volumeStep && totalLots - allocated >= volumeStep) part = volumeStep;
    parts.push(part);
    allocated = Number((allocated + part).toFixed(8));
  }
  return parts;
}

export function buildLimitLegs(opts: {
  side: Side;
  entry: number;
  takeProfits: number[];
  stopLoss: number;
  totalLots: number;
  volumeStep: number;
}): LimitLeg[] {
  const vols = equalLimitVolumes(opts.totalLots, opts.takeProfits.length, opts.volumeStep);
  return opts.takeProfits.map((tp, i) => ({
    index: i + 1,
    volume: vols[i] ?? 0,
    entry: opts.entry,
    takeProfit: tp,
    stopLoss: opts.stopLoss,
  }));
}

/** Pending order type hint for MT5 (limit at entry zone). */
export function limitOrderType(side: Side): "BUY_LIMIT" | "SELL_LIMIT" {
  return side === "LONG" ? "BUY_LIMIT" : "SELL_LIMIT";
}
