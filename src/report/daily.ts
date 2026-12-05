import { DateTime } from "luxon";
import type { Bot } from "grammy";
import type { AppConfig } from "../config.js";
import { Store, storedToParsed } from "../db/store.js";
import { fetchDailyOhlc } from "../prices/provider.js";
import { settleSignal, type LegOutcome } from "../settle/settle.js";
import { formatVipDailyReport } from "./format.js";
import { monthBounds, usdFromPips, type DepositTotals } from "./pnl.js";
import {
  buildWeekDays,
  computeFooterStats,
  effectiveUsdPnl,
  sumEffectiveUsdAllTime,
  sumEffectiveUsdBetween,
} from "./stats.js";

export type DayReportLine = {
  signalId: number;
  side: string;
  symbol: string;
  totalPips: number;
  usdPnl: number;
  summary: string;
  stillOpen: boolean;
  legs?: LegOutcome[];
};

export type DayReport = {
  day: string;
  lines: DayReportLine[];
  totalPips: number;
  totals: DepositTotals;
  text: string;
};

export function formatDayReport(opts: {
  day: string;
  tz: string;
  lines: DayReportLine[];
  totals: DepositTotals;
  store: Store;
  /** Extra note under signals (live provisional). */
  note?: string;
  /** Override week focus-day pips (live). */
  dayPipsOverride?: number;
}): DayReport {
  const { day, lines, totals, store, tz } = opts;
  const totalPips = lines.reduce((s, l) => s + l.totalPips, 0);
  const focusOverride =
    opts.dayPipsOverride != null
      ? opts.dayPipsOverride
      : lines.length > 0
        ? totalPips
        : undefined;
  const week = buildWeekDays({
    store,
    day,
    tz,
    dayPipsOverride: focusOverride,
  });
  const weekFixed = week;
  const footer = computeFooterStats({ store, day, tz });
  const text = formatVipDailyReport({
    day,
    tz,
    lines: lines.map((l) => ({
      side: l.side,
      symbol: l.symbol,
      totalPips: l.totalPips,
      stillOpen: l.stillOpen,
      legs: l.legs,
      detail: l.legs?.length ? undefined : stripLegacySummary(l.summary),
    })),
    totals,
    week: weekFixed,
    footer,
    note: opts.note,
  });
  return { day, lines, totalPips, totals, text };
}

/** Pull "TP1 @… · BE …" style detail from legacy settlement summary when legs missing. */
function stripLegacySummary(summary: string): string | undefined {
  // "LONG BTCUSD: TP1@43943 33% (849.0p), BE 33% → +849.0 pips"
  const afterColon = summary.split(":").slice(1).join(":").trim();
  if (!afterColon) return summary;
  const beforeArrow = afterColon.split("→")[0]?.trim();
  if (!beforeArrow) return afterColon;
  // Normalize "TP1@43943 33%" → "TP1 @43943 (33%)" lightly if already close.
  return beforeArrow
    .split(",")
    .map((part) => part.trim())
    .map((part) => {
      const tp = part.match(/^TP(\d+)@([0-9.]+)\s+(\d+)%/i);
      if (tp) return `TP${tp[1]} @${tp[2]} (${tp[3]}%)`;
      const be = part.match(/^BE\s+(\d+)%/i);
      if (be) return `BE (${be[1]}%)`;
      const sl = part.match(/^SL@([0-9.]+)\s+(\d+)%/i);
      if (sl) return `SL @${sl[1]} (${sl[2]}%)`;
      return part;
    })
    .join(" · ");
}

function parseLegsJson(raw: string | undefined | null): LegOutcome[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as LegOutcome[];
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function buildDepositTotals(opts: {
  store: Store;
  day: string;
  tz: string;
  startingBalanceUsd: number;
  riskPercentPerSignal: number;
  /** Day USD including provisional lines not yet in DB. */
  dayUsdOverride?: number;
}): DepositTotals {
  const { monthStart, monthEnd } = monthBounds(opts.day, opts.tz);
  const settledDayUsd = sumEffectiveUsdBetween({
    store: opts.store,
    fromDay: opts.day,
    toDay: opts.day,
    startingBalanceUsd: opts.startingBalanceUsd,
    riskPercentPerSignal: opts.riskPercentPerSignal,
  });
  let monthUsd = sumEffectiveUsdBetween({
    store: opts.store,
    fromDay: monthStart,
    toDay: monthEnd,
    startingBalanceUsd: opts.startingBalanceUsd,
    riskPercentPerSignal: opts.riskPercentPerSignal,
  });
  let allTimeUsd = sumEffectiveUsdAllTime({
    store: opts.store,
    startingBalanceUsd: opts.startingBalanceUsd,
    riskPercentPerSignal: opts.riskPercentPerSignal,
  });
  const dayUsd = opts.dayUsdOverride ?? settledDayUsd;
  if (opts.dayUsdOverride != null) {
    const delta = opts.dayUsdOverride - settledDayUsd;
    monthUsd += delta;
    allTimeUsd += delta;
  }
  return {
    dayUsd,
    monthUsd,
    allTimeUsd,
    startingBalanceUsd: opts.startingBalanceUsd,
  };
}

/**
 * Settle all unsettled signals for `day`, caching 1 OHLC fetch per unique symbol.
 */
export async function settleDay(opts: {
  store: Store;
  day: string;
  tz: string;
  startingBalanceUsd: number;
  riskPercentPerSignal: number;
  twelveDataApiKey?: string;
  nowIso?: string;
}): Promise<DayReport> {
  const {
    store,
    day,
    tz,
    twelveDataApiKey,
    startingBalanceUsd,
    riskPercentPerSignal,
  } = opts;
  const nowIso = opts.nowIso ?? DateTime.now().setZone(tz).toISO()!;
  const signals = store.listSignalsForDay(day);

  const uniqueSymbols = [...new Set(signals.map((s) => s.symbol))];
  const ohlcBySymbol = new Map<
    string,
    { ohlc: Awaited<ReturnType<typeof fetchDailyOhlc>>; provider: string }
  >();

  for (const symbol of uniqueSymbols) {
    const cached = store.getCachedOhlc(symbol, day);
    if (cached) {
      ohlcBySymbol.set(symbol, {
        ohlc: { ...cached, provider: cached.provider as "yahoo" },
        provider: cached.provider,
      });
      continue;
    }
    const fetched = await fetchDailyOhlc({
      symbol,
      date: day,
      tz,
      twelveDataApiKey,
    });
    store.putCachedOhlc(symbol, fetched, fetched.provider, nowIso);
    ohlcBySymbol.set(symbol, { ohlc: fetched, provider: fetched.provider });
  }

  const existingBySignalId = new Map(
    store.listSettlementsForDay(day).map((s) => [s.signalId, s] as const),
  );
  const lines: DayReportLine[] = [];

  for (const row of signals) {
    const existing = existingBySignalId.get(row.id);
    if (existing) {
      const legs = parseLegsJson(existing.legsJson);
      const usdPnl = effectiveUsdPnl({
        totalPips: existing.totalPips,
        usdPnl: existing.usdPnl,
        stillOpen: existing.stillOpen,
        entry: existing.entry,
        stopLoss: existing.stopLoss,
        symbol: existing.symbol,
        startingBalanceUsd,
        riskPercentPerSignal,
      });
      // Persist backfill when closed pips existed with $0 stored.
      if (
        !existing.stillOpen &&
        existing.usdPnl === 0 &&
        usdPnl !== 0 &&
        legs
      ) {
        store.saveSettlement({
          signalId: row.id,
          settleDay: day,
          result: {
            side: row.side as "LONG" | "SHORT",
            symbol: row.symbol,
            entry: existing.entry,
            pipSize: 0,
            legs,
            totalPips: existing.totalPips,
            anyTpHit: Boolean(existing.anyTpHit),
            fullStop: Boolean(existing.fullStop),
            stillOpen: Boolean(existing.stillOpen),
            summary: existing.summary,
          },
          usdPnl,
          provider: existing.provider,
          createdAt: nowIso,
        });
      }
      lines.push({
        signalId: row.id,
        side: row.side,
        symbol: row.symbol,
        totalPips: existing.totalPips,
        usdPnl,
        summary: existing.summary,
        stillOpen: Boolean(existing.stillOpen),
        legs,
      });
      continue;
    }

    const quote = ohlcBySymbol.get(row.symbol);
    if (!quote) {
      lines.push({
        signalId: row.id,
        side: row.side,
        symbol: row.symbol,
        totalPips: 0,
        usdPnl: 0,
        summary: `${row.side} ${row.symbol}: no OHLC`,
        stillOpen: true,
      });
      continue;
    }

    const parsed = storedToParsed(row);
    const result = settleSignal(parsed, quote.ohlc);
    const usdPnl = result.stillOpen
      ? 0
      : usdFromPips({
          totalPips: result.totalPips,
          entry: parsed.entry,
          stopLoss: parsed.stopLoss,
          symbol: parsed.symbol,
          startingBalanceUsd,
          riskPercentPerSignal,
        });

    store.saveSettlement({
      signalId: row.id,
      settleDay: day,
      result,
      usdPnl,
      provider: quote.provider,
      createdAt: nowIso,
    });

    lines.push({
      signalId: row.id,
      side: row.side,
      symbol: row.symbol,
      totalPips: result.totalPips,
      usdPnl,
      summary: result.summary,
      stillOpen: result.stillOpen,
      legs: result.legs,
    });
  }

  const totals = buildDepositTotals({
    store,
    day,
    tz,
    startingBalanceUsd,
    riskPercentPerSignal,
  });
  return formatDayReport({ day, tz, lines, totals, store });
}

export async function runAndPostDailyReport(opts: {
  bot: Bot;
  store: Store;
  config: AppConfig;
  day?: string;
}): Promise<DayReport> {
  const tz = opts.config.reportTz;
  const day = opts.day ?? DateTime.now().setZone(tz).toISODate()!;

  const report = await settleDay({
    store: opts.store,
    day,
    tz,
    startingBalanceUsd: opts.config.startingBalanceUsd,
    riskPercentPerSignal: opts.config.riskPercentPerSignal,
    twelveDataApiKey: opts.config.twelveDataApiKey,
  });

  // NEVER post to VIP channel — DM report target only.
  await opts.bot.api.sendMessage(opts.config.reportChatId, report.text);
  return report;
}
