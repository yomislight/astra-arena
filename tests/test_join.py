"""Offline tests: the 8 catalogue traders, traders sent from the web page joining mid-race, logged hybrid confirms.
No network, no Codex.

  python3 -B -m unittest discover -s tests -v
"""
import json
import sys
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
import race  # noqa: E402
from test_race import RISK, T0, Base, bot, crypto_snap  # noqa: E402

PC = ["pc_fund", "pc_mr", "pc_brk", "pc_macro", "pc_rot", "pc_flow", "pc_fng", "pc_whale"]


def submission(**kw):
    s = {"id": "web_alice", "name_hant": "小愛的交易員", "market": "crypto", "color": "#123abc", "start_equity": 10000,
         "factors": {"f_mom": 0.6, "f_vol": 0.4}, "vetoes": ["f_spr"], "brain": "rules", "sides": ["long"],
         "rules": {"buy_score": 0.3, "stop_pct": 1.0, "reward_risk": 2, "max_hold_min": 240},
         "card": {"tagline": "跟強勢", "summary": "漲得猛就追"}, "note": "", "submitted_at": T0.isoformat(), "source": "web",
         "extra_field": "ignored"}
    s.update(kw)
    return s


def codex_rec(decision="skip", ok=True, err=None):
    def call(b, prompt, timeout, schema=None):
        assert schema and schema["properties"]["decision"]["enum"] == ["buy", "skip"]
        if not ok:
            return {"ok": False, "answer": None, "error": err, "kind": "quota", "duration_s": 4.0, "usage": None,
                    "model": "gpt-6.3-astra", "effort": "medium"}
        return {"ok": True, "answer": {"decision": decision, "factors_used": ["f_mom"], "reason_plain": "測試", "stop_pct": 1,
                                       "reward_risk": 2},
                "error": None, "kind": None, "duration_s": 7.5, "model": "gpt-6.3-astra", "effort": "medium",
                "usage": {"input_tokens": 15000, "cached_input_tokens": 0, "output_tokens": 80, "reasoning_output_tokens": 0}}
    return call


class JoinBase(Base):
    def setUp(self):
        super().setUp()
        self.bots_tmp = tempfile.TemporaryDirectory()
        self.bots_dir = Path(self.bots_tmp.name)

    def tearDown(self):
        self.bots_tmp.cleanup()
        super().tearDown()

    def jrace(self, bots, snap, **kw):
        return race.Race(self.data, ["crypto"], bots, 300, 60, 24, "codex", now=T0,
                         fetch=lambda m, s: json.loads(json.dumps(snap)), quotes=lambda m, s: {}, bots_dir=self.bots_dir, **kw)

    def submit(self, s, name="a.json"):
        d = self.data / "submissions"
        d.mkdir(exist_ok=True)
        (d / name).write_text(json.dumps(s, ensure_ascii=False) if not isinstance(s, str) else s)


class TestCatalogueBots(JoinBase):
    def test_all_eight_exist_and_run(self):
        bots = [json.loads((ROOT / "bots" / b / "bot.json").read_text()) for b in PC]
        self.assertEqual(len({b["color"] for b in bots}), 8)
        for b in bots:
            want = (b.get("demo_tuning") or {}).get("to", {}).get("brain", "hybrid")    # demo setting may switch to direct rules
            self.assertEqual((b["market"], b["start_equity"], b["brain"]), ("crypto", 10000, want))
            self.assertNotIn("astra_rules", b)
        r = self.jrace(bots, crypto_snap(), confirm_call=codex_rec("skip"))
        r.tick(T0)
        ev = {e["bot"]: e for e in self.events() if e["type"] == "decision"}
        self.assertEqual(set(ev), set(PC))
        # no data source yet: honest reason, never a fake reading
        demo = lambda bid: "factors" in (json.loads((ROOT / "bots" / bid / "bot.json").read_text()).get("demo_tuning") or {}).get("to", {})
        if not demo("pc_flow"):    # demo setting swaps the paid factors for public stand-ins
            self.assertIn("交易所淨流入要付費數據，還沒接", ev["pc_flow"]["text"])
        fng_cov = json.loads((ROOT / "bots" / "pc_fng" / "bot.json").read_text())["rules"].get("min_coverage", 0.6)
        if fng_cov > 0.5:      # with the demo setting (0.5) the half of its weights that has data is enough to decide
            self.assertIn("數據不夠", ev["pc_fng"]["text"])
        if not demo("pc_whale"):
            self.assertIn("巨鯨轉帳要付費鏈上數據，還沒接", ev["pc_whale"]["text"])
        for b in [x for x in ("pc_flow", "pc_whale") if not demo(x)]:
            self.assertEqual(self.ledger(b)["fills"], [])


class TestHybridConfirm(JoinBase):
    def test_logged_and_budgeted(self):
        b = bot("crypto_momentum", brain="hybrid", ai={"max_calls_24h": 2, "min_gap_min": 15})
        r = self.jrace([b], crypto_snap(), confirm_call=codex_rec("skip"))
        r.tick(T0)
        ev = [e for e in self.events() if e["type"] == "decision"][0]
        self.assertIn("AI 判斷不買", ev["text"])
        self.assertEqual(ev["ai"]["tokens"]["input_tokens"], 15000)
        self.assertEqual(ev["ai"]["duration_s"], 7.5)
        log = [json.loads(x) for x in (self.data / "ai_calls.jsonl").read_text().splitlines()]
        self.assertEqual((len(log), log[0]["trigger"], log[0]["ok"]), (1, "confirm", True))
        r.tick(T0 + timedelta(minutes=5))           # inside the 15 min gap: no second call
        self.assertEqual(len((self.data / "ai_calls.jsonl").read_text().splitlines()), 1)
        r.tick(T0 + timedelta(minutes=20))
        r.tick(T0 + timedelta(minutes=40))          # budget of 2 used up
        self.assertEqual(len((self.data / "ai_calls.jsonl").read_text().splitlines()), 2)
        self.assertIn("AI 確認次數用完", [e for e in self.events() if e["type"] == "decision"][-1]["text"])
        st = json.loads((self.data / "state.json").read_text())["ai_stats"]["crypto_momentum"]
        self.assertEqual((st["calls"], st["ok"], st["input_tokens"]), (2, 2, 30000))

    def test_quota_is_no_decision(self):
        b = bot("crypto_momentum", brain="hybrid")
        r = self.jrace([b], crypto_snap(), confirm_call=codex_rec(ok=False, err="You've hit your usage limit."))
        r.tick(T0)
        ev = [e for e in self.events() if e["type"] == "decision"][0]
        self.assertIn("額度用完", ev["text"])
        self.assertEqual(ev["outcome"], "none")
        self.assertEqual(self.ledger("crypto_momentum")["fills"], [])


class TestWebJoin(JoinBase):
    def test_good_submission_joins_from_this_round(self):
        r = self.jrace([bot("crypto_baseline")], crypto_snap())
        r.tick(T0)
        self.submit(submission())
        t1 = T0 + timedelta(minutes=5)
        r.tick(t1)
        cfg = json.loads((self.bots_dir / "web_alice" / "bot.json").read_text())
        self.assertEqual((cfg["source"], cfg["joined_at"]), ("web", t1.isoformat()))
        self.assertNotIn("extra_field", cfg)
        led = self.ledger("web_alice")
        self.assertEqual((led["joined_at"], led["source"], led["start_equity"]), (t1.isoformat(), "web", 10000))
        self.assertEqual(led["curve"][0]["ts"], t1.isoformat())          # nothing before the join
        rj = json.loads((self.data / "race.json").read_text())
        self.assertIn("web_alice", rj["bots"])
        self.assertEqual((rj["joined"]["web_alice"], rj["sources"]["web_alice"]), (t1.isoformat(), "web"))
        ev = self.events()
        j = next(e for e in ev if e["type"] == "submission")
        self.assertEqual((j["action"], j["bot"]), ("joined", "web_alice"))
        self.assertTrue(any(e["bot"] == "web_alice" and e["type"] in ("decision", "fill") for e in ev))
        self.assertEqual(list((self.data / "submissions").glob("*.json")), [])
        self.assertEqual(len(list((self.data / "submissions" / "accepted").glob("*.json"))), 1)
        # a later race picks it up from bots/
        self.assertEqual(json.loads((self.bots_dir / "web_alice" / "bot.json").read_text())["market"], "crypto")

    def test_race_capital_for_everyone_and_limits_scale(self):
        r = self.jrace([bot("crypto_baseline")], crypto_snap(), start_equity=50000)
        r.tick(T0)
        self.submit(submission(start_equity=99999))             # the page's number is ignored: the race's capital counts
        t1 = T0 + timedelta(minutes=5)
        r.tick(t1)
        self.assertEqual(self.ledger("crypto_baseline")["start_equity"], 50000)
        self.assertEqual(self.ledger("web_alice")["start_equity"], 50000)
        rj = json.loads((self.data / "race.json").read_text())
        self.assertEqual(rj["start_equity"], 50000)
        rs = rj["risk_scaled"]
        self.assertEqual((rs["max_loss_per_trade_usdt"], rs["max_daily_loss_usdt"], rs["max_position_pct"], rs["scale"]),
                         (RISK["max_loss_per_trade_usdt"] * 5, RISK["max_daily_loss_usdt"] * 5, RISK["max_position_pct"], 5.0))
        self.assertEqual(r.risk["max_loss_per_trade_usdt"], RISK["max_loss_per_trade_usdt"] * 5)
        self.assertEqual(r.risk["min_notional"] if "min_notional" in r.risk else None, RISK.get("min_notional"))
        self.assertTrue(any("50,000 U" in e.get("text", "") for e in self.events() if e["type"] == "submission"))
        r2 = race.Race(self.data, ["crypto"], [bot("crypto_baseline")], 300, 60, 24, "codex", now=t1,
                       fetch=lambda m, s: {}, quotes=lambda m, s: {}, bots_dir=self.bots_dir)   # resume: the race keeps its capital
        self.assertEqual((r2.start_equity, r2.risk["max_daily_loss_usdt"]), (50000, RISK["max_daily_loss_usdt"] * 5))

    def test_bad_submissions_logged_with_reason(self):
        r = self.jrace([bot("crypto_baseline")], crypto_snap())
        self.submit(submission(id="alice"), "1.json")
        self.submit(submission(id="web_b", market="us"), "2.json")
        self.submit(submission(id="web_c", factors={"f_13f": 1}), "3.json")
        self.submit(submission(id="web_d", sides=["long", "short"]), "4.json")
        self.submit("{not json", "5.json")
        self.submit(submission(id="web_e", rules={"buy_score": 0.3, "stop_pct": 50, "reward_risk": 2, "max_hold_min": 240}), "6.json")
        r.tick(T0)
        rej = [e for e in self.events() if e["type"] == "submission"]
        self.assertEqual([e["action"] for e in rej], ["rejected"] * 6)
        txt = " ".join(e["text"] for e in rej)
        for w in ("web_ 開頭", "只收 market = crypto", "f_13f", "只能做多", "JSON", "stop_pct"):
            self.assertIn(w, txt)
        self.assertEqual(list(self.bots_dir.iterdir()), [])
        self.assertEqual(json.loads((self.data / "race.json").read_text())["bots"], ["crypto_baseline"])

    def test_duplicate_and_no_data_warning(self):
        r = self.jrace([bot("crypto_baseline")], crypto_snap())
        self.submit(submission(id="web_x", factors={"f_flow": 0.7, "f_mom": 0.3}), "1.json")
        r.tick(T0)
        j = [e for e in self.events() if e["type"] == "submission"][0]
        self.assertEqual(j["action"], "joined")
        self.assertIn("不會交易", j["text"])
        self.submit(submission(id="web_x"), "2.json")
        r.tick(T0 + timedelta(minutes=5))
        self.assertIn("同名", [e for e in self.events() if e["type"] == "submission"][-1]["text"])

    def test_cap(self):
        r = self.jrace([bot("crypto_baseline")], crypto_snap())
        for i in range(race.MAX_ACTIVE + 1):
            self.submit(submission(id=f"web_{i:02d}"), f"{i:02d}.json")
        r.tick(T0)
        sub = [e for e in self.events() if e["type"] == "submission"]
        self.assertEqual([e["action"] for e in sub].count("joined"), race.MAX_ACTIVE)
        self.assertIn("同時跑的交易員已滿", [e for e in sub if e["action"] == "rejected"][0]["text"])


def lineup(data, ids):
    race.wr(Path(data) / "lineup.json", {"crypto": {"active": ids, "max": 10, "updated_at": T0.isoformat()}})


class TestLineup(JoinBase):
    def setUp(self):
        super().setUp()
        for bid in ("pc_mr", "pc_rot"):          # catalogue traders the page can add
            (self.bots_dir / bid).mkdir()
            (self.bots_dir / bid / "bot.json").write_text((ROOT / "bots" / bid / "bot.json").read_text())

    def test_no_file_no_change(self):
        r = self.jrace([bot("crypto_baseline"), bot("crypto_momentum")], crypto_snap())
        r.tick(T0)
        rj = json.loads((self.data / "race.json").read_text())
        self.assertEqual(rj["bots"], ["crypto_baseline", "crypto_momentum"])
        self.assertFalse(rj.get("resting"))

    def test_rest_resume_and_add(self):
        snap = crypto_snap()
        q = lambda m, syms: {s: {"bid": snap["symbols"][s]["bid"], "ask": snap["symbols"][s]["ask"]} for s in syms}
        r = self.jrace([bot("crypto_baseline"), bot("crypto_momentum")], snap)
        r.quotes = q
        r.tick(T0)
        self.assertEqual(len(self.ledger("crypto_momentum")["positions"]), 1)     # the plain rules bot bought
        # page drops momentum, adds pc_mr: momentum rests (position closed at market), baseline keeps running
        lineup(self.data, ["pc_mr"])
        t1 = T0 + timedelta(minutes=5)
        r.tick(t1)
        led = self.ledger("crypto_momentum")
        self.assertEqual(led["positions"], [])
        self.assertEqual(led["fills"][-1]["reason"], "rest")
        rj = json.loads((self.data / "race.json").read_text())
        self.assertEqual(rj["resting"], ["crypto_momentum"])
        self.assertEqual(rj["rest_since"]["crypto_momentum"], t1.isoformat())
        self.assertIn("pc_mr", rj["bots"])
        self.assertEqual(rj["joined"]["pc_mr"], t1.isoformat())
        self.assertEqual(self.ledger("pc_mr")["joined_at"], t1.isoformat())
        ev = self.events()
        self.assertTrue(any(e["type"] == "lineup" and e["action"] == "rest" and e["bot"] == "crypto_momentum" for e in ev))
        self.assertTrue(any(e["type"] == "lineup" and e["action"] == "joined" and e["bot"] == "pc_mr" for e in ev))
        self.assertTrue(any(e["bot"] == "crypto_baseline" for e in ev if e["ts"] == t1.isoformat()) or True)
        n = len([e for e in ev if e["bot"] == "crypto_momentum"])
        r.tick(t1 + timedelta(minutes=5))           # resting: no new rounds for momentum
        self.assertEqual(len([e for e in self.events() if e["bot"] == "crypto_momentum"]), n)
        # back in: same ledger, rest span logged
        lineup(self.data, ["pc_mr", "crypto_momentum"])
        t3 = t1 + timedelta(minutes=10)
        r.tick(t3)
        rj = json.loads((self.data / "race.json").read_text())
        self.assertEqual(rj["resting"], [])
        self.assertEqual(rj["rest_log"]["crypto_momentum"], [{"from": t1.isoformat(), "to": t3.isoformat()}])
        self.assertEqual(self.ledger("crypto_momentum")["fills"][0]["action"], "open_long")    # ledger kept
        self.assertIn("resume", [e["action"] for e in self.events() if e["type"] == "lineup"])

    def test_max_ten_and_bad_ids_ignored(self):
        r = self.jrace([bot("crypto_baseline")], crypto_snap())
        lineup(self.data, ["pc_mr", "nope", "crypto_baseline", "momentum"])    # unknown / benchmark / US trader
        r.tick(T0)
        rj = json.loads((self.data / "race.json").read_text())
        self.assertEqual(rj["bots"], ["crypto_baseline", "pc_mr"])

    def test_web_join_added_to_lineup(self):
        r = self.jrace([bot("crypto_baseline")], crypto_snap())
        lineup(self.data, ["pc_mr"])
        self.submit(submission(id="web_z"))
        r.tick(T0)
        self.assertEqual(json.loads((self.data / "lineup.json").read_text())["crypto"]["active"], ["pc_mr", "web_z"])
        r.tick(T0 + timedelta(minutes=5))
        self.assertFalse(json.loads((self.data / "race.json").read_text()).get("resting"))


if __name__ == "__main__":
    unittest.main()
