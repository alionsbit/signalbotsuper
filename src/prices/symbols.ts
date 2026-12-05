/** Map VIP aliases → Yahoo chart symbol / Stooq symbol / Twelve Data symbol. */
export type QuoteRouting = {
  canonical: string;
  yahoo: string;
  /** Optional Yahoo alternates tried if primary fails (gold spot vs futures). */
  yahooAlternates?: string[];
  stooq: string;
  twelveData: string;
  /** Live TP/BE alerts apply only to crypto. Gold/forex stay on daily settle. */
  crypto: boolean;
};

const ROUTES: Record<string, QuoteRouting> = {
  XAUUSD: {
    canonical: "XAUUSD",
    // COMEX gold futures first (liquid free Yahoo chart); spot FX as alternate.
    yahoo: "GC=F",
    yahooAlternates: ["XAUUSD=X"],
    stooq: "xauusd",
    twelveData: "XAU/USD",
    crypto: false,
  },
  XAGUSD: {
    canonical: "XAGUSD",
    yahoo: "SI=F",
    stooq: "xagusd",
    twelveData: "XAG/USD",
    crypto: false,
  },
  EURUSD: {
    canonical: "EURUSD",
    yahoo: "EURUSD=X",
    stooq: "eurusd",
    twelveData: "EUR/USD",
    crypto: false,
  },
  GBPUSD: {
    canonical: "GBPUSD",
    yahoo: "GBPUSD=X",
    stooq: "gbpusd",
    twelveData: "GBP/USD",
    crypto: false,
  },
  USDJPY: {
    canonical: "USDJPY",
    yahoo: "USDJPY=X",
    stooq: "usdjpy",
    twelveData: "USD/JPY",
    crypto: false,
  },
  BTCUSD: {
    canonical: "BTCUSD",
    yahoo: "BTC-USD",
    stooq: "btcusd",
    twelveData: "BTC/USD",
    crypto: true,
  },
  ETHUSD: {
    canonical: "ETHUSD",
    yahoo: "ETH-USD",
    stooq: "ethusd",
    twelveData: "ETH/USD",
    crypto: true,
  },
};

export function routeSymbol(canonical: string): QuoteRouting {
  const key = canonical.toUpperCase();
  return (
    ROUTES[key] ?? {
      canonical: key,
      yahoo: key,
      stooq: key.toLowerCase(),
      twelveData: key.includes("/") ? key : `${key.slice(0, 3)}/${key.slice(3)}`,
      // Unknown tickers (e.g. SOLUSD) treated as crypto when they look like crypto pairs.
      crypto: /^(BTC|ETH|SOL|XRP|BNB|ADA|DOGE)/.test(key),
    }
  );
}

/** Live intra-day TP/BE alerts are crypto-only; gold/forex keep the 22:00 settle path. */
export function isCryptoSymbol(canonical: string): boolean {
  return routeSymbol(canonical).crypto;
}
