import { DateTime } from "luxon";
import type { Bot } from "grammy";
import type { AppConfig } from "../config.js";
import { Store, storedToParsed } from "../db/store.js";
import { fetchDailyOhlc } from "../prices/provider.js";
import { settleSignal } from "../settle/settle.js";
import {
  formatDepositFooter,
  formatSignedNumber,
  monthBounds,
  usdFromPips,
  type DepositTotals,
} from "./pnl.js";

export type DayReportLine = {
  signalId: number;
  side: string;
  symbol: string;
  totalPips: number;
  usdPnl: number;
  summary: string;
  stillOpen: boolean;
};

export type DayReport = {
  day: string;
  lines: DayReportLine[];
  totalPips: number;
  totals: DepositTotals;
  text: string;
};

function formatSigned(pips: number): string {
  return formatSignedNumber(pips, 1);
}

export function formatDayReport(opts: {
  day: string;
  lines: DayReportLine[];
  totals: DepositTotals;
  /** Optional header override (e.g. live preview). */
  header?: string;
  /** Extra footer lines after deposit block. */
  extraFooter?: string;
}): DayReport {
  const { day, lines, totals } = opts;
  const totalPips = lines.reduce((s, l) => s + l.totalPips, 0);
  const header =
    opts.header ?? `📊 VIP dnevni izvještaj — ${day} (Europe/Podgorica)`;
  const body =
    lines.length === 0
      ? "Nema signala za danas."
      : lines
          .map((l, i) => {
            const mark = l.stillOpen ? "⏳" : l.totalPips >= 0 ? "✅" : "❌";
            return `${i + 1}. ${mark} ${l.side} ${l.symbol}: ${formatSigned(l.totalPips)} pips\n   ${l.summary}`;
          })
          .join("\n\n");
  const ukupno = `\n\nUkupno: ${formatSigned(totalPips)} pips (${lines.length} signala)`;
  const deposit = `\n${formatDepositFooter(totals)}`;
  const extra = opts.extraFooter ? `\n${opts.extraFooter}` : "";
  return {
    day,
    lines,
    totalPips,
    totals,
    text: `${header}\n\n${body}${ukupno}${deposit}${extra}`,
  };
}

function buildDepositTotals(opts: {
  store: Store;
  day: string;
  tz: string;
  startingBalanceUsd: number;
  /** Day USD including provisional lines not yet in DB. */
  dayUsdOverride?: number;
}): DepositTotals {
  const { monthStart, monthEnd } = monthBounds(opts.day, opts.tz);
  const dayUsd =
    opts.dayUsdOverride ?? opts.store.sumUsdPnlBetween(opts.day, opts.day);
  let monthUsd = opts.store.sumUsdPnlBetween(monthStart, monthEnd);
  let allTimeUsd = opts.store.sumUsdPnlAllTime();
  if (opts.dayUsdOverride != null) {
    const settledDayUsd = opts.store.sumUsdPnlBetween(opts.day, opts.day);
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

export { buildDepositTotals };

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
      lines.push({
        signalId: row.id,
        side: row.side,
        symbol: row.symbol,
        totalPips: existing.totalPips,
        usdPnl: existing.usdPnl,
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
    });
  }

  const totals = buildDepositTotals({
    store,
    day,
    tz,
    startingBalanceUsd,
  });
  return formatDayReport({ day, lines, totals });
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
