import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { AppConfig } from "../src/config.js";
import { Store } from "../src/db/store.js";
import { parseSignal } from "../src/parse/signal.js";
import { buildLiveStats } from "../src/report/live.js";
import { settleSignal } from "../src/settle/settle.js";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const shortText = fs.readFileSync(path.join(fixtures, "sample-short.txt"), "utf8");

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempStore(): Store {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vip-live-"));
  tmpDirs.push(dir);
  return new Store(path.join(dir, "test.db"));
}

const baseConfig = (sqlitePath: string): AppConfig => ({
  telegramBotToken: "0:test",
  vipChatId: "-1001",
  reportChatId: "6722858130",
  adminUserIds: ["6722858130", "8674834278"],
  adminUserId: "6722858130",
  sqlitePath,
  reportTz: "Europe/Podgorica",
  reportCron: "0 22 * * *",
  startingBalanceUsd: 1000,
  riskPercentPerSignal: 1,
  liveAlertIntervalMs: 180_000,
  liveQuoteTtlMs: 120_000,
  liveAlertLookbackDays: 2,
  liveAlertsEnabled: true,
});

describe("buildLiveStats", () => {
  it("shows open vs settled without persisting provisional settlements", async () => {
    const store = tempStore();
    const parsed = parseSignal(shortText)!;
    const day = "2026-12-05";

    const openRow = store.insertSignal({
      chatId: "-1001",
      messageId: 1,
      parsed,
      receivedAt: `${day}T10:00:00.000+01:00`,
      signalDay: day,
    })!;

    const settledRow = store.insertSignal({
      chatId: "-1001",
      messageId: 2,
      parsed,
      receivedAt: `${day}T11:00:00.000+01:00`,
      signalDay: day,
    })!;

    const ohlc = {
      date: day,
      open: 3649.85,
      high: 3656.0,
      low: 3648.0,
      close: 3654.0,
    };
    const result = settleSignal(parsed, ohlc);
    store.saveSettlement({
      signalId: settledRow.id,
      settleDay: day,
      result,
      usdPnl: 0,
      provider: "test",
      createdAt: `${day}T22:00:00.000+01:00`,
    });
    store.putCachedOhlc(parsed.symbol, ohlc, "yahoo", `${day}T12:00:00.000+01:00`);

    const before = store.listSettlementsForDay(day).length;
    const report = await buildLiveStats({
      store,
      config: baseConfig(store.db.name),
      day,
    });
    const after = store.listSettlementsForDay(day).length;

    expect(before).toBe(1);
    expect(after).toBe(1); // provisional must not write settlements
    expect(report.settledCount).toBe(1);
    expect(report.openCount).toBe(1);
    expect(report.lines).toHaveLength(2);
    expect(report.lines.find((l) => l.signalId === settledRow.id)?.settled).toBe(true);
    expect(report.lines.find((l) => l.signalId === openRow.id)?.settled).toBe(false);
    expect(report.text).toContain("⭐ VIP SIGNALS — Дневной отчёт");
    expect(report.text).toContain("━━━━━━━━━━━━━━━━━━━━");
    expect(report.text).toContain("💰 СЧЁТ:");
    expect(report.text).toContain("Баланс:");
    expect(report.text).toMatch(/Win · ❌ .* Loss · ⏳ .* Open/);
    expect(report.text).toContain("ЭТА НЕДЕЛЯ");
    expect(report.settledCount).toBe(1);
    expect(report.openCount).toBe(1);
    expect(report.provisionalCount).toBeGreaterThanOrEqual(1);
  });
});
