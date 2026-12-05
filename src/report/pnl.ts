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
 * @deprecated Prefer formatAccountBlock from ./format.js (VIP SIGNALS layout).
 * Kept for older call sites / tests.
 */
export function formatDepositFooter(totals: DepositTotals): string {
  const balance = Math.round(totals.startingBalanceUsd + totals.allTimeUsd);
  const pct = (usd: number) => {
    if (!totals.startingBalanceUsd) return "+0.00%";
    return `${formatSignedNumber((usd / totals.startingBalanceUsd) * 100, 2)}%`;
  };
  const money = (usd: number) => {
    const n = Math.round(usd);
    if (n === 0) return "$0";
    return n < 0 ? `−$${Math.abs(n)}` : `+$${n}`;
  };
  return [
    `Баланс:      $${balance.toLocaleString("en-US")}`,
    `За день:     ${pct(totals.dayUsd)} (${money(totals.dayUsd)})`,
    `За месяц:    ${pct(totals.monthUsd)}`,
    `За всё время: ${pct(totals.allTimeUsd)} (${money(totals.allTimeUsd)})`,
  ].join("\n");
}

export function monthBounds(day: string, tz: string): { monthStart: string; monthEnd: string } {
  const dt = DateTime.fromISO(day, { zone: tz });
  if (!dt.isValid) throw new Error(`Invalid day ${day}`);
  return {
    monthStart: dt.startOf("month").toISODate()!,
    monthEnd: dt.endOf("month").toISODate()!,
  };
}
