import { describe, expect, it, vi } from "vitest";
import { fetchDailyOhlc } from "../src/prices/provider.js";

describe("fetchDailyOhlc free-first fallback", () => {
  it("falls back Yahoo → Stooq when Yahoo fails", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("yahoo")) {
        return new Response("nope", { status: 500 });
      }
      if (url.includes("stooq")) {
        const csv = [
          "Date,Open,High,Low,Close,Volume",
          "2026-12-04,1,1,1,1,0",
          "2026-12-05,3640,3650,3630,3645,100",
        ].join("\n");
        return new Response(csv, { status: 200 });
      }
      return new Response("unexpected", { status: 404 });
    });

    const result = await fetchDailyOhlc({
      symbol: "XAUUSD",
      date: "2026-12-05",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.provider).toBe("stooq");
    expect(result.high).toBe(3650);
    expect(result.low).toBe(3630);
  });

  it("uses Twelve Data only after Yahoo and Stooq fail", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("yahoo") || url.includes("stooq")) {
        return new Response("fail", { status: 503 });
      }
      if (url.includes("twelvedata")) {
        return new Response(
          JSON.stringify({
            values: [
              {
                datetime: "2026-12-05",
                open: "10",
                high: "12",
                low: "9",
                close: "11",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("no", { status: 404 });
    });

    const result = await fetchDailyOhlc({
      symbol: "XAUUSD",
      date: "2026-12-05",
      twelveDataApiKey: "test-key-placeholder",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.provider).toBe("twelvedata");
    expect(result.close).toBe(11);
  });
});
