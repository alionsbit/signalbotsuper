import { DateTime } from "luxon";
import type { LegOutcome } from "../settle/settle.js";
import {
  formatSignedNumber,
  type DepositTotals,
} from "./pnl.js";

export const VIP_SEPARATOR = "━━━━━━━━━━━━━━━━━━━━";

const RU_WEEKDAYS = [
  "Понедельник",
  "Вторник",
  "Среда",
  "Четверг",
  "Пятница",
  "Суббота",
  "Воскресенье",
] as const;

const RU_WEEKDAY_SHORT = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"] as const;

const RU_MONTHS_GENITIVE = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
] as const;

export type VipSignalLine = {
  side: string;
  symbol: string;
  totalPips: number;
  stillOpen: boolean;
  /** Settlement legs for the detail row; optional when unknown. */
  legs?: LegOutcome[];
  /** Fallback detail when legs are missing. */
  detail?: string;
};

export type VipWeekDay = {
  /** ISO date YYYY-MM-DD */
  day: string;
  /** Sum of pips that day; null = no signals. */
  pips: number | null;
};

export type VipFooterStats = {
  winStreak: number;
  winRate30dPct: number | null;
  riskReward: number | null;
  totalSignals: number;
};

export type VipReportInput = {
  day: string;
  tz: string;
  lines: VipSignalLine[];
  totals: DepositTotals;
  week: VipWeekDay[];
  footer: VipFooterStats;
  /** Optional note under signals (e.g. live provisional). */
  note?: string;
};

/** Unicode minus for negative display (matches approved Telegram layout). */
export function formatSignedPips(pips: number, digits = 1): string {
  if (pips < 0) return `−${Math.abs(pips).toFixed(digits)}`;
  return formatSignedNumber(pips, digits);
}

export function formatRuLongDate(day: string, tz: string): string {
  const dt = DateTime.fromISO(day, { zone: tz });
  if (!dt.isValid) return day;
  const weekday = RU_WEEKDAYS[dt.weekday - 1];
  const month = RU_MONTHS_GENITIVE[dt.month - 1];
  return `${dt.day} ${month} ${dt.year} · ${weekday}`;
}

export function formatLegsDetail(legs: LegOutcome[]): string {
  return legs
    .map((leg) => {
      const pct = `${Math.round(leg.weight * 100)}%`;
      if (leg.kind === "tp") {
        const price = Number.isInteger(leg.price)
          ? String(leg.price)
          : String(leg.price);
        return `TP${leg.index} @${price} (${pct})`;
      }
      if (leg.kind === "sl") {
        const price = Number.isInteger(leg.price)
          ? String(leg.price)
          : String(leg.price);
        return `SL @${price} (${pct})`;
      }
      return `BE (${pct})`;
    })
    .join(" · ");
}

export function formatUsdMoney(n: number): string {
  const rounded = Math.round(n);
  const abs = Math.abs(rounded).toLocaleString("en-US");
  return rounded < 0 ? `-$${abs}` : `$${abs}`;
}

export function formatPct2(usd: number, startingBalanceUsd: number): string {
  if (!Number.isFinite(startingBalanceUsd) || startingBalanceUsd === 0) {
    return "+0.00%";
  }
  const pct = (usd / startingBalanceUsd) * 100;
  return `${formatSignedNumber(pct, 2)}%`;
}

/**
 * Account block:
 *   Баланс = starting + all-time $
 *   day/month/all-time % vs STARTING_BALANCE_USD
 */
export function formatAccountBlock(totals: DepositTotals): string {
  const balance = totals.startingBalanceUsd + totals.allTimeUsd;
  const dayPct = formatPct2(totals.dayUsd, totals.startingBalanceUsd);
  const monthPct = formatPct2(totals.monthUsd, totals.startingBalanceUsd);
  const allPct = formatPct2(totals.allTimeUsd, totals.startingBalanceUsd);
  const dayDollar = formatSignedDollar(totals.dayUsd);
  const allDollar = formatSignedDollar(totals.allTimeUsd);
  return [
    "💰 СЧЁТ:",
    `  Баланс:      ${formatUsdMoney(balance)}`,
    `  За день:     ${dayPct} (${dayDollar})`,
    `  За месяц:    ${monthPct}`,
    `  За всё время: ${allPct} (${allDollar})`,
  ].join("\n");
}

function formatSignedDollar(n: number): string {
  const rounded = Math.round(n);
  if (rounded === 0) return "$0";
  const abs = Math.abs(rounded).toLocaleString("en-US");
  return rounded < 0 ? `−$${abs}` : `+$${abs}`;
}

/** 10-char unicode bar scaled to `maxAbs` (min 1). */
export function formatWeekBar(pips: number, maxAbs: number): string {
  const width = 10;
  if (!Number.isFinite(pips) || maxAbs <= 0) return "░".repeat(width);
  const filled = Math.max(0, Math.min(width, Math.round((Math.abs(pips) / maxAbs) * width)));
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

export function formatWeekBlock(
  week: VipWeekDay[],
  focusDay: string,
): string {
  const maxAbs = Math.max(
    1,
    ...week.map((d) => (d.pips == null ? 0 : Math.abs(d.pips))),
  );
  const lines = week.map((d) => {
    const dt = DateTime.fromISO(d.day);
    const label = RU_WEEKDAY_SHORT[(dt.isValid ? dt.weekday : 1) - 1] ?? "??";
    const marker = d.day === focusDay ? " ◀️" : "";
    if (d.pips == null) {
      return `  ${label}  ${"░".repeat(10)}  —${marker}`;
    }
    const bar = formatWeekBar(d.pips, maxAbs);
    return `  ${label}  ${bar}  ${formatSignedPips(d.pips, 0)} pips${marker}`;
  });
  const total = week.reduce((s, d) => s + (d.pips ?? 0), 0);
  const hasAny = week.some((d) => d.pips != null);
  const totalLine = hasAny
    ? `  Итого:         ${formatSignedPips(total, 0)} pips`
    : `  Итого:         —`;
  return [
    "📆 ЭТА НЕДЕЛЯ:",
    ...lines,
    "  ─────────────────",
    totalLine,
  ].join("\n");
}

export function formatFooterStats(footer: VipFooterStats): string {
  const wr =
    footer.winRate30dPct == null
      ? "—"
      : `${Math.round(footer.winRate30dPct)}%`;
  const rr =
    footer.riskReward == null || !Number.isFinite(footer.riskReward)
      ? "—"
      : footer.riskReward.toFixed(1);
  return [
    `🔥 Win Streak:    ${footer.winStreak}`,
    `🎯 Win Rate 30д:  ${wr}`,
    `⚡ Risk/Reward:   ${rr}`,
    `📊 Всего сигналов: ${footer.totalSignals}`,
  ].join("\n");
}

function classifyLine(line: VipSignalLine): "win" | "loss" | "open" {
  if (line.stillOpen) return "open";
  return line.totalPips >= 0 ? "win" : "loss";
}

function formatSignalBlock(lines: VipSignalLine[]): string {
  if (lines.length === 0) {
    return "📈 СИГНАЛЫ:\n\n  Нет сигналов за день.";
  }
  const body = lines
    .map((l) => {
      const mark =
        l.stillOpen ? "⏳" : l.totalPips >= 0 ? "✅" : "❌";
      const head = `  ${mark} ${l.symbol} ${l.side} — ${formatSignedPips(l.totalPips)} pips`;
      const detail =
        l.legs && l.legs.length > 0
          ? formatLegsDetail(l.legs)
          : l.detail?.trim() || "";
      return detail ? `${head}\n     ${detail}` : head;
    })
    .join("\n\n");
  return `📈 СИГНАЛЫ:\n\n${body}`;
}

/**
 * Approved VIP SIGNALS DM / `/stats` layout (Russian labels, ━━━━ separators).
 */
export function formatVipDailyReport(input: VipReportInput): string {
  const totalPips = input.lines.reduce((s, l) => s + l.totalPips, 0);
  let wins = 0;
  let losses = 0;
  let opens = 0;
  for (const line of input.lines) {
    const kind = classifyLine(line);
    if (kind === "win") wins += 1;
    else if (kind === "loss") losses += 1;
    else opens += 1;
  }

  const parts = [
    "⭐ VIP SIGNALS — Дневной отчёт",
    `📅 ${formatRuLongDate(input.day, input.tz)}`,
    "",
    VIP_SEPARATOR,
    "",
    `📊 РЕЗУЛЬТАТ ДНЯ: ${formatSignedPips(totalPips)} pips`,
    `✅ ${wins} Win · ❌ ${losses} Loss · ⏳ ${opens} Open`,
    "",
    VIP_SEPARATOR,
    "",
    formatSignalBlock(input.lines),
  ];

  if (input.note?.trim()) {
    parts.push("", `  ${input.note.trim()}`);
  }

  parts.push(
    "",
    VIP_SEPARATOR,
    "",
    formatAccountBlock(input.totals),
    "",
    VIP_SEPARATOR,
    "",
    formatWeekBlock(input.week, input.day),
    "",
    VIP_SEPARATOR,
    "",
    formatFooterStats(input.footer),
  );

  return parts.join("\n");
}

/** Monday→Sunday ISO dates for the week containing `day`. */
export function weekDaysContaining(day: string, tz: string): string[] {
  const dt = DateTime.fromISO(day, { zone: tz });
  if (!dt.isValid) throw new Error(`Invalid day ${day}`);
  const monday = dt.startOf("week"); // Luxon: Monday
  return Array.from({ length: 7 }, (_, i) => monday.plus({ days: i }).toISODate()!);
}
