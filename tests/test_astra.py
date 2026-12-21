"""Offline tests for Astra-rule bots: indicators, rule evaluation, the AI decision path.
No network, no Codex: the AI call is replaced by a function that returns a fixed record.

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
from core import astra_rules as A, indicators as I  # noqa: E402
import race  # noqa: E402
from test_race import T0, Base, bot, crypto_snap  # noqa: E402

RULES = json.loads((ROOT / "tests" / "fixtures" / "test_rules.json").read_text())["bots"]


def abot(bid):
    return bot(bid, astra_rules=json.loads(json.dumps(RULES[bid])))


def answer(decision, symbol="BTC", size=50, reason="測試理由"):
    return lambda b, prompt, timeout: {"ok": True, "answer": {"decision": decision, "symbol": symbol, "size_pct": size,
                                                               "reason_plain": reason, "indicators_used": ["ret_60m", "spread_bps"]},
                                       "error": None, "kind": None, "duration_s": 12.5, "model": "gpt-6.3-astra", "effort": "medium",
                                       "usage": {"input_tokens": 9000, "cached_input_tokens": 3000, "output_tokens": 300, "reasoning_output_tokens": 200}}


def failing(err):
    return lambda b, prompt, timeout: {"ok": False, "answer": None, "error": err, "kind": A.classify(err)[0],
                                       "duration_s": 180.0, "usage": None, "model": "gpt-6.3-astra", "effort": "medium"}


def quotes_of(snap):
    return lambda m, syms: {s: {"bid": snap["symbols"][s]["bid"], "ask": snap["symbols"][s]["ask"]} for s in syms}


RISK = json.loads((ROOT / "config" / "risk.json").read_text())

class AstraBase(Base):
    def arace(self, bots, snap, ai):
        return race.Race(self.data, ["crypto"], bots, 300, 60, 24, "codex", now=T0,
                         fetch=lambda m, s: json.loads(json.dumps(snap)), quotes=quotes_of(snap), ai_call=ai, sync_ai=True)


class TestIndicators(unittest.TestCase):
    def test_values(self):
        snap = crypto_snap(trend=0.0002)
        ind = I.compute(snap, {}, T0)
        btc = ind["symbols"]["BTC"]
        self.assertAlmostEqual(btc["ret_60m"], ((1.0002 ** 12) - 1) * 100, places=3)
        self.assertGreater(btc["px_vs_ema_21"], 0)
        self.assertEqual(btc["rs_vs_btc_4h"], 0)
        self.assertAlmostEqual(btc["vol_ratio_30m"], 1.8, places=3)
        self.assertGreater(btc["rsi_14"], 90)          # straight up
        self.assertIsNone(ind["market"]["econ_event_min"])   # calendar not passed in = unchecked
        self.assertAlmostEqual(btc["funding_rate"], 0.01)
        self.assertEqual(set(btc), set(I.SYMBOL_INDS))

    def test_fixture_rules_valid_and_bad_rules_caught(self):
        for r in RULES.values():
            self.assertEqual(A.validate(r), [])
        bad = json.loads(json.dumps(RULES["crypto_momentum"]))
        bad["signal"]["all"][0]["ind"] = "magic"
        bad["ai"]["checkin_min"] = 5
        self.assertEqual(len(A.validate(bad)), 2)

    def test_missing_data(self):
        r = RULES["crypto_momentum"]
        lit, _ = A.signal(r, {"ret_60m": None, "price": 1, "ema_21": 0.5})
        self.assertFalse(lit)
        v = A.vetoes(r, {"spread_bps": None, "funding_rate": None})
        self.assertTrue(v[0]["hit"])        # spread missing -> block
        self.assertFalse(v[1]["hit"])       # funding missing -> ignore


class TestAstraFlow(AstraBase):
    def test_direct_on_signal_fills_without_ai(self):
        snap = crypto_snap(trend=0.0002)
        bt = abot("crypto_momentum")
        bt["astra_rules"].setdefault("ai", {})["direct_on_signal"] = True
        asked = []
        r = self.arace([bt], snap, lambda *a: asked.append(1) or answer("skip")(*a))
        r.tick(T0)
        led = self.ledger("crypto_momentum")
        self.assertEqual(asked, [])                                 # GPT-6.3 never asked
        self.assertEqual(len(led["positions"]), 1)
        f = led["fills"][0]
        self.assertEqual(f["action"], "open_long")
        self.assertLessEqual(f["quantity"] * f["price"], 10000 * RISK["max_position_pct"] / 100 + 1e-6)
        self.assertLessEqual(f["planned_loss"], RISK["max_loss_per_trade_usdt"] + 1e-6)
        self.assertLess(led["positions"][0]["stop"], led["positions"][0]["entry"])
        ev = [e for e in self.events() if e["bot"] == "crypto_momentum"]
        self.assertEqual([(e["type"], e["action"]) for e in ev][:2], [("decision", "open_long"), ("fill", "open_long")])
        self.assertIn("不問 GPT-6.3", ev[1]["text"])
        self.assertEqual(ev[0]["outcome"], "long")

    def test_signal_ai_buy_fills_within_risk(self):
        snap = crypto_snap(trend=0.0002)
        r = self.arace([abot("crypto_momentum")], snap, answer("buy", "BTC", 50))
        r.tick(T0)
        r.collect_ai(T0)
        led = self.ledger("crypto_momentum")
        self.assertEqual(len(led["positions"]), 1)
        f = led["fills"][0]
        self.assertLessEqual(f["quantity"] * f["price"], 10000 * RISK["max_position_pct"] / 100 * 0.5 + 1e-6)     # 50 % of the position cap
        self.assertLessEqual(f["planned_loss"], RISK["max_loss_per_trade_usdt"])
        p = led["positions"][0]
        self.assertEqual(p["trail"], RULES["crypto_momentum"]["exit"]["trail"])
        self.assertLess(p["stop"], p["entry"])
        ev = self.events()
        self.assertEqual([e["action"] for e in ev if e["bot"] == "crypto_momentum"][:3], ["ask_ai", "open_long", "open_long"])
        self.assertTrue(all(e["arena"] == "crypto" for e in ev))
        buy = next(e for e in ev if e["action"] == "open_long" and e["type"] == "decision")
        self.assertEqual(buy["ai"]["tokens"]["input_tokens"], 9000)
        self.assertEqual(buy["ai"]["duration_s"], 12.5)
        log = [json.loads(x) for x in (self.data / "ai_calls.jsonl").read_text().splitlines()]
        self.assertEqual(len(log), 1)
        self.assertTrue(log[0]["ok"])
        st = json.loads((self.data / "state.json").read_text())["ai_stats"]["crypto_momentum"]
        self.assertEqual((st["calls"], st["ok"], st["input_tokens"]), (1, 1, 9000))

    def test_timeout_and_quota_are_no_decision(self):
        snap = crypto_snap(trend=0.0002)
        for err, word in (("timeout 180s", "超時"), ("You've hit your usage limit.", "額度用完")):
            for p in self.data.glob("*"):
                if p.is_file():
                    p.unlink()
            r = self.arace([abot("crypto_momentum")], snap, failing(err))
            r.state = {}
            r.tick(T0)
            r.collect_ai(T0)
            nd = [e for e in self.events() if e["action"] == "no_decision"]
            self.assertEqual(len(nd), 1)
            self.assertIn(word, nd[0]["text"])
            led = self.ledger("crypto_momentum")
            self.assertEqual(led["fills"], [])

    def test_ai_cannot_buy_outside_list_or_size(self):
        snap = crypto_snap(trend=0.0002)
        r = self.arace([abot("crypto_momentum")], snap, answer("buy", "DOGE", 50))
        r.tick(T0)
        r.collect_ai(T0)
        self.assertEqual(self.ledger("crypto_momentum")["fills"], [])
        self.assertIn("格式不對或越權", [e for e in self.events() if e["action"] == "no_decision"][0]["text"])

    def test_veto_blocks_before_ai(self):
        snap = crypto_snap(trend=0.0002, spread=20)
        calls = []
        r = self.arace([abot("crypto_momentum")], snap, lambda *a: calls.append(1))
        r.tick(T0)
        self.assertEqual(calls, [])
        ev = self.events()[0]
        self.assertEqual(ev["plain"]["k"], "block")
        self.assertIn("價差太大", ev["text"])

    def test_skip_then_gap_no_repeat_call(self):
        snap = crypto_snap(trend=0.0002)
        n = []
        def ai(b, prompt, timeout):
            n.append(1)
            return answer("skip")(b, prompt, timeout)
        r = self.arace([abot("crypto_momentum")], snap, ai)
        r.tick(T0)
        r.collect_ai(T0)
        r.tick(T0 + timedelta(minutes=5))       # signal still lit, but within min_gap
        r.collect_ai(T0 + timedelta(minutes=5))
        self.assertEqual(len(n), 1)
        r.tick(T0 + timedelta(minutes=20))
        r.collect_ai(T0 + timedelta(minutes=20))
        self.assertEqual(len(n), 2)

    def test_restart_records_interrupted_call_and_never_repeats_fill(self):
        snap = crypto_snap(trend=0.0002)
        r = self.arace([abot("crypto_momentum")], snap, answer("buy", "BTC", 50))
        r.tick(T0)
        r.collect_ai(T0)
        # simulate a crash with a call in flight
        st = json.loads((self.data / "state.json").read_text())
        st["pending_ai"] = {"crypto_momentum": {"id": "x", "trigger": "checkin", "ts": T0.isoformat(), "symbol": "BTC", "ref": None}}
        (self.data / "state.json").write_text(json.dumps(st))
        r2 = self.arace([abot("crypto_momentum")], snap, answer("buy", "BTC", 50))
        self.assertIn("程式重新啟動", self.events()[-1]["text"])
        r2.tick(T0 + timedelta(minutes=5))
        r2.collect_ai(T0 + timedelta(minutes=5))
        led = self.ledger("crypto_momentum")
        self.assertEqual(sum(1 for f in led["fills"] if f["action"] == "open_long"), 1)

    def test_rule_exit_and_trailing_stop(self):
        snap = crypto_snap(trend=0.0002)
        r = self.arace([abot("crypto_momentum")], snap, answer("buy", "BTC", 50))
        r.tick(T0)
        r.collect_ai(T0)
        p = self.ledger("crypto_momentum")["positions"][0]
        hi = p["entry"] * 1.02
        r.quotes = lambda m, s: {"BTC": {"bid": hi, "ask": hi * 1.0001}}
        r.watch_stops(T0 + timedelta(minutes=1))     # raises the peak (target is further away? check)
        led = self.ledger("crypto_momentum")
        if led["positions"]:
            drop = hi * (1 - 0.005)
            r.quotes = lambda m, s: {"BTC": {"bid": drop, "ask": drop * 1.0001}}
            r.watch_stops(T0 + timedelta(minutes=2))
            led = self.ledger("crypto_momentum")
        self.assertEqual(led["positions"], [])
        self.assertIn(led["fills"][-1]["reason"], ("trail", "target"))

    def test_conservative_checkin_without_signal(self):
        snap = crypto_snap(trend=0.0002)     # RSI very high -> no conservative signal
        r = self.arace([abot("crypto_conservative")], snap, answer("skip", "BTC", 0))
        r.tick(T0)
        r.collect_ai(T0)
        acts = [e["action"] for e in self.events()]
        self.assertEqual(acts[:2], ["ask_ai", "no_trade"])
        self.assertIn("定時檢查", self.events()[0]["text"])


if __name__ == "__main__":
    unittest.main()
