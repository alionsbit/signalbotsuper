/**
 * One-shot ingest of a VIP signal from a text file (or stdin).
 * Usage: npm run ingest:once -- path/to/signal.txt
 *        cat signal.txt | npm run ingest:once -- -
 *
 * Optional env:
 *   INGEST_MESSAGE_ID — override Telegram message_id (default: unix seconds)
 *   INGEST_CHAT_ID — override chat id (default: VIP_CHAT_ID)
 */
import { readFileSync } from "node:fs";
import { DateTime } from "luxon";
import { loadConfig } from "../config.js";
import { Store } from "../db/store.js";
import { parseSignal } from "../parse/signal.js";

async function main(): Promise<void> {
  const arg = process.argv[2];
  if (!arg) {
    console.error("Usage: npm run ingest:once -- <file|->");
    process.exit(2);
  }

  const raw =
    arg === "-"
      ? readFileSync(0, "utf8")
      : readFileSync(arg, "utf8");

  const parsed = parseSignal(raw);
  if (!parsed) {
    console.error("Parse failed — text is not a VIP LONG/SHORT signal.");
    process.exit(1);
  }

  const config = loadConfig();
  const store = new Store(config.sqlitePath);
  const chatId = process.env.INGEST_CHAT_ID?.trim() || config.vipChatId;
  const messageId = Number(
    process.env.INGEST_MESSAGE_ID?.trim() || Math.floor(Date.now() / 1000),
  );
  const now = DateTime.now().setZone(config.reportTz);
  const receivedAt = now.toISO()!;
  const signalDay = now.toISODate()!;

  const inserted = store.insertSignal({
    chatId,
    messageId,
    parsed,
    receivedAt,
    signalDay,
  });
  store.close();

  if (!inserted) {
    console.error(`Already stored chat=${chatId} messageId=${messageId}`);
    process.exit(1);
  }

  console.log(
    `Ingested #${inserted.id}: ${parsed.side} ${parsed.symbol} @ ${parsed.entry} ` +
      `TPs=${JSON.stringify(parsed.takeProfits)} SL=${parsed.stopLoss} day=${signalDay}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
