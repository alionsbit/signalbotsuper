import { Bot } from "grammy";
import { DateTime } from "luxon";
import { ADMIN_HELP_TEXT, isAdminUser } from "./admin.js";
import { loadConfig } from "./config.js";
import { Store } from "./db/store.js";
import { parseSignal, type ParsedSignal } from "./parse/signal.js";
import { startDailyReportScheduler, startLiveAlertPoller } from "./schedule.js";
import { runAndPostDailyReport } from "./report/daily.js";
import { buildLiveStats } from "./report/live.js";
import { mt5Health, mt5OpenFromSignal, type Mt5BridgeConfig } from "./mt5/client.js";
import { syncMt5TradeToStore } from "./mt5/sync.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const store = new Store(config.sqlitePath);
  const bot = new Bot(config.telegramBotToken);
  const mt5Config: Mt5BridgeConfig = {
    enabled: config.mt5BridgeEnabled,
    baseUrl: config.mt5BridgeUrl,
    token: config.mt5BridgeToken,
    timeoutMs: config.mt5BridgeTimeoutMs,
    riskFraction: config.mt5RiskFraction,
  };

  const requireAdmin = async (
    ctx: { from?: { id: number }; reply: (text: string) => Promise<unknown> },
  ): Promise<boolean> => {
    if (isAdminUser(ctx.from?.id, config.adminUserId)) return true;
    return false;
  };

  bot.command("start", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const intro =
      "VIP stats bot online.\n" +
      "I parse LONG/SHORT signals in the VIP channel, post crypto TP/BE live alerts, " +
      "and settle a pip report at 22:00 Europe/Podgorica.\n" +
      "MT5 copy: Зона входа + Стоп: + #SOFT → N limit orders (~10% balance).\n" +
      "Test period: Bitcoin signals; from Monday focus gold (symbols already mapped).\n";
    try {
      const report = await buildLiveStats({ store, config });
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

  const maybeOpenMt5 = async (signalId: number, parsed: ParsedSignal): Promise<string | null> => {
    if (!mt5Config.enabled) return null;
    if (!parsed.copyEligible) {
      console.log(`[mt5] skip signal #${signalId} — not copyEligible (need Зона входа + Стоп: + #SOFT)`);
      return null;
    }
    try {
      const result = await mt5OpenFromSignal(mt5Config, signalId, parsed);
      await syncMt5TradeToStore(store, mt5Config, signalId);
      if (!result.ok) {
        console.error(`[mt5] open failed #${signalId}`, result.error);
        return `MT5 open failed: ${result.error ?? "unknown"}`;
      }
      const legs = result.partialLots?.length ?? parsed.takeProfits.length;
      return (
        `MT5 ${result.mode}: ${legs} limits @ ${parsed.entry} ` +
        `lots=${result.lots} (${parsed.side} ${result.symbol})`
      );
    } catch (err) {
      console.error(`[mt5] open error #${signalId}`, err);
      return `MT5 error: ${err instanceof Error ? err.message : String(err)}`;
    }
  };

  const handleSignalText = async (opts: {
    chatId: string;
    messageId: number;
    date: number;
    text: string;
    reply: (text: string, replyTo?: number) => Promise<void>;
  }): Promise<void> => {
    if (opts.chatId !== config.vipChatId) return;

    const parsed = parseSignal(opts.text);
    if (!parsed) return;

    const receivedAt = DateTime.fromSeconds(opts.date, { zone: "utc" })
      .setZone(config.reportTz)
      .toISO()!;
    const signalDay = DateTime.fromSeconds(opts.date, { zone: "utc" })
      .setZone(config.reportTz)
      .toISODate()!;

    const inserted = store.insertSignal({
      chatId: opts.chatId,
      messageId: opts.messageId,
      parsed,
      receivedAt,
      signalDay,
    });

    if (!inserted) return;

    const mt5Note = await maybeOpenMt5(inserted.id, parsed);
    const saved =
      `📥 Signal saved: ${parsed.side} ${parsed.symbol} @ ${parsed.entry} ` +
      `(TP×${parsed.takeProfits.length}, SL ${parsed.stopLoss}` +
      `${parsed.copyEligible ? ", #SOFT copy" : ""})`;
    const text = mt5Note ? `${saved}\n${mt5Note}` : saved;
    try {
      await opts.reply(text, opts.messageId);
    } catch (err) {
      // Channels may disallow replies; still saved.
      console.error("[bot] reply failed after save", err);
    }
  };

  bot.on("message:text", async (ctx) => {
    await handleSignalText({
      chatId: String(ctx.chat.id),
      messageId: ctx.message.message_id,
      date: ctx.message.date,
      text: ctx.message.text,
      reply: async (text, replyTo) => {
        await ctx.reply(text, replyTo ? { reply_parameters: { message_id: replyTo } } : undefined);
      },
    });
  });

  // VIP is a channel — posts arrive as channel_post, not message.
  bot.on("channel_post:text", async (ctx) => {
    const post = ctx.channelPost;
    if (!post || !("text" in post) || !post.text) return;
    await handleSignalText({
      chatId: String(post.chat.id),
      messageId: post.message_id,
      date: post.date,
      text: post.text,
      reply: async (text, replyTo) => {
        await ctx.api.sendMessage(post.chat.id, text, {
          reply_parameters: replyTo ? { message_id: replyTo } : undefined,
        });
      },
    });
  });

  bot.catch((err) => {
    console.error("[bot] error", err);
  });

  startDailyReportScheduler({ bot, store, config });
  startLiveAlertPoller({ bot, store, config });

  if (mt5Config.enabled) {
    mt5Health(mt5Config)
      .then((h) =>
        console.log(
          `[mt5] bridge enabled url=${mt5Config.baseUrl} ok=${h.ok} mode=${h.mode} connected=${h.connected} ${h.detail ?? ""}`,
        ),
      )
      .catch((err) => console.error("[mt5] health check failed", err));
  } else {
    console.log("[mt5] bridge disabled");
  }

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
