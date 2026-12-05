/**
 * Manual settle for a given day (defaults to today in REPORT_TZ).
 * Usage: npm run settle:once -- [YYYY-MM-DD]
 *
 * Posts to REPORT_CHAT_ID / REPORT_USER_ID DM (never VIP).
 * For dry-run without Telegram, set DRY_RUN=1.
 */
import { Bot } from "grammy";
import { DateTime } from "luxon";
import { loadConfig } from "../config.js";
import { Store } from "../db/store.js";
import { settleDay, runAndPostDailyReport } from "../report/daily.js";

async function main(): Promise<void> {
  const dayArg = process.argv[2];
  const config = loadConfig();
  const store = new Store(config.sqlitePath);
  const day =
    dayArg ||
    DateTime.now().setZone(config.reportTz).toISODate()!;

  if (process.env.DRY_RUN === "1") {
    const report = await settleDay({
      store,
      day,
      tz: config.reportTz,
      startingBalanceUsd: config.startingBalanceUsd,
      riskPercentPerSignal: config.riskPercentPerSignal,
      twelveDataApiKey: config.twelveDataApiKey,
    });
    console.log(report.text);
    store.close();
    return;
  }

  const bot = new Bot(config.telegramBotToken);
  const report = await runAndPostDailyReport({ bot, store, config, day });
  console.log(report.text);
  store.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
