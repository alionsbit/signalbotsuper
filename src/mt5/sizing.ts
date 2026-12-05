/**
 * Position sizing for MT5 demo: ~10% of account balance as notional.
 *
 * lots ≈ (balance * riskFraction) / (contractSize * price)
 * then clamp to broker volume_min / volume_step / volume_max.
 */

export type SymbolVolumeConstraints = {
  contractSize: number;
  volumeMin: number;
  volumeStep: number;
  volumeMax: number;
};

export function notionalFromBalance(balance: number, riskFraction = 0.1): number {
  if (!Number.isFinite(balance) || balance <= 0) {
    throw new Error(`Invalid balance: ${balance}`);
  }
  if (!Number.isFinite(riskFraction) || riskFraction <= 0 || riskFraction > 1) {
    throw new Error(`Invalid riskFraction: ${riskFraction}`);
  }
  return balance * riskFraction;
}

export function rawLotsForNotional(
  notional: number,
  price: number,
  contractSize: number,
): number {
  if (!Number.isFinite(notional) || notional <= 0) {
    throw new Error(`Invalid notional: ${notional}`);
  }
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`Invalid price: ${price}`);
  }
  if (!Number.isFinite(contractSize) || contractSize <= 0) {
    throw new Error(`Invalid contractSize: ${contractSize}`);
  }
  return notional / (contractSize * price);
}

/** Round down to broker step, then clamp to [min, max]. */
export function normalizeLots(
  rawLots: number,
  constraints: SymbolVolumeConstraints,
): number {
  const { volumeMin, volumeStep, volumeMax } = constraints;
  if (volumeStep <= 0) throw new Error(`Invalid volumeStep: ${volumeStep}`);

  let lots = Math.floor(rawLots / volumeStep + 1e-12) * volumeStep;
  lots = Number(lots.toFixed(8));
  if (lots < volumeMin) lots = volumeMin;
  if (lots > volumeMax) lots = volumeMax;
  return Number(lots.toFixed(8));
}

export function lotsFromBalance(opts: {
  balance: number;
  price: number;
  riskFraction?: number;
  constraints: SymbolVolumeConstraints;
  /** If set, ensure total lots ≥ n × volumeMin so N limit legs can all be placed. */
  legCount?: number;
}): number {
  const notional = notionalFromBalance(opts.balance, opts.riskFraction ?? 0.1);
  const raw = rawLotsForNotional(notional, opts.price, opts.constraints.contractSize);
  let lots = normalizeLots(raw, opts.constraints);
  if (opts.legCount && opts.legCount > 0) {
    const minTotal = Number(
      (opts.constraints.volumeMin * opts.legCount).toFixed(8),
    );
    if (lots < minTotal) lots = normalizeLots(minTotal, opts.constraints);
  }
  return lots;
}

/** Partial close volumes matching bot TP weights (3→33%, 4→25%). */
export function partialVolumes(totalLots: number, tpCount: number, volumeStep: number): number[] {
  if (tpCount < 1) return [];
  const weights = Array.from({ length: tpCount }, () => 1 / tpCount);
  const parts: number[] = [];
  let allocated = 0;
  for (let i = 0; i < tpCount; i++) {
    if (i === tpCount - 1) {
      const rem = Number((totalLots - allocated).toFixed(8));
      parts.push(Math.max(0, rem));
      break;
    }
    let part = Math.floor((totalLots * weights[i]) / volumeStep + 1e-12) * volumeStep;
    part = Number(part.toFixed(8));
    if (part < volumeStep && totalLots - allocated >= volumeStep) {
      part = volumeStep;
    }
    parts.push(part);
    allocated = Number((allocated + part).toFixed(8));
  }
  return parts;
}
