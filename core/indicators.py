"""Indicators for the crypto arena, computed from a market snapshot.

Only the names listed in NAMES exist. GPT-6.3 Astra wrote its rules against
this exact menu (data/design/crypto_strategy/BRIEF.md), so a rule can never
refer to something the program cannot compute. A value that cannot be
computed is None; rules treat None as "condition not met" (signals) or as the
veto's own if_missing choice.

Bars are closed 5-minute Binance spot klines (up to 300 ≈ 25 h).
"""
import math
from datetime import datetime

SYMBOL_INDS = [
    "price", "ret_5m", "ret_15m", "ret_30m", "ret_60m", "ret_4h", "ret_24h",
    "ema_9", "ema_21", "ema_50", "ema_200", "px_vs_ema_21", "px_vs_ema_50", "px_vs_ema_200",
    "vwap_24h", "px_vs_vwap_24h", "rsi_14", "vol_ratio_30m", "atr_pct_14",
    "px_vs_high_1h", "px_vs_high_4h", "px_vs_high_24h", "range_pos_24h", "zscore_20",
    "spread_bps", "rs_vs_btc_4h", "funding_rate", "oi_chg_24h",
]
MARKET_INDS = ["btc_ret_60m", "btc_ret_4h", "btc_ret_24h", "btc_px_vs_ema_50", "btc_px_vs_vwap_24h",
               "fng", "btc_dom_chg_1h", "econ_event_min"]
NAMES = set(SYMBOL_INDS) | set(MARKET_INDS)

# Which factor node on the home page an indicator belongs to (for factors_used).
FACTOR_OF = {
    "price": "f_mom", "ret_5m": "f_mom", "ret_15m": "f_mom", "ret_30m": "f_mom", "ret_60m": "f_mom",
    "ret_4h": "f_mom", "ret_24h": "f_mom", "ema_9": "f_mom", "ema_21": "f_mom", "ema_50": "f_mom",
    "ema_200": "f_mom", "px_vs_ema_21": "f_mom", "px_vs_ema_50": "f_mom", "px_vs_ema_200": "f_mom",
    "px_vs_high_1h": "f_mom", "px_vs_high_4h": "f_mom", "px_vs_high_24h": "f_mom", "atr_pct_14": "f_mom",
    "vwap_24h": "f_vwap", "px_vs_vwap_24h": "f_vwap", "rsi_14": "f_rsi", "vol_ratio_30m": "f_vol",
    "range_pos_24h": "f_mr", "zscore_20": "f_mr", "spread_bps": "f_spr", "rs_vs_btc_4h": "f_btc",
    "funding_rate": "f_fund", "oi_chg_24h": "f_oi", "btc_ret_60m": "f_btc", "btc_ret_4h": "f_btc",
    "btc_ret_24h": "f_btc", "btc_px_vs_ema_50": "f_btc", "btc_px_vs_vwap_24h": "f_btc", "fng": "f_fng",
    "btc_dom_chg_1h": "f_dom", "econ_event_min": "f_cal",
}


def rnd(x, n=4):
    return None if x is None else round(x, n)


def pct(a, b):
    return (a - b) / b * 100 if (a is not None and b) else None


def ret(bars, minutes):
    k = minutes // 5
    if len(bars) <= k:
        return None
    return pct(bars[-1]["c"], bars[-1 - k]["c"])


def ema(closes, n):
    if len(closes) < n:
        return None
    k = 2 / (n + 1)
    e = sum(closes[:n]) / n
    for c in closes[n:]:
        e = c * k + e * (1 - k)
    return e


def rsi(closes, n=14):
    """Wilder RSI."""
    if len(closes) <= n:
        return None
    d = [b - a for a, b in zip(closes[:-1], closes[1:])]
    g = sum(max(x, 0) for x in d[:n]) / n
    lo = sum(max(-x, 0) for x in d[:n]) / n
    for x in d[n:]:
        g = (g * (n - 1) + max(x, 0)) / n
        lo = (lo * (n - 1) + max(-x, 0)) / n
    if lo == 0:
        return 100.0
    return 100 - 100 / (1 + g / lo)


def atr_pct(bars, n=14):
    if len(bars) <= n:
        return None
    tr = [max(b["h"] - b["l"], abs(b["h"] - a["c"]), abs(b["l"] - a["c"])) for a, b in zip(bars[:-1], bars[1:])]
    a = sum(tr[:n]) / n
    for x in tr[n:]:
        a = (a * (n - 1) + x) / n
    return a / bars[-1]["c"] * 100


def for_symbol(sym, btc_ret_4h=None, funding=None, oi=None):
    bars = sym.get("bars") or []
    out = {k: None for k in SYMBOL_INDS}
    if not bars:
        return out
    closes = [b["c"] for b in bars]
    px = closes[-1]
    out["price"] = px
    for name, m in (("ret_5m", 5), ("ret_15m", 15), ("ret_30m", 30), ("ret_60m", 60), ("ret_4h", 240), ("ret_24h", 1440)):
        out[name] = rnd(ret(bars, m))
    for n in (9, 21, 50, 200):
        out[f"ema_{n}"] = ema(closes, n)
    for n in (21, 50, 200):
        out[f"px_vs_ema_{n}"] = rnd(pct(px, out[f"ema_{n}"]))
    day = bars[-288:]
    vol = sum(b["v"] for b in day)
    if vol and len(day) >= 144:     # at least 12 h of bars for a "24 h" VWAP
        out["vwap_24h"] = sum((b["h"] + b["l"] + b["c"]) / 3 * b["v"] for b in day) / vol
        out["px_vs_vwap_24h"] = rnd(pct(px, out["vwap_24h"]))
    out["rsi_14"] = rnd(rsi(closes), 2)
    if len(bars) >= 60:
        base = sorted(b["v"] for b in bars[-294:-6])
        med = base[len(base) // 2]
        if med:
            out["vol_ratio_30m"] = rnd(sum(b["v"] for b in bars[-6:]) / 6 / med, 3)
    out["atr_pct_14"] = rnd(atr_pct(bars))
    for name, h in (("px_vs_high_1h", 1), ("px_vs_high_4h", 4), ("px_vs_high_24h", 24)):
        prior = bars[-1 - h * 12:-1]
        if len(prior) >= h * 12 * 0.9:
            out[name] = rnd(pct(px, max(b["h"] for b in prior)))
    if len(day) >= 144:
        hi, lo = max(b["h"] for b in day), min(b["l"] for b in day)
        out["range_pos_24h"] = rnd((px - lo) / (hi - lo), 3) if hi > lo else None
    if len(closes) >= 20:
        w = closes[-20:]
        m = sum(w) / 20
        sd = math.sqrt(sum((c - m) ** 2 for c in w) / 20)
        out["zscore_20"] = rnd((px - m) / sd, 3) if sd else None
    b, a = sym.get("bid"), sym.get("ask")
    if b and a and a >= b:
        out["spread_bps"] = rnd((a - b) / ((a + b) / 2) * 1e4, 3)
    if out["ret_4h"] is not None and btc_ret_4h is not None:
        out["rs_vs_btc_4h"] = rnd(out["ret_4h"] - btc_ret_4h)
    out["funding_rate"] = rnd(funding * 100, 5) if funding is not None else None   # % per 8 h
    out["oi_chg_24h"] = rnd(oi, 3) if oi is not None else None
    return out


def econ_minutes(now, cal):
    """Minutes to the nearest listed event (negative = just passed). None if the calendar is not checked."""
    from zoneinfo import ZoneInfo
    day = now.astimezone(ZoneInfo("America/New_York")).date().isoformat()
    if not cal or (cal.get("checked_through") or "") < day:
        return None
    best = None
    for ev in cal.get("events") or []:
        if "crypto" not in ev.get("markets", ["us", "crypto"]):
            continue
        m = (datetime.fromisoformat(ev["ts"]) - now).total_seconds() / 60
        if best is None or abs(m) < abs(best):
            best = m
    return rnd(best, 1) if best is not None else 9999.0     # checked, nothing listed: far away


def compute(snap, state, now, cal=None):
    """{"market": {...}, "symbols": {sym: {...}}}"""
    ex = snap.get("extras") or {}
    syms = snap.get("symbols") or {}
    btc = for_symbol(syms["BTC"]) if "BTC" in syms else {k: None for k in SYMBOL_INDS}
    mk = {k: None for k in MARKET_INDS}
    mk.update(btc_ret_60m=btc["ret_60m"], btc_ret_4h=btc["ret_4h"], btc_ret_24h=btc["ret_24h"],
              btc_px_vs_ema_50=btc["px_vs_ema_50"], btc_px_vs_vwap_24h=btc["px_vs_vwap_24h"])
    if ex.get("fng"):
        mk["fng"] = ex["fng"].get("value")
    cur = ex.get("btc_dominance")
    if cur is not None:
        t = now.timestamp()
        old = [h for h in state.get("btc_dominance") or [] if t - h[0] >= 3600]
        if old:
            mk["btc_dom_chg_1h"] = rnd(cur - old[-1][1], 4)
    mk["econ_event_min"] = econ_minutes(now, cal)
    out = {}
    for s, v in syms.items():
        out[s] = for_symbol(v, btc["ret_4h"], (ex.get("funding") or {}).get(s), (ex.get("oi_change_24h") or {}).get(s))
    return {"market": mk, "symbols": out}


def view(ind, symbol):
    """Flat dict of every indicator as seen from one symbol."""
    return {**ind["symbols"].get(symbol, {k: None for k in SYMBOL_INDS}), **ind["market"]}
