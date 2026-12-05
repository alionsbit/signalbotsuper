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
  /** Side was inferred from entry vs TP/SL geometry (labels ignored). */
  sideInferred: true;
  /** True when message has Зона входа + Стоп: + #SOFT (copy-trade eligible). */
  copyEligible?: boolean;
};

const ENTRY_RE =
  /(?:Зона\s+входа|Zona\s+ulaza)\s*:\s*([0-9]+(?:[.,][0-9]+)?)/i;
const SL_RE = /(?:Стоп|SL)\s*:\s*([0-9]+(?:[.,][0-9]+)?)/i;
const TP_RE = /(?:→\s*)?TP\s*(\d+)\s*:\s*([0-9]+(?:[.,][0-9]+)?)/gi;
/** #SOFT or #SOFT123 — required for MT5 copy. */
const SOFT_RE = /#SOFT\d*/i;
const LABEL_LINE_RE = /^(LONG|SHORT|ЛОНГ|ЛОНГЪ|ШОРТ|ШОРТЪ)$/iu;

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

export function canonicalizeSymbol(raw: string): string {
  const key = raw.trim().toUpperCase();
  return SYMBOL_ALIASES[key] ?? key;
}

/**
 * Infer buy/sell from numbers only (ignore SHORT/LONG text).
 * - TPs above entry + SL below → LONG
 * - TPs below entry + SL above → SHORT
 */
export function inferSideFromLevels(
  entry: number,
  takeProfits: number[],
  stopLoss: number,
): Side | null {
  if (!takeProfits.length) return null;
  const allTpAbove = takeProfits.every((tp) => tp > entry);
  const allTpBelow = takeProfits.every((tp) => tp < entry);
  if (allTpAbove && stopLoss < entry) return "LONG";
  if (allTpBelow && stopLoss > entry) return "SHORT";
  return null;
}

/** MT5 copy filter: requires Зона входа, Стоп:, and #SOFT(+digits). */
export function isMt5CopySignal(text: string): boolean {
  const t = text.trim();
  return (
    /Зона\s+входа\s*:/i.test(t) &&
    /Стоп\s*:/i.test(t) &&
    SOFT_RE.test(t)
  );
}

function extractSymbols(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // Prefer the line right after a direction label (label itself is ignored for side).
  const labelIdx = lines.findIndex((l) => LABEL_LINE_RE.test(l));
  if (labelIdx >= 0 && labelIdx + 1 < lines.length) {
    const candidate = lines[labelIdx + 1];
    if (
      !/Zona\s+ulaza/i.test(candidate) &&
      !/Зона\s+входа/i.test(candidate) &&
      !/Ciljevi/i.test(candidate) &&
      !/^(?:SL|Стоп)\s*:/i.test(candidate) &&
      !/^#SOFT/i.test(candidate) &&
      !/^TP\s*\d+/i.test(candidate)
    ) {
      const parts = candidate
        .split("|")
        .map((part) => part.trim().toUpperCase())
        .filter(Boolean);
      if (parts.length) return parts;
    }
  }

  // Fallback: scan for known aliases / tickers anywhere.
  const found: string[] = [];
  for (const line of lines) {
    if (LABEL_LINE_RE.test(line)) continue;
    if (/Зона\s+входа|Zona\s+ulaza|Стоп\s*:|SL\s*:|#SOFT|TP\s*\d+/i.test(line)) {
      continue;
    }
    for (const part of line.split(/[|\s,]+/).map((p) => p.trim().toUpperCase()).filter(Boolean)) {
      if (SYMBOL_ALIASES[part] || /^[A-Z]{3,10}$/.test(part)) {
        found.push(part);
      }
    }
    if (found.length) break;
  }
  return found;
}

/**
 * Parse a VIP-channel signal.
 * Side comes only from entry/TP/SL geometry. Labels SHORT/LONG/ШОРТ are ignored.
 * Copy path requires Зона входа + Стоп: + #SOFT.
 */
export function parseSignal(text: string): ParsedSignal | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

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

  for (let i = 0; i < takeProfits.length; i++) {
    if (takeProfits[i].index !== i + 1) return null;
  }

  const entry = parseNumber(entryMatch[1]);
  const stopLoss = parseNumber(slMatch[1]);
  const tps = takeProfits.map((t) => t.price);
  if (![entry, stopLoss, ...tps].every(Number.isFinite)) {
    return null;
  }

  const side = inferSideFromLevels(entry, tps, stopLoss);
  if (!side) return null;

  return {
    side,
    symbols,
    symbol: canonicalizeSymbol(symbols[0]),
    entry,
    takeProfits: tps,
    stopLoss,
    rawText: trimmed,
    sideInferred: true,
    copyEligible: isMt5CopySignal(trimmed),
  };
}

/** Equal weight per TP: 3 → ~33.33%, 4 → 25%. */
export function tpWeights(tpCount: number): number[] {
  if (tpCount < 1) return [];
  const w = 1 / tpCount;
  return Array.from({ length: tpCount }, () => w);
}

/** @deprecated geometry invert no longer used — side is inferred from levels. */
export function mirrorAroundEntry(entry: number, price: number): number {
  return Number((2 * entry - price).toFixed(10));
}
