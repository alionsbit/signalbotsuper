/** Map bot canonical symbols → likely MT5 broker symbol candidates (PUPrime etc.). */

const CANDIDATES: Record<string, string[]> = {
  XAUUSD: ["XAUUSD", "XAUUSD.m", "XAUUSD.i", "XAUUSD.", "GOLD", "XAUUSDm"],
  XAGUSD: ["XAGUSD", "XAGUSD.m", "XAGUSD.i", "SILVER"],
  BTCUSD: ["BTCUSD", "BTCUSD.m", "BTCUSD.i", "BTCUSDm", "BTCUSDT"],
  ETHUSD: ["ETHUSD", "ETHUSD.m", "ETHUSD.i", "ETHUSDm", "ETHUSDT"],
  EURUSD: ["EURUSD", "EURUSD.m", "EURUSD.i"],
  GBPUSD: ["GBPUSD", "GBPUSD.m", "GBPUSD.i"],
  USDJPY: ["USDJPY", "USDJPY.m", "USDJPY.i"],
};

export function mt5SymbolCandidates(canonical: string): string[] {
  const key = canonical.trim().toUpperCase();
  const listed = CANDIDATES[key];
  if (listed) return [...listed];
  return [key, `${key}.m`, `${key}.i`];
}
