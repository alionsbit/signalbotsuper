import { DateTime } from "luxon";
import type { AppConfig } from "../config.js";
import { Store, storedToParsed } from "../db/store.js";
import { fetchDailyOhlc } from "../prices/provider.js";
import { settleSignal } from "../settle/settle.js";
import { formatDayReport, type DayReport, type DayReportLine } from "./daily.js";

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

function formatSigned(pips: number): string {
  const sign = pips > 0 ? "+" : "";
  return `${sign}${pips.toFixed(1)}`;
}

/**
 * Build a live snapshot for `day` without writing settlements.
 * Settled rows reuse DB; open rows may get a provisional settle against current OHLC.
 */
export async function buildLiveStats(opts: {
  store: Store;
  config: AppConfig;
  day?: string;
}): Promise<LiveStatsReport> {
  const tz = opts.config.reportTz;
  const day = opts.day ?? DateTime.now().setZone(tz).toISODate()!;
  const nowIso = DateTime.now().setZone(tz).toISO()!;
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
      // Cache quote for the day so repeated /stats don't burn quota; do NOT save settlements.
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
      lines.push({
        signalId: row.id,
        side: row.side,
        symbol: row.symbol,
        totalPips: existing.totalPips,
        summary: existing.summary,
        stillOpen: Boolean(existing.stillOpen),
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
        summary: `${row.side} ${row.symbol} @ ${row.entry}: open (no OHLC yet)${warnSuffix}`,
        stillOpen: true,
        settled: false,
        provisional: false,
      });
      continue;
    }

    const result = settleSignal(parsed, quote.ohlc);
    if (result.stillOpen) {
      openCount += 1;
      lines.push({
        signalId: row.id,
        side: row.side,
        symbol: row.symbol,
        totalPips: result.totalPips,
        summary: `${result.summary} [open]${warnSuffix}`,
        stillOpen: true,
        settled: false,
        provisional: true,
      });
      provisionalCount += 1;
    } else {
      // Would settle at 22:00 — show provisional outcome without persisting.
      openCount += 1;
      provisionalCount += 1;
      lines.push({
        signalId: row.id,
        side: row.side,
        symbol: row.symbol,
        totalPips: result.totalPips,
        summary: `${result.summary} [provisional]${warnSuffix}`,
        stillOpen: false,
        settled: false,
        provisional: true,
      });
    }
  }

  const base = formatDayReport(day, lines);
  const header = `📈 Live VIP stats — ${day} (Europe/Podgorica)`;
  const counts =
    `Open: ${openCount} · Settled: ${settledCount}` +
    (provisionalCount > 0 ? ` · Provisional: ${provisionalCount}` : "");
  const body =
    lines.length === 0
      ? "Nema signala za danas."
      : lines
          .map((l, i) => {
            const mark = l.settled
              ? l.stillOpen
                ? "⏳"
                : l.totalPips >= 0
                  ? "✅"
                  : "❌"
              : l.provisional
                ? "🔎"
                : "🔓";
            const tag = l.settled ? "settled" : l.provisional ? "provisional" : "open";
            return `${i + 1}. ${mark} [${tag}] ${l.side} ${l.symbol}: ${formatSigned(l.totalPips)} pips\n   ${l.summary}`;
          })
          .join("\n\n");
  const footer = `\n\nUkupno: ${formatSigned(base.totalPips)} pips (${lines.length} signala)\n${counts}\n(Ne čeka 22:00; provisional nije upisan u DB.)`;

  return {
    ...base,
    text: `${header}\n\n${body}${footer}`,
    openCount,
    settledCount,
    provisionalCount,
    lines,
  };
}
