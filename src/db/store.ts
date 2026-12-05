import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { ParsedSignal } from "../parse/signal.js";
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

      -- MT5 bridge fills mirrored into SQLite for /stats visibility.
      CREATE TABLE IF NOT EXISTS mt5_trades (
        signal_id INTEGER PRIMARY KEY,
        status TEXT NOT NULL,
        symbol TEXT NOT NULL,
        lots REAL NOT NULL,
        remaining_lots REAL NOT NULL,
        hit_tps_json TEXT NOT NULL,
        be_applied INTEGER NOT NULL DEFAULT 0,
        order_ticket INTEGER,
        position_ticket INTEGER,
        fills_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (signal_id) REFERENCES signals(id)
      );

      CREATE INDEX IF NOT EXISTS idx_signals_day ON signals(signal_day);
      CREATE INDEX IF NOT EXISTS idx_settlements_day ON settlements(settle_day);
    `);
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
    provider: string | null;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO settlements (
           signal_id, settle_day, total_pips, full_stop, any_tp_hit, still_open,
           summary, legs_json, provider, created_at
         ) VALUES (
           @signalId, @settleDay, @totalPips, @fullStop, @anyTpHit, @stillOpen,
           @summary, @legsJson, @provider, @createdAt
         )
         ON CONFLICT(signal_id) DO UPDATE SET
           settle_day = excluded.settle_day,
           total_pips = excluded.total_pips,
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
        fullStop: input.result.fullStop ? 1 : 0,
        anyTpHit: input.result.anyTpHit ? 1 : 0,
        stillOpen: input.result.stillOpen ? 1 : 0,
        summary: input.result.summary,
        legsJson: JSON.stringify(input.result.legs),
        provider: input.provider,
        createdAt: input.createdAt,
      });
  }

  listSettlementsForDay(settleDay: string): Array<StoredSettlement & { side: string; symbol: string; entry: number }> {
    return this.db
      .prepare(
        `SELECT st.id, st.signal_id as signalId, st.settle_day as settleDay, st.total_pips as totalPips,
                st.full_stop as fullStop, st.any_tp_hit as anyTpHit, st.still_open as stillOpen,
                st.summary, st.legs_json as legsJson, st.provider, st.created_at as createdAt,
                s.side, s.symbol, s.entry
         FROM settlements st
         JOIN signals s ON s.id = st.signal_id
         WHERE st.settle_day = ?
         ORDER BY st.id ASC`,
      )
      .all(settleDay) as Array<StoredSettlement & { side: string; symbol: string; entry: number }>;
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

  upsertMt5Trade(input: {
    signalId: number;
    status: string;
    symbol: string;
    lots: number;
    remainingLots: number;
    hitTpsJson: string;
    beApplied: boolean;
    orderTicket: number | null;
    positionTicket: number | null;
    fillsJson: string;
    updatedAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO mt5_trades (
           signal_id, status, symbol, lots, remaining_lots, hit_tps_json,
           be_applied, order_ticket, position_ticket, fills_json, updated_at
         ) VALUES (
           @signalId, @status, @symbol, @lots, @remainingLots, @hitTpsJson,
           @beApplied, @orderTicket, @positionTicket, @fillsJson, @updatedAt
         )
         ON CONFLICT(signal_id) DO UPDATE SET
           status = excluded.status,
           symbol = excluded.symbol,
           lots = excluded.lots,
           remaining_lots = excluded.remaining_lots,
           hit_tps_json = excluded.hit_tps_json,
           be_applied = excluded.be_applied,
           order_ticket = excluded.order_ticket,
           position_ticket = excluded.position_ticket,
           fills_json = excluded.fills_json,
           updated_at = excluded.updated_at`,
      )
      .run({
        signalId: input.signalId,
        status: input.status,
        symbol: input.symbol,
        lots: input.lots,
        remainingLots: input.remainingLots,
        hitTpsJson: input.hitTpsJson,
        beApplied: input.beApplied ? 1 : 0,
        orderTicket: input.orderTicket,
        positionTicket: input.positionTicket,
        fillsJson: input.fillsJson,
        updatedAt: input.updatedAt,
      });
  }

  getMt5Trade(signalId: number):
    | {
        signalId: number;
        status: string;
        symbol: string;
        lots: number;
        remainingLots: number;
        hitTpsJson: string;
        beApplied: number;
        orderTicket: number | null;
        positionTicket: number | null;
        fillsJson: string;
        updatedAt: string;
      }
    | undefined {
    return this.db
      .prepare(
        `SELECT signal_id as signalId, status, symbol, lots,
                remaining_lots as remainingLots, hit_tps_json as hitTpsJson,
                be_applied as beApplied, order_ticket as orderTicket,
                position_ticket as positionTicket, fills_json as fillsJson,
                updated_at as updatedAt
         FROM mt5_trades WHERE signal_id = ?`,
      )
      .get(signalId) as
      | {
          signalId: number;
          status: string;
          symbol: string;
          lots: number;
          remainingLots: number;
          hitTpsJson: string;
          beApplied: number;
          orderTicket: number | null;
          positionTicket: number | null;
          fillsJson: string;
          updatedAt: string;
        }
      | undefined;
  }

  listMt5TradesForDay(signalDay: string): Array<{
    signalId: number;
    status: string;
    symbol: string;
    lots: number;
    remainingLots: number;
    hitTpsJson: string;
    beApplied: number;
  }> {
    return this.db
      .prepare(
        `SELECT m.signal_id as signalId, m.status, m.symbol, m.lots,
                m.remaining_lots as remainingLots, m.hit_tps_json as hitTpsJson,
                m.be_applied as beApplied
         FROM mt5_trades m
         JOIN signals s ON s.id = m.signal_id
         WHERE s.signal_day = ?
         ORDER BY m.signal_id ASC`,
      )
      .all(signalDay) as Array<{
      signalId: number;
      status: string;
      symbol: string;
      lots: number;
      remainingLots: number;
      hitTpsJson: string;
      beApplied: number;
    }>;
  }

  close(): void {
    this.db.close();
  }
}

export function storedToParsed(row: StoredSignal): ParsedSignal {
  return {
    side: row.side as ParsedSignal["side"],
    symbols: [row.symbol],
    symbol: row.symbol,
    entry: row.entry,
    takeProfits: JSON.parse(row.takeProfitsJson) as number[],
    stopLoss: row.stopLoss,
    rawText: row.rawText,
    sideInferred: true,
  };
}
