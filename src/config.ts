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
  };
}
