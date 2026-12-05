import { schedule, validate, type ScheduledTask } from "node-cron";
import type { Bot } from "grammy";
import { runLiveAlertPoll } from "./alerts/live.js";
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

/**
 * Poll crypto last prices every few minutes and post TP / BE alerts to VIP.
 * Quote cache TTL keeps free Yahoo/Stooq usage low.
 */
export function startLiveAlertPoller(opts: {
  bot: Bot;
  store: Store;
  config: AppConfig;
}): { stop: () => void } {
  const { bot, store, config } = opts;

  if (!config.liveAlertsEnabled) {
    console.log("[live-alerts] disabled (LIVE_ALERTS_ENABLED=false)");
    return { stop: () => undefined };
  }

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  const tick = async (): Promise<void> => {
    if (stopped || running) return;
    running = true;
    try {
      await runLiveAlertPoll({ bot, store, config });
    } catch (err) {
      console.error("[live-alerts] poll failed", err);
    } finally {
      running = false;
    }
  };

  const scheduleNext = (): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      void tick().finally(scheduleNext);
    }, config.liveAlertIntervalMs);
    // Do not keep the event loop alive solely for alerts if the process is exiting.
    timer.unref?.();
  };

  console.log(
    `[live-alerts] interval=${config.liveAlertIntervalMs}ms quoteTtl=${config.liveQuoteTtlMs}ms ` +
      `lookbackDays=${config.liveAlertLookbackDays} (crypto only)`,
  );

  // First check shortly after boot so an already-hit TP is noticed without waiting a full interval.
  timer = setTimeout(() => {
    void tick().finally(scheduleNext);
  }, Math.min(15_000, config.liveAlertIntervalMs));
  timer.unref?.();

  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
