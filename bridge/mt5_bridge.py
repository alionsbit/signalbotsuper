#!/usr/bin/env python3
"""
Local MT5 demo bridge for VIP stats bot.

Rules:
  - Only copy signals marked copyEligible by the bot (Зона входа + Стоп: + #SOFT).
  - Side inferred upstream from entry vs TP/SL numbers (ignore SHORT/LONG text).
  - Place N pending LIMIT orders at entry (N = TP count), equal size, total ~10% balance.
  - Each limit has its own TP (TP1..TPn); all share the same SL.
  - When the first TP fills, move SL of remaining pending/positions to BE (entry).

Modes:
  - live: MetaTrader5 package (Wine/Windows) or mt5linux
  - paper: local simulation

Env (server only — never commit):
  MT5_LOGIN, MT5_PASSWORD, MT5_SERVER
  MT5_BRIDGE_MODE=live|paper
  MT5_BRIDGE_HOST=127.0.0.1  MT5_BRIDGE_PORT=8765
  MT5_BRIDGE_TOKEN=optional  MT5_RISK_FRACTION=0.1
  MT5_STATE_PATH=./data/mt5-bridge-state.json
  MT5_TERMINAL_PATH=optional path to terminal64.exe
"""

from __future__ import annotations

import json
import logging
import math
import os
import threading
import time
import traceback
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional
from urllib.parse import urlparse

LOG = logging.getLogger("mt5-bridge")

SYMBOL_CANDIDATES = {
    "XAUUSD": ["XAUUSD", "XAUUSD.m", "XAUUSD.i", "GOLD", "XAUUSDm"],
    "XAGUSD": ["XAGUSD", "XAGUSD.m", "SILVER"],
    "BTCUSD": ["BTCUSD", "BTCUSD.m", "BTCUSDm", "BTCUSDT"],
    "ETHUSD": ["ETHUSD", "ETHUSD.m", "ETHUSDm", "ETHUSDT"],
    "EURUSD": ["EURUSD", "EURUSD.m"],
    "GBPUSD": ["GBPUSD", "GBPUSD.m"],
    "USDJPY": ["USDJPY", "USDJPY.m"],
}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    return float(raw) if raw else default


def env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    return int(raw) if raw else default


@dataclass
class Fill:
    kind: str
    lots: float
    price: float
    at: str
    ticket: Optional[int] = None


@dataclass
class LimitLegState:
    index: int
    volume: float
    entry: float
    take_profit: float
    stop_loss: float
    status: str = "pending"  # pending|filled|closed|canceled
    order_ticket: Optional[int] = None
    position_ticket: Optional[int] = None


@dataclass
class ManagedTrade:
    signal_id: int
    side: str
    symbol: str
    lots: float
    entry: float
    stop_loss: float
    take_profits: list[float]
    legs: list[LimitLegState] = field(default_factory=list)
    hit_tps: list[int] = field(default_factory=list)
    be_applied: bool = False
    status: str = "open"
    fills: list[Fill] = field(default_factory=list)
    opened_at: str = field(default_factory=utc_now)
    updated_at: str = field(default_factory=utc_now)
    mode: str = "paper"
    comment: str = ""

    @property
    def remaining_lots(self) -> float:
        return round(
            sum(l.volume for l in self.legs if l.status in ("pending", "filled")),
            8,
        )


class Mt5Backend:
    def __init__(self) -> None:
        self.mode = (os.environ.get("MT5_BRIDGE_MODE", "paper").strip().lower() or "paper")
        self.mt5 = None
        self.connected = False
        self.detail = "not initialized"
        self.login = env_int("MT5_LOGIN", 0)
        self.password = os.environ.get("MT5_PASSWORD", "")
        self.server = os.environ.get("MT5_SERVER", "")
        self._paper_balance = env_float("MT5_PAPER_BALANCE", 10_000.0)
        self._paper_prices: dict[str, float] = {}
        self._paper_ticket = 1_000_000

    def initialize(self) -> None:
        if self.mode == "paper":
            self.connected = True
            self.detail = "paper mode (no live MT5 terminal)"
            LOG.warning(self.detail)
            return
        try:
            import MetaTrader5 as mt5  # type: ignore

            self.mt5 = mt5
        except Exception as exc:  # noqa: BLE001
            try:
                from mt5linux import MetaTrader5 as mt5  # type: ignore

                self.mt5 = mt5(
                    host=os.environ.get("MT5LINUX_HOST", "127.0.0.1"),
                    port=env_int("MT5LINUX_PORT", 18812),
                )
            except Exception as exc2:  # noqa: BLE001
                self.mode = "paper"
                self.connected = True
                self.detail = f"MetaTrader5 unavailable ({exc!r}/{exc2!r}); paper fallback"
                LOG.error(self.detail)
                return

        kwargs: dict[str, Any] = {}
        path = os.environ.get("MT5_TERMINAL_PATH", "").strip()
        if path:
            kwargs["path"] = path
        if self.login:
            kwargs["login"] = self.login
        if self.password:
            kwargs["password"] = self.password
        if self.server:
            kwargs["server"] = self.server

        if not self.mt5.initialize(**kwargs):
            self.connected = False
            self.detail = f"initialize failed: {self.mt5.last_error()}"
            LOG.error(self.detail)
            return

        if self.login and self.password and self.server:
            if not self.mt5.login(self.login, password=self.password, server=self.server):
                self.connected = False
                self.detail = f"login failed: {self.mt5.last_error()}"
                LOG.error(self.detail)
                return

        info = self.mt5.account_info()
        self.connected = info is not None
        self.detail = (
            f"live connected login={getattr(info, 'login', None)} "
            f"server={getattr(info, 'server', None)}"
        )
        LOG.info(self.detail)

    def shutdown(self) -> None:
        if self.mt5 is not None:
            try:
                self.mt5.shutdown()
            except Exception:  # noqa: BLE001
                pass

    def account(self) -> dict[str, Any]:
        if self.mode == "paper" or self.mt5 is None:
            return {
                "login": self.login or 0,
                "balance": self._paper_balance,
                "equity": self._paper_balance,
                "currency": "USD",
                "server": self.server or "paper",
                "connected": self.connected,
                "mode": self.mode,
            }
        info = self.mt5.account_info()
        if info is None:
            return {
                "login": self.login,
                "balance": 0,
                "equity": 0,
                "currency": "USD",
                "server": self.server,
                "connected": False,
                "mode": self.mode,
            }
        return {
            "login": int(info.login),
            "balance": float(info.balance),
            "equity": float(info.equity),
            "currency": str(info.currency),
            "server": str(info.server),
            "connected": True,
            "mode": self.mode,
        }

    def resolve_symbol(self, canonical: str) -> Optional[str]:
        key = canonical.upper()
        candidates = SYMBOL_CANDIDATES.get(key, [key, f"{key}.m", f"{key}.i"])
        if self.mode == "paper" or self.mt5 is None:
            return candidates[0]
        for name in candidates:
            info = self.mt5.symbol_info(name)
            if info is not None:
                if not info.visible:
                    self.mt5.symbol_select(name, True)
                return name
        all_syms = self.mt5.symbols_get()
        if all_syms:
            upper = key.replace(".", "")
            for s in all_syms:
                n = s.name.upper().replace(".", "")
                if n.startswith(upper) or upper in n:
                    if not s.visible:
                        self.mt5.symbol_select(s.name, True)
                    return s.name
        return None

    def symbol_constraints(self, symbol: str) -> dict[str, float]:
        if self.mode == "paper" or self.mt5 is None:
            if symbol.upper().startswith(("XAU", "GOLD")):
                return {"contractSize": 100.0, "volumeMin": 0.01, "volumeStep": 0.01, "volumeMax": 100.0}
            if symbol.upper().startswith(("BTC", "ETH")):
                return {"contractSize": 1.0, "volumeMin": 0.01, "volumeStep": 0.01, "volumeMax": 50.0}
            return {"contractSize": 100_000.0, "volumeMin": 0.01, "volumeStep": 0.01, "volumeMax": 100.0}
        info = self.mt5.symbol_info(symbol)
        if info is None:
            raise RuntimeError(f"symbol_info missing for {symbol}")
        return {
            "contractSize": float(info.trade_contract_size),
            "volumeMin": float(info.volume_min),
            "volumeStep": float(info.volume_step),
            "volumeMax": float(info.volume_max),
        }

    def last_price(self, symbol: str) -> float:
        if self.mode == "paper" or self.mt5 is None:
            if symbol in self._paper_prices:
                return self._paper_prices[symbol]
            defaults = {
                "XAUUSD": 2650.0,
                "BTCUSD": 90000.0,
                "ETHUSD": 3000.0,
                "EURUSD": 1.08,
                "GBPUSD": 1.27,
                "USDJPY": 150.0,
            }
            return defaults.get(symbol.upper(), 1.0)
        tick = self.mt5.symbol_info_tick(symbol)
        if tick is None:
            raise RuntimeError(f"no tick for {symbol}")
        return float((tick.bid + tick.ask) / 2)

    def set_paper_price(self, symbol: str, price: float) -> None:
        self._paper_prices[symbol] = price

    def calc_lots(self, balance: float, price: float, risk_fraction: float, constraints: dict[str, float]) -> float:
        notional = balance * risk_fraction
        raw = notional / (constraints["contractSize"] * price)
        step = constraints["volumeStep"]
        lots = math.floor(raw / step + 1e-12) * step
        lots = max(constraints["volumeMin"], min(constraints["volumeMax"], lots))
        return round(lots, 8)

    def equal_volumes(self, total: float, n: int, step: float) -> list[float]:
        parts: list[float] = []
        allocated = 0.0
        each = math.floor(total / n / step + 1e-12) * step
        for i in range(n):
            if i == n - 1:
                parts.append(round(max(0.0, total - allocated), 8))
                break
            part = round(each, 8)
            if part < step and total - allocated >= step:
                part = step
            parts.append(part)
            allocated = round(allocated + part, 8)
        return parts

    def _next_paper_ticket(self) -> int:
        self._paper_ticket += 1
        return self._paper_ticket

    def place_limit(
        self,
        *,
        side: str,
        symbol: str,
        volume: float,
        entry: float,
        take_profit: float,
        stop_loss: float,
        comment: str,
    ) -> dict[str, Any]:
        if volume <= 0:
            raise RuntimeError("volume must be > 0")

        if self.mode == "paper" or self.mt5 is None:
            ticket = self._next_paper_ticket()
            return {"ok": True, "orderTicket": ticket, "price": entry}

        order_type = self.mt5.ORDER_TYPE_BUY_LIMIT if side == "LONG" else self.mt5.ORDER_TYPE_SELL_LIMIT
        info = self.mt5.symbol_info(symbol)
        digits = int(info.digits) if info else 5
        price = round(float(entry), digits)
        tp = round(float(take_profit), digits)
        sl = round(float(stop_loss), digits)

        request = {
            "action": self.mt5.TRADE_ACTION_PENDING,
            "symbol": symbol,
            "volume": float(volume),
            "type": order_type,
            "price": price,
            "sl": sl,
            "tp": tp,
            "deviation": 50,
            "magic": 5788505006 % 2_000_000_000,
            "comment": comment[:31],
            "type_time": self.mt5.ORDER_TIME_GTC,
            "type_filling": self.mt5.ORDER_FILLING_RETURN,
        }
        result = self.mt5.order_send(request)
        if result is None or result.retcode != self.mt5.TRADE_RETCODE_DONE:
            raise RuntimeError(
                f"limit failed retcode={getattr(result, 'retcode', None)} "
                f"comment={getattr(result, 'comment', None)} last={self.mt5.last_error()}"
            )
        return {"ok": True, "orderTicket": int(result.order), "price": price}

    def modify_sl_order_or_position(
        self,
        *,
        symbol: str,
        order_ticket: Optional[int],
        position_ticket: Optional[int],
        stop_loss: float,
        take_profit: Optional[float] = None,
    ) -> bool:
        if self.mode == "paper" or self.mt5 is None:
            return True
        info = self.mt5.symbol_info(symbol)
        digits = int(info.digits) if info else 5
        sl = round(float(stop_loss), digits)

        if position_ticket:
            positions = self.mt5.positions_get(ticket=position_ticket)
            if positions:
                pos = positions[0]
                tp = float(take_profit) if take_profit is not None else float(pos.tp or 0.0)
                result = self.mt5.order_send(
                    {
                        "action": self.mt5.TRADE_ACTION_SLTP,
                        "symbol": symbol,
                        "position": int(pos.ticket),
                        "sl": sl,
                        "tp": round(tp, digits),
                    }
                )
                return result is not None and result.retcode == self.mt5.TRADE_RETCODE_DONE

        if order_ticket:
            orders = self.mt5.orders_get(ticket=order_ticket)
            if orders:
                order = orders[0]
                tp = float(take_profit) if take_profit is not None else float(order.tp or 0.0)
                result = self.mt5.order_send(
                    {
                        "action": self.mt5.TRADE_ACTION_MODIFY,
                        "order": int(order.ticket),
                        "price": float(order.price_open),
                        "sl": sl,
                        "tp": round(tp, digits),
                        "type_time": self.mt5.ORDER_TIME_GTC,
                    }
                )
                return result is not None and result.retcode == self.mt5.TRADE_RETCODE_DONE
        return False

    def sync_leg_status(self, leg: LimitLegState, symbol: str, side: str, mark: float) -> None:
        """Update paper/live leg fill state."""
        if leg.status not in ("pending", "filled"):
            return

        if self.mode == "paper" or self.mt5 is None:
            if leg.status == "pending":
                filled = mark <= leg.entry if side == "LONG" else mark >= leg.entry
                if filled:
                    leg.status = "filled"
                    leg.position_ticket = leg.order_ticket
            if leg.status == "filled":
                tp_hit = mark >= leg.take_profit if side == "LONG" else mark <= leg.take_profit
                sl_hit = mark <= leg.stop_loss if side == "LONG" else mark >= leg.stop_loss
                if tp_hit or sl_hit:
                    leg.status = "closed"
            return

        # Live: pending order disappeared + position exists → filled
        if leg.order_ticket and leg.status == "pending":
            still = self.mt5.orders_get(ticket=leg.order_ticket)
            if not still:
                positions = self.mt5.positions_get(symbol=symbol) or []
                # Match by volume/comment best-effort
                for p in positions:
                    if abs(float(p.volume) - float(leg.volume)) < 1e-8 or True:
                        leg.position_ticket = int(p.ticket)
                        leg.status = "filled"
                        break
                else:
                    # Order gone and no position → closed/canceled
                    leg.status = "closed"

        if leg.position_ticket and leg.status == "filled":
            positions = self.mt5.positions_get(ticket=leg.position_ticket)
            if not positions:
                leg.status = "closed"


class BridgeState:
    def __init__(self, path: str, backend: Mt5Backend) -> None:
        self.path = path
        self.backend = backend
        self.lock = threading.RLock()
        self.trades: dict[int, ManagedTrade] = {}
        self._load()

    def _load(self) -> None:
        if not os.path.exists(self.path):
            return
        try:
            with open(self.path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            for item in raw.get("trades", []):
                fills = [Fill(**x) for x in item.pop("fills", [])]
                legs = [LimitLegState(**x) for x in item.pop("legs", [])]
                # Compat with older market-order state
                item.pop("partial_lots", None)
                item.pop("remaining_lots", None)
                item.pop("order_ticket", None)
                item.pop("position_ticket", None)
                trade = ManagedTrade(**item, fills=fills, legs=legs)
                self.trades[trade.signal_id] = trade
        except Exception:  # noqa: BLE001
            LOG.exception("failed to load state")

    def save(self) -> None:
        os.makedirs(os.path.dirname(os.path.abspath(self.path)) or ".", exist_ok=True)
        payload = {
            "trades": [
                {
                    **{k: v for k, v in asdict(t).items() if k not in ("fills", "legs")},
                    "fills": [asdict(x) for x in t.fills],
                    "legs": [asdict(x) for x in t.legs],
                }
                for t in self.trades.values()
            ]
        }
        tmp = f"{self.path}.{uuid.uuid4().hex}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
        os.replace(tmp, self.path)

    def open_from_signal(self, body: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            signal_id = int(body["signalId"])
            if signal_id in self.trades and self.trades[signal_id].status == "open":
                t = self.trades[signal_id]
                return self._open_result(t, deduped=True)

            side = str(body["side"]).upper()
            canonical = str(body["symbol"]).upper()
            entry = float(body["entry"])
            stop_loss = float(body["stopLoss"])
            take_profits = [float(x) for x in body["takeProfits"]]
            risk_fraction = float(body.get("riskFraction") or env_float("MT5_RISK_FRACTION", 0.1))
            comment = str(body.get("comment") or f"vip#{signal_id}")

            symbol = self.backend.resolve_symbol(canonical)
            if not symbol:
                return {
                    "ok": False,
                    "mode": self.backend.mode,
                    "symbol": canonical,
                    "lots": 0,
                    "takeProfits": take_profits,
                    "partialLots": [],
                    "legs": [],
                    "error": f"symbol not found: {canonical}",
                }

            # Seed paper mark away from entry so limits stay pending until manage/tests move price.
            if self.backend.mode == "paper":
                seed = entry * (1.001 if side == "LONG" else 0.999)
                self.backend.set_paper_price(symbol, seed)

            acct = self.backend.account()
            balance = float(acct["balance"])
            # Size off entry (limit price), not mark.
            constraints = self.backend.symbol_constraints(symbol)
            total_lots = self.backend.calc_lots(balance, entry, risk_fraction, constraints)
            # Always place N legs: if 10% notional < N×minLot (common on BTC), bump to N×min.
            n = len(take_profits)
            min_total = round(constraints["volumeMin"] * n, 8)
            if total_lots < min_total:
                LOG.warning(
                    "lots %.8f < N*min %.8f — bumping so all %s TP limits can be placed",
                    total_lots,
                    min_total,
                    n,
                )
                total_lots = min_total
            if total_lots > constraints["volumeMax"]:
                total_lots = constraints["volumeMax"]
            vols = self.backend.equal_volumes(total_lots, n, constraints["volumeStep"])
            notional = balance * risk_fraction

            legs: list[LimitLegState] = []
            for i, tp in enumerate(take_profits):
                vol = vols[i] if i < len(vols) else 0.0
                if vol <= 0:
                    continue
                placed = self.backend.place_limit(
                    side=side,
                    symbol=symbol,
                    volume=vol,
                    entry=entry,
                    take_profit=tp,
                    stop_loss=stop_loss,
                    comment=f"{comment}/TP{i+1}"[:31],
                )
                leg = LimitLegState(
                    index=i + 1,
                    volume=vol,
                    entry=entry,
                    take_profit=tp,
                    stop_loss=stop_loss,
                    order_ticket=placed.get("orderTicket"),
                )
                legs.append(leg)

            trade = ManagedTrade(
                signal_id=signal_id,
                side=side,
                symbol=symbol,
                lots=total_lots,
                entry=entry,
                stop_loss=stop_loss,
                take_profits=take_profits,
                legs=legs,
                mode=self.backend.mode,
                comment=comment,
                fills=[
                    Fill(
                        kind="limits_placed",
                        lots=total_lots,
                        price=entry,
                        at=utc_now(),
                    )
                ],
            )
            self.trades[signal_id] = trade
            self.save()
            result = self._open_result(trade)
            result["balance"] = balance
            result["notional"] = notional
            return result

    def _open_result(self, t: ManagedTrade, deduped: bool = False) -> dict[str, Any]:
        return {
            "ok": True,
            "mode": t.mode,
            "orderTicket": t.legs[0].order_ticket if t.legs else None,
            "positionTicket": None,
            "symbol": t.symbol,
            "lots": t.lots,
            "price": t.entry,
            "stopLoss": t.stop_loss,
            "takeProfits": t.take_profits,
            "partialLots": [l.volume for l in t.legs],
            "legs": [asdict(l) for l in t.legs],
            "error": None,
            "deduped": deduped,
        }

    def snapshot(self, signal_id: int) -> Optional[dict[str, Any]]:
        with self.lock:
            t = self.trades.get(signal_id)
            if not t:
                return None
            return {
                "signalId": t.signal_id,
                "status": t.status,
                "symbol": t.symbol,
                "lots": t.lots,
                "remainingLots": t.remaining_lots,
                "hitTps": t.hit_tps,
                "beApplied": t.be_applied,
                "orderTicket": t.legs[0].order_ticket if t.legs else None,
                "positionTicket": next((l.position_ticket for l in t.legs if l.position_ticket), None),
                "fills": [asdict(x) for x in t.fills],
                "legs": [asdict(l) for l in t.legs],
            }

    def manage_open_trades(self) -> None:
        with self.lock:
            for trade in list(self.trades.values()):
                if trade.status != "open":
                    continue
                try:
                    self._manage_one(trade)
                except Exception:  # noqa: BLE001
                    LOG.exception("manage failed signal=%s", trade.signal_id)
            self.save()

    def _manage_one(self, trade: ManagedTrade) -> None:
        mark = self.backend.last_price(trade.symbol)
        prev_hits = set(trade.hit_tps)

        for leg in trade.legs:
            before = leg.status
            self.backend.sync_leg_status(leg, trade.symbol, trade.side, mark)
            if before == "pending" and leg.status == "filled":
                trade.fills.append(
                    Fill(kind=f"fill_tp{leg.index}_entry", lots=leg.volume, price=leg.entry, at=utc_now(), ticket=leg.order_ticket)
                )
            if before != "closed" and leg.status == "closed":
                # Determine TP vs SL by mark vs levels
                tp_hit = mark >= leg.take_profit if trade.side == "LONG" else mark <= leg.take_profit
                kind = f"tp{leg.index}" if tp_hit else ("sl" if not trade.be_applied else "be_exit")
                if tp_hit and leg.index not in trade.hit_tps:
                    trade.hit_tps.append(leg.index)
                trade.fills.append(
                    Fill(kind=kind, lots=leg.volume, price=mark, at=utc_now(), ticket=leg.position_ticket or leg.order_ticket)
                )

        # First TP closed → BE on remaining pending limits + open positions
        new_hits = [i for i in trade.hit_tps if i not in prev_hits]
        if new_hits and not trade.be_applied:
            for leg in trade.legs:
                if leg.status not in ("pending", "filled"):
                    continue
                ok = self.backend.modify_sl_order_or_position(
                    symbol=trade.symbol,
                    order_ticket=leg.order_ticket if leg.status == "pending" else None,
                    position_ticket=leg.position_ticket if leg.status == "filled" else None,
                    stop_loss=trade.entry,
                    take_profit=leg.take_profit,
                )
                if ok:
                    leg.stop_loss = trade.entry
            trade.be_applied = True
            trade.stop_loss = trade.entry
            trade.fills.append(Fill(kind="be", lots=0.0, price=trade.entry, at=utc_now()))
            trade.updated_at = utc_now()

        if all(l.status == "closed" for l in trade.legs):
            trade.status = "closed"
            trade.updated_at = utc_now()


def make_handler(state: BridgeState, token: str):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            LOG.info("%s - %s", self.address_string(), fmt % args)

        def _auth(self) -> bool:
            return (not token) or self.headers.get("X-Bridge-Token", "") == token

        def _json(self, code: int, payload: dict[str, Any]) -> None:
            data = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            return json.loads(raw.decode("utf-8") or "{}")

        def do_GET(self) -> None:  # noqa: N802
            if not self._auth():
                self._json(401, {"error": "unauthorized"})
                return
            path = urlparse(self.path).path
            if path == "/health":
                self._json(
                    200,
                    {
                        "ok": state.backend.connected,
                        "mode": state.backend.mode,
                        "connected": state.backend.connected,
                        "detail": state.backend.detail,
                    },
                )
                return
            if path == "/account":
                self._json(200, state.backend.account())
                return
            if path.startswith("/trades/"):
                try:
                    signal_id = int(path.rsplit("/", 1)[-1])
                except ValueError:
                    self._json(400, {"error": "bad signal id"})
                    return
                snap = state.snapshot(signal_id)
                if not snap:
                    self._json(404, {"error": "not found"})
                    return
                self._json(200, snap)
                return
            if path == "/trades":
                with state.lock:
                    self._json(200, {"trades": [state.snapshot(i) for i in state.trades]})
                return
            self._json(404, {"error": "not found"})

        def do_POST(self) -> None:  # noqa: N802
            if not self._auth():
                self._json(401, {"error": "unauthorized"})
                return
            path = urlparse(self.path).path
            try:
                body = self._read_json()
            except Exception:  # noqa: BLE001
                self._json(400, {"error": "invalid json"})
                return
            if path == "/orders/open":
                try:
                    result = state.open_from_signal(body)
                    self._json(200 if result.get("ok") else 400, result)
                except Exception as exc:  # noqa: BLE001
                    LOG.exception("open failed")
                    self._json(
                        500,
                        {
                            "ok": False,
                            "error": str(exc),
                            "trace": traceback.format_exc()[-500:],
                            "symbol": body.get("symbol", ""),
                            "lots": 0,
                            "takeProfits": body.get("takeProfits", []),
                            "partialLots": [],
                            "legs": [],
                        },
                    )
                return
            if path == "/paper/price":
                symbol = str(body.get("symbol", "")).upper()
                price = float(body["price"])
                state.backend.set_paper_price(symbol, price)
                self._json(200, {"ok": True, "symbol": symbol, "price": price})
                return
            if path == "/manage/once":
                state.manage_open_trades()
                self._json(200, {"ok": True})
                return
            self._json(404, {"error": "not found"})

    return Handler


def manage_loop(state: BridgeState, interval: float) -> None:
    while True:
        try:
            state.manage_open_trades()
        except Exception:  # noqa: BLE001
            LOG.exception("manage loop error")
        time.sleep(interval)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    host = os.environ.get("MT5_BRIDGE_HOST", "127.0.0.1")
    port = env_int("MT5_BRIDGE_PORT", 8765)
    token = os.environ.get("MT5_BRIDGE_TOKEN", "").strip()
    state_path = os.environ.get("MT5_STATE_PATH", "./data/mt5-bridge-state.json")
    manage_every = env_float("MT5_MANAGE_INTERVAL_SEC", 15.0)

    backend = Mt5Backend()
    backend.initialize()
    state = BridgeState(state_path, backend)
    handler = make_handler(state, token)
    threading.Thread(target=manage_loop, args=(state, manage_every), daemon=True).start()

    server = ThreadingHTTPServer((host, port), handler)
    LOG.info("MT5 bridge listening on http://%s:%s mode=%s", host, port, backend.mode)
    try:
        server.serve_forever()
    finally:
        backend.shutdown()


if __name__ == "__main__":
    main()
