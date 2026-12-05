import "dotenv/config";
import { parseAdminUserId } from "./admin.js";

export type AppConfig = {
  telegramBotToken: string;
  vipChatId: string;
  /** Telegram user id allowed to run admin commands (/stats, /help, …). */
  adminUserId?: string;
  twelveDataApiKey?: string;
  sqlitePath: string;
  reportTz: string;
  reportCron: string;
  /** Crypto live TP/BE poll interval (ms). Default 3 minutes — free-API friendly. */
  liveAlertIntervalMs: number;
  /** Reuse last quote this long before refetching (ms). Default 2 minutes. */
  liveQuoteTtlMs: number;
  /** How many past calendar days of unsettled crypto signals to watch. */
  liveAlertLookbackDays: number;
  /** Master switch for VIP-channel live TP/BE alerts (crypto only). */
  liveAlertsEnabled: boolean;
};

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing required env ${name}. Copy .env.example to .env and fill placeholders locally — never paste secrets into chat.`,
    );
  }
  return value;
}

function positiveInt(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Expected positive number, got ${JSON.stringify(raw)}`);
  }
  return Math.floor(n);
}

function boolEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const v = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  throw new Error(`Expected boolean env, got ${JSON.stringify(raw)}`);
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    telegramBotToken: overrides.telegramBotToken ?? required("TELEGRAM_BOT_TOKEN"),
    vipChatId: overrides.vipChatId ?? required("VIP_CHAT_ID"),
    adminUserId:
      overrides.adminUserId ?? parseAdminUserId(process.env.ADMIN_USER_ID),
    twelveDataApiKey:
      overrides.twelveDataApiKey ??
      (process.env.TWELVEDATA_API_KEY?.trim() || undefined),
    sqlitePath:
      overrides.sqlitePath ?? (process.env.SQLITE_PATH?.trim() || "./data/vip-stats.db"),
    reportTz: overrides.reportTz ?? (process.env.REPORT_TZ?.trim() || "Europe/Podgorica"),
    reportCron: overrides.reportCron ?? (process.env.REPORT_CRON?.trim() || "0 22 * * *"),
    liveAlertIntervalMs:
      overrides.liveAlertIntervalMs ??
      positiveInt(process.env.LIVE_ALERT_INTERVAL_MS, 180_000),
    liveQuoteTtlMs:
      overrides.liveQuoteTtlMs ?? positiveInt(process.env.LIVE_QUOTE_TTL_MS, 120_000),
    liveAlertLookbackDays:
      overrides.liveAlertLookbackDays ??
      positiveInt(process.env.LIVE_ALERT_LOOKBACK_DAYS, 2),
    liveAlertsEnabled:
      overrides.liveAlertsEnabled ?? boolEnv(process.env.LIVE_ALERTS_ENABLED, true),
  };
}
