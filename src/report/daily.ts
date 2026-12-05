import { DateTime } from "luxon";
import type { Bot } from "grammy";
import type { AppConfig } from "../config.js";
import { Store, storedToParsed } from "../db/store.js";
import { fetchDailyOhlc } from "../prices/provider.js";
import { settleSignal } from "../settle/settle.js";

export type DayReportLine = {
  signalId: number;
  side: string;
  symbol: string;
  totalPips: number;
  summary: string;
  stillOpen: boolean;
};

export type DayReport = {
  day: string;
  lines: DayReportLine[];
  totalPips: number;
  text: string;
};

function formatSigned(pips: number): string {
  const sign = pips > 0 ? "+" : "";
  return `${sign}${pips.toFixed(1)}`;
}

export function formatDayReport(day: string, lines: DayReportLine[]): DayReport {
  const totalPips = lines.reduce((s, l) => s + l.totalPips, 0);
  const header = `📊 VIP dnevni izvještaj — ${day} (Europe/Podgorica)`;
  const body =
    lines.length === 0
      ? "Nema signala za danas."
      : lines
          .map((l, i) => {
            const mark = l.stillOpen ? "⏳" : l.totalPips >= 0 ? "✅" : "❌";
            return `${i + 1}. ${mark} ${l.side} ${l.symbol}: ${formatSigned(l.totalPips)} pips\n   ${l.summary}`;
          })
          .join("\n\n");
  const footer = `\n\nUkupno: ${formatSigned(totalPips)} pips (${lines.length} signala)`;
  return { day, lines, totalPips, text: `${header}\n\n${body}${footer}` };
}

/**
 * Settle all unsettled signals for `day`, caching 1 OHLC fetch per unique symbol.
 */
export async function settleDay(opts: {
  store: Store;
  day: string;
  tz: string;
  twelveDataApiKey?: string;
  nowIso?: string;
}): Promise<DayReport> {
  const { store, day, tz, twelveDataApiKey } = opts;
  const nowIso = opts.nowIso ?? DateTime.now().setZone(tz).toISO()!;
  const signals = store.listSignalsForDay(day);

  const uniqueSymbols = [...new Set(signals.map((s) => s.symbol))];
  const ohlcBySymbol = new Map<string, { ohlc: Awaited<ReturnType<typeof fetchDailyOhlc>>; provider: string }>();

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
      lines.push({
        signalId: row.id,
        side: row.side,
        symbol: row.symbol,
        totalPips: existing.totalPips,
        summary: existing.summary,
        stillOpen: Boolean(existing.stillOpen),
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
        summary: `${row.side} ${row.symbol}: no OHLC`,
        stillOpen: true,
      });
      continue;
    }

    const result = settleSignal(storedToParsed(row), quote.ohlc);
    store.saveSettlement({
      signalId: row.id,
      settleDay: day,
      result,
      provider: quote.provider,
      createdAt: nowIso,
    });

    lines.push({
      signalId: row.id,
      side: row.side,
      symbol: row.symbol,
      totalPips: result.totalPips,
      summary: result.summary,
      stillOpen: result.stillOpen,
    });
  }

  return formatDayReport(day, lines);
}

export async function runAndPostDailyReport(opts: {
  bot: Bot;
  store: Store;
  config: AppConfig;
  day?: string;
}): Promise<DayReport> {
  const tz = opts.config.reportTz;
  const day =
    opts.day ??
    DateTime.now().setZone(tz).toISODate()!;

  const report = await settleDay({
    store: opts.store,
    day,
    tz,
    twelveDataApiKey: opts.config.twelveDataApiKey,
  });

  await opts.bot.api.sendMessage(opts.config.vipChatId, report.text);
  return report;
}
