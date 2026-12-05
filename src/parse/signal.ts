export type Side = "LONG" | "SHORT";

export type ParsedSignal = {
  side: Side;
  symbols: string[];
  /** Canonical symbol used for quotes (e.g. XAUUSD). */
  symbol: string;
  entry: number;
  takeProfits: number[];
  stopLoss: number;
  rawText: string;
};

const SIDE_RE = /^\s*(LONG|SHORT)\s*$/im;
const ENTRY_RE = /Zona\s+ulaza\s*:\s*([0-9]+(?:[.,][0-9]+)?)/i;
const SL_RE = /SL\s*:\s*([0-9]+(?:[.,][0-9]+)?)/i;
const TP_RE = /(?:→\s*)?TP\s*(\d+)\s*:\s*([0-9]+(?:[.,][0-9]+)?)/gi;

/** Aliases that resolve to one quote ticker. */
const SYMBOL_ALIASES: Record<string, string> = {
  GOLD: "XAUUSD",
  ZLATO: "XAUUSD",
  XAUUSD: "XAUUSD",
  XAU: "XAUUSD",
  SILVER: "XAGUSD",
  SREBRO: "XAGUSD",
  XAGUSD: "XAGUSD",
  EURUSD: "EURUSD",
  GBPUSD: "GBPUSD",
  USDJPY: "USDJPY",
  // Weekend test: Bitcoin signals; from Monday focus gold (same mapper — no hard switch).
  BTC: "BTCUSD",
  BITCOIN: "BTCUSD",
  BTCUSD: "BTCUSD",
  BTCUSDT: "BTCUSD",
  ETH: "ETHUSD",
  ETHEREUM: "ETHUSD",
  ETHUSD: "ETHUSD",
  ETHUSDT: "ETHUSD",
};

function parseNumber(raw: string): number {
  return Number(raw.replace(",", "."));
}

function extractSymbols(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const sideIdx = lines.findIndex((l) => /^(LONG|SHORT)$/i.test(l));
  if (sideIdx < 0 || sideIdx + 1 >= lines.length) {
    return [];
  }
  const candidate = lines[sideIdx + 1];
  if (/Zona\s+ulaza/i.test(candidate) || /Ciljevi/i.test(candidate) || /^SL\s*:/i.test(candidate)) {
    return [];
  }
  return candidate
    .split("|")
    .map((part) => part.trim().toUpperCase())
    .filter(Boolean);
}

export function canonicalizeSymbol(raw: string): string {
  const key = raw.trim().toUpperCase();
  return SYMBOL_ALIASES[key] ?? key;
}

/**
 * Parse a VIP-group signal message.
 * Expects LONG/SHORT, symbol line, Zona ulaza, TP1..TPn (3 or 4), SL.
 */
export function parseSignal(text: string): ParsedSignal | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const sideMatch = trimmed.match(SIDE_RE);
  if (!sideMatch) return null;

  const entryMatch = trimmed.match(ENTRY_RE);
  const slMatch = trimmed.match(SL_RE);
  if (!entryMatch || !slMatch) return null;

  const symbols = extractSymbols(trimmed);
  if (symbols.length === 0) return null;

  const takeProfits: { index: number; price: number }[] = [];
  for (const match of trimmed.matchAll(TP_RE)) {
    takeProfits.push({
      index: Number(match[1]),
      price: parseNumber(match[2]),
    });
  }

  takeProfits.sort((a, b) => a.index - b.index);
  if (takeProfits.length < 3 || takeProfits.length > 4) return null;

  // Require contiguous TP1..TPn
  for (let i = 0; i < takeProfits.length; i++) {
    if (takeProfits[i].index !== i + 1) return null;
  }

  const entry = parseNumber(entryMatch[1]);
  const stopLoss = parseNumber(slMatch[1]);
  if (![entry, stopLoss, ...takeProfits.map((t) => t.price)].every(Number.isFinite)) {
    return null;
  }

  const side = sideMatch[1].toUpperCase() as Side;
  const symbol = canonicalizeSymbol(symbols[0]);

  return {
    side,
    symbols,
    symbol,
    entry,
    takeProfits: takeProfits.map((t) => t.price),
    stopLoss,
    rawText: trimmed,
  };
}

/** Equal weight per TP: 3 → ~33.33%, 4 → 25%. */
export function tpWeights(tpCount: number): number[] {
  if (tpCount < 1) return [];
  const w = 1 / tpCount;
  return Array.from({ length: tpCount }, () => w);
}
