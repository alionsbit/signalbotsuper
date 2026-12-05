import "dotenv/config";
import { parseAdminUserIds } from "./admin.js";

export type AppConfig = {
  telegramBotToken: string;
  /** VIP channel/group — ingest signals only; never post stats/alerts here. */
  vipChatId: string;
  /**
   * Destination for daily report, live alerts, and signal-saved acks (Telegram user DM).
   * From REPORT_CHAT_ID / REPORT_USER_ID.
   */
  reportChatId: string;
  /** Telegram user ids allowed to run admin commands (/stats, /help, …). */
  adminUserIds: string[];
  /** @deprecated Use adminUserIds[0]; kept for older call sites. */
  adminUserId?: string;
  twelveDataApiKey?: string;
  sqlitePath: string;
  reportTz: string;
  reportCron: string;
  /** Starting deposit for day/month/all-time % and $ (default 1000). */
  startingBalanceUsd: number;
  /**
   * Risk fraction of starting balance assumed per signal's full SL (1R).
   * Used to convert pips → USD. Default 1 (%).
   */
  riskPercentPerSignal: number;
  /** Crypto live TP/BE poll interval (ms). Default 3 minutes — free-API friendly. */
  liveAlertIntervalMs: number;
  /** Reuse last quote this long before refetching (ms). Default 2 minutes. */
  liveQuoteTtlMs: number;
  /** How many past calendar days of unsettled crypto signals to watch. */
  liveAlertLookbackDays: number;
  /** Master switch for live TP/BE alerts (crypto only) — posted to report DM, not VIP. */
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

function positiveNumber(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Expected positive number, got ${JSON.stringify(raw)}`);
  }
  return n;
}

function boolEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const v = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  throw new Error(`Expected boolean env, got ${JSON.stringify(raw)}`);
}

function resolveReportChatId(adminUserIds: string[]): string {
  const fromEnv =
    process.env.REPORT_CHAT_ID?.trim() ||
    process.env.REPORT_USER_ID?.trim() ||
    "";
  if (fromEnv) {
    if (!/^-?\d+$/.test(fromEnv)) {
      throw new Error(
        `REPORT_CHAT_ID/REPORT_USER_ID must be a numeric Telegram chat id, got: ${JSON.stringify(fromEnv)}`,
      );
    }
    return fromEnv;
  }
  if (adminUserIds.includes("6722858130")) return "6722858130";
  if (adminUserIds[0]) return adminUserIds[0];
  throw new Error(
    "Missing REPORT_CHAT_ID (or REPORT_USER_ID). Set it to the Telegram user id that should receive DM reports.",
  );
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const adminUserIds =
    overrides.adminUserIds ?? parseAdminUserIds(process.env.ADMIN_USER_ID);
  const reportChatId = overrides.reportChatId ?? resolveReportChatId(adminUserIds);

  return {
    telegramBotToken: overrides.telegramBotToken ?? required("TELEGRAM_BOT_TOKEN"),
    vipChatId: overrides.vipChatId ?? required("VIP_CHAT_ID"),
    reportChatId,
    adminUserIds,
    adminUserId: adminUserIds[0],
    twelveDataApiKey:
      overrides.twelveDataApiKey ??
      (process.env.TWELVEDATA_API_KEY?.trim() || undefined),
    sqlitePath:
      overrides.sqlitePath ?? (process.env.SQLITE_PATH?.trim() || "./data/vip-stats.db"),
    reportTz: overrides.reportTz ?? (process.env.REPORT_TZ?.trim() || "Europe/Podgorica"),
    reportCron: overrides.reportCron ?? (process.env.REPORT_CRON?.trim() || "0 22 * * *"),
    startingBalanceUsd:
      overrides.startingBalanceUsd ??
      positiveNumber(process.env.STARTING_BALANCE_USD, 1000),
    riskPercentPerSignal:
      overrides.riskPercentPerSignal ??
      positiveNumber(process.env.RISK_PERCENT_PER_SIGNAL, 1),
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
