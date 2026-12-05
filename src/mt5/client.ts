import type { ParsedSignal } from "../parse/signal.js";

export type Mt5BridgeConfig = {
  enabled: boolean;
  baseUrl: string;
  /** Shared secret header; optional for localhost-only bind. */
  token?: string;
  timeoutMs: number;
  riskFraction: number;
};

export type Mt5AccountInfo = {
  login: number;
  balance: number;
  equity: number;
  currency: string;
  server: string;
  connected: boolean;
  mode: string;
};

export type Mt5OpenRequest = {
  signalId: number;
  side: "LONG" | "SHORT";
  symbol: string;
  entry: number;
  stopLoss: number;
  takeProfits: number[];
  riskFraction: number;
  comment?: string;
};

export type Mt5OpenResult = {
  ok: boolean;
  mode: string;
  orderTicket?: number;
  positionTicket?: number;
  symbol: string;
  lots: number;
  price?: number;
  stopLoss?: number;
  takeProfits: number[];
  partialLots: number[];
  balance?: number;
  notional?: number;
  error?: string;
};

export type Mt5TradeSnapshot = {
  signalId: number;
  status: string;
  symbol: string;
  lots: number;
  remainingLots: number;
  hitTps: number[];
  beApplied: boolean;
  orderTicket?: number;
  positionTicket?: number;
  fills: Array<{
    kind: string;
    lots: number;
    price: number;
    at: string;
  }>;
};

async function bridgeFetch<T>(
  config: Mt5BridgeConfig,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (config.token) headers["X-Bridge-Token"] = config.token;
  if (init?.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), config.timeoutMs);
  try {
    const res = await fetch(`${config.baseUrl.replace(/\/$/, "")}${path}`, {
      ...init,
      headers,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let body: unknown = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { error: text || `HTTP ${res.status}` };
    }
    if (!res.ok) {
      const err =
        typeof body === "object" && body && "error" in body
          ? String((body as { error: unknown }).error)
          : `HTTP ${res.status}`;
      throw new Error(err);
    }
    return body as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function mt5Health(config: Mt5BridgeConfig): Promise<{
  ok: boolean;
  mode: string;
  connected: boolean;
  detail?: string;
}> {
  return bridgeFetch(config, "/health");
}

export async function mt5Account(config: Mt5BridgeConfig): Promise<Mt5AccountInfo> {
  return bridgeFetch(config, "/account");
}

export async function mt5OpenFromSignal(
  config: Mt5BridgeConfig,
  signalId: number,
  parsed: ParsedSignal,
): Promise<Mt5OpenResult> {
  const body: Mt5OpenRequest = {
    signalId,
    side: parsed.side,
    symbol: parsed.symbol,
    entry: parsed.entry,
    stopLoss: parsed.stopLoss,
    takeProfits: parsed.takeProfits,
    riskFraction: config.riskFraction,
    comment: `vip#${signalId}`,
  };
  return bridgeFetch(config, "/orders/open", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function mt5TradeStatus(
  config: Mt5BridgeConfig,
  signalId: number,
): Promise<Mt5TradeSnapshot | null> {
  try {
    return await bridgeFetch(config, `/trades/${signalId}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("404") || /not found/i.test(msg)) return null;
    throw err;
  }
}
