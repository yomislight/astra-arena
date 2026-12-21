"""Offline tests for the paper short side: 1x perpetual short, funding, liquidation, risk caps, AI flow.
No network, no Codex.

  python3 -B -m unittest discover -s tests -v
"""
import json
import sys
import unittest
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
from core import astra_rules as A, paper  # noqa: E402
from test_race import T0, bot, crypto_snap  # noqa: E402
from test_astra import AstraBase, RULES, answer  # noqa: E402

RISK = json.loads((ROOT / "config" / "risk.json").read_text())
SHORT = {   # TEST — mirror of the test long rules, not designed by Astra
    "signal": {"all": [{"ind": "ret_60m", "op": "<=", "value": -0.05}, {"ind": "price", "op": "<", "ref": "ema_21"}],
               "any": [], "rank_by": "ret_60m", "rank_desc": False},
    "vetoes": [{"ind": "spread_bps", "op": ">", "value": 10, "if_missing": "block", "plain": "價差太大"},
               {"ind": "funding_rate", "op": "<", "value": -0.05, "if_missing": "ignore", "plain": "資金費率太負，做空太擠"}],
    "exit": {"stop": {"type": "pct", "value": 1.0}, "take_profit": {"type": "rr", "value": 2.0},
             "trail": {"activate_pct": 0.8, "giveback_pct": 0.4}, "max_hold_min": 240,
             "exit_when_any": [{"ind": "px_vs_ema_21", "op": ">", "value": 0.5}]},
}


def sbot(bid="crypto_momentum"):
    r = json.loads(json.dumps(RULES[bid]))
    r["short"] = json.loads(json.dumps(SHORT))
    return bot(bid, astra_rules=r)


def quote(px, spread_bps=1.0):
    h = px * spread_bps / 2e4
    return {"bid": px - h, "ask": px + h}


class TestPaperShort(unittest.TestCase):
    def led(self):
        return paper.load("/nonexistent", {"id": "t", "start_equity": 10000})

    def test_gate_sizes_short_like_long(self):
        q = quote(100.0)
        g = paper.gate(self.led(), {"rules": {}}, RISK, q, 101.0, T0, "crypto", 0, side="short")
        self.assertTrue(g["ok"], g["checks"])
        self.assertAlmostEqual(g["entry"], q["bid"] * (1 - 2 / 1e4))
        self.assertLessEqual(g["qty"] * g["entry"], 10000 * RISK["max_position_pct"] / 100 + 1e-6)
        self.assertLessEqual(g["planned_loss"], RISK["max_loss_per_trade_usdt"] + 1e-6)
        # stop on the wrong side is refused
        self.assertFalse(paper.gate(self.led(), {"rules": {}}, RISK, q, 99.0, T0, "crypto", 0, side="short")["ok"])

    def test_gate_refuses_short_when_not_allowed(self):
        q = quote(100.0)
        off = {**RISK, "short": {**RISK["short"], "allowed": False}}
        self.assertFalse(paper.gate(self.led(), {"rules": {}}, off, q, 101.0, T0, "crypto", 0, side="short")["ok"])
        self.assertFalse(paper.gate(self.led(), {"rules": {"benchmark": True}}, RISK, q, 101.0, T0, "crypto", 0, side="short")["ok"])
        self.assertFalse(paper.gate(self.led(), {"rules": {}}, RISK, q, 101.0, T0, "us", 0, side="short")["ok"])

    def test_short_pnl_fees_and_stop_loss_within_cap(self):
        led = self.led()
        q = quote(100.0)
        g = paper.gate(led, {"rules": {}}, RISK, q, 101.0, T0, "crypto", 0, side="short")
        f = paper.open_short(led, T0, "SOL", g, 101.0, 98.0, None, RISK)
        self.assertEqual((f["action"], f["side"]), ("open_short", "short"))
        pos = led["positions"][0]
        self.assertEqual(pos["side"], "short")
        self.assertAlmostEqual(pos["liq_price"], g["entry"] * 1.995)
        # price falls 1 %: profit = move - both fees
        dn = quote(99.0)
        c = paper.close(led, T0 + timedelta(minutes=30), pos, dn["bid"], dn["ask"], "target", None)
        px = dn["ask"] * (1 + 2 / 1e4)
        want = (g["entry"] - px) * g["qty"] - g["qty"] * g["entry"] * 1e-3 - g["qty"] * px * 1e-3
        self.assertAlmostEqual(c["pnl"], want, places=6)
        self.assertGreater(c["pnl"], 0)
        self.assertEqual((c["action"], c["side"]), ("close_short", "short"))
        # a second short stopped out exactly at the stop loses about the planned loss, never more than the per-trade cap
        g2 = paper.gate(led, {"rules": {}}, RISK, q, 101.0, T0, "crypto", 0, side="short")
        paper.open_short(led, T0, "SOL", g2, 101.0, None, None, RISK)
        c2 = paper.close(led, T0 + timedelta(minutes=10), led["positions"][0], 101.0, 101.0, "stop", None)
        self.assertLess(c2["pnl"], 0)
        self.assertLessEqual(-c2["pnl"], RISK["max_loss_per_trade_usdt"] + 1e-6)
        self.assertAlmostEqual(-c2["pnl"], g2["planned_loss"], places=6)
        # both closes count toward the daily loss
        self.assertAlmostEqual(paper.realized_today(led, T0 + timedelta(hours=1), "crypto"), c["pnl"] + c2["pnl"])

    def test_mark_short(self):
        led = self.led()
        g = paper.gate(led, {"rules": {}}, RISK, quote(100.0), 101.0, T0, "crypto", 0, side="short")
        paper.open_short(led, T0, "SOL", g, 101.0, None, None, RISK)
        m_up = paper.mark(led, T0, {"SOL": quote(100.5)})
        m_dn = paper.mark(led, T0, {"SOL": quote(99.5)})
        self.assertLess(m_up, 10000)
        self.assertGreater(m_dn, 10000)

    def test_funding_every_8h(self):
        led = self.led()
        g = paper.gate(led, {"rules": {}}, RISK, quote(100.0), 101.0, T0, "crypto", 0, side="short")   # T0 = 15:00 UTC
        paper.open_short(led, T0, "SOL", g, 101.0, None, None, RISK)
        pos = led["positions"][0]
        self.assertEqual(paper.accrue_funding(pos, T0 + timedelta(minutes=50), 0.0001, 100.0), [])      # before 16:00
        rows = paper.accrue_funding(pos, T0 + timedelta(hours=1, minutes=5), 0.0001, 100.0)            # 16:00 passed
        self.assertEqual([r["ts"][11:16] for r in rows], ["16:00"])
        self.assertAlmostEqual(pos["funding"], -0.0001 * g["qty"] * 100.0)     # positive rate: the short receives
        self.assertEqual(paper.accrue_funding(pos, T0 + timedelta(hours=1, minutes=10), 0.0001, 100.0), [])   # not twice
        rows = paper.accrue_funding(pos, T0 + timedelta(hours=17, minutes=5), None, 100.0)              # 00:00 and 08:00, no data
        self.assertEqual(len(rows), 2)
        self.assertTrue(all(r["missing"] for r in rows))
        before = pos["funding"]
        c = paper.close(led, T0 + timedelta(hours=17, minutes=6), pos, 100.0, 100.0, "stop", None)
        self.assertAlmostEqual(c["funding"], before)
        received = -before
        no_funding = (g["entry"] - 100.0 * (1 + 2 / 1e4)) * g["qty"] - pos["fee_open"] - g["qty"] * 100.0 * (1 + 2 / 1e4) * 1e-3
        self.assertAlmostEqual(c["pnl"], no_funding + received, places=6)

    def test_long_unchanged(self):
        led = self.led()
        q = quote(100.0)
        g = paper.gate(led, {"rules": {}}, RISK, q, 99.0, T0, "crypto", 0)
        f = paper.open_long(led, T0, "SOL", g, 99.0, None, None)
        self.assertEqual((f["action"], f["side"]), ("open_long", "long"))
        c = paper.close(led, T0, led["positions"][0], 99.0, 99.0, "stop", None)
        self.assertEqual((c["action"], c["side"]), ("close", "long"))
        self.assertNotIn("funding", c)


class TestShortRules(unittest.TestCase):
    def test_validate_and_schema(self):
        r = sbot()["astra_rules"]
        self.assertEqual(A.validate(r), [])
        self.assertIn("short", A.schema_for(r)["properties"]["decision"]["enum"])
        self.assertNotIn("short", A.schema_for(RULES["crypto_momentum"])["properties"]["decision"]["enum"])
        bad = json.loads(json.dumps(r))
        bad["short"]["exit"]["stop"] = {"type": "pct", "value": 50}
        self.assertTrue(any(e.startswith("short.") for e in A.validate(bad)))

    def test_stop_target_mirror(self):
        stop, target, sp = A.stop_target(A.side_rules(sbot()["astra_rules"], "short"), 100.0, {}, "short")
        self.assertAlmostEqual(stop, 101.0)
        self.assertAlmostEqual(target, 98.0)

    def test_ai_cannot_short_without_short_rules(self):
        sit = {"allowed_buy": ["BTC"], "allowed_short": ["BTC"]}
        a = {"decision": "short", "symbol": "BTC", "size_pct": 50}
        self.assertFalse(A.check_answer(a, sit, RULES["crypto_momentum"])[0])
        self.assertTrue(A.check_answer(a, sit, sbot()["astra_rules"])[0])
        self.assertFalse(A.check_answer({**a, "symbol": "ETH"}, sit, sbot()["astra_rules"])[0])

    def test_long_only_prompt_unchanged(self):
        p = A.build_prompt({"name": "x"}, RULES["crypto_momentum"], {})
        self.assertIn("加密貨幣現貨紙面交易", p)
        self.assertNotIn("short", p)
        self.assertIn("allowed_short", A.build_prompt({"name": "x"}, sbot()["astra_rules"], {}))


class TestShortFlow(AstraBase):
    def open_short(self, size=50):
        snap = crypto_snap(trend=-0.0002)        # steady fall: short signal lit, long signal not
        r = self.arace([sbot()], snap, answer("short", "BTC", size))
        r.tick(T0)
        r.collect_ai(T0)
        return r, snap

    def test_signal_ai_short_fills_within_risk(self):
        r, _ = self.open_short()
        led = self.ledger("crypto_momentum")
        p = led["positions"][0]
        self.assertEqual(p["side"], "short")
        self.assertGreater(p["stop"], p["entry"])
        self.assertLess(p["target"], p["entry"])
        f = led["fills"][0]
        self.assertEqual(f["action"], "open_short")
        self.assertLessEqual(f["quantity"] * f["price"], 10000 * RISK["max_position_pct"] / 100 * 0.5 + 1e-6)
        self.assertLessEqual(f["planned_loss"], RISK["max_loss_per_trade_usdt"])
        ev = [e for e in self.events() if e["bot"] == "crypto_momentum"]
        self.assertEqual([e["action"] for e in ev][:3], ["ask_ai", "open_short", "open_short"])
        self.assertEqual(ev[0]["outcome"], "pending")
        self.assertEqual(ev[1]["outcome"], "short")
        self.assertEqual((ev[2]["type"], ev[2]["side"]), ("fill", "short"))
        self.assertIn("做空信號", ev[0]["text"])
        log = json.loads((self.data / "ai_calls.jsonl").read_text().splitlines()[0])
        self.assertEqual(log["allowed_short"], ["BTC"])

    def test_short_stopped_out_on_ask(self):
        r, _ = self.open_short(100)
        p = self.ledger("crypto_momentum")["positions"][0]
        up = p["stop"] * 1.0001
        r.quotes = lambda m, s: {"BTC": {"bid": up * 0.9999, "ask": up}}
        r.watch_stops(T0 + timedelta(minutes=1))
        led = self.ledger("crypto_momentum")
        self.assertEqual(led["positions"], [])
        c = led["fills"][-1]
        self.assertEqual((c["action"], c["reason"]), ("close_short", "stop"))
        self.assertLess(c["pnl"], 0)
        self.assertLessEqual(-c["pnl"], RISK["max_loss_per_trade_usdt"] + 0.5)     # stop hit a hair above the stop price
        ev = self.events()
        self.assertEqual([e["action"] for e in ev[-2:]], ["close_short", "close_short"])
        self.assertEqual(ev[-2]["outcome"], "close")

    def test_short_trailing_stop(self):
        r, _ = self.open_short()
        p = self.ledger("crypto_momentum")["positions"][0]
        lo = p["entry"] * 0.985          # 1.5 % down: past the 0.8 % activation, short of the 2 % target
        r.quotes = lambda m, s: {"BTC": {"bid": lo * 0.9999, "ask": lo}}
        r.watch_stops(T0 + timedelta(minutes=1))
        self.assertEqual(len(self.ledger("crypto_momentum")["positions"]), 1)
        back = lo * 1.005
        r.quotes = lambda m, s: {"BTC": {"bid": back * 0.9999, "ask": back}}
        r.watch_stops(T0 + timedelta(minutes=2))
        led = self.ledger("crypto_momentum")
        self.assertEqual(led["positions"], [])
        self.assertEqual(led["fills"][-1]["reason"], "trail")
        self.assertGreater(led["fills"][-1]["pnl"], 0)

    def test_liquidation_check(self):
        r, _ = self.open_short()
        led = self.ledger("crypto_momentum")
        p = led["positions"][0]
        p["stop"] = None                  # only to reach the liquidation check; real positions always carry a stop
        (self.data / "ledgers" / "crypto_momentum.json").write_text(json.dumps(led))
        boom = p["liq_price"] * 1.001
        r.quotes = lambda m, s: {"BTC": {"bid": boom * 0.9999, "ask": boom}}
        r.watch_stops(T0 + timedelta(minutes=1))
        self.assertEqual(self.ledger("crypto_momentum")["fills"][-1]["reason"], "liquidation")

    def test_funding_settles_during_race(self):
        r, snap = self.open_short()
        r.tick(T0 + timedelta(hours=1, minutes=5))     # 16:00 UTC passed
        p = self.ledger("crypto_momentum")["positions"][0]
        self.assertEqual(len(p["funding_log"]), 1)
        self.assertLess(p["funding"], 0)               # positive test funding rate: the short received it

    def test_race_end_buys_back(self):
        r, _ = self.open_short()
        r.finish(T0 + timedelta(minutes=30))
        led = self.ledger("crypto_momentum")
        self.assertEqual(led["positions"], [])
        self.assertEqual((led["fills"][-1]["action"], led["fills"][-1]["reason"]), ("close_short", "race_end"))

    def test_outcome_blocked_and_none(self):
        snap = crypto_snap(trend=-0.0002, spread=20)    # short signal lit, spread veto
        r = self.arace([sbot()], snap, lambda *a: self.fail("AI must not be called"))
        r.tick(T0)
        ev = self.events()[0]
        self.assertEqual((ev["action"], ev["outcome"]), ("no_trade", "blocked"))
        self.assertIn("做空信號", ev["text"])
        snap = crypto_snap(trend=0.0)                   # flat: nothing lit
        for p in self.data.glob("*"):
            if p.is_file():
                p.unlink()
        r = self.arace([sbot()], snap, lambda *a: self.fail("AI must not be called"))
        r.state = {}
        r.tick(T0)
        self.assertEqual(self.events()[0]["outcome"], "none")

    def test_long_only_bot_never_shorts(self):
        snap = crypto_snap(trend=-0.0002)
        calls = []
        r = self.arace([bot("crypto_momentum", astra_rules=json.loads(json.dumps(RULES["crypto_momentum"])))], snap,
                       lambda *a: calls.append(1))
        r.tick(T0)
        self.assertEqual(calls, [])
        self.assertNotIn("short_signal", self.events()[0])


if __name__ == "__main__":
    unittest.main()
