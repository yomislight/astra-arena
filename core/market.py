"""Read-only market data for the arena. Public GET endpoints only.

Nothing here can place, cancel or change an order: there is no signed request
and no POST anywhere in this file.

Every fetch returns plain dicts. A source that fails returns None and the
reason is kept in `errors`, so the runner can say "沒有數據" instead of guessing.

Providers
- crypto: Binance spot public REST (5m klines, best bid/ask). Funding rate and
  open interest come from Binance's public futures *data* endpoints (read only;
  the arena never trades futures). Fear & Greed from alternative.me, BTC
  dominance from CoinGecko /global. All keyless.
- us: 5m bars from Yahoo's public chart endpoint (the legacy project used the
  same one). Bid/ask for US stocks is only available from Binance's equity
  quote endpoint, which needs a read-only key in this project's .env
  (BINANCE_API_KEY). Without it US quotes are None and nothing can be filled.
- macro (both markets): ^TNX, DX-Y.NYB, CL=F, ^VIX and sector ETFs via Yahoo.
"""
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UA = "astra-arena/0.1 (paper trading research)"
BINANCE = "https://api.binance.com"
BINANCE_FUT = "https://fapi.binance.com"
YAHOO = "https://query1.finance.yahoo.com"

MACRO = {"rate": "^TNX", "dxy": "DX-Y.NYB", "oil": "CL=F", "vix": "^VIX"}
SECTOR = {"AAPL": "XLK", "NVDA": "XLK", "XOM": "XLE", "JPM": "XLF"}


def get_json(url, headers=None, timeout=12):
    req = urllib.request.Request(url, headers={"User-Agent": UA, **(headers or {})}, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


def _binance_key():
    """Read-only Binance key for US equity quotes, from .env inside this process only."""
    if os.environ.get("BINANCE_API_KEY"):
        return os.environ["BINANCE_API_KEY"]
    path = ROOT / ".env"
    if path.exists():
        for line in path.read_text().splitlines():
            if line.strip().startswith("BINANCE_API_KEY=") :
                return line.split("=", 1)[1].strip() or None
    return None


def now_utc():
    return datetime.now(timezone.utc)


def bars_from_binance(rows, now_ms):
    """Closed 5m klines only (the last, still-forming bar is dropped)."""
    out = []
    for r in rows:
        if int(r[6]) >= now_ms:
            continue
        out.append({"t": int(r[0]) // 1000, "o": float(r[1]), "h": float(r[2]), "l": float(r[3]),
                    "c": float(r[4]), "v": float(r[5])})
    return out


def bars_from_yahoo(data):
    res = (data.get("chart") or {}).get("result") or []
    if not res:
        return None, None
    r = res[0]
    q = ((r.get("indicators") or {}).get("quote") or [{}])[0]
    out = []
    for i, t in enumerate(r.get("timestamp") or []):
        c = (q.get("close") or [None])[i] if i < len(q.get("close") or []) else None
        if c is None:
            continue
        out.append({"t": int(t), "o": q["open"][i] or c, "h": q["high"][i] or c, "l": q["low"][i] or c,
                    "c": c, "v": (q.get("volume") or [0])[i] or 0})
    return out, r.get("meta") or {}


class Snapshot(dict):
    """market, ts, symbols{sym: {bars, last, prev_close, bid, ask, session_start}}, extras, errors."""


def fetch_crypto(symbols, extras=True):
    snap = Snapshot(market="crypto", ts=now_utc().isoformat(), symbols={}, extras={}, errors=[], sources=[])
    now_ms = int(time.time() * 1000)
    pairs = [s + "USDT" for s in symbols]
    try:
        book = get_json(BINANCE + "/api/v3/ticker/bookTicker?symbols=" + urllib.parse.quote(json.dumps(pairs, separators=(",", ":"))))
        book = {b["symbol"]: b for b in book}
        snap["sources"].append("Binance 現貨 bookTicker")
    except (urllib.error.URLError, OSError, ValueError) as e:
        book = {}
        snap["errors"].append(f"報價：{e}")
    day0 = int(now_utc().replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
    for s, p in zip(symbols, pairs):
        if not book and not snap["symbols"] and len(snap["errors"]) >= 2:
            # quotes and the first K-line both failed: the network is down, don't spend minutes on timeouts
            snap["errors"].append("網路不通（報價和 K 線都抓不到），這輪其餘資料不抓了")
            return snap
        try:
            rows = get_json(f"{BINANCE}/api/v3/klines?symbol={p}&interval=5m&limit=300")
            bars = bars_from_binance(rows, now_ms)
        except (urllib.error.URLError, OSError, ValueError) as e:
            snap["errors"].append(f"{s} K 線：{e}")
            continue
        b = book.get(p) or {}
        bid, ask = float(b.get("bidPrice") or 0) or None, float(b.get("askPrice") or 0) or None
        snap["symbols"][s] = {
            "bars": bars, "last": bars[-1]["c"] if bars else None,
            # "昨天" for a 24h market = the close 24 hours (288 bars) ago.
            "prev_close": bars[-289]["c"] if len(bars) > 288 else (bars[0]["o"] if bars else None),
            "prev_label": "24 小時前",
            "session_start": day0, "bid": bid, "ask": ask,
        }
    snap["sources"].append("Binance 現貨 5 分鐘 K 線")
    if extras:
        _crypto_extras(snap, symbols)
        _macro(snap)          # 10Y rate / dollar index / oil / VIX for macro-minded crypto bots (public Yahoo, read-only)
    return snap


def _crypto_extras(snap, symbols):
    ex = snap["extras"]
    fund, oi = {}, {}
    for s in symbols:
        p = s + "USDT"
        try:
            fund[s] = float(get_json(f"{BINANCE_FUT}/fapi/v1/premiumIndex?symbol={p}")["lastFundingRate"])
        except (urllib.error.URLError, OSError, ValueError, KeyError, TypeError) as e:
            snap["errors"].append(f"{s} 資金費率：{e}")
        try:
            rows = get_json(f"{BINANCE_FUT}/futures/data/openInterestHist?symbol={p}&period=1h&limit=25")
            if len(rows) >= 2:
                a, z = float(rows[0]["sumOpenInterest"]), float(rows[-1]["sumOpenInterest"])
                oi[s] = (z - a) / a * 100 if a else None
        except (urllib.error.URLError, OSError, ValueError, KeyError, TypeError) as e:
            snap["errors"].append(f"{s} 持倉量：{e}")
    if fund:
        ex["funding"] = fund
        snap["sources"].append("Binance 合約公開數據（只讀，不交易合約）")
    if oi:
        ex["oi_change_24h"] = oi
    try:
        d = get_json("https://api.alternative.me/fng/?limit=1")["data"][0]
        ex["fng"] = {"value": int(d["value"]), "label": d.get("value_classification")}
        snap["sources"].append("alternative.me 恐懼貪婪指數")
    except (urllib.error.URLError, OSError, ValueError, KeyError, TypeError, IndexError) as e:
        snap["errors"].append(f"恐懼貪婪指數：{e}")
    try:
        ex["btc_dominance"] = float(get_json("https://api.coingecko.com/api/v3/global")["data"]["market_cap_percentage"]["btc"])
        snap["sources"].append("CoinGecko BTC 市佔率")
    except (urllib.error.URLError, OSError, ValueError, KeyError, TypeError) as e:
        snap["errors"].append(f"BTC 市佔率：{e}")


def yahoo_chart(symbol, rng="5d"):
    data = get_json(f"{YAHOO}/v8/finance/chart/{urllib.parse.quote(symbol)}?interval=5m&range={rng}&includePrePost=false")
    return bars_from_yahoo(data)


def _session_split(bars, meta):
    """Today's regular-session bars and the previous session's close."""
    reg = ((meta.get("currentTradingPeriod") or {}).get("regular") or {})
    start = reg.get("start")
    if not start or not bars:
        return bars, meta.get("chartPreviousClose"), start
    today = [b for b in bars if b["t"] >= start]
    before = [b for b in bars if b["t"] < start]
    prev = before[-1]["c"] if before else meta.get("chartPreviousClose")
    return today, prev, start


def fetch_us(symbols, extras=True):
    snap = Snapshot(market="us", ts=now_utc().isoformat(), symbols={}, extras={}, errors=[], sources=["Yahoo 公開 5 分鐘 K 線"])
    key = _binance_key()
    for s in symbols:
        try:
            bars, meta = yahoo_chart(s)
        except (urllib.error.URLError, OSError, ValueError) as e:
            snap["errors"].append(f"{s} K 線：{e}")
            continue
        if not bars:
            snap["errors"].append(f"{s} K 線：空的")
            continue
        today, prev, start = _session_split(bars, meta)
        bid = ask = None
        if key:
            try:
                q = get_json(f"{BINANCE}/sapi/v1/equity/market/quote?symbol={s}", {"X-MBX-APIKEY": key})
                bid, ask = float(q["bidPrice"]) or None, float(q["askPrice"]) or None
            except (urllib.error.URLError, OSError, ValueError, KeyError, TypeError) as e:
                # Never include the key or headers in the message.
                snap["errors"].append(f"{s} 報價：{type(e).__name__}")
        snap["symbols"][s] = {"bars": bars, "today": today, "last": bars[-1]["c"], "prev_close": prev,
                              "prev_label": "昨天收盤", "session_start": start, "bid": bid, "ask": ask}
    snap["sources"].append("Binance 美股報價（只讀）" if key else "美股買賣報價：還沒接（.env 沒有 BINANCE_API_KEY）")
    if extras:
        _macro(snap, sectors=sorted({SECTOR[s] for s in symbols if s in SECTOR}))
    return snap


def _macro(snap, sectors=()):
    ex = snap["extras"]
    for name, sym in [*MACRO.items(), *((f"sector:{x}", x) for x in sectors)]:
        try:
            bars, meta = yahoo_chart(sym, "5d")
            today, prev, _ = _session_split(bars or [], meta or {})
            last = (bars or [{}])[-1].get("c")
            if last is not None and prev:
                ex[name] = {"symbol": sym, "last": last, "prev": prev}
        except (urllib.error.URLError, OSError, ValueError) as e:
            snap["errors"].append(f"{sym}：{e}")
    snap["sources"].append("Yahoo 公開宏觀行情（10Y、美元、原油、VIX、板塊 ETF）")


def fetch_quotes(market, symbols):
    """Fresh bid/ask only, for the stop monitor between full ticks."""
    out = {}
    if market == "crypto":
        pairs = [s + "USDT" for s in symbols]
        book = get_json(BINANCE + "/api/v3/ticker/bookTicker?symbols=" + urllib.parse.quote(json.dumps(pairs, separators=(",", ":"))))
        for b in book:
            out[b["symbol"][:-4]] = {"bid": float(b["bidPrice"]), "ask": float(b["askPrice"])}
    else:
        key = _binance_key()
        if not key:
            return out
        for s in symbols:
            q = get_json(f"{BINANCE}/sapi/v1/equity/market/quote?symbol={s}", {"X-MBX-APIKEY": key})
            out[s] = {"bid": float(q["bidPrice"]), "ask": float(q["askPrice"])}
    return out


def fetch(market, symbols, extras=True):
    return fetch_crypto(symbols, extras) if market == "crypto" else fetch_us(symbols, extras)
