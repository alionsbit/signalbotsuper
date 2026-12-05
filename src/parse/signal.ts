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
  /** Soft-signal tag present (#SOFT). */
  soft: boolean;
  /**
   * Notes (e.g. channel label ШОРТ/LONG disagreed with inferred side).
   * Levels are always stored as published — never mirrored.
   */
  warnings: string[];
};

/** Side line is only a structural marker; side is inferred from levels. */
const SIDE_LINE_RE = /^\s*(LONG|SHORT|ЛОНГ|ШОРТ)\s*$/imu;
/** RU "Зона входа" + Latin "Zona ulaza". */
const ENTRY_RE = /(?:Зона\s+входа|Zona\s+ulaza)\s*:\s*([0-9]+(?:[.,][0-9]+)?)/i;
/** RU "Стоп:" + Latin "SL:". */
const SL_RE = /(?:Стоп|SL)\s*:\s*([0-9]+(?:[.,][0-9]+)?)/i;
/** TP1: 1.23 | TP1 43943 | → TP1: 3646.2 */
const TP_RE = /(?:→\s*)?TP\s*(\d+)\s*[:=]?\s*([0-9]+(?:[.,][0-9]+)?)/gi;
const SOFT_RE = /#SOFT\b/i;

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

function labelToSide(raw: string): Side | null {
  const key = raw.trim().toUpperCase();
  if (key === "LONG" || key === "ЛОНГ") return "LONG";
  if (key === "SHORT" || key === "ШОРТ") return "SHORT";
  return null;
}

function extractSymbols(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const sideIdx = lines.findIndex((l) => /^(LONG|SHORT|ЛОНГ|ШОРТ)$/i.test(l));
  if (sideIdx < 0 || sideIdx + 1 >= lines.length) {
    return [];
  }
  const candidate = lines[sideIdx + 1];
  if (
    /Zona\s+ulaza/i.test(candidate) ||
    /Зона\s+входа/i.test(candidate) ||
    /Ciljevi/i.test(candidate) ||
    /Цели/i.test(candidate) ||
    /^(?:SL|Стоп)\s*:/i.test(candidate) ||
    /#SOFT/i.test(candidate)
  ) {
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
 * Infer LONG/SHORT from where TPs and SL sit relative to entry.
 * Does not use the channel's SHORT/LONG/ШОРТ/ЛОНГ label.
 *
 * - Majority of TPs below entry (+ SL above when decisive) → SHORT
 * - Majority of TPs above entry (+ SL below when decisive) → LONG
 */
export function inferSideFromLevels(opts: {
  entry: number;
  takeProfits: number[];
  stopLoss: number;
}): Side | null {
  const { entry, takeProfits, stopLoss } = opts;
  const tpsAbove = takeProfits.filter((tp) => tp > entry).length;
  const tpsBelow = takeProfits.filter((tp) => tp < entry).length;
  const slAbove = stopLoss > entry;
  const slBelow = stopLoss < entry;

  if (tpsBelow > tpsAbove) {
    return "SHORT";
  }
  if (tpsAbove > tpsBelow) {
    return "LONG";
  }

  // TPs tied / flat — fall back to SL side.
  if (slAbove && !slBelow) return "SHORT";
  if (slBelow && !slAbove) return "LONG";
  return null;
}

/**
 * Parse a VIP channel signal.
 * Requires #SOFT plus entry zone (Зона входа / Zona ulaza) and stop (Стоп: / SL:).
 * Side label line is structural only; side is inferred from TP/SL vs entry.
 * Levels are saved exactly as written (no mirroring).
 */
export function parseSignal(text: string): ParsedSignal | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (!SOFT_RE.test(trimmed)) return null;

  const sideMatch = trimmed.match(SIDE_LINE_RE);
  if (!sideMatch) return null;
  const labeledSide = labelToSide(sideMatch[1]);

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
  const tpPrices = takeProfits.map((t) => t.price);
  if (![entry, stopLoss, ...tpPrices].every(Number.isFinite)) {
    return null;
  }

  const side = inferSideFromLevels({ entry, takeProfits: tpPrices, stopLoss });
  if (!side) return null;

  const warnings: string[] = [];
  if (labeledSide && labeledSide !== side) {
    warnings.push(
      `Channel label ${sideMatch[1].trim()} ignored; inferred ${side} from TP/SL vs entry ${entry}`,
    );
  }

  return {
    side,
    symbols,
    symbol: canonicalizeSymbol(symbols[0]),
    entry,
    takeProfits: tpPrices,
    stopLoss,
    rawText: trimmed,
    soft: true,
    warnings,
  };
}

/** Equal weight per TP: 3 → ~33.33%, 4 → 25%. */
export function tpWeights(tpCount: number): number[] {
  if (tpCount < 1) return [];
  const w = 1 / tpCount;
  return Array.from({ length: tpCount }, () => w);
}
