"""Offline tests: what happens when the network drops — marking, the final settlement, a fast-failing fetch.

  python3 -B -m unittest discover -s tests -v
"""
import json
import sys
import unittest
import urllib.error
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
from core import market as M, paper  # noqa: E402
import race  # noqa: E402
from test_race import T0, Base, bot, crypto_snap  # noqa: E402


class TestMarkWithoutQuote(unittest.TestCase):
    def test_keeps_last_price_not_entry(self):
        led = paper.load("/nonexistent", {"id": "t", "start_equity": 10000})
        g = {"qty": 10.0, "entry": 100.0, "planned_loss": None, "bid": 99.9, "ask": 100.0}
        paper.open_long(led, T0, "BTC", g, None, None, None)
        m1 = paper.mark(led, T0, {"BTC": {"bid": 95.0, "ask": 95.1}})
        self.assertAlmostEqual(m1, 10000 + (95 - 100) * 10 - 1.0)      # minus the open fee
        m2 = paper.mark(led, T0 + timedelta(minutes=5), {})             # no quote: same as last time, not 10000
        self.assertAlmostEqual(m2, m1)
        self.assertEqual(led["stale_marks"][0]["price"], 95.0)
        paper.mark(led, T0 + timedelta(minutes=10), {"BTC": {"bid": 96.0, "ask": 96.1}})
        self.assertNotIn("stale_marks", led)


class TestFinishOffline(Base):
    def test_unsettled_is_recorded_not_zeroed(self):
        snap = crypto_snap()
        r = self.race([bot("crypto_baseline")], snap,
                      quotes=lambda m, s: {x: {"bid": snap["symbols"][x]["bid"], "ask": snap["symbols"][x]["ask"]} for x in s})
        r.retry_wait = 0
        r.tick(T0)
        before = self.ledger("crypto_baseline")["equity_marked"]
        self.assertNotEqual(before, 10000)
        def down(m, s):
            raise urllib.error.URLError("nodename nor servname provided")
        r.quotes = down
        late = T0 + timedelta(hours=26)                  # race was 24 h: the computer slept through the end
        r.finish(late)
        led = self.ledger("crypto_baseline")
        self.assertEqual(len(led["positions"]), 1)       # not closed at a made-up price
        self.assertAlmostEqual(led["equity_marked"], before)
        rj = json.loads((self.data / "race.json").read_text())
        self.assertEqual(rj["unsettled"][0]["symbol"], "BTC")
        self.assertEqual(rj["finished_late_min"], 120)
        ev = [e for e in self.events() if e["action"] == "unsettled"][0]
        self.assertIn("沒有平倉結算", ev["text"])
        self.assertIn("晚了 120 分鐘", ev["text"])


class TestFetchFailFast(unittest.TestCase):
    def test_stops_after_network_errors(self):
        calls = []
        def dead(url, *a, **k):
            calls.append(url)
            raise urllib.error.URLError("nodename nor servname provided")
        orig = M.get_json
        M.get_json = dead
        try:
            snap = M.fetch_crypto(["BTC", "ETH", "SOL", "BNB", "XRP"])
        finally:
            M.get_json = orig
        self.assertEqual(snap["symbols"], {})
        self.assertLessEqual(len(calls), 2)
        self.assertIn("網路不通", snap["errors"][-1])


if __name__ == "__main__":
    unittest.main()


class TestFactorShort(unittest.TestCase):
    """A factor bot with "short" in sides shorts when the score is at or below minus the buy line."""
    def setUp(self):
        from core import brain
        self.brain = brain
        self.orig = brain.score, brain.vetoes
        brain.vetoes = lambda bot, t: []

    def tearDown(self):
        self.brain.score, self.brain.vetoes = self.orig

    def decide(self, scores, sides, pos=None):
        b = {"id": "t", "market": "crypto", "watchlist": list(scores), "sides": sides,
             "rules": {"buy_score": 0.2, "exit_score": -0.15, "min_coverage": 0.6, "stop_pct": 1.0, "reward_risk": 2.0, "max_hold_min": 120}}
        self.brain.score = lambda bot, t: (t["s"], 1.0, [])
        snap = {"symbols": {s: {"last": 100.0, "bid": 99.99, "ask": 100.01} for s in scores}}
        led = {"positions": [pos] if pos else [], "fills": []}
        return self.brain.decide(b, {s: {"s": v} for s, v in scores.items()}, led, snap, T0, {})

    def test_short_when_score_low(self):
        d = self.decide({"BTC": -0.1, "ETH": -0.5}, ["long", "short"])
        self.assertEqual((d["action"], d["symbol"]), ("open_short", "ETH"))
        self.assertGreater(d["stop"], 100.0)
        self.assertLess(d["target"], 100.0)

    def test_long_only_never_shorts(self):
        self.assertEqual(self.decide({"ETH": -0.5}, ["long"])["action"], "no_trade")

    def test_short_covers_when_score_recovers(self):
        pos = {"symbol": "ETH", "side": "short", "entry": 100.0, "stop": 101.0, "target": 98.0, "opened_at": T0.isoformat()}
        d = self.decide({"ETH": 0.2}, ["long", "short"], pos)
        self.assertEqual((d["action"], d["reason"]), ("close", "signal"))
        d = self.decide({"ETH": -0.3}, ["long", "short"], pos)
        self.assertEqual(d["action"], "hold")
