import { describe, expect, it } from "vitest";
import {
  formatAccountBlock,
  formatLegsDetail,
  formatRuLongDate,
  formatVipDailyReport,
  formatWeekBar,
  weekDaysContaining,
} from "../src/report/format.js";

describe("formatVipDailyReport", () => {
  it("matches approved VIP SIGNALS structure", () => {
    const text = formatVipDailyReport({
      day: "2026-12-04",
      tz: "Europe/Podgorica",
      lines: [
        {
          side: "LONG",
          symbol: "BTCUSD",
          totalPips: 849,
          stillOpen: false,
          legs: [
            { kind: "tp", index: 1, price: 43943, weight: 1 / 3, pips: 849 },
            { kind: "tp", index: 2, price: 44792, weight: 1 / 3, pips: 1698 },
            { kind: "be", weight: 1 / 3, pips: 0 },
          ],
        },
      ],
      totals: {
        dayUsd: 9.38,
        monthUsd: 9.38,
        allTimeUsd: 9.38,
        startingBalanceUsd: 1000,
      },
      week: [
        { day: "2026-11-30", pips: 320 },
        { day: "2026-12-01", pips: -150 },
        { day: "2026-12-02", pips: 540 },
        { day: "2026-12-03", pips: null },
        { day: "2026-12-04", pips: 849 },
        { day: "2026-12-05", pips: null },
        { day: "2026-12-06", pips: null },
      ],
      footer: {
        winStreak: 3,
        winRate30dPct: 72,
        riskReward: 1.8,
        totalSignals: 47,
      },
    });

    expect(text).toContain("⭐ VIP SIGNALS — Дневной отчёт");
    expect(text).toContain("4 декабря 2026 · Пятница");
    expect(text).toContain("━━━━━━━━━━━━━━━━━━━━");
    expect(text).toContain("📊 РЕЗУЛЬТАТ ДНЯ: +849.0 pips");
    expect(text).toContain("✅ 1 Win · ❌ 0 Loss · ⏳ 0 Open");
    expect(text).toContain("✅ BTCUSD LONG — +849.0 pips");
    expect(text).toContain("TP1 @43943 (33%)");
    expect(text).toContain("BE (33%)");
    expect(text).toContain("💰 СЧЁТ:");
    expect(text).toContain("Баланс:");
    expect(text).toContain("$1,009"); // 1000 + 9.38 → round 1009
    expect(text).toMatch(/За день:\s+\+0\.94%/);
    expect(text).toContain("📆 ЭТА НЕДЕЛЯ:");
    expect(text).toContain("████");
    expect(text).toContain("░");
    expect(text).toContain("◀️");
    expect(text).toContain("🔥 Win Streak:    3");
    expect(text).toContain("🎯 Win Rate 30д:  72%");
    expect(text).toContain("⚡ Risk/Reward:   1.8");
    expect(text).toContain("📊 Всего сигналов: 47");
    expect(text).not.toContain("dnevni izvještaj");
    expect(text).not.toContain("к депо");
  });
});

describe("format helpers", () => {
  it("formats Russian long date", () => {
    expect(formatRuLongDate("2026-12-05", "Europe/Podgorica")).toBe(
      "5 декабря 2026 · Суббота",
    );
  });

  it("formats week bar to width 10", () => {
    expect(formatWeekBar(849, 849)).toBe("██████████");
    expect(formatWeekBar(0, 849)).toBe("░░░░░░░░░░");
    expect(formatWeekBar(424.5, 849).length).toBe(10);
  });

  it("lists Mon→Sun for week", () => {
    expect(weekDaysContaining("2026-12-05", "Europe/Podgorica")).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
    ]);
  });

  it("formats legs detail", () => {
    expect(
      formatLegsDetail([
        { kind: "tp", index: 1, price: 43943, weight: 1 / 3, pips: 849 },
        { kind: "be", weight: 2 / 3, pips: 0 },
      ]),
    ).toBe("TP1 @43943 (33%) · BE (67%)");
  });

  it("formats account block with real % when usd nonzero", () => {
    const block = formatAccountBlock({
      dayUsd: 250,
      monthUsd: 3440,
      allTimeUsd: 244,
      startingBalanceUsd: 1000,
    });
    expect(block).toContain("Баланс:      $1,244");
    expect(block).toContain("За день:     +25.00% (+$250)");
    expect(block).toContain("За месяц:    +344.00%");
    expect(block).toContain("За всё время: +24.40% (+$244)");
  });
});
