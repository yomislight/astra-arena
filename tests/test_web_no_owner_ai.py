"""Web traders (source=web / id web_*) never run on the site owner's GPT-6.3, Codex login or .env API keys:
they ask their owner's own model through tools/byok.py, or nothing at all."""
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
import race  # noqa: E402
from test_race import T0, NO_CODEX, Base, bot, crypto_snap  # noqa: E402
from test_astra import abot, quotes_of  # noqa: E402


def owner_model(answer=None, kind=None, error=None):
    """A fake byok caller: records each call; answers like the owner's model would (or fails the way byok fails)."""
    calls = []

    def call(b, body, timeout=None, schema=None):
        calls.append({"bot": b["id"], "schema": schema, "body": body})
        if kind:
            return {"ok": False, "answer": None, "error": error, "kind": kind, "usage": None, "duration_s": 0.1,
                    "model": "openai:gpt-test", "effort": None}
        return {"ok": True, "answer": answer, "error": None, "kind": None, "usage": {"input_tokens": 10, "output_tokens": 5},
                "duration_s": 0.2, "model": "openai:gpt-test", "effort": None}
    call.calls = calls
    return call


NO_KEY = "這個交易員的主人沒有填自己的 API key，這一輪不問 AI"
BUY = {"decision": "buy", "factors_used": ["f_mom"], "reason_plain": "主人模型說買", "stop_pct": 1, "reward_risk": 2}


class WebBase(Base):
    def wrace(self, bots, snap, web_call, asker=None, **kw):
        extra = {"asker": asker} if asker else {}
        return race.Race(self.data, ["crypto"], bots, 300, 60, 24, "codex", now=T0, fetch=lambda m, s: json.loads(json.dumps(snap)),
                         quotes=quotes_of(snap), web_call=web_call, **extra, **kw)


class TestWebHybrid(WebBase):
    def test_no_key_means_no_trade_and_owner_ai_untouched(self):
        owner_asker, wc = [], owner_model(kind="no_key", error=NO_KEY)
        NO_CODEX.clear()
        r = self.wrace([bot("crypto_momentum", brain="hybrid", source="web")], crypto_snap(), wc,
                       asker=lambda *a: owner_asker.append(a) or BUY)
        r.tick(T0)
        self.assertEqual(owner_asker, [])                # the site owner's asker is never reached
        self.assertEqual(NO_CODEX, [])                   # nor Codex
        self.assertEqual(len(wc.calls), 1)               # only the owner's own model was tried
        self.assertEqual(self.ledger("crypto_momentum")["fills"], [])
        self.assertTrue(any(NO_KEY in (e.get("text") or "") for e in self.events()))
        self.assertFalse(any("GPT-6.3" in (e.get("text") or "") for e in self.events()))

    def test_owner_model_buy_fills_and_is_logged(self):
        wc = owner_model(answer=BUY)
        r = self.wrace([bot("crypto_momentum", brain="hybrid", source="web")], crypto_snap(), wc)
        r.tick(T0)
        self.assertEqual(len(self.ledger("crypto_momentum")["fills"]), 1)
        log = [json.loads(x) for x in (self.data / "ai_calls.jsonl").read_text().splitlines()]
        self.assertEqual(log[-1]["model"], "openai:gpt-test")
        self.assertTrue(wc.calls[0]["schema"])

    def test_provider_error_is_no_decision(self):
        wc = owner_model(kind="provider_error", error="額度或速率用完了（到服務商那邊看餘額和上限）")
        r = self.wrace([bot("crypto_momentum", brain="hybrid", source="web")], crypto_snap(), wc)
        r.tick(T0)
        self.assertEqual(self.ledger("crypto_momentum")["fills"], [])
        self.assertTrue(any("額度或速率用完了" in (e.get("text") or "") for e in self.events()))

    def test_api_backend_still_only_owner_model(self):
        wc = owner_model(answer=BUY)
        r = self.wrace([bot("crypto_momentum")], crypto_snap(), wc)
        for b in ({"id": "web_someone"}, {"id": "x", "source": "web"}):
            with self.subTest(b=b):
                self.assertEqual(r.codex_confirm(b, "p", {}, "api"), BUY)    # .env key path never taken
        self.assertEqual([c["bot"] for c in wc.calls], ["web_someone", "x"])

    def test_broken_byok_is_no_decision_not_fallback(self):
        def boom(*a, **k):
            raise RuntimeError("keychain locked")
        NO_CODEX.clear()
        r = self.wrace([bot("crypto_momentum", brain="hybrid", source="web")], crypto_snap(), boom)
        r.tick(T0)
        self.assertEqual(NO_CODEX, [])
        self.assertEqual(self.ledger("crypto_momentum")["fills"], [])


class TestWebAstra(WebBase):
    def test_astra_web_uses_owner_model_only(self):
        owner, wc = [], owner_model(kind="no_key", error=NO_KEY)
        b = abot("crypto_momentum")
        b["source"] = "web"
        r = self.wrace([b], crypto_snap(trend=0.0002), wc, ai_call=lambda *a: owner.append(a), sync_ai=True)
        r.tick(T0)
        r.collect_ai(T0)
        self.assertEqual(owner, [])
        self.assertEqual(len(wc.calls), 1)
        self.assertEqual(wc.calls[0]["schema"], race.A.schema_for(b["astra_rules"]))
        nd = [e for e in self.events() if e.get("action") == "no_decision"]
        self.assertTrue(nd and NO_KEY in nd[0]["text"])
        self.assertFalse(any("GPT-6.3" in (e.get("text") or "") for e in self.events()))


if __name__ == "__main__":
    unittest.main()
