import { Bot } from "grammy";
import { DateTime } from "luxon";
import { ADMIN_HELP_TEXT, isAdminUser } from "./admin.js";
import { loadConfig } from "./config.js";
import { Store } from "./db/store.js";
import { parseSignal } from "./parse/signal.js";
import { startDailyReportScheduler, startLiveAlertPoller } from "./schedule.js";
import { runAndPostDailyReport } from "./report/daily.js";
import { buildLiveStats } from "./report/live.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const store = new Store(config.sqlitePath);
  const bot = new Bot(config.telegramBotToken);

  const requireAdmin = async (
    ctx: { from?: { id: number }; reply: (text: string) => Promise<unknown> },
  ): Promise<boolean> => {
    if (isAdminUser(ctx.from?.id, config.adminUserId)) return true;
    // Silent reject — do not advertise admin commands to others.
    return false;
  };

  bot.command("start", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const intro =
      "VIP stats bot online.\n" +
      "I parse LONG/SHORT signals in the VIP channel, post crypto TP/BE live alerts, " +
      "and settle a pip report at 22:00 Europe/Podgorica.\n" +
      "Test period: Bitcoin signals; from Monday focus gold (symbols already mapped).\n";
    try {
      const report = await buildLiveStats({ store, config });
      // Telegram hard limit 4096 — split if needed.
      const combined = `${intro}\n${report.text}\n\n${ADMIN_HELP_TEXT}`;
      if (combined.length <= 4000) {
        await ctx.reply(combined);
      } else {
        await ctx.reply(`${intro}\n${ADMIN_HELP_TEXT}`);
        await ctx.reply(report.text);
      }
    } catch (err) {
      console.error(err);
      await ctx.reply(
        `${intro}\n\n${ADMIN_HELP_TEXT}\n\nStats failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  bot.command("help", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    await ctx.reply(ADMIN_HELP_TEXT);
  });

  bot.command("ping", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    await ctx.reply("pong");
  });

  const replyLiveStats = async (ctx: {
    from?: { id: number };
    reply: (text: string) => Promise<unknown>;
  }): Promise<void> => {
    if (!(await requireAdmin(ctx))) return;
    try {
      const report = await buildLiveStats({ store, config });
      await ctx.reply(report.text);
    } catch (err) {
      console.error(err);
      await ctx.reply(`Stats failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  bot.command("stats", replyLiveStats);
  bot.command("statistika", replyLiveStats);

  bot.command("settle_today", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    try {
      const report = await runAndPostDailyReport({ bot, store, config });
      await ctx.reply(
        `Settled ${report.lines.length} signal(s). Total ${report.totalPips.toFixed(1)} pips. Posted to VIP chat.`,
      );
    } catch (err) {
      console.error(err);
      await ctx.reply(`Settle failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  /**
   * VIP is a Telegram channel — posts arrive as `channel_post`, not `message`.
   * Groups/supergroups still use `message`. Same parse/save path for both.
   */
  const ingestVipText = async (ctx: {
    chat: { id: number };
    msg: { text?: string; date: number; message_id: number };
    reply: (
      text: string,
      other?: { reply_parameters?: { message_id: number } },
    ) => Promise<unknown>;
  }): Promise<void> => {
    const chatId = String(ctx.chat.id);
    if (chatId !== config.vipChatId) return;

    const text = ctx.msg.text;
    if (!text) return;

    const parsed = parseSignal(text);
    if (!parsed) {
      console.log(
        `[bot] VIP text ignored (not a signal) chat=${chatId} msg=${ctx.msg.message_id}`,
      );
      return;
    }

    const receivedAt = DateTime.fromSeconds(ctx.msg.date, { zone: "utc" })
      .setZone(config.reportTz)
      .toISO()!;
    const signalDay = DateTime.fromSeconds(ctx.msg.date, { zone: "utc" })
      .setZone(config.reportTz)
      .toISODate()!;

    const inserted = store.insertSignal({
      chatId,
      messageId: ctx.msg.message_id,
      parsed,
      receivedAt,
      signalDay,
    });

    if (!inserted) {
      console.log(
        `[bot] signal already stored chat=${chatId} msg=${ctx.msg.message_id}`,
      );
      return;
    }

    if (parsed.warnings.length) {
      console.warn(
        `[bot] signal warnings msg=${ctx.msg.message_id}: ${parsed.warnings.join(" | ")}`,
      );
    }
    console.log(
      `[bot] signal saved ${parsed.side} ${parsed.symbol} @ ${parsed.entry} ` +
        `TPs=${JSON.stringify(parsed.takeProfits)} SL=${parsed.stopLoss} ` +
        `msg=${ctx.msg.message_id} day=${signalDay}`,
    );

    const warnLine =
      parsed.warnings.length > 0
        ? `\n⚠️ ${parsed.warnings.join("\n⚠️ ")}`
        : "";
    try {
      await ctx.reply(
        `📥 Signal saved: ${parsed.side} ${parsed.symbol} @ ${parsed.entry} ` +
          `(TP×${parsed.takeProfits.length}, SL ${parsed.stopLoss})` +
          warnLine,
        { reply_parameters: { message_id: ctx.msg.message_id } },
      );
    } catch (err) {
      // Channels may disallow bot replies; save already succeeded.
      console.warn(
        `[bot] signal saved but reply failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  bot.on("message:text", ingestVipText);
  bot.on("channel_post:text", ingestVipText);

  bot.catch((err) => {
    console.error("[bot] error", err);
  });

  startDailyReportScheduler({ bot, store, config });
  startLiveAlertPoller({ bot, store, config });

  console.log(
    `[bot] adminUserId=${config.adminUserId ?? "(unset — admin commands disabled)"}`,
  );
  console.log(
    `[bot] vipChatId=${config.vipChatId} liveAlerts=${config.liveAlertsEnabled}`,
  );
  console.log("[bot] starting long polling…");
  await bot.start({
    onStart: (info) => console.log(`[bot] @${info.username} ready`),
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
