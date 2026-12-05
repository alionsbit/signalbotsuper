import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { inferSideFromLevels, type ParsedSignal } from "../parse/signal.js";
import type { DailyOhlc, SettlementResult } from "../settle/settle.js";
import type { PriceProviderName } from "../prices/provider.js";

export type StoredSignal = {
  id: number;
  chatId: string;
  messageId: number;
  side: string;
  symbol: string;
  entry: number;
  takeProfitsJson: string;
  stopLoss: number;
  rawText: string;
  receivedAt: string;
  signalDay: string;
};

export type StoredSettlement = {
  id: number;
  signalId: number;
  settleDay: string;
  totalPips: number;
  usdPnl: number;
  fullStop: number;
  anyTpHit: number;
  stillOpen: number;
  summary: string;
  legsJson: string;
  provider: string | null;
  createdAt: string;
};

export class Store {
  readonly db: Database.Database;

  constructor(sqlitePath: string) {
    fs.mkdirSync(path.dirname(path.resolve(sqlitePath)), { recursive: true });
    this.db = new Database(sqlitePath);
    this.db.pragma("journal_mode = WAL");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS signals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL,
        message_id INTEGER NOT NULL,
        side TEXT NOT NULL,
        symbol TEXT NOT NULL,
        entry REAL NOT NULL,
        take_profits_json TEXT NOT NULL,
        stop_loss REAL NOT NULL,
        raw_text TEXT NOT NULL,
        received_at TEXT NOT NULL,
        signal_day TEXT NOT NULL,
        UNIQUE(chat_id, message_id)
      );

      CREATE TABLE IF NOT EXISTS ohlc_cache (
        symbol TEXT NOT NULL,
        day TEXT NOT NULL,
        open REAL NOT NULL,
        high REAL NOT NULL,
        low REAL NOT NULL,
        close REAL NOT NULL,
        provider TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        PRIMARY KEY (symbol, day)
      );

      CREATE TABLE IF NOT EXISTS settlements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        signal_id INTEGER NOT NULL UNIQUE,
        settle_day TEXT NOT NULL,
        total_pips REAL NOT NULL,
        full_stop INTEGER NOT NULL,
        any_tp_hit INTEGER NOT NULL,
        still_open INTEGER NOT NULL,
        summary TEXT NOT NULL,
        legs_json TEXT NOT NULL,
        provider TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (signal_id) REFERENCES signals(id)
      );

      -- Live crypto TP/BE alerts already posted to VIP (idempotent).
      CREATE TABLE IF NOT EXISTS live_alerts (
        signal_id INTEGER NOT NULL,
        kind TEXT NOT NULL, -- 'tp1' | 'tp2' | 'tp3' | 'tp4' | 'be'
        posted_at TEXT NOT NULL,
        price REAL,
        PRIMARY KEY (signal_id, kind),
        FOREIGN KEY (signal_id) REFERENCES signals(id)
      );

      -- Short-TTL last-price cache so live polls do not burn free quote quota.
      CREATE TABLE IF NOT EXISTS quote_cache (
        symbol TEXT PRIMARY KEY,
        price REAL NOT NULL,
        provider TEXT NOT NULL,
        fetched_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_signals_day ON signals(signal_day);
      CREATE INDEX IF NOT EXISTS idx_settlements_day ON settlements(settle_day);
    `);

    // Additive column for deposit tracking (safe on existing VPS DBs).
    const cols = this.db.prepare(`PRAGMA table_info(settlements)`).all() as Array<{
      name: string;
    }>;
    if (!cols.some((c) => c.name === "usd_pnl")) {
      this.db.exec(`ALTER TABLE settlements ADD COLUMN usd_pnl REAL NOT NULL DEFAULT 0`);
    }
  }

  insertSignal(input: {
    chatId: string;
    messageId: number;
    parsed: ParsedSignal;
    receivedAt: string;
    signalDay: string;
  }): StoredSignal | null {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO signals (
        chat_id, message_id, side, symbol, entry, take_profits_json,
        stop_loss, raw_text, received_at, signal_day
      ) VALUES (
        @chatId, @messageId, @side, @symbol, @entry, @takeProfitsJson,
        @stopLoss, @rawText, @receivedAt, @signalDay
      )
    `);

    const info = stmt.run({
      chatId: input.chatId,
      messageId: input.messageId,
      side: input.parsed.side,
      symbol: input.parsed.symbol,
      entry: input.parsed.entry,
      takeProfitsJson: JSON.stringify(input.parsed.takeProfits),
      stopLoss: input.parsed.stopLoss,
      rawText: input.parsed.rawText,
      receivedAt: input.receivedAt,
      signalDay: input.signalDay,
    });

    if (info.changes === 0) return null;

    return this.getSignalById(Number(info.lastInsertRowid))!;
  }

  getSignalById(id: number): StoredSignal | undefined {
    const row = this.db
      .prepare(
        `SELECT id, chat_id as chatId, message_id as messageId, side, symbol, entry,
                take_profits_json as takeProfitsJson, stop_loss as stopLoss, raw_text as rawText,
                received_at as receivedAt, signal_day as signalDay
         FROM signals WHERE id = ?`,
      )
      .get(id) as StoredSignal | undefined;
    return row;
  }

  listSignalsForDay(signalDay: string): StoredSignal[] {
    return this.db
      .prepare(
        `SELECT id, chat_id as chatId, message_id as messageId, side, symbol, entry,
                take_profits_json as takeProfitsJson, stop_loss as stopLoss, raw_text as rawText,
                received_at as receivedAt, signal_day as signalDay
         FROM signals WHERE signal_day = ? ORDER BY id ASC`,
      )
      .all(signalDay) as StoredSignal[];
  }

  listUnsettleSignalsForDay(signalDay: string): StoredSignal[] {
    return this.db
      .prepare(
        `SELECT s.id, s.chat_id as chatId, s.message_id as messageId, s.side, s.symbol, s.entry,
                s.take_profits_json as takeProfitsJson, s.stop_loss as stopLoss, s.raw_text as rawText,
                s.received_at as receivedAt, s.signal_day as signalDay
         FROM signals s
         LEFT JOIN settlements st ON st.signal_id = s.id
         WHERE s.signal_day = ? AND st.id IS NULL
         ORDER BY s.id ASC`,
      )
      .all(signalDay) as StoredSignal[];
  }

  getCachedOhlc(symbol: string, day: string): (DailyOhlc & { provider: string }) | undefined {
    const row = this.db
      .prepare(
        `SELECT day as date, open, high, low, close, provider
         FROM ohlc_cache WHERE symbol = ? AND day = ?`,
      )
      .get(symbol, day) as (DailyOhlc & { provider: string }) | undefined;
    return row;
  }

  putCachedOhlc(
    symbol: string,
    ohlc: DailyOhlc,
    provider: PriceProviderName,
    fetchedAt: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO ohlc_cache (symbol, day, open, high, low, close, provider, fetched_at)
         VALUES (@symbol, @day, @open, @high, @low, @close, @provider, @fetchedAt)
         ON CONFLICT(symbol, day) DO UPDATE SET
           open = excluded.open,
           high = excluded.high,
           low = excluded.low,
           close = excluded.close,
           provider = excluded.provider,
           fetched_at = excluded.fetched_at`,
      )
      .run({
        symbol,
        day: ohlc.date,
        open: ohlc.open,
        high: ohlc.high,
        low: ohlc.low,
        close: ohlc.close,
        provider,
        fetchedAt,
      });
  }

  saveSettlement(input: {
    signalId: number;
    settleDay: string;
    result: SettlementResult;
    usdPnl: number;
    provider: string | null;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO settlements (
           signal_id, settle_day, total_pips, usd_pnl, full_stop, any_tp_hit, still_open,
           summary, legs_json, provider, created_at
         ) VALUES (
           @signalId, @settleDay, @totalPips, @usdPnl, @fullStop, @anyTpHit, @stillOpen,
           @summary, @legsJson, @provider, @createdAt
         )
         ON CONFLICT(signal_id) DO UPDATE SET
           settle_day = excluded.settle_day,
           total_pips = excluded.total_pips,
           usd_pnl = excluded.usd_pnl,
           full_stop = excluded.full_stop,
           any_tp_hit = excluded.any_tp_hit,
           still_open = excluded.still_open,
           summary = excluded.summary,
           legs_json = excluded.legs_json,
           provider = excluded.provider,
           created_at = excluded.created_at`,
      )
      .run({
        signalId: input.signalId,
        settleDay: input.settleDay,
        totalPips: input.result.totalPips,
        usdPnl: input.usdPnl,
        fullStop: input.result.fullStop ? 1 : 0,
        anyTpHit: input.result.anyTpHit ? 1 : 0,
        stillOpen: input.result.stillOpen ? 1 : 0,
        summary: input.result.summary,
        legsJson: JSON.stringify(input.result.legs),
        provider: input.provider,
        createdAt: input.createdAt,
      });
  }

  listSettlementsForDay(
    settleDay: string,
  ): Array<
    StoredSettlement & { side: string; symbol: string; entry: number; stopLoss: number }
  > {
    return this.db
      .prepare(
        `SELECT st.id, st.signal_id as signalId, st.settle_day as settleDay, st.total_pips as totalPips,
                COALESCE(st.usd_pnl, 0) as usdPnl,
                st.full_stop as fullStop, st.any_tp_hit as anyTpHit, st.still_open as stillOpen,
                st.summary, st.legs_json as legsJson, st.provider, st.created_at as createdAt,
                s.side, s.symbol, s.entry, s.stop_loss as stopLoss
         FROM settlements st
         JOIN signals s ON s.id = st.signal_id
         WHERE st.settle_day = ?
         ORDER BY st.id ASC`,
      )
      .all(settleDay) as Array<
      StoredSettlement & { side: string; symbol: string; entry: number; stopLoss: number }
    >;
  }

  /** Sum stored USD PnL for settle_day in [fromDay, toDay] inclusive. */
  sumUsdPnlBetween(fromDay: string, toDay: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(usd_pnl), 0) as total
         FROM settlements
         WHERE settle_day >= ? AND settle_day <= ?`,
      )
      .get(fromDay, toDay) as { total: number };
    return Number(row.total) || 0;
  }

  /** All-time stored USD PnL from bot start. */
  sumUsdPnlAllTime(): number {
    const row = this.db
      .prepare(`SELECT COALESCE(SUM(usd_pnl), 0) as total FROM settlements`)
      .get() as { total: number };
    return Number(row.total) || 0;
  }

  /** Sum total_pips for settle_day in [fromDay, toDay] inclusive. */
  sumPipsBetween(fromDay: string, toDay: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(total_pips), 0) as total
         FROM settlements
         WHERE settle_day >= ? AND settle_day <= ?`,
      )
      .get(fromDay, toDay) as { total: number };
    return Number(row.total) || 0;
  }

  /** Per-day pip totals for inclusive range (days with no settlements omitted). */
  sumPipsByDayBetween(
    fromDay: string,
    toDay: string,
  ): Array<{ day: string; pips: number }> {
    return this.db
      .prepare(
        `SELECT settle_day as day, COALESCE(SUM(total_pips), 0) as pips
         FROM settlements
         WHERE settle_day >= ? AND settle_day <= ?
         GROUP BY settle_day
         ORDER BY settle_day ASC`,
      )
      .all(fromDay, toDay) as Array<{ day: string; pips: number }>;
  }

  /**
   * Closed settlements (still_open=0) newest first for streak / WR helpers.
   * Joins signal entry/SL for R-multiple recomputation.
   */
  listClosedSettlementsDesc(limit = 500): Array<{
    signalId: number;
    settleDay: string;
    totalPips: number;
    usdPnl: number;
    entry: number;
    stopLoss: number;
    symbol: string;
    takeProfitsJson: string;
  }> {
    return this.db
      .prepare(
        `SELECT st.signal_id as signalId, st.settle_day as settleDay,
                st.total_pips as totalPips, COALESCE(st.usd_pnl, 0) as usdPnl,
                s.entry, s.stop_loss as stopLoss, s.symbol,
                s.take_profits_json as takeProfitsJson
         FROM settlements st
         JOIN signals s ON s.id = st.signal_id
         WHERE st.still_open = 0
         ORDER BY st.settle_day DESC, st.id DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      signalId: number;
      settleDay: string;
      totalPips: number;
      usdPnl: number;
      entry: number;
      stopLoss: number;
      symbol: string;
      takeProfitsJson: string;
    }>;
  }

  countSignals(): number {
    const row = this.db.prepare(`SELECT COUNT(*) as n FROM signals`).get() as {
      n: number;
    };
    return Number(row.n) || 0;
  }

  /** Signals for planned R:R (entry / SL / TP1). */
  listSignalsForRiskReward(limit = 500): Array<{
    entry: number;
    stopLoss: number;
    symbol: string;
    takeProfitsJson: string;
  }> {
    return this.db
      .prepare(
        `SELECT entry, stop_loss as stopLoss, symbol, take_profits_json as takeProfitsJson
         FROM signals
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      entry: number;
      stopLoss: number;
      symbol: string;
      takeProfitsJson: string;
    }>;
  }

  /**
   * Settlements in range with signal fields — used to backfill USD when usd_pnl is 0
   * but closed pips exist.
   */
  listSettlementsBetween(
    fromDay: string,
    toDay: string,
  ): Array<{
    signalId: number;
    settleDay: string;
    totalPips: number;
    usdPnl: number;
    stillOpen: number;
    entry: number;
    stopLoss: number;
    symbol: string;
    legsJson: string;
  }> {
    return this.db
      .prepare(
        `SELECT st.signal_id as signalId, st.settle_day as settleDay,
                st.total_pips as totalPips, COALESCE(st.usd_pnl, 0) as usdPnl,
                st.still_open as stillOpen, st.legs_json as legsJson,
                s.entry, s.stop_loss as stopLoss, s.symbol
         FROM settlements st
         JOIN signals s ON s.id = st.signal_id
         WHERE st.settle_day >= ? AND st.settle_day <= ?
         ORDER BY st.settle_day ASC, st.id ASC`,
      )
      .all(fromDay, toDay) as Array<{
      signalId: number;
      settleDay: string;
      totalPips: number;
      usdPnl: number;
      stillOpen: number;
      entry: number;
      stopLoss: number;
      symbol: string;
      legsJson: string;
    }>;
  }

  /**
   * Unsettled signals with signal_day >= minDay (inclusive), oldest first.
   * Used by the crypto live-alert poller.
   */
  listUnsettledSignalsSince(minDay: string): StoredSignal[] {
    return this.db
      .prepare(
        `SELECT s.id, s.chat_id as chatId, s.message_id as messageId, s.side, s.symbol, s.entry,
                s.take_profits_json as takeProfitsJson, s.stop_loss as stopLoss, s.raw_text as rawText,
                s.received_at as receivedAt, s.signal_day as signalDay
         FROM signals s
         LEFT JOIN settlements st ON st.signal_id = s.id
         WHERE s.signal_day >= ? AND st.id IS NULL
         ORDER BY s.id ASC`,
      )
      .all(minDay) as StoredSignal[];
  }

  listLiveAlertKinds(signalId: number): string[] {
    const rows = this.db
      .prepare(`SELECT kind FROM live_alerts WHERE signal_id = ?`)
      .all(signalId) as Array<{ kind: string }>;
    return rows.map((r) => r.kind);
  }

  /** Insert alert row; returns true if newly recorded (not a duplicate). */
  recordLiveAlert(input: {
    signalId: number;
    kind: string;
    postedAt: string;
    price: number | null;
  }): boolean {
    const info = this.db
      .prepare(
        `INSERT OR IGNORE INTO live_alerts (signal_id, kind, posted_at, price)
         VALUES (@signalId, @kind, @postedAt, @price)`,
      )
      .run({
        signalId: input.signalId,
        kind: input.kind,
        postedAt: input.postedAt,
        price: input.price,
      });
    return info.changes > 0;
  }

  getCachedQuote(
    symbol: string,
  ): { price: number; provider: string; fetchedAt: string } | undefined {
    return this.db
      .prepare(
        `SELECT price, provider, fetched_at as fetchedAt FROM quote_cache WHERE symbol = ?`,
      )
      .get(symbol) as { price: number; provider: string; fetchedAt: string } | undefined;
  }

  putCachedQuote(input: {
    symbol: string;
    price: number;
    provider: string;
    fetchedAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO quote_cache (symbol, price, provider, fetched_at)
         VALUES (@symbol, @price, @provider, @fetchedAt)
         ON CONFLICT(symbol) DO UPDATE SET
           price = excluded.price,
           provider = excluded.provider,
           fetched_at = excluded.fetched_at`,
      )
      .run(input);
  }

  close(): void {
    this.db.close();
  }
}

export function storedToParsed(row: StoredSignal): ParsedSignal {
  const takeProfits = JSON.parse(row.takeProfitsJson) as number[];
  const storedSide = row.side as ParsedSignal["side"];
  const inferred =
    inferSideFromLevels({
      entry: row.entry,
      takeProfits,
      stopLoss: row.stopLoss,
    }) ?? storedSide;
  const warnings: string[] = [];
  if (inferred !== storedSide) {
    warnings.push(
      `Stored side ${storedSide} differs from levels-inferred ${inferred}; using inferred for settle`,
    );
  }
  return {
    side: inferred,
    symbols: [row.symbol],
    symbol: row.symbol,
    entry: row.entry,
    takeProfits,
    stopLoss: row.stopLoss,
    rawText: row.rawText,
    soft: /#SOFT\b/i.test(row.rawText),
    warnings,
  };
}
