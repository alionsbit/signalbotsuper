import { DateTime } from "luxon";
import type { Store } from "../db/store.js";
import { pipSizeFor } from "../settle/settle.js";
import type { VipFooterStats, VipWeekDay } from "./format.js";
import { weekDaysContaining } from "./format.js";
import { usdFromPips } from "./pnl.js";

/**
 * Effective USD for a closed settlement. Recomputes from pips when stored
 * usd_pnl is 0 but closed pips exist (legacy / missing backfill).
 */
export function effectiveUsdPnl(row: {
  totalPips: number;
  usdPnl: number;
  stillOpen: number | boolean;
  entry: number;
  stopLoss: number;
  symbol: string;
  startingBalanceUsd: number;
  riskPercentPerSignal: number;
}): number {
  const open = Boolean(row.stillOpen);
  if (open) return 0;
  if (row.usdPnl !== 0 && Number.isFinite(row.usdPnl)) return row.usdPnl;
  if (!row.totalPips) return 0;
  return usdFromPips({
    totalPips: row.totalPips,
    entry: row.entry,
    stopLoss: row.stopLoss,
    symbol: row.symbol,
    startingBalanceUsd: row.startingBalanceUsd,
    riskPercentPerSignal: row.riskPercentPerSignal,
  });
}

export function buildWeekDays(opts: {
  store: Store;
  day: string;
  tz: string;
  /** Extra day pips not yet in DB (live provisional). */
  dayPipsOverride?: number;
}): VipWeekDay[] {
  const days = weekDaysContaining(opts.day, opts.tz);
  const from = days[0];
  const to = days[6];
  const byDay = new Map(
    opts.store.sumPipsByDayBetween(from, to).map((r) => [r.day, r.pips] as const),
  );
  if (opts.dayPipsOverride != null) {
    byDay.set(opts.day, opts.dayPipsOverride);
  }
  return days.map((d) => {
    if (!byDay.has(d)) {
      // Include focus day even with 0 from override path; empty otherwise → null.
      if (d === opts.day && opts.dayPipsOverride != null) {
        return { day: d, pips: opts.dayPipsOverride };
      }
      // Day with signals-only (no settlement yet) stays null unless override.
      return { day: d, pips: null };
    }
    return { day: d, pips: byDay.get(d)! };
  });
}

export function computeFooterStats(opts: {
  store: Store;
  day: string;
  tz: string;
}): VipFooterStats {
  const closed = opts.store.listClosedSettlementsDesc(1000);
  let winStreak = 0;
  for (const row of closed) {
    if (row.totalPips > 0) winStreak += 1;
    else break;
  }

  const minDay = DateTime.fromISO(opts.day, { zone: opts.tz })
    .minus({ days: 29 })
    .toISODate()!;
  const last30 = closed.filter((r) => r.settleDay >= minDay);
  const wins30 = last30.filter((r) => r.totalPips > 0).length;
  const winRate30dPct =
    last30.length === 0 ? null : (wins30 / last30.length) * 100;

  // Planned R:R — mean(TP1 distance / SL distance) across signals with TPs.
  const rrSamples: number[] = [];
  for (const row of opts.store.listSignalsForRiskReward(500)) {
    let tps: number[] = [];
    try {
      tps = JSON.parse(row.takeProfitsJson) as number[];
    } catch {
      tps = [];
    }
    if (!tps.length) continue;
    const pip = pipSizeFor(row.symbol);
    const slPips = Math.abs(row.entry - row.stopLoss) / pip;
    const tp1Pips = Math.abs(tps[0] - row.entry) / pip;
    if (slPips > 0 && Number.isFinite(tp1Pips)) {
      rrSamples.push(tp1Pips / slPips);
    }
  }
  const riskReward =
    rrSamples.length === 0
      ? null
      : rrSamples.reduce((s, n) => s + n, 0) / rrSamples.length;

  return {
    winStreak,
    winRate30dPct,
    riskReward,
    totalSignals: opts.store.countSignals(),
  };
}

/**
 * Sum effective USD across settlements in [from,to], recomputing when needed.
 */
export function sumEffectiveUsdBetween(opts: {
  store: Store;
  fromDay: string;
  toDay: string;
  startingBalanceUsd: number;
  riskPercentPerSignal: number;
}): number {
  const rows = opts.store.listSettlementsBetween(opts.fromDay, opts.toDay);
  return rows.reduce(
    (sum, row) =>
      sum +
      effectiveUsdPnl({
        ...row,
        startingBalanceUsd: opts.startingBalanceUsd,
        riskPercentPerSignal: opts.riskPercentPerSignal,
      }),
    0,
  );
}

export function sumEffectiveUsdAllTime(opts: {
  store: Store;
  startingBalanceUsd: number;
  riskPercentPerSignal: number;
}): number {
  // Broad range — settle_day is ISO date.
  return sumEffectiveUsdBetween({
    store: opts.store,
    fromDay: "1970-01-01",
    toDay: "9999-12-31",
    startingBalanceUsd: opts.startingBalanceUsd,
    riskPercentPerSignal: opts.riskPercentPerSignal,
  });
}
