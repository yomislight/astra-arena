"""Paper ledger and the hard risk gate. Simulation only: no broker, no orders.

Ledger file layout matches data/replay/legacy_ledger.json so the pages read
both the same way: fills (open_long / close, pnl on the close including both
fees), curve, positions, equity (start + realized pnl).

Short side (paper only): simulated as a 1x isolated USDT-M perpetual short —
no leverage, margin = notional. Opens at the bid minus slippage, closes at the
ask plus slippage, same fee / slippage / spread cap as longs. Funding is
settled at 00/08/16 UTC from Binance's public funding rate (a short receives a
positive rate, pays a negative one) and is part of the close pnl. Liquidation
is checked against the quote (1x: price up ~99.5 %), the per-trade stop
always comes far earlier. Fills: open_short / close_short; every fill and
position carries side = "long" | "short" (a position without side is long).

The risk gate is plain code and reads config/risk.json. No AI output can
change it: the brain proposes, the gate sizes the order or refuses it.
"""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
PAPER = {"fee_bps": 10, "slippage_bps": 2, "max_spread_bps": 15, "min_notional": 10}
SHORT = {"allowed": False, "mode": "perp_1x_isolated", "leverage": 1, "maintenance_margin_pct": 0.5,
         "funding_hours_utc": [0, 8, 16]}
FUNDING_H = 8


def side_of(pos):
    return pos.get("side") or "long"


def short_cfg(risk):
    return {**SHORT, **(risk.get("short") or {})}


def load(path, bot):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, json.JSONDecodeError):
        start = float(PAPER.get("start_equity") or bot.get("start_equity") or 10000)   # the race's capital wins
        return {"bot": bot["id"], "market": bot.get("market"), "start_equity": start, "equity": start,
                "equity_marked": start, "positions": [], "fills": [], "curve": [], "ref": None}


def save(path, ledger):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(ledger, ensure_ascii=False, indent=1))
    tmp.replace(path)


def realized_today(ledger, now, market):
    """Realized pnl for the current trading day (ET date for US, UTC date for crypto)."""
    tz = ET if market == "us" else timezone.utc
    day = now.astimezone(tz).date()
    return sum(f["pnl"] for f in ledger["fills"]
               if f.get("pnl") is not None and datetime.fromisoformat(f["ts"]).astimezone(tz).date() == day)


def us_session(now):
    """(is_open, minutes_to_close). Weekdays 09:30–16:00 ET; exchange holidays are not modelled."""
    t = now.astimezone(ET)
    if t.weekday() >= 5:
        return False, None
    o, c = t.replace(hour=9, minute=30, second=0, microsecond=0), t.replace(hour=16, minute=0, second=0, microsecond=0)
    return o <= t < c, (c - t).total_seconds() / 60


def gate(ledger, bot, risk, sym, stop, now, market, open_count, side="long"):
    """Check a proposed open_long / open_short. Returns {ok, checks, qty, entry, planned_loss}."""
    paper = {**PAPER, **(risk.get("paper") or {})}
    rules = bot.get("rules") or {}
    checks = []

    def add(name, good, text):
        checks.append({"name": name, "ok": bool(good), "text": text})

    if risk.get("paper_only") is not True:
        add("只做模擬", False, "設定不是 paper_only，拒絕")
        return {"ok": False, "checks": checks}
    if side == "short":
        sc = short_cfg(risk)
        if market != "crypto" or not sc["allowed"] or rules.get("benchmark"):
            add("做空", False, "這裡不允許做空（只有加密、risk.json short.allowed 為 true、不是對照組才行）")
            return {"ok": False, "checks": checks}
        add("做空", True, f"模擬永續合約 {sc['leverage']} 倍做空（不加槓桿），只是紙面")
    bid, ask = sym.get("bid"), sym.get("ask")
    if not bid or not ask:
        add("報價", False, "沒有買賣報價，無法模擬成交")
        return {"ok": False, "checks": checks}
    spread = (ask - bid) / ((ask + bid) / 2) * 1e4
    if market == "us":
        is_open, to_close = us_session(now)
        add("交易時段", is_open and (to_close or 0) > 30,
            "美股開盤中" if is_open and to_close > 30 else "收盤前 30 分鐘不開新倉" if is_open else "美股休市，不開新倉")
    add("點差", spread <= paper["max_spread_bps"], f"點差 {spread:.1f} bps（上限 {paper['max_spread_bps']}）")
    max_pos = 1 if rules.get("one_position_at_a_time", True) else 99
    add("同時持倉", open_count < max_pos, f"手上 {open_count} 筆（上限 {max_pos}）")
    day_loss = max(0.0, -realized_today(ledger, now, market))
    add("單日虧損", day_loss < risk["max_daily_loss_usdt"], f"今天已虧 {day_loss:.2f} U（到 {risk['max_daily_loss_usdt']} U 就停）")

    short = side == "short"
    entry = bid * (1 - paper["slippage_bps"] / 1e4) if short else ask * (1 + paper["slippage_bps"] / 1e4)
    fee_rate = paper["fee_bps"] / 1e4
    equity = ledger["equity"]
    cap_qty = equity * risk["max_position_pct"] / 100 / entry
    if rules.get("benchmark"):
        qty = cap_qty
        planned = None
        add("倉位上限", True, f"對照組：用本金 {risk['max_position_pct']}%（{qty * entry:,.2f} U），不設停損")
    else:
        if short and (not stop or stop <= entry):
            add("停損", False, "做空的停損價要高於賣出價")
            return {"ok": False, "checks": checks}
        if not short and (not stop or stop >= entry):
            add("停損", False, "停損價要低於買入價")
            return {"ok": False, "checks": checks}
        if short:
            exit_px = stop * (1 + paper["slippage_bps"] / 1e4)
            per_unit = (exit_px - entry) + (entry + exit_px) * fee_rate
        else:
            exit_px = stop * (1 - paper["slippage_bps"] / 1e4)
            per_unit = (entry - exit_px) + (entry + exit_px) * fee_rate
        loss_qty = risk["max_loss_per_trade_usdt"] / per_unit
        qty = min(cap_qty, loss_qty)
        planned = qty * per_unit
        add("倉位上限", qty * entry <= equity * risk["max_position_pct"] / 100 + 1e-6,
            f"{'空' if short else '買'} {qty * entry:,.2f} U（上限本金 {risk['max_position_pct']}% = {equity * risk['max_position_pct'] / 100:,.2f} U）")
        add("單筆虧損", planned <= risk["max_loss_per_trade_usdt"] + 1e-6,
            f"打到停損最多虧 {planned:.2f} U（上限 {risk['max_loss_per_trade_usdt']} U）")
    if qty * entry < paper["min_notional"]:
        add("最小金額", False, f"只能{'空' if short else '買'} {qty * entry:.2f} U，太小")
    return {"ok": all(c["ok"] for c in checks), "checks": checks, "qty": qty, "entry": entry,
            "planned_loss": planned, "bid": bid, "ask": ask, "spread_bps": spread, "side": side}


def open_long(ledger, now, symbol, g, stop, target, ref):
    return open_position(ledger, now, symbol, g, stop, target, ref, "long")


def open_short(ledger, now, symbol, g, stop, target, ref, risk=None):
    return open_position(ledger, now, symbol, g, stop, target, ref, "short", risk)


def liq_price(entry, risk=None):
    """1x isolated short: margin = notional, liquidated when the loss eats margin minus maintenance."""
    sc = short_cfg(risk or {})
    return entry * (1 + 1 / sc["leverage"] - sc["maintenance_margin_pct"] / 100)


def open_position(ledger, now, symbol, g, stop, target, ref, side="long", risk=None):
    fee = g["qty"] * g["entry"] * PAPER["fee_bps"] / 1e4
    # Realized equity moves on close; the open fee is counted inside the close pnl.
    pos = {"symbol": symbol, "side": side, "quantity": g["qty"], "entry": g["entry"], "stop": stop, "target": target,
           "opened_at": now.isoformat(), "fee_open": fee, "planned_loss": g["planned_loss"]}
    if side == "short":
        pos.update(liq_price=liq_price(g["entry"], risk), funding=0.0, funding_through=now.isoformat(), funding_log=[])
    ledger["positions"].append(pos)
    fill = {"ts": now.isoformat(), "action": "open_short" if side == "short" else "open_long", "side": side,
            "symbol": symbol, "quantity": g["qty"],
            "price": g["entry"], "fee": fee, "pnl": None, "reason": "strategy_entry", "ref": ref,
            "planned_loss": g["planned_loss"], "bid": g["bid"], "ask": g["ask"], "stop": stop, "target": target,
            "equity_after": ledger["equity"] - fee}
    if side == "short":
        fill["liq_price"] = pos["liq_price"]
    ledger["fills"].append(fill)
    return fill


def funding_times(since, now):
    """Funding settlement times (00/08/16 UTC) in (since, now]."""
    t = since.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    t = t.replace(hour=t.hour - t.hour % FUNDING_H)
    out = []
    while True:
        t += timedelta(hours=FUNDING_H)
        if t > now:
            return out
        if t > since:
            out.append(t)


def accrue_funding(pos, now, rate, price):
    """Settle funding on a short for every 8 h mark passed. rate: fraction per 8 h (Binance lastFundingRate).
    pos["funding"] is what the position has paid (negative = received). A missing rate is logged, counted as 0."""
    if side_of(pos) != "short":
        return []
    since = datetime.fromisoformat(pos.get("funding_through") or pos["opened_at"])
    rows = []
    for t in funding_times(since, now):
        amt = None if rate is None or not price else -rate * pos["quantity"] * price
        pos["funding"] = (pos.get("funding") or 0.0) + (amt or 0.0)
        rows.append({"ts": t.isoformat(), "rate": rate, "price": price, "paid": amt, "missing": amt is None})
    if rows:
        pos.setdefault("funding_log", []).extend(rows)
        pos["funding_through"] = rows[-1]["ts"]
    return rows


def exit_quote(pos, q):
    """The side of the book a close trades against: bid for a long, ask for a short."""
    return (q or {}).get("ask" if side_of(pos) == "short" else "bid")


def close(ledger, now, pos, bid, ask, reason, ref):
    short = side_of(pos) == "short"
    if short:
        px = ask * (1 + PAPER["slippage_bps"] / 1e4)
        fee = pos["quantity"] * px * PAPER["fee_bps"] / 1e4
        accrue_funding(pos, now, pos.get("last_funding_rate"), ask)   # a settlement passed since the last tick
        funding = pos.get("funding") or 0.0
        pnl = (pos["entry"] - px) * pos["quantity"] - pos["fee_open"] - fee - funding
    else:
        px = bid * (1 - PAPER["slippage_bps"] / 1e4)
        fee = pos["quantity"] * px * PAPER["fee_bps"] / 1e4
        pnl = (px - pos["entry"]) * pos["quantity"] - pos["fee_open"] - fee
    ledger["equity"] += pnl
    ledger["positions"] = [p for p in ledger["positions"] if p is not pos]
    fill = {"ts": now.isoformat(), "action": "close_short" if short else "close", "side": side_of(pos),
            "symbol": pos["symbol"], "quantity": pos["quantity"],
            "price": px, "fee": fee, "pnl": pnl, "reason": reason, "ref": ref, "bid": bid, "ask": ask,
            "entry": pos["entry"], "opened_at": pos["opened_at"], "equity_after": ledger["equity"]}
    if short:
        fill["funding"] = funding
    ledger["fills"].append(fill)
    ledger["curve"].append({"ts": now.isoformat(), "equity": round(ledger["equity"], 4)})
    return fill


def mark(ledger, now, quotes):
    """Equity including open positions at the price they would close at (for the live curve).
    A position with no quote this time keeps the last price it was marked at (never the entry price);
    ledger["stale_marks"] lists those symbols with the time of that price."""
    unreal = 0.0
    stale = []
    for p in ledger["positions"]:
        q = quotes.get(p["symbol"]) or {}
        px = q.get("ask" if side_of(p) == "short" else "bid")
        if px:
            p["mark_px"], p["mark_at"] = px, now.isoformat()
        elif p.get("mark_px"):
            px = p["mark_px"]
            stale.append({"symbol": p["symbol"], "price": px, "at": p.get("mark_at")})
        else:
            stale.append({"symbol": p["symbol"], "price": None, "at": None})
            continue
        if side_of(p) == "short":
            unreal += (p["entry"] - px) * p["quantity"] - p["fee_open"] - (p.get("funding") or 0.0)
        else:
            unreal += (px - p["entry"]) * p["quantity"] - p["fee_open"]
    if stale:
        ledger["stale_marks"] = stale
        if any(x["price"] is None for x in stale):     # nothing to mark with at all: keep the last marked figure
            ledger["marked_note"] = "有持倉從來沒抓到報價，帳面數字沿用上一次"
            return ledger.get("equity_marked")
    else:
        ledger.pop("stale_marks", None)
    ledger.pop("marked_note", None)
    ledger["equity_marked"] = round(ledger["equity"] + unreal, 4)
    ledger["marked_at"] = now.isoformat()
    return ledger["equity_marked"]


def held_minutes(pos, now):
    return (now - datetime.fromisoformat(pos["opened_at"])).total_seconds() / 60
