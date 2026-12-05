import { DateTime } from "luxon";
import type { DailyOhlc } from "../settle/settle.js";
import { routeSymbol } from "./symbols.js";

export type PriceProviderName = "yahoo" | "stooq" | "twelvedata";

export type FetchOhlcOptions = {
  symbol: string;
  /** Calendar date YYYY-MM-DD in report TZ. */
  date: string;
  tz?: string;
  twelveDataApiKey?: string;
  fetchImpl?: typeof fetch;
};

export type FetchOhlcResult = DailyOhlc & {
  provider: PriceProviderName;
};

async function fetchText(url: string, fetchImpl: typeof fetch): Promise<string> {
  const res = await fetchImpl(url, {
    headers: {
      "User-Agent": "signalbotsuper/1.0 (+https://github.com/alionsbit/signalbotsuper)",
      Accept: "application/json,text/plain,*/*",
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.text();
}


async function fetchYahooChartJson(
  yahooSymbol: string,
  period1: number,
  period2: number,
  fetchImpl: typeof fetch,
): Promise<{
  timestamp?: number[];
  indicators?: { quote?: Array<{ open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[] }> };
  meta?: { timezone?: string; exchangeTimezoneName?: string };
}> {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}` +
    `?interval=1d&period1=${period1}&period2=${period2}`;
  const text = await fetchText(url, fetchImpl);
  const json = JSON.parse(text) as {
    chart?: {
      result?: Array<{
        timestamp?: number[];
        indicators?: { quote?: Array<{ open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[] }> };
        meta?: { timezone?: string; exchangeTimezoneName?: string };
      }>;
    };
  };
  const result = json.chart?.result?.[0];
  if (!result) throw new Error(`Yahoo: no daily bars for ${yahooSymbol}`);
  return result;
}

/**
 * Yahoo Finance chart v8 — no API key.
 * Uses daily candles and picks the bar whose exchange date matches.
 */
export async function fetchYahooDaily(
  symbol: string,
  date: string,
  tz: string,
  fetchImpl: typeof fetch,
): Promise<DailyOhlc> {
  const route = routeSymbol(symbol);
  const day = DateTime.fromISO(date, { zone: tz }).startOf("day");
  if (!day.isValid) throw new Error(`Invalid date ${date}`);

  const period1 = Math.floor(day.minus({ days: 3 }).toSeconds());
  const period2 = Math.floor(day.plus({ days: 2 }).toSeconds());
  const yahooSymbols = [route.yahoo, ...(route.yahooAlternates ?? [])];
  const errors: string[] = [];

  for (const yahooSymbol of yahooSymbols) {
    try {
      const result = await fetchYahooChartJson(yahooSymbol, period1, period2, fetchImpl);
      const quote = result.indicators?.quote?.[0];
      const timestamps = result.timestamp;
      if (!quote || !timestamps?.length) {
        throw new Error(`Yahoo: no daily bars for ${yahooSymbol}`);
      }
      const exchangeTz = result.meta?.exchangeTimezoneName || result.meta?.timezone || "UTC";
      for (let i = 0; i < timestamps.length; i++) {
        const barDay = DateTime.fromSeconds(timestamps[i], { zone: exchangeTz }).toISODate();
        if (barDay !== date) continue;
        const open = quote.open?.[i];
        const high = quote.high?.[i];
        const low = quote.low?.[i];
        const close = quote.close?.[i];
        if ([open, high, low, close].some((v) => v == null || !Number.isFinite(v))) {
          throw new Error(`Yahoo: incomplete OHLC for ${yahooSymbol} on ${date}`);
        }
        return { date, open: open!, high: high!, low: low!, close: close! };
      }
      throw new Error(`Yahoo: no bar for ${yahooSymbol} on ${date}`);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  throw new Error(errors.join("; ") || `Yahoo: failed for ${route.canonical}`);
}

/**
 * Stooq daily CSV — no API key.
 * URL pattern: https://stooq.com/q/d/l/?s=xauusd&i=d
 */
export async function fetchStooqDaily(
  symbol: string,
  date: string,
  fetchImpl: typeof fetch,
): Promise<DailyOhlc> {
  const route = routeSymbol(symbol);
  const url = `https://stooq.com/q/d/l/?s=${encodeURIComponent(route.stooq)}&i=d`;
  const text = await fetchText(url, fetchImpl);
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) throw new Error(`Stooq: empty CSV for ${route.stooq}`);

  // Date,Open,High,Low,Close,Volume
  for (let i = lines.length - 1; i >= 1; i--) {
    const cols = lines[i].split(",");
    if (cols.length < 5) continue;
    const [d, o, h, l, c] = cols;
    if (d !== date) continue;
    const open = Number(o);
    const high = Number(h);
    const low = Number(l);
    const close = Number(c);
    if (![open, high, low, close].every(Number.isFinite)) {
      throw new Error(`Stooq: bad OHLC for ${route.stooq} on ${date}`);
    }
    return { date, open, high, low, close };
  }

  throw new Error(`Stooq: no bar for ${route.stooq} on ${date}`);
}

/**
 * Twelve Data time_series — optional fallback when primary providers fail.
 * Free tier ~800 req/day; we call at most once per symbol/day via cache.
 */
export async function fetchTwelveDataDaily(
  symbol: string,
  date: string,
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<DailyOhlc> {
  const route = routeSymbol(symbol);
  const url =
    `https://api.twelvedata.com/time_series` +
    `?symbol=${encodeURIComponent(route.twelveData)}` +
    `&interval=1day&outputsize=10&apikey=${encodeURIComponent(apiKey)}`;

  const text = await fetchText(url, fetchImpl);
  const json = JSON.parse(text) as {
    values?: Array<{ datetime: string; open: string; high: string; low: string; close: string }>;
    status?: string;
    message?: string;
  };

  if (!json.values?.length) {
    throw new Error(`Twelve Data: ${json.message ?? "no values"} for ${route.twelveData}`);
  }

  const row = json.values.find((v) => v.datetime.startsWith(date));
  if (!row) throw new Error(`Twelve Data: no bar for ${route.twelveData} on ${date}`);

  const open = Number(row.open);
  const high = Number(row.high);
  const low = Number(row.low);
  const close = Number(row.close);
  if (![open, high, low, close].every(Number.isFinite)) {
    throw new Error(`Twelve Data: bad OHLC for ${route.twelveData} on ${date}`);
  }
  return { date, open, high, low, close };
}

export type LastPriceResult = {
  symbol: string;
  price: number;
  provider: PriceProviderName;
  fetchedAt: string;
};

/**
 * Yahoo last price via short chart range (no API key).
 * Prefer meta.regularMarketPrice; fall back to latest close.
 */
export async function fetchYahooLastPrice(
  symbol: string,
  fetchImpl: typeof fetch,
): Promise<number> {
  const route = routeSymbol(symbol);
  const yahooSymbols = [route.yahoo, ...(route.yahooAlternates ?? [])];
  const errors: string[] = [];

  for (const yahooSymbol of yahooSymbols) {
    try {
      const url =
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}` +
        `?interval=5m&range=1d`;
      const text = await fetchText(url, fetchImpl);
      const json = JSON.parse(text) as {
        chart?: {
          result?: Array<{
            meta?: { regularMarketPrice?: number };
            indicators?: { quote?: Array<{ close?: (number | null)[] }> };
          }>;
        };
      };
      const result = json.chart?.result?.[0];
      const metaPrice = result?.meta?.regularMarketPrice;
      if (metaPrice != null && Number.isFinite(metaPrice)) return metaPrice;
      const closes = result?.indicators?.quote?.[0]?.close ?? [];
      for (let i = closes.length - 1; i >= 0; i--) {
        const c = closes[i];
        if (c != null && Number.isFinite(c)) return c;
      }
      throw new Error(`Yahoo: no last price for ${yahooSymbol}`);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  throw new Error(errors.join("; ") || `Yahoo: no last price for ${route.canonical}`);
}


/**
 * Stooq last-row CSV (no API key): Date,Time,Open,High,Low,Close,Volume
 */
export async function fetchStooqLastPrice(
  symbol: string,
  fetchImpl: typeof fetch,
): Promise<number> {
  const route = routeSymbol(symbol);
  const url = `https://stooq.com/q/l/?s=${encodeURIComponent(route.stooq)}&f=sd2t2ohlcv&h&e=csv`;
  const text = await fetchText(url, fetchImpl);
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) throw new Error(`Stooq: empty last quote for ${route.stooq}`);
  const cols = lines[1].split(",");
  // Symbol,Date,Time,Open,High,Low,Close,Volume
  const close = Number(cols[6] ?? cols[cols.length - 2]);
  if (!Number.isFinite(close)) {
    throw new Error(`Stooq: bad last price for ${route.stooq}`);
  }
  return close;
}

/**
 * Free-first last price for live crypto TP checks.
 * Callers must cache aggressively (TTL) — poll every few minutes only.
 */
export async function fetchLastPrice(opts: {
  symbol: string;
  twelveDataApiKey?: string;
  fetchImpl?: typeof fetch;
  fetchedAt?: string;
}): Promise<LastPriceResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const fetchedAt = opts.fetchedAt ?? new Date().toISOString();
  const errors: string[] = [];

  try {
    const price = await fetchYahooLastPrice(opts.symbol, fetchImpl);
    return { symbol: opts.symbol, price, provider: "yahoo", fetchedAt };
  } catch (err) {
    errors.push(`yahoo: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const price = await fetchStooqLastPrice(opts.symbol, fetchImpl);
    return { symbol: opts.symbol, price, provider: "stooq", fetchedAt };
  } catch (err) {
    errors.push(`stooq: ${err instanceof Error ? err.message : String(err)}`);
  }

  throw new Error(
    `All last-price providers failed for ${opts.symbol}: ${errors.join("; ")}`,
  );
}

/**
 * Free-first OHLC: Yahoo → Stooq → optional Twelve Data.
 * Callers should cache 1 bar / symbol / day.
 */
export async function fetchDailyOhlc(opts: FetchOhlcOptions): Promise<FetchOhlcResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const tz = opts.tz ?? "Europe/Podgorica";
  const errors: string[] = [];

  try {
    const ohlc = await fetchYahooDaily(opts.symbol, opts.date, tz, fetchImpl);
    return { ...ohlc, provider: "yahoo" };
  } catch (err) {
    errors.push(`yahoo: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const ohlc = await fetchStooqDaily(opts.symbol, opts.date, fetchImpl);
    return { ...ohlc, provider: "stooq" };
  } catch (err) {
    errors.push(`stooq: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (opts.twelveDataApiKey) {
    try {
      const ohlc = await fetchTwelveDataDaily(
        opts.symbol,
        opts.date,
        opts.twelveDataApiKey,
        fetchImpl,
      );
      return { ...ohlc, provider: "twelvedata" };
    } catch (err) {
      errors.push(`twelvedata: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(`All price providers failed for ${opts.symbol} ${opts.date}: ${errors.join("; ")}`);
}
