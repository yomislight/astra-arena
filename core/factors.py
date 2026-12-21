"""Turn a market snapshot into factor readings, one table per symbol.

A reading is {id, s, v, text, status}:
  s       signal from -1 (bearish) to +1 (bullish); None when there is no data
  v       the raw number behind it (kept in the run file as the ✓出處)
  text    one plain Traditional-Chinese sentence for the viewer
  status  "ok" | "no_data" | "n/a" (does not apply to this symbol)
Factors with no data source yet return status "no_data" and are never guessed.

Veto checks live here too (veto_check), so the brain and the page use the
same rule for "禁止條件亮了".
"""
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
ET = ZoneInfo("America/New_York")
SECTOR = {"AAPL": "XLK", "NVDA": "XLK", "XOM": "XLE", "JPM": "XLF"}
NO_SOURCE = {
    "f_news": "新聞情緒還沒接數據源",
    "f_ern": "財報日曆還沒接數據源",
    "f_13f": "機構持倉還沒接數據源",
    "f_cong": "國會交易還沒接數據源",
    "f_flow": "交易所淨流入要付費數據，還沒接",
    "f_whale": "巨鯨轉帳要付費鏈上數據，還沒接",
}
FUNDING_VETO = 0.0005      # 0.05% per 8h: longs are crowded
CAL_WINDOW_MIN = 60        # block new entries this close to a listed event


def clamp(x, lo=-1.0, hi=1.0):
    return max(lo, min(hi, x))


def pct(a, b):
    return (a - b) / b * 100 if b else None


def r(x, n=2):
    return None if x is None else round(x, n)


def ok(fid, s, v, text):
    return {"id": fid, "s": r(clamp(s), 3), "v": v, "text": text, "status": "ok"}


def none(fid, text, status="no_data"):
    return {"id": fid, "s": None, "v": None, "text": text, "status": status}


def today_bars(sym):
    if sym.get("today") is not None:
        return sym["today"]
    start = sym.get("session_start") or 0
    t = [b for b in sym["bars"] if b["t"] >= start]
    return t if len(t) >= 3 else sym["bars"][-288:]


def vwap(bars):
    pv = sum((b["h"] + b["l"] + b["c"]) / 3 * b["v"] for b in bars)
    vol = sum(b["v"] for b in bars)
    return pv / vol if vol else None


def rsi(closes, n=14):
    if len(closes) <= n:
        return None
    gains = losses = 0.0
    for a, b in zip(closes[-n - 1:-1], closes[-n:]):
        d = b - a
        gains += max(d, 0)
        losses += max(-d, 0)
    if losses == 0:
        return 100.0
    rs = gains / losses
    return 100 - 100 / (1 + rs)


def signed(x, unit="%", n=2):
    return f"{'+' if x >= 0 else '−'}{abs(x):.{n}f}{unit}"


# ---------- per-symbol factors ----------
def f_mom(sym):
    c = pct(sym["last"], sym.get("prev_close"))
    if c is None:
        return none("f_mom", "沒有昨天的價格，算不出漲跌")
    return ok("f_mom", c / 3, r(c, 3), f"比{' ' if sym.get('prev_label', '')[:1].isdigit() else ''}{sym.get('prev_label', '昨天')} {signed(c)}")


def f_vwap(sym):
    vw = vwap(today_bars(sym))
    if not vw:
        return none("f_vwap", "成交量是 0，算不出平均成本")
    d = pct(sym["last"], vw)
    side = "上方" if d >= 0 else "下方"
    return ok("f_vwap", d / 1.0, {"vwap": r(vw, 4), "dev_pct": r(d, 3)}, f"在今天平均成本 {vw:,.2f} {side} {abs(d):.2f}%")


def f_vol(sym):
    bars = sym["bars"]
    if len(bars) < 40:
        return none("f_vol", "K 線太少，比不出量")
    recent = bars[-6:]
    base = sorted(b["v"] for b in bars[:-6])
    med = base[len(base) // 2] if base else 0
    if not med:
        return none("f_vol", "平常成交量是 0，比不出量")
    ratio = sum(b["v"] for b in recent) / 6 / med
    move = recent[-1]["c"] - recent[0]["o"]
    s = clamp(ratio - 1) * (1 if move >= 0 else -1)
    way = "上漲" if move >= 0 else "下跌"
    return ok("f_vol", s, r(ratio, 3), f"近 30 分鐘成交量是平常的 {ratio:.1f} 倍（{way}時放量）" if ratio >= 1.2 else f"近 30 分鐘成交量是平常的 {ratio:.1f} 倍")


def f_rsi(sym):
    v = rsi([b["c"] for b in sym["bars"]])
    if v is None:
        return none("f_rsi", "K 線太少，算不出 RSI")
    s = -(v - 70) / 30 if v > 70 else (30 - v) / 30 if v < 30 else 0
    tag = "漲過頭" if v > 70 else "跌過頭" if v < 30 else "正常區間"
    return ok("f_rsi", s, r(v, 1), f"RSI {v:.0f}，{tag}")


def f_mr(sym):
    closes = [b["c"] for b in sym["bars"][-20:]]
    if len(closes) < 20:
        return none("f_mr", "K 線太少")
    m = sum(closes) / 20
    sd = math.sqrt(sum((c - m) ** 2 for c in closes) / 20)
    if not sd:
        return none("f_mr", "價格沒波動")
    z = (sym["last"] - m) / sd
    return ok("f_mr", -z / 2, r(z, 2), f"離近 100 分鐘平均價 {z:+.1f} 個標準差")


def f_orb(sym):
    t = sym.get("today") or []
    if len(t) < 7:
        return none("f_orb", "開盤還不到 35 分鐘", "n/a")
    hi, lo = max(b["h"] for b in t[:6]), min(b["l"] for b in t[:6])
    last = sym["last"]
    s = 1 if last > hi else -1 if last < lo else 0
    text = f"突破開盤高點 {hi:.2f}" if s > 0 else f"跌破開盤低點 {lo:.2f}" if s < 0 else f"還在開盤區間 {lo:.2f}–{hi:.2f}"
    return ok("f_orb", s, {"high": hi, "low": lo}, text)


def spread_bps(sym):
    b, a = sym.get("bid"), sym.get("ask")
    if not b or not a or a < b:
        return None
    return (a - b) / ((a + b) / 2) * 1e4


def f_spr(sym, max_bps):
    bps = spread_bps(sym)
    if bps is None:
        return none("f_spr", "沒有買賣報價")
    s = -1 if bps > max_bps else 0
    return ok("f_spr", s, r(bps, 2), f"買賣價差 {bps:.1f} bps（上限 {max_bps}）")


# ---------- market-wide factors ----------
def chg_of(sym):
    return pct(sym["last"], sym.get("prev_close")) if sym and sym.get("last") and sym.get("prev_close") else None


def f_mkt(snap):
    ch = [c for c in (chg_of(snap["symbols"].get(x)) for x in ("SPY", "QQQ")) if c is not None]
    if not ch:
        return none("f_mkt", "沒有 SPY / QQQ 的價格")
    a = sum(ch) / len(ch)
    return ok("f_mkt", a / 1.5, r(a, 3), f"大盤（SPY、QQQ 平均）{signed(a)}")


def f_btc(snap):
    b = snap["symbols"].get("BTC")
    if not b:
        return none("f_btc", "沒有 BTC 的價格")
    c = chg_of(b)
    vw = vwap(today_bars(b))
    d = pct(b["last"], vw) if vw else 0
    if c is None:
        return none("f_btc", "沒有 BTC 24 小時前的價格")
    return ok("f_btc", clamp(c / 3) * 0.6 + clamp(d) * 0.4, {"chg_pct": r(c, 3), "vwap_dev": r(d, 3)},
              f"BTC 24 小時 {signed(c)}，{'站上' if d >= 0 else '跌破'}今天平均成本")


def macro(snap, key, fid, label, scale, invert=False, unit="%"):
    m = snap["extras"].get(key)
    if not m:
        return none(fid, f"{label}抓不到")
    if key == "rate":   # ^TNX is the yield in percent: report the change in basis points
        ch = (m["last"] - m["prev"]) * 100
        return ok(fid, (-ch if invert else ch) / scale, r(ch, 1), f"{label} {m['last']:.2f}%（{signed(ch, ' bp', 1)}）")
    ch = pct(m["last"], m["prev"])
    return ok(fid, (-ch if invert else ch) / scale, r(ch, 3), f"{label} {signed(ch)}")


def f_sec(snap, symbol):
    etf = SECTOR.get(symbol)
    if not etf:
        return none("f_sec", "指數本身沒有板塊", "n/a")
    m = snap["extras"].get(f"sector:{etf}")
    if not m:
        return none("f_sec", f"板塊 {etf} 抓不到")
    ch = pct(m["last"], m["prev"])
    return ok("f_sec", ch / 2, r(ch, 3), f"所屬板塊 {etf} {signed(ch)}")


def f_fund(snap, symbol):
    f = (snap["extras"].get("funding") or {}).get(symbol)
    if f is None:
        return none("f_fund", "資金費率抓不到")
    return ok("f_fund", -(f * 1e4) / 5, f, f"資金費率 {f * 100:.3f}%（每 8 小時）")


def f_oi(snap, symbol):
    o = (snap["extras"].get("oi_change_24h") or {}).get(symbol)
    sym = snap["symbols"].get(symbol)
    if o is None or not sym:
        return none("f_oi", "持倉量抓不到")
    c = chg_of(sym) or 0
    return ok("f_oi", clamp(o / 10) * (1 if c >= 0 else -1), r(o, 2), f"合約持倉 24 小時 {signed(o)}，價格{'同時上漲' if c >= 0 else '同時下跌'}")


def f_fng(snap):
    g = snap["extras"].get("fng")
    if not g:
        return none("f_fng", "恐懼貪婪指數抓不到")
    v = g["value"]
    return ok("f_fng", (50 - v) / 50, v, f"恐懼貪婪指數 {v}（{'恐懼' if v < 45 else '貪婪' if v > 55 else '中性'}，逆向看）")


def f_dom(snap, symbol, state):
    hist = state.get("btc_dominance") or []
    cur = snap["extras"].get("btc_dominance")
    if cur is None:
        return none("f_dom", "BTC 市佔率抓不到")
    t = datetime.fromisoformat(snap["ts"]).timestamp()
    old = [h for h in hist if t - h[0] >= 3600]
    if not old:
        return none("f_dom", f"BTC 市佔率 {cur:.2f}%，要等 1 小時後的讀數才知道方向")
    d = cur - old[-1][1]
    s = clamp(d / 0.3) * (1 if symbol == "BTC" else -1)
    return ok("f_dom", s, r(d, 3), f"BTC 市佔率 1 小時 {signed(d, ' 個百分點', 2)}（{'資金回流 BTC' if d >= 0 else '資金流向山寨幣'}）")


def load_calendar():
    try:
        return json.loads((ROOT / "config" / "calendar.json").read_text())
    except (OSError, json.JSONDecodeError):
        return {}


def f_cal(snap, cal=None):
    cal = cal if cal is not None else load_calendar()
    now = datetime.fromisoformat(snap["ts"])
    day = now.astimezone(ET).date().isoformat()
    if (cal.get("checked_through") or "") < day:
        return {"id": "f_cal", "s": None, "v": None, "status": "unchecked",
                "text": f"今天（{day}）的經濟日曆還沒人核對"}
    for ev in cal.get("events") or []:
        if snap["market"] not in ev.get("markets", ["us", "crypto"]):
            continue
        t = datetime.fromisoformat(ev["ts"])
        mins = (t - now).total_seconds() / 60
        if -CAL_WINDOW_MIN <= mins <= CAL_WINDOW_MIN:
            return {"id": "f_cal", "s": -1, "v": ev, "status": "ok",
                    "text": f"{ev['name']} {'還有' if mins >= 0 else '剛過'} {abs(mins):.0f} 分鐘"}
    return {"id": "f_cal", "s": 0, "v": None, "status": "ok", "text": f"前後 {CAL_WINDOW_MIN} 分鐘沒有重大數據公布"}


# ---------- table ----------
def table(snap, symbol, ids, state, max_spread_bps, cal=None):
    """Readings for one symbol, for the factor ids a bot uses (weights + vetoes)."""
    sym = snap["symbols"].get(symbol)
    out = {}
    for fid in ids:
        if fid in NO_SOURCE:
            out[fid] = none(fid, NO_SOURCE[fid])
        elif not sym and fid not in ("f_cal",):
            out[fid] = none(fid, f"{symbol} 這次沒抓到行情")
        elif fid == "f_mom": out[fid] = f_mom(sym)
        elif fid == "f_vwap": out[fid] = f_vwap(sym)
        elif fid == "f_vol": out[fid] = f_vol(sym)
        elif fid == "f_rsi": out[fid] = f_rsi(sym)
        elif fid == "f_mr": out[fid] = f_mr(sym)
        elif fid == "f_orb": out[fid] = f_orb(sym)
        elif fid == "f_spr": out[fid] = f_spr(sym, max_spread_bps)
        elif fid == "f_mkt": out[fid] = f_mkt(snap)
        elif fid == "f_sec": out[fid] = f_sec(snap, symbol)
        elif fid == "f_btc": out[fid] = f_btc(snap)
        elif fid == "f_rate": out[fid] = macro(snap, "rate", fid, "美國 10 年期利率", 10, invert=True)
        elif fid == "f_dxy": out[fid] = macro(snap, "dxy", fid, "美元指數", 0.5, invert=True)
        elif fid == "f_oil": out[fid] = macro(snap, "oil", fid, "原油", 3)
        elif fid == "f_vix": out[fid] = macro(snap, "vix", fid, "VIX", 10, invert=True)
        elif fid == "f_fund": out[fid] = f_fund(snap, symbol)
        elif fid == "f_oi": out[fid] = f_oi(snap, symbol)
        elif fid == "f_fng": out[fid] = f_fng(snap)
        elif fid == "f_dom": out[fid] = f_dom(snap, symbol, state)
        elif fid == "f_cal": out[fid] = f_cal(snap, cal)
        else:
            out[fid] = none(fid, "這個因子還沒寫計算方法")
    return out


def veto_check(fid, reading):
    """(hit, note). Missing data blocks only where buying blind would be unsafe."""
    st = reading["status"]
    if fid == "f_spr":
        if st != "ok":
            return True, "沒有買賣報價，無法確認點差，也沒辦法模擬成交"
        return reading["s"] < 0, reading["text"]
    if fid == "f_cal":
        if st == "unchecked":
            return True, reading["text"] + "：查不到就不買"
        return reading["s"] is not None and reading["s"] < 0, reading["text"]
    if fid == "f_fund":
        if st != "ok":
            return False, "資金費率抓不到，這條這次沒檢查"
        return reading["v"] > FUNDING_VETO, reading["text"] + ("：做多太擠" if reading["v"] > FUNDING_VETO else "")
    if st != "ok":
        return False, reading["text"] + "，這條這次沒檢查"
    return reading["s"] <= -0.5, reading["text"]


def remember(state, snap):
    """Keep slow-moving readings between ticks (BTC dominance history)."""
    cur = snap["extras"].get("btc_dominance")
    if cur is not None:
        t = datetime.fromisoformat(snap["ts"]).timestamp()
        hist = [h for h in state.get("btc_dominance") or [] if t - h[0] < 6 * 3600]
        hist.append([t, cur])
        state["btc_dominance"] = hist
    return state
