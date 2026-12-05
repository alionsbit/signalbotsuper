import { DateTime } from "luxon";
import { pipSizeFor } from "../settle/settle.js";

/**
 * Convert settlement pips → USD via R-multiples.
 *
 * 1R = full SL distance in pips.
 * Risk per signal = STARTING_BALANCE_USD × RISK_PERCENT_PER_SIGNAL / 100 (default 1%).
 * usd = (totalPips / slPips) × riskUsd
 *
 * Still-open / zero-SL → $0.
 */
export function usdFromPips(opts: {
  totalPips: number;
  entry: number;
  stopLoss: number;
  symbol: string;
  startingBalanceUsd: number;
  riskPercentPerSignal: number;
}): number {
  const pipSize = pipSizeFor(opts.symbol);
  const slPips = Math.abs(opts.entry - opts.stopLoss) / pipSize;
  if (!Number.isFinite(slPips) || slPips <= 0) return 0;
  if (!Number.isFinite(opts.totalPips)) return 0;
  const riskUsd = (opts.startingBalanceUsd * opts.riskPercentPerSignal) / 100;
  return (opts.totalPips / slPips) * riskUsd;
}

export function formatSignedNumber(n: number, digits = 1): string {
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(digits)}`;
}

export function formatPctOfDeposit(usd: number, startingBalanceUsd: number): string {
  if (!Number.isFinite(startingBalanceUsd) || startingBalanceUsd === 0) {
    return formatSignedNumber(0, 0) + "%";
  }
  const pct = (usd / startingBalanceUsd) * 100;
  // Whole percents when |pct| ≥ 10 or already near-integer; else one decimal.
  const nearInt = Math.abs(pct - Math.round(pct)) < 0.05;
  const digits = Math.abs(pct) >= 10 || nearInt ? 0 : 1;
  return `${formatSignedNumber(pct, digits)}%`;
}

export type DepositTotals = {
  dayUsd: number;
  monthUsd: number;
  allTimeUsd: number;
  startingBalanceUsd: number;
};

/**
 * Footer matching the VIP DM report style:
 *
 * 1000$ баланс
 * за день +25% к депо
 * за месяц +344%
 * за все время +1988% к депо (+244$)
 */
export function formatDepositFooter(totals: DepositTotals): string {
  const bal = `${Math.round(totals.startingBalanceUsd)}$ баланс`;
  const day = `за день ${formatPctOfDeposit(totals.dayUsd, totals.startingBalanceUsd)} к депо`;
  const month = `за месяц ${formatPctOfDeposit(totals.monthUsd, totals.startingBalanceUsd)}`;
  const all =
    `за все время ${formatPctOfDeposit(totals.allTimeUsd, totals.startingBalanceUsd)} к депо` +
    ` (${formatSignedNumber(totals.allTimeUsd, 0)}$)`;
  return `${bal}\n${day}\n${month}\n${all}`;
}

export function monthBounds(day: string, tz: string): { monthStart: string; monthEnd: string } {
  const dt = DateTime.fromISO(day, { zone: tz });
  if (!dt.isValid) throw new Error(`Invalid day ${day}`);
  return {
    monthStart: dt.startOf("month").toISODate()!,
    monthEnd: dt.endOf("month").toISODate()!,
  };
}
