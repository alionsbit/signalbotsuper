import { DateTime } from "luxon";
import type { AppConfig } from "../config.js";
import { Store, storedToParsed } from "../db/store.js";
import { fetchDailyOhlc } from "../prices/provider.js";
import { settleSignal, type LegOutcome } from "../settle/settle.js";
import { usdFromPips } from "./pnl.js";
import {
  buildDepositTotals,
  formatDayReport,
  type DayReport,
  type DayReportLine,
} from "./daily.js";
import { effectiveUsdPnl } from "./stats.js";

export type LiveStatsLine = DayReportLine & {
  /** True when pips come from a saved settlement row. */
  settled: boolean;
  /** True when pips are a provisional OHLC preview (not persisted). */
  provisional: boolean;
};

export type LiveStatsReport = DayReport & {
  openCount: number;
  settledCount: number;
  provisionalCount: number;
  lines: LiveStatsLine[];
};

function parseLegsJson(raw: string | undefined | null): LegOutcome[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as LegOutcome[];
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Build a live snapshot for `day` without writing settlements.
 * Same VIP SIGNALS layout as the 22:00 DM so /stats can preview.
 */
export async function buildLiveStats(opts: {
  store: Store;
  config: AppConfig;
  day?: string;
}): Promise<LiveStatsReport> {
  const tz = opts.config.reportTz;
  const day = opts.day ?? DateTime.now().setZone(tz).toISODate()!;
  const nowIso = DateTime.now().setZone(tz).toISO()!;
  const startingBalanceUsd = opts.config.startingBalanceUsd;
  const riskPercentPerSignal = opts.config.riskPercentPerSignal;
  const signals = opts.store.listSignalsForDay(day);
  const existingBySignalId = new Map(
    opts.store.listSettlementsForDay(day).map((s) => [s.signalId, s] as const),
  );

  const unsettledSymbols = [
    ...new Set(
      signals.filter((s) => !existingBySignalId.has(s.id)).map((s) => s.symbol),
    ),
  ];
  const ohlcBySymbol = new Map<
    string,
    { ohlc: Awaited<ReturnType<typeof fetchDailyOhlc>>; provider: string }
  >();

  for (const symbol of unsettledSymbols) {
    const cached = opts.store.getCachedOhlc(symbol, day);
    if (cached) {
      ohlcBySymbol.set(symbol, {
        ohlc: { ...cached, provider: cached.provider as "yahoo" },
        provider: cached.provider,
      });
      continue;
    }
    try {
      const fetched = await fetchDailyOhlc({
        symbol,
        date: day,
        tz,
        twelveDataApiKey: opts.config.twelveDataApiKey,
      });
      opts.store.putCachedOhlc(symbol, fetched, fetched.provider, nowIso);
      ohlcBySymbol.set(symbol, { ohlc: fetched, provider: fetched.provider });
    } catch (err) {
      console.error(`[live-stats] OHLC failed for ${symbol}:`, err);
    }
  }

  const lines: LiveStatsLine[] = [];
  let settledCount = 0;
  let openCount = 0;
  let provisionalCount = 0;

  for (const row of signals) {
    const existing = existingBySignalId.get(row.id);
    if (existing) {
      settledCount += 1;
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
      lines.push({
        signalId: row.id,
        side: row.side,
        symbol: row.symbol,
        totalPips: existing.totalPips,
        usdPnl,
        summary: existing.summary,
        stillOpen: Boolean(existing.stillOpen),
        legs,
        settled: true,
        provisional: false,
      });
      continue;
    }

    const parsed = storedToParsed(row);
    const warnSuffix =
      parsed.warnings.length > 0 ? ` ⚠ ${parsed.warnings.join("; ")}` : "";

    const quote = ohlcBySymbol.get(row.symbol);
    if (!quote) {
      openCount += 1;
      lines.push({
        signalId: row.id,
        side: row.side,
        symbol: row.symbol,
        totalPips: 0,
        usdPnl: 0,
        summary: `${row.side} ${row.symbol} @ ${row.entry}: open (no OHLC yet)${warnSuffix}`,
        stillOpen: true,
        settled: false,
        provisional: false,
      });
      continue;
    }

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

    if (result.stillOpen) {
      openCount += 1;
      provisionalCount += 1;
      lines.push({
        signalId: row.id,
        side: row.side,
        symbol: row.symbol,
        totalPips: result.totalPips,
        usdPnl,
        summary: `${result.summary} [open]${warnSuffix}`,
        stillOpen: true,
        legs: result.legs,
        settled: false,
        provisional: true,
      });
    } else {
      openCount += 1;
      provisionalCount += 1;
      lines.push({
        signalId: row.id,
        side: row.side,
        symbol: row.symbol,
        totalPips: result.totalPips,
        usdPnl,
        summary: `${result.summary} [provisional]${warnSuffix}`,
        stillOpen: false,
        legs: result.legs,
        settled: false,
        provisional: true,
      });
    }
  }

  const dayUsd = lines.reduce((s, l) => s + l.usdPnl, 0);
  const totals = buildDepositTotals({
    store: opts.store,
    day,
    tz,
    startingBalanceUsd,
    riskPercentPerSignal,
    dayUsdOverride: dayUsd,
  });

  const note =
    provisionalCount > 0
      ? `(live preview · provisional ×${provisionalCount} не записан в DB)`
      : undefined;

  const base = formatDayReport({
    day,
    tz,
    lines,
    totals,
    store: opts.store,
    note,
    dayPipsOverride: lines.reduce((s, l) => s + l.totalPips, 0),
  });

  return {
    ...base,
    openCount,
    settledCount,
    provisionalCount,
    lines,
  };
}
