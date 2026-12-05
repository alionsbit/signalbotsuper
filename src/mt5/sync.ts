import type { Mt5BridgeConfig, Mt5TradeSnapshot } from "./client.js";
import { mt5TradeStatus } from "./client.js";
import type { Store } from "../db/store.js";

/**
 * Pull bridge trade snapshot into SQLite so /stats can reflect MT5 fills.
 * Best-effort — never throws into the bot hot path.
 */
export async function syncMt5TradeToStore(
  store: Store,
  config: Mt5BridgeConfig,
  signalId: number,
): Promise<Mt5TradeSnapshot | null> {
  if (!config.enabled) return null;
  try {
    const snap = await mt5TradeStatus(config, signalId);
    if (!snap) return null;
    store.upsertMt5Trade({
      signalId: snap.signalId,
      status: snap.status,
      symbol: snap.symbol,
      lots: snap.lots,
      remainingLots: snap.remainingLots,
      hitTpsJson: JSON.stringify(snap.hitTps),
      beApplied: snap.beApplied,
      orderTicket: snap.orderTicket ?? null,
      positionTicket: snap.positionTicket ?? null,
      fillsJson: JSON.stringify(snap.fills),
      updatedAt: new Date().toISOString(),
    });
    return snap;
  } catch (err) {
    console.error("[mt5] sync failed", signalId, err);
    return null;
  }
}
