/** Map VIP aliases → Yahoo chart symbol / Stooq symbol / Twelve Data symbol. */
export type QuoteRouting = {
  canonical: string;
  yahoo: string;
  stooq: string;
  twelveData: string;
};

const ROUTES: Record<string, QuoteRouting> = {
  XAUUSD: {
    canonical: "XAUUSD",
    yahoo: "GC=F", // COMEX gold futures — free Yahoo chart
    stooq: "xauusd",
    twelveData: "XAU/USD",
  },
  XAGUSD: {
    canonical: "XAGUSD",
    yahoo: "SI=F",
    stooq: "xagusd",
    twelveData: "XAG/USD",
  },
  EURUSD: {
    canonical: "EURUSD",
    yahoo: "EURUSD=X",
    stooq: "eurusd",
    twelveData: "EUR/USD",
  },
  GBPUSD: {
    canonical: "GBPUSD",
    yahoo: "GBPUSD=X",
    stooq: "gbpusd",
    twelveData: "GBP/USD",
  },
  USDJPY: {
    canonical: "USDJPY",
    yahoo: "USDJPY=X",
    stooq: "usdjpy",
    twelveData: "USD/JPY",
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
    }
  );
}
