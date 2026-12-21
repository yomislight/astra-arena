"""Offline tests for the race runner. Synthetic snapshots, temp folders, no network.

  python3 -B -m unittest discover -s tests -v
"""
import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
from core import factors as F, paper  # noqa: E402
import race  # noqa: E402

T0 = datetime(2026, 12, 15, 15, 0, tzinfo=timezone.utc)   # Tuesday 10:00 ET
CHECKED = {"checked_through": "2026-12-31", "events": []}


def bars(start, step, n=300, vol=100.0, last_vol=None):
    out, p = [], start
    t0 = int((T0 - timedelta(minutes=5 * n)).timestamp())
    for i in range(n):
        o, p = p, p * (1 + step)
        v = last_vol if (last_vol and i >= n - 6) else vol
        out.append({"t": t0 + 300 * i, "o": o, "h": max(o, p) * 1.0005, "l": min(o, p) * 0.9995, "c": p, "v": v})
    return out


def sym(b, spread_bps=1.0, today=None):
    last = b[-1]["c"]
    half = last * spread_bps / 2e4
    return {"bars": b, "last": last, "prev_close": b[-289]["c"], "prev_label": "24 小時前",
            "session_start": int(T0.replace(hour=0, minute=0).timestamp()), "bid": last - half, "ask": last + half,
            **({"today": today} if today is not None else {})}


def crypto_snap(trend=0.0002, spread=1.0, funding=0.0001):
    s = {}
    for name, px in (("BTC", 90000), ("ETH", 3000), ("SOL", 150), ("BNB", 600), ("XRP", 2)):
        s[name] = sym(bars(px, trend, last_vol=180), spread)
    return {"market": "crypto", "ts": T0.isoformat(), "symbols": s, "errors": [], "sources": ["測試"],
            "extras": {"funding": {k: funding for k in s}, "fng": {"value": 40}, "btc_dominance": 57.0}}


def bot(bid, **kw):
    b = json.loads((ROOT / "bots" / bid / "bot.json").read_text())
    b.pop("astra_rules", None)      # these tests cover the plain rules brain; tests/test_astra.py covers Astra rules
    wl = ((b.get("demo_tuning") or {}).get("from") or {}).get("watchlist")
    if wl:                          # demo setting splits the coins between traders; the engine tests use the full catalogue list
        b["watchlist"] = wl
    return {**b, "brain": "rules", **kw}   # hybrid only when a test asks for it, and then with a fake AI


NO_CODEX = []


def no_codex(*a, **k):
    """Stand-in for every real AI call during tests: never touches Codex or the user's quota."""
    NO_CODEX.append(a[0].get("id") if a and isinstance(a[0], dict) else None)
    return {"ok": False, "answer": None, "error": "TEST：測試不呼叫 Codex", "kind": "error", "duration_s": 0.0, "usage": None,
            "model": "test", "effort": "test"}


def no_codex_confirm(*a, **k):
    raise RuntimeError("TEST：測試不呼叫 Codex")


RISK = json.loads((ROOT / "config" / "risk.json").read_text())   # limits in force; tests follow them

class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = Path(self.tmp.name)
        self._cal = F.load_calendar
        F.load_calendar = lambda: CHECKED
        self._codex = (race.A.ask_codex, race.brain.ask_ai)
        race.A.ask_codex, race.brain.ask_ai = no_codex, no_codex_confirm
        import byok     # web traders' own-key caller: never the real keychain or a provider in tests
        self._byok = byok.make_caller
        byok.make_caller = lambda d: (lambda b, body, timeout=None, schema=None: {
            "ok": False, "answer": None, "error": "TEST：測試不呼叫服務商", "kind": "no_key", "usage": None,
            "duration_s": 0.0, "model": None, "effort": None})

    def tearDown(self):
        F.load_calendar = self._cal
        race.A.ask_codex, race.brain.ask_ai = self._codex
        import byok
        byok.make_caller = self._byok
        self.tmp.cleanup()

    def race(self, bots, snap, quotes=None, asker=None, markets=("crypto",)):
        kw = {"asker": asker} if asker else {}
        return race.Race(self.data, list(markets), bots, 300, 60, 24, "codex", now=T0,
                         fetch=lambda m, s: json.loads(json.dumps(snap)), quotes=quotes or (lambda m, s: {}), **kw)

    def events(self):
        p = self.data / "events.jsonl"
        return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []

    def ledger(self, bid):
        return json.loads((self.data / "ledgers" / f"{bid}.json").read_text())


class TestEntries(Base):
    def test_momentum_buys_within_risk_limits(self):
        r = self.race([bot("crypto_momentum")], crypto_snap())
        r.tick(T0)
        led = self.ledger("crypto_momentum")
        self.assertEqual(len(led["positions"]), 1)
        f = led["fills"][0]
        self.assertEqual(f["action"], "open_long")
        self.assertLessEqual(f["quantity"] * f["price"], 10000 * RISK["max_position_pct"] / 100 + 1e-6)
        self.assertLessEqual(f["planned_loss"], RISK["max_loss_per_trade_usdt"] + 1e-6)
        ev = [e for e in self.events() if e["type"] == "decision"][0]
        self.assertEqual(ev["action"], "open_long")
        self.assertTrue(set(ev["factors_used"]) <= {"f_mom", "f_vwap", "f_vol", "f_btc"})
        run = json.loads(Path(ev["ref"]["file"]).read_text())
        self.assertIn("crypto_momentum", run["bots"])

    def test_unchecked_calendar_blocks(self):
        F.load_calendar = lambda: {"checked_through": None, "events": []}
        r = self.race([bot("crypto_momentum")], crypto_snap())
        r.tick(T0)
        self.assertEqual(self.ledger("crypto_momentum")["positions"], [])
        ev = self.events()[0]
        self.assertEqual(ev["plain"]["k"], "block")
        self.assertIn("f_cal", ev["vetoes_hit"])

    def test_event_window_blocks(self):
        F.load_calendar = lambda: {"checked_through": "2026-12-31", "events": [{"ts": (T0 + timedelta(minutes=20)).isoformat(), "name": "CPI"}]}
        r = self.race([bot("crypto_momentum")], crypto_snap())
        r.tick(T0)
        self.assertIn("CPI", self.events()[0]["text"])

    def test_wide_spread_blocks(self):
        r = self.race([bot("crypto_momentum")], crypto_snap(spread=40))
        r.tick(T0)
        self.assertEqual(self.ledger("crypto_momentum")["positions"], [])
        self.assertIn("f_spr", self.events()[0]["vetoes_hit"])

    def test_crowded_funding_blocks(self):
        r = self.race([bot("crypto_momentum")], crypto_snap(funding=0.001))
        r.tick(T0)
        self.assertIn("f_fund", self.events()[0]["vetoes_hit"])

    def test_downtrend_waits(self):
        r = self.race([bot("crypto_momentum")], crypto_snap(trend=-0.0002))
        r.tick(T0)
        self.assertEqual(self.ledger("crypto_momentum")["fills"], [])
        self.assertEqual(self.events()[0]["plain"]["k"], "wait")

    def test_baseline_buys_once_and_holds(self):
        r = self.race([bot("crypto_baseline")], crypto_snap(trend=-0.0002))
        r.tick(T0)
        r.tick(T0 + timedelta(minutes=5))
        led = self.ledger("crypto_baseline")
        self.assertEqual(len(led["fills"]), 1)
        self.assertEqual(led["fills"][0]["symbol"], "BTC")
        self.assertAlmostEqual(led["fills"][0]["quantity"] * led["fills"][0]["price"], 10000 * RISK["max_position_pct"] / 100, delta=1)


class TestExits(Base):
    def test_stop_monitor_closes_at_stop(self):
        snap = crypto_snap()
        q = {}
        r = self.race([bot("crypto_momentum")], snap, quotes=lambda m, s: q)
        r.tick(T0)
        pos = self.ledger("crypto_momentum")["positions"][0]
        q[pos["symbol"]] = {"bid": pos["stop"] * 0.999, "ask": pos["stop"] * 1.0}
        r.watch_stops(T0 + timedelta(minutes=2))
        led = self.ledger("crypto_momentum")
        self.assertEqual(led["positions"], [])
        close = led["fills"][-1]
        self.assertEqual(close["reason"], "stop")
        self.assertLess(close["pnl"], 0)
        self.assertLessEqual(-close["pnl"], RISK["max_loss_per_trade_usdt"] * 1.05)   # stop slipped 0.1% past the level
        self.assertAlmostEqual(led["equity"], 10000 + close["pnl"], places=6)
        self.assertAlmostEqual(led["equity_marked"], led["equity"], places=3)   # the page reads this one
        self.assertAlmostEqual(led["curve_marked"][-1]["equity"], led["equity"], places=3)

    def test_race_end_closes_everything(self):
        snap = crypto_snap()
        r = self.race([bot("crypto_baseline")], snap, quotes=lambda m, s: {x: {"bid": 91000, "ask": 91001} for x in s})
        r.tick(T0)
        r.finish(T0 + timedelta(hours=24))
        led = self.ledger("crypto_baseline")
        self.assertEqual(led["positions"], [])
        self.assertEqual(led["fills"][-1]["reason"], "race_end")
        self.assertAlmostEqual(led["equity_marked"], led["equity"], places=3)
        self.assertAlmostEqual(led["curve_marked"][-1]["equity"], led["equity"], places=3)
        self.assertEqual(json.loads((self.data / "race.json").read_text())["status"], "finished")


class TestFailures(Base):
    def test_missed_tick_is_recorded_not_invented(self):
        r = race.Race(self.data, ["crypto"], [bot("crypto_momentum")], 300, 60, 24, "codex", now=T0,
                      fetch=lambda m, s: (_ for _ in ()).throw(OSError("network down")))
        r.tick(T0)
        ev = self.events()
        self.assertEqual([e["type"] for e in ev], ["missed"])
        self.assertFalse((self.data / "ledgers").exists())

    def test_hybrid_ai_skip_and_error_mean_no_trade(self):
        for asker in (lambda *a: {"decision": "skip", "factors_used": ["f_mom"], "reason_plain": "量不夠", "stop_pct": 1, "reward_risk": 2},
                      lambda *a: (_ for _ in ()).throw(TimeoutError())):
            with self.subTest(asker=asker):
                for p in self.data.iterdir():
                    p.unlink() if p.is_file() else __import__("shutil").rmtree(p)
                r = self.race([bot("crypto_momentum", brain="hybrid")], crypto_snap(), asker=asker)
                r.tick(T0)
                self.assertEqual(self.ledger("crypto_momentum")["fills"], [])
                self.assertEqual(self.events()[0]["plain"]["k"], "block")

    def test_hybrid_ai_buy_keeps_bounds(self):
        asker = lambda *a: {"decision": "buy", "factors_used": ["f_mom", "f_nope"], "reason_plain": "強勢", "stop_pct": 50, "reward_risk": 0.5}
        r = self.race([bot("crypto_momentum", brain="hybrid")], crypto_snap(), asker=asker)
        r.tick(T0)
        f = self.ledger("crypto_momentum")["fills"][0]
        self.assertAlmostEqual((f["price"] - f["stop"]) / f["price"] * 100, 3.0, delta=0.05)   # clamped to 3%
        self.assertEqual(self.events()[0]["factors_used"], ["f_mom"])

    def test_us_last_half_hour_blocks_entry(self):
        sat = datetime(2026, 12, 15, 20, 45, tzinfo=timezone.utc)   # Tuesday 15:45 ET
        b = bot("momentum")
        s = {k: sym(bars(100, 0.0002, last_vol=180), 1.0, today=bars(100, 0.0002, n=20)) for k in b["watchlist"]}
        snap = {"market": "us", "ts": sat.isoformat(), "symbols": s, "extras": {}, "errors": [], "sources": []}
        r = race.Race(self.data, ["us"], [b], 300, 60, 24, "codex", now=sat, fetch=lambda m, x: snap)
        r.tick(sat)
        self.assertEqual(self.ledger("momentum")["fills"], [])
        self.assertIn("收盤前 30 分鐘", self.events()[0]["text"])

    def test_no_quote_cannot_fill(self):
        snap = crypto_snap()
        for v in snap["symbols"].values():
            v["bid"] = v["ask"] = None
        r = self.race([bot("crypto_baseline")], snap)
        r.tick(T0)
        self.assertEqual(self.ledger("crypto_baseline")["fills"], [])


class TestSafety(unittest.TestCase):
    def test_no_order_paths(self):
        for f in ("core/market.py", "core/paper.py", "core/brain.py", "core/factors.py", "tools/race.py"):
            src = (ROOT / f).read_text()
            for bad in ('method="POST"', "/order", "signature=", "hmac"):
                self.assertNotIn(bad, src, f"{f} contains {bad}")

    def test_risk_is_paper_only(self):
        self.assertIs(json.loads((ROOT / "config" / "risk.json").read_text())["paper_only"], True)


class TestUsClosed(Base):
    def test_closed_session_skips_fetch_and_posts_once(self):
        sat = datetime(2026, 12, 19, 16, 0, tzinfo=timezone.utc)
        calls = []
        r = race.Race(self.data, ["us"], [bot("momentum")], 300, 60, 24, "codex", now=sat,
                      fetch=lambda m, s: calls.append(m) or {})
        r.tick(sat)
        r.tick(sat + timedelta(minutes=5))
        self.assertEqual(calls, [])
        ev = self.events()
        self.assertEqual(len(ev), 1)
        self.assertEqual(ev[0]["plain"]["k"], "closed")


if __name__ == "__main__":
    unittest.main()
