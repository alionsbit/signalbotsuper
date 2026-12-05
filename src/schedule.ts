import { schedule, validate, type ScheduledTask } from "node-cron";
import type { Bot } from "grammy";
import type { AppConfig } from "./config.js";
import type { Store } from "./db/store.js";
import { runAndPostDailyReport } from "./report/daily.js";

/**
 * Schedule daily settle + VIP report at 22:00 Europe/Podgorica (configurable).
 */
export function startDailyReportScheduler(opts: {
  bot: Bot;
  store: Store;
  config: AppConfig;
}): ScheduledTask {
  const { bot, store, config } = opts;

  if (!validate(config.reportCron)) {
    throw new Error(`Invalid REPORT_CRON expression: ${config.reportCron}`);
  }

  const task = schedule(
    config.reportCron,
    () => {
      void runAndPostDailyReport({ bot, store, config }).catch((err) => {
        console.error("[daily-report] failed", err);
      });
    },
    { timezone: config.reportTz },
  );

  console.log(
    `[scheduler] daily report cron "${config.reportCron}" tz=${config.reportTz}`,
  );
  return task;
}
