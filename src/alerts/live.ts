import { DateTime } from "luxon";
import type { Bot } from "grammy";
import type { AppConfig } from "../config.js";
import { Store, storedToParsed, type StoredSignal } from "../db/store.js";
import { fetchLastPrice } from "../prices/provider.js";
import { isCryptoSymbol } from "../prices/symbols.js";
import type { Side } from "../parse/signal.js";
import { priceTagsLevel } from "../settle/settle.js";

const TP_ORDINALS_RU = ["Первый", "Второй", "Третий", "Четвёртый"] as const;

export type LiveAlertEvent = {
  signalId: number;
  kind: "tp1" | "tp2" | "tp3" | "tp4" | "be";
  text: string;
  price: number;
};

export function tpAlertKind(index1Based: number): LiveAlertEvent["kind"] {
  if (index1Based < 1 || index1Based > 4) {
    throw new Error(`TP index out of range: ${index1Based}`);
  }
  return `tp${index1Based}` as LiveAlertEvent["kind"];
}

export function formatTpAlertRu(index1Based: number, meta: {
  side: Side;
  symbol: string;
  tpPrice: number;
  last: number;
}): string {
  const ordinal = TP_ORDINALS_RU[index1Based - 1] ?? `${index1Based}-й`;
  return (
    `🎯 ${ordinal} тейк-профит достигнут!\n` +
    `${meta.symbol} ${meta.side} · TP${index1Based} @ ${meta.tpPrice} (last ${meta.last})`
  );
}

export function formatBeAlertRu(meta: {
  side: Side;
  symbol: string;
  afterTp: number;
  last: number;
}): string {
  return (
    `🛡 Стоп-лосс в безубыток!\n` +
    `${meta.symbol} ${meta.side} · остаток после TP${meta.afterTp} (last ${meta.last})`
  );
}

/**
 * Detect new TP hits (contiguous from TP1) and a one-shot BE alert after the first TP
 * when remaining size would move to break-even.
 */
export function detectLiveAlerts(opts: {
  signal: StoredSignal;
  last: number;
  already: Set<string>;
}): LiveAlertEvent[] {
  const parsed = storedToParsed(opts.signal);
  if (!isCryptoSymbol(parsed.symbol)) return [];

  const events: LiveAlertEvent[] = [];
  let lastHit = -1;

  for (let i = 0; i < parsed.takeProfits.length; i++) {
    const tp = parsed.takeProfits[i];
    if (!priceTagsLevel(parsed.side, "tp", tp, opts.last)) break;
    lastHit = i;
    const kind = tpAlertKind(i + 1);
    if (opts.already.has(kind)) continue;
    events.push({
      signalId: opts.signal.id,
      kind,
      price: opts.last,
      text: formatTpAlertRu(i + 1, {
        side: parsed.side,
        symbol: parsed.symbol,
        tpPrice: tp,
        last: opts.last,
      }),
    });
  }

  if (lastHit >= 0) {
    const remaining = parsed.takeProfits.length - (lastHit + 1);
    // After a hit TP, remaining size → BE; alert once (crypto live path).
    if (remaining > 0 && !opts.already.has("be")) {
      events.push({
        signalId: opts.signal.id,
        kind: "be",
        price: opts.last,
        text: formatBeAlertRu({
          side: parsed.side,
          symbol: parsed.symbol,
          afterTp: lastHit + 1,
          last: opts.last,
        }),
      });
    }
  }

  return events;
}

async function resolveLastPrice(opts: {
  store: Store;
  symbol: string;
  ttlMs: number;
  twelveDataApiKey?: string;
  now: DateTime;
}): Promise<number | null> {
  const cached = opts.store.getCachedQuote(opts.symbol);
  if (cached) {
    const fetched = DateTime.fromISO(cached.fetchedAt);
    if (
      fetched.isValid &&
      opts.now.toMillis() - fetched.toMillis() <= opts.ttlMs
    ) {
      return cached.price;
    }
  }

  try {
    const quote = await fetchLastPrice({
      symbol: opts.symbol,
      twelveDataApiKey: opts.twelveDataApiKey,
      fetchedAt: opts.now.toUTC().toISO()!,
    });
    opts.store.putCachedQuote({
      symbol: opts.symbol,
      price: quote.price,
      provider: quote.provider,
      fetchedAt: quote.fetchedAt,
    });
    return quote.price;
  } catch (err) {
    console.error(`[live-alerts] quote failed for ${opts.symbol}:`, err);
    // Stale cache is better than skipping the whole poll when providers flap.
    if (cached) return cached.price;
    return null;
  }
}

/**
 * Poll open crypto signals and post new TP / BE alerts to the report DM.
 * Never posts to the VIP channel. Gold/forex skipped via `isCryptoSymbol`.
 */
export async function runLiveAlertPoll(opts: {
  bot: Bot;
  store: Store;
  config: AppConfig;
  now?: DateTime;
}): Promise<{ checked: number; posted: number; events: LiveAlertEvent[] }> {
  const { bot, store, config } = opts;
  if (!config.liveAlertsEnabled) {
    return { checked: 0, posted: 0, events: [] };
  }

  const now = opts.now ?? DateTime.now().setZone(config.reportTz);
  const minDay = now.minus({ days: config.liveAlertLookbackDays - 1 }).toISODate()!;
  const candidates = store
    .listUnsettledSignalsSince(minDay)
    .filter((s) => isCryptoSymbol(s.symbol));

  if (candidates.length === 0) {
    return { checked: 0, posted: 0, events: [] };
  }

  const symbols = [...new Set(candidates.map((s) => s.symbol))];
  const priceBySymbol = new Map<string, number>();
  for (const symbol of symbols) {
    const price = await resolveLastPrice({
      store,
      symbol,
      ttlMs: config.liveQuoteTtlMs,
      twelveDataApiKey: config.twelveDataApiKey,
      now,
    });
    if (price != null) priceBySymbol.set(symbol, price);
  }

  const postedAt = now.toISO()!;
  const events: LiveAlertEvent[] = [];
  let posted = 0;

  for (const signal of candidates) {
    const last = priceBySymbol.get(signal.symbol);
    if (last == null) continue;
    const already = new Set(store.listLiveAlertKinds(signal.id));
    const fresh = detectLiveAlerts({ signal, last, already });
    for (const event of fresh) {
      // Record before send so a crash mid-loop does not double-post on retry.
      const isNew = store.recordLiveAlert({
        signalId: event.signalId,
        kind: event.kind,
        postedAt,
        price: event.price,
      });
      if (!isNew) continue;
      await bot.api.sendMessage(config.reportChatId, event.text);
      posted += 1;
      events.push(event);
    }
  }

  if (posted > 0) {
    console.log(`[live-alerts] posted ${posted} alert(s) (checked ${candidates.length})`);
  }
  return { checked: candidates.length, posted, events };
}
