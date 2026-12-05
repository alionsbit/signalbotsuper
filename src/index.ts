import { Bot } from "grammy";
import { DateTime } from "luxon";
import { loadConfig } from "./config.js";
import { Store } from "./db/store.js";
import { parseSignal } from "./parse/signal.js";
import { startDailyReportScheduler } from "./schedule.js";
import { runAndPostDailyReport } from "./report/daily.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const store = new Store(config.sqlitePath);
  const bot = new Bot(config.telegramBotToken);

  bot.command("start", async (ctx) => {
    await ctx.reply(
      "VIP stats bot online.\n" +
        "I parse LONG/SHORT signals in the VIP group and post a pip report at 22:00 Europe/Podgorica.\n" +
        "Commands: /ping, /settle_today (admins).",
    );
  });

  bot.command("ping", async (ctx) => {
    await ctx.reply("pong");
  });

  bot.command("settle_today", async (ctx) => {
    const chatId = String(ctx.chat?.id ?? "");
    if (chatId !== config.vipChatId) {
      await ctx.reply("This command only works in the configured VIP chat.");
      return;
    }
    try {
      const report = await runAndPostDailyReport({ bot, store, config });
      await ctx.reply(`Settled ${report.lines.length} signal(s). Total ${report.totalPips.toFixed(1)} pips.`);
    } catch (err) {
      console.error(err);
      await ctx.reply(`Settle failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  bot.on("message:text", async (ctx) => {
    const chatId = String(ctx.chat.id);
    if (chatId !== config.vipChatId) return;

    const text = ctx.message.text;
    const parsed = parseSignal(text);
    if (!parsed) return;

    const receivedAt = DateTime.fromSeconds(ctx.message.date, { zone: "utc" })
      .setZone(config.reportTz)
      .toISO()!;
    const signalDay = DateTime.fromSeconds(ctx.message.date, { zone: "utc" })
      .setZone(config.reportTz)
      .toISODate()!;

    const inserted = store.insertSignal({
      chatId,
      messageId: ctx.message.message_id,
      parsed,
      receivedAt,
      signalDay,
    });

    if (!inserted) return;

    await ctx.reply(
      `📥 Signal saved: ${parsed.side} ${parsed.symbol} @ ${parsed.entry} ` +
        `(TP×${parsed.takeProfits.length}, SL ${parsed.stopLoss})`,
      { reply_parameters: { message_id: ctx.message.message_id } },
    );
  });

  bot.catch((err) => {
    console.error("[bot] error", err);
  });

  startDailyReportScheduler({ bot, store, config });

  console.log("[bot] starting long polling…");
  await bot.start({
    onStart: (info) => console.log(`[bot] @${info.username} ready`),
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
