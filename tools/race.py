"""ASTRA ARENA race runner. Paper trading only.

Every tick (default 5 min), per market:
  fetch public market data -> factor readings -> each bot decides ->
  risk gate -> paper fill -> ledger, events, run file (the ✓出處).
Between ticks a stop monitor checks open positions on fresh quotes (default 60 s).
If a fetch fails the tick is recorded as missed. Nothing is back-filled later.

  python3 -B tools/race.py prompts                          # write bots/<id>/prompt.md
  python3 -B tools/race.py run --markets crypto --once --data data/sandbox
  python3 -B tools/race.py run --markets crypto --hours 24  # the real race -> data/
"""
import argparse
import json
import os
import shutil
import subprocess
import signal
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from concurrent.futures import ThreadPoolExecutor  # noqa: E402
from core import astra_rules as A, brain, factors as F, indicators as I, market as M, paper  # noqa: E402

QUIET_MIN = 30          # a bot that keeps waiting still posts one line every 30 min
CRYPTO_COINS = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX", "LINK", "TRX"]
# Factors the crypto race can actually read right now (everything else has no data source yet).
CRYPTO_LIVE = {"f_mom", "f_vwap", "f_vol", "f_rsi", "f_mr", "f_spr", "f_btc", "f_rate", "f_dxy", "f_oil", "f_vix",
               "f_fund", "f_oi", "f_fng", "f_dom", "f_cal"}
WEB_MAX = 12            # web-configured traders that may join one race
MAX_ACTIVE = 10         # traders running at the same time per market (benchmarks not counted)
HYBRID_AI = {"max_calls_24h": 6, "min_gap_min": 15}     # factor-score bots with brain=hybrid, unless bot.json "ai" says otherwise
STOP = {"flag": False}


def rd(path, default=None):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, json.JSONDecodeError):
        return default


def wr(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1))
    tmp.replace(path)


def rel(path):
    p = Path(path).resolve()
    try:
        return str(p.relative_to(ROOT))
    except ValueError:      # tests write to a temp folder
        return str(p)


WEB_NO_KEY = "網友的交易員要用自己的 API key，沒有就不問 AI"


def is_web(b):
    """A trader sent from the web page or Hermes: it must never run on the site owner's GPT-6.3 / Codex login / .env keys."""
    return b.get("source") == "web" or str(b.get("id", "")).startswith("web_")


OWNER_MODEL = "它主人自己的模型"
WEB_KINDS = ("no_key", "provider_error", "bad_answer")


def web_words(b, text):
    """Web traders ask their owner's own model, never GPT-6.3: say so in every line written about them."""
    return text.replace("GPT-6.3", OWNER_MODEL) if isinstance(text, str) and is_web(b) else text


BASE_EQUITY = 10000          # risk.json loss limits are written for this capital
SCALED = ("max_loss_per_trade_usdt", "max_daily_loss_usdt")
EQUITY_RANGE = (1000, 1000000)


def scaled_risk(risk, start):
    """The race's limits: U amounts scale with the starting capital (ratio start / 10,000); percentages do not."""
    k = start / BASE_EQUITY
    out = {x: round(float(risk[x]) * k, 2) for x in SCALED if x in risk}
    out.update({"max_position_pct": risk.get("max_position_pct"), "scale": k, "start_equity": start})
    return out


def is_bench(b):
    return bool(brain.rules_of(b).get("benchmark"))


def read_lineup(data, market):
    """Active ids for one market from data/lineup.json (written by serve.py), or None when there is no lineup."""
    lu = rd(Path(data) / "lineup.json")
    m = lu.get(market) if isinstance(lu, dict) else None
    act = m.get("active") if isinstance(m, dict) else None
    if not isinstance(act, list):
        return None
    return list(dict.fromkeys(x for x in act if isinstance(x, str)))


def load_bots(markets, only=None):
    bots = []
    for p in sorted((ROOT / "bots").glob("*/bot.json")):
        b = rd(p, {})
        if b.get("replay_only") or b.get("market", "us") not in markets:
            continue
        if only and b["id"] not in only:
            continue
        bots.append(b)
    return bots


class Race:
    def __init__(self, data, markets, bots, interval, stop_check, hours, backend, now=None, fetch=M.fetch, quotes=M.fetch_quotes,
                 asker=None, ai_call=None, ai_timeout=180, sync_ai=False, bots_dir=None, race_id=None,
                 confirm_call=None, confirm_timeout=120, web_call=None, start_equity=None):
        self.data, self.markets, self.bots = Path(data), markets, list(bots)
        self._web_call = web_call     # web traders: the owner's own key (tools/byok.py), made on first use
        self.interval, self.stop_check, self.backend = interval, stop_check, backend
        self.fetch, self.quotes = fetch, quotes
        self.asker = asker or self.codex_confirm
        # looked up at run time (not bound as defaults) so tests can switch the real Codex call off in one place
        self.confirm_call, self.confirm_timeout, self.last_confirm = confirm_call or A.ask_codex, confirm_timeout, {}
        self.bots_dir = Path(bots_dir) if bots_dir else ROOT / "bots"
        self.retry_wait = 10        # seconds between quote retries at the final settlement (tests set 0)
        self.meta = {f["id"]: f for f in rd(ROOT / "config" / "factors.json", {}).get("factors", [])}
        self.risk = rd(ROOT / "config" / "risk.json", {})
        paper.PAPER.update(self.risk.get("paper") or {})
        self.state = rd(self.data / "state.json", {}) or {}
        now = now or datetime.now(timezone.utc)
        race = rd(self.data / "race.json")
        if race and race.get("status") == "running":
            self.race = race
        else:
            self.race = {"id": race_id or now.strftime("R%Y%m%d-%H%M"), "markets": markets, "bots": [b["id"] for b in bots],
                         "started_at": now.isoformat(), "ends_at": (now + timedelta(hours=hours)).isoformat(),
                         "interval_s": interval, "status": "running",
                         "brains": {b["id"]: ("astra" if b.get("astra_rules") else b.get("brain", "rules")) for b in bots},
                         "sources": {b["id"]: b.get("source", "system") for b in bots}, "joined": {},
                         "paper_only": True, "start_equity": int(start_equity or BASE_EQUITY)}
            self.race["risk_scaled"] = scaled_risk(self.risk, self.race["start_equity"])
            wr(self.data / "race.json", self.race)
        # one starting capital for everyone in this race (bot.json start_equity does not count); loss limits scale with it
        self.start_equity = int(self.race.get("start_equity") or BASE_EQUITY)
        self.risk = {**self.risk, **{k: v for k, v in scaled_risk(self.risk, self.start_equity).items() if k in SCALED}}
        paper.PAPER["start_equity"] = self.start_equity
        self.resting = set(self.race.get("resting") or [])
        self.last_emit = self.state.get("last_emit", {})
        self.n = self.state.get("fill_seq", {})
        self.ai_call, self.ai_timeout, self.sync_ai = ai_call or A.ask_codex, ai_timeout, sync_ai
        self.pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="ai")
        self.pending = {}           # bot id -> {"future", "meta"}
        self.last_ind = {}          # market -> latest indicators (for re-checks when an AI answer arrives)
        self.recover_pending(now)

    # ---------- files ----------
    def ledger_path(self, bot):
        return self.data / "ledgers" / f"{bot['id']}.json"

    @staticmethod
    def outcome(ev):
        """What this round ended in, after the risk gate and the ledger (one word for the pages):
        long / short (opened), close, hold (kept a position), blocked (wanted to trade, stopped by a veto,
        cooldown, cap or the risk gate), pending (waiting for GPT-6.3), none (no trade / no decision / missed)."""
        a, k = ev.get("action"), (ev.get("plain") or {}).get("k")
        if a == "open_long":
            return "long"
        if a == "open_short":
            return "short"
        if a in ("close", "close_short"):
            return "close"
        if a == "hold":
            return "pending" if k == "ask" else "hold"
        if a == "ask_ai":
            return "pending"
        if k == "block":
            return "blocked"
        return "none"

    def emit(self, ev):
        ev.setdefault("arena", ev.get("market"))
        wb = {"id": ev.get("bot"), "source": next((x.get("source") for x in self.bots if x["id"] == ev.get("bot")), None)}
        if is_web(wb):
            ev["text"] = web_words(wb, ev.get("text"))
            if isinstance(ev.get("plain"), dict):
                ev["plain"] = {**ev["plain"], "g": web_words(wb, ev["plain"].get("g"))}
        if ev.get("type") in ("decision", "missed"):
            ev.setdefault("outcome", self.outcome(ev))
        with open(self.data / "events.jsonl", "a") as fh:
            fh.write(json.dumps(ev, ensure_ascii=False) + "\n")
        self.last_emit[ev["bot"]] = {"ts": ev["ts"], "k": (ev.get("plain") or {}).get("k"), "symbol": ev.get("symbol")}

    def save_state(self):
        self.state.update(last_emit=self.last_emit, fill_seq=self.n)
        wr(self.data / "state.json", self.state)

    def heartbeat(self, now, status, note=""):
        wr(self.data / "heartbeat.json", {"ts": now.isoformat(), "status": status, "note": note, "race": self.race["id"],
                                          "next": (now + timedelta(seconds=self.interval)).isoformat() if status == "running" else None,
                                          "ai": self.state.get("ai_stats"), "ai_pending": sorted(self.pending)})

    def fill_id(self, bot):
        self.n[bot["id"]] = self.n.get(bot["id"], 0) + 1
        return f"{bot['id']}-{self.n[bot['id']]:04d}"

    # ---------- one tick ----------
    def tick(self, now):
        self.intake(now)
        self.apply_lineup(now)
        for mk in self.markets:
            bots = [b for b in self.bots if b.get("market", "us") == mk and b["id"] not in self.resting]
            if not bots:
                continue
            if mk == "us" and not paper.us_session(now)[0]:
                self.us_closed(bots, now)
                continue
            syms = sorted({s for b in bots for s in b["watchlist"]} | ({"SPY", "QQQ"} if mk == "us" else {"BTC"}))
            run = self.data / "runs" / now.strftime("%Y-%m-%d") / f"{now.strftime('%H%M%S')}_{mk}.json"
            try:
                snap = self.fetch(mk, syms)
            except Exception as e:  # noqa: BLE001
                snap = {"market": mk, "ts": now.isoformat(), "symbols": {}, "extras": {}, "errors": [f"{type(e).__name__}: {e}"], "sources": []}
            snap["ts"] = now.isoformat()
            if not snap["symbols"]:
                wr(run, {"market": mk, "ts": now.isoformat(), "errors": snap["errors"]})
                for b in bots:
                    self.emit({"ts": now.isoformat(), "bot": b["id"], "market": mk, "type": "missed", "action": "missed",
                               "symbol": b["watchlist"][0], "text": "這次抓不到行情，跳過，事後不補造",
                               "plain": {"k": "missed", "g": "這次抓不到行情，跳過，事後不補造"}, "ref": {"file": rel(run)}})
                continue
            F.remember(self.state, snap)
            record = {"market": mk, "ts": now.isoformat(), "sources": snap.get("sources"), "errors": snap.get("errors"),
                      "prices": {s: {k: v.get(k) for k in ("last", "prev_close", "prev_label", "bid", "ask")} | {"bars_tail": v["bars"][-12:]}
                                 for s, v in snap["symbols"].items()},
                      "extras": snap.get("extras"), "bots": {}}
            cal = F.load_calendar()
            ind = I.compute(snap, self.state, now, cal)
            self.last_ind[mk] = ind
            record["indicators"] = ind
            for b in bots:
                if b.get("astra_rules"):
                    record["bots"][b["id"]] = self.web_out(b, self.run_astra(b, snap, ind, now, run))
                else:
                    record["bots"][b["id"]] = self.web_out(b, self.run_bot(b, snap, now, run, cal))
            wr(run, record)
        self.save_state()

    def us_closed(self, bots, now):
        """US session closed: no fetch, no scoring. One line per bot when it changes."""
        g = "美股休市中（美東週一到週五 09:30–16:00 開盤），不看盤也不交易"
        for b in bots:
            if (self.last_emit.get(b["id"]) or {}).get("k") == "closed":
                continue
            led = paper.load(self.ledger_path(b), b)
            held = "、".join(p["symbol"] for p in led["positions"])
            self.emit({"ts": now.isoformat(), "bot": b["id"], "market": "us", "type": "decision", "action": "no_trade",
                       "symbol": b["watchlist"][0], "text": g + (f"；手上的 {held} 繼續拿著" if held else ""),
                       "plain": {"k": "closed", "g": g}, "factors_used": [], "vetoes_hit": [], "ref": None})

    def first_ledger(self, b, led):
        """Stamp a new ledger with when and how the bot joined this race; the curve starts there, never earlier."""
        if not led["curve"]:
            led.setdefault("joined_at", (self.race.get("joined") or {}).get(b["id"], self.race["started_at"]))
            led.setdefault("source", b.get("source", "system"))
            led["curve"].append({"ts": led["joined_at"], "equity": led["start_equity"]})

    def run_bot(self, b, snap, now, run, cal):
        lp = self.ledger_path(b)
        led = paper.load(lp, b)
        self.first_ledger(b, led)
        ids = list(dict.fromkeys([*(b.get("factors") or {}), *(b.get("vetoes") or [])]))
        tables = {s: F.table(snap, s, ids, self.state, self.risk.get("paper", {}).get("max_spread_bps", paper.PAPER["max_spread_bps"]), cal)
                  for s in b["watchlist"]}
        d = brain.decide(b, tables, led, snap, now, self.meta)
        if d["action"] == "open_long" and b.get("brain") == "hybrid":
            d = self.hybrid_confirm(b, d, tables, snap, now)
        checks, fill = None, None
        ref = {"file": rel(run), "key": f"{b['id']}@{now.strftime('%H%M%S')}"}
        if d["action"] in ("open_long", "open_short"):
            side = "short" if d["action"] == "open_short" else "long"
            g = paper.gate(led, b, self.risk, snap["symbols"][d["symbol"]], d.get("stop"), now, b.get("market", "us"), len(led["positions"]),
                           side=side)
            checks = g["checks"]
            if g["ok"]:
                fid = self.fill_id(b)
                fill = paper.open_position(led, now, d["symbol"], g, d.get("stop"), d.get("target"),
                                           {"file": rel(lp), "key": fid}, side, self.risk)
                fill["event_id"] = fid
                fill["decision_ref"] = ref
            else:
                bad = [c for c in checks if not c["ok"]]
                d = {**d, "action": "no_trade", "k": "block", "g": f"想{'空' if side == 'short' else '買'} {d['symbol']}，但風控擋下：{bad[0]['text']}"}
        elif d["action"] == "close":
            pos = led["positions"][0]
            sym = snap["symbols"].get(pos["symbol"]) or {}
            if paper.exit_quote(pos, sym):
                fid = self.fill_id(b)
                fill = paper.close(led, now, pos, sym["bid"], sym.get("ask"), d.get("reason", "signal"), {"file": rel(lp), "key": fid})
                fill["event_id"] = fid
                fill["decision_ref"] = ref
            else:
                d = {**d, "action": "hold", "k": "hold", "g": f"想賣 {pos['symbol']}，但這次沒有報價，下次再試"}
        paper.mark(led, now, {s: v for s, v in snap["symbols"].items()})
        led["curve_marked"] = (led.get("curve_marked") or [])[-2000:] + [{"ts": now.isoformat(), "equity": led["equity_marked"]}]
        paper.save(lp, led)

        used = [p["id"] for p in d.get("used") or []]
        if d.get("ai", {}).get("factors_used"):
            used = d["ai"]["factors_used"]
        out = {"event_id": ref["key"], "action": d["action"], "symbol": d["symbol"], "k": d["k"], "g": d["g"], "score": d.get("score"),
               "stop": d.get("stop"), "target": d.get("target"), "factors_used": used, "parts": d.get("used"),
               "vetoes": d.get("vetoes"), "checks": checks, "ai": d.get("ai"),
               "scores": {s: {"score": v["score"], "coverage": v["coverage"],
                              "factors": {f: tables[s][f] for f in ids}} for s, v in d["scored"].items()}}
        last = self.last_emit.get(b["id"]) or {}
        quiet = not last or (now - datetime.fromisoformat(last["ts"])).total_seconds() >= QUIET_MIN * 60
        if fill or d["k"] in ("block", "exit") or d["k"] != last.get("k") or quiet:
            ev = {"ts": now.isoformat(), "bot": b["id"], "market": b.get("market", "us"), "type": "decision",
                  "action": "no_trade" if d["action"] in ("hold", "no_trade") and not fill else d["action"],
                  "symbol": d["symbol"], "text": d["g"], "plain": {"k": d["k"], "g": d["g"]}, "score": d.get("score"),
                  "factors_used": used, "vetoes_hit": [v["id"] for v in d.get("vetoes") or [] if v["hit"]],
                  "readings": {f: tables[d["symbol"]][f]["text"] for f in ids if d["symbol"] in tables},
                  "stop": d.get("stop"), "target": d.get("target"), "brain": b.get("brain", "rules"), "ref": ref}
            if d.get("ai"):
                ev["ai"] = d["ai"]
            if b.get("source") == "web":
                ev["source"] = "web"
            if d["action"] == "hold":
                ev["action"] = "hold"
            self.emit(ev)
        if fill:
            self.emit({"ts": now.isoformat(), "bot": b["id"], "market": b.get("market", "us"), "type": "fill",
                       "action": fill["action"], "side": fill.get("side", "long"), "symbol": fill["symbol"], "price": fill["price"],
                       "quantity": fill["quantity"], "pnl": fill["pnl"], "text": d["g"], "plain": {"k": d["k"], "g": d["g"]}, "ref": fill["ref"]})
        out["outcome"] = self.outcome({"action": "no_trade" if d["action"] in ("hold", "no_trade") and not fill else d["action"],
                                       "plain": {"k": d["k"]}}) if d["action"] != "hold" else "hold"
        if fill:
            out["action"] = fill["action"]
        return out

    # ---------- factor-score bots with brain=hybrid: GPT-6.3 confirms a buy the rules already passed ----------
    def hybrid_confirm(self, b, d, tables, snap, now):
        cfg = {**HYBRID_AI, **(b.get("ai") or {})}
        st = self.stats(b)
        last = st.get("last_at")
        since = (now - datetime.fromisoformat(last)).total_seconds() / 60 + 0.2 if last else 1e9
        s = d["symbol"]
        if st["calls"] >= int(cfg["max_calls_24h"]):
            return {**d, "action": "no_trade", "k": "block",
                    "g": f"{s} 過了規則，但這個交易員的 AI 確認次數用完（{cfg['max_calls_24h']} 次），不交易"}
        if since < int(cfg["min_gap_min"]):
            return {**d, "action": "no_trade", "k": "wait",
                    "g": f"{s} 過了規則，距離上次問 GPT-6.3 才 {since:.0f} 分鐘（至少隔 {cfg['min_gap_min']} 分鐘），先等"}
        st["calls"] += 1
        st["last_at"] = now.isoformat()
        self.last_confirm.pop(b["id"], None)
        out = brain.confirm(b, d, tables, self.meta, self.risk, snap, self.backend, self.codex_confirm if is_web(b) else self.asker)
        if out.get("k") == "no_decision":
            st["no_decision"] += 1
        elif out.get("ai") and not out["ai"].get("error"):
            st["ok"] += 1
        if out.get("ai") is not None and self.last_confirm.get(b["id"]):
            out["ai"] = {**out["ai"], **self.last_confirm[b["id"]]}
        self.save_state()
        return out

    def web_out(self, b, out):
        if is_web(b) and isinstance(out, dict) and isinstance(out.get("g"), str):
            out["g"] = web_words(b, out["g"])
        return out

    def web_ai(self, b, body, timeout, schema=None):
        """The only AI a web trader ever gets: its owner's own key and model (tools/byok.py). No fallback to the owner's."""
        try:
            if self._web_call is None:
                import byok     # tools/ is on sys.path
                self._web_call = byok.make_caller(self.data)
            rec = self._web_call(b, body, timeout, schema=schema)
        except Exception as e:  # noqa: BLE001 - a broken BYOK path means no decision, never the owner's AI
            rec = {"ok": False, "answer": None, "error": f"主人自己的模型這次叫不到（{type(e).__name__}）", "kind": "provider_error",
                   "usage": None, "duration_s": 0.0, "model": None, "effort": None}
        return rec if isinstance(rec, dict) else {"ok": False, "answer": None, "error": WEB_NO_KEY, "kind": "no_key",
                                                   "usage": None, "duration_s": 0.0, "model": None, "effort": None}

    def codex_confirm(self, b, prompt, payload, backend):
        """Default asker for hybrid bots: one Codex call, timed, tokens counted, logged to ai_calls.jsonl.
        A web trader goes to its owner's own model instead, whatever the backend."""
        web = is_web(b)
        if backend != "codex" and not web:
            return brain.ask_ai(b, prompt, payload, backend)
        now = datetime.now(timezone.utc)
        body = prompt + "\n\n這次的讀數：\n" + json.dumps(payload, ensure_ascii=False, indent=1)
        rec = (self.web_ai if web else self.confirm_call)(b, body, self.confirm_timeout, schema=brain.SCHEMA["schema"])
        st = self.stats(b)
        u = rec.get("usage") or {}
        for k in ("input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens"):
            st[k] += int(u.get(k) or 0)
        dur = rec.get("duration_s") or 0
        st["seconds"] = round(st["seconds"] + dur, 1)
        st["max_seconds"] = max(st["max_seconds"], dur)
        cid = f"{b['id']}-ai-{now.strftime('%Y%m%d-%H%M%S')}"
        a = rec.get("answer")
        ok = bool(rec.get("ok") and isinstance(a, dict) and a.get("decision") in ("buy", "skip"))
        kind = None if ok else (rec.get("kind") or "bad_answer")
        meta = {"call_id": cid, "trigger": "confirm", "duration_s": rec.get("duration_s"),
                "tokens": {k: u.get(k) for k in ("input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens")} if u else None,
                "model": rec.get("model"), "effort": rec.get("effort")}
        with open(self.data / "ai_calls.jsonl", "a") as fh:
            fh.write(json.dumps({"ts": now.isoformat(), "bot": b["id"], **meta, "asked_at": now.isoformat(), "ok": ok,
                                 "error": rec.get("error") or (None if ok else "回覆格式不對"), "kind": kind, "answer": a,
                                 "prompt_chars": len(body), "symbol": payload.get("symbol"), "rate_limits": rec.get("rate_limits"),
                                 "event_types": rec.get("event_types")}, ensure_ascii=False) + "\n")
        self.last_confirm[b["id"]] = meta
        if not ok:
            st["by_kind"][kind] = st["by_kind"].get(kind, 0) + 1
            if web and not rec.get("ok"):
                raise brain.NoDecision(rec.get("error") or WEB_NO_KEY)
            raise brain.NoDecision("格式不對" if rec.get("ok") else A.classify(rec.get("error"))[1])
        return a

    # ---------- lineup: the page picks which traders run (max 10 per market, benchmarks always run) ----------
    def active_count(self, mk):
        return sum(1 for b in self.bots if b.get("market", "us") == mk and not is_bench(b) and b["id"] not in self.resting)

    def apply_lineup(self, now):
        """Every round: traders left out of data/lineup.json rest (no new entries, open positions closed at market),
        traders put back resume with the ledger they had, traders new to this race join with a fresh ledger."""
        changed = False
        for mk in self.markets:
            act = read_lineup(self.data, mk)
            if act is None:
                continue
            here = {b["id"]: b for b in self.bots}
            want = []
            for bid in act:
                cfg = here.get(bid) or rd(self.bots_dir / bid / "bot.json")
                if cfg and cfg.get("id") == bid and cfg.get("market", "us") == mk and not cfg.get("replay_only") and not is_bench(cfg):
                    want.append(cfg)
            want = want[:MAX_ACTIVE]
            ids = {b["id"] for b in want}
            for b in self.bots:
                if b.get("market", "us") == mk and not is_bench(b) and b["id"] not in ids and b["id"] not in self.resting:
                    self.rest(b, now)
                    changed = True
            for cfg in want:
                if cfg["id"] in self.resting:
                    self.resume(cfg, now)
                    changed = True
                elif cfg["id"] not in here:
                    self.join(cfg, now, write_cfg=False)
                    g = f"「{cfg.get('name_hant') or cfg.get('name')}」照比分走勢的陣容從這一輪加入：帳本 {self.start_equity:,} U，之前的時間不回補"
                    self.emit({"ts": now.isoformat(), "bot": cfg["id"], "market": mk, "type": "lineup", "action": "joined",
                               "symbol": None, "text": g, "plain": {"k": "joined", "g": g}, "joined_at": now.isoformat(),
                               "source": cfg.get("source", "system"), "ref": {"file": rel(self.data / "lineup.json")}})
            for b in self.bots:     # a resting trader whose position could not be closed last time: try again
                if b["id"] in self.resting and b.get("market", "us") == mk:
                    self.flatten(b, now, "rest")
        if changed:
            wr(self.data / "race.json", self.race)
            self.save_state()

    def flatten(self, b, now, reason):
        """Close every open position at market. Returns (closed, still_open) symbol lists."""
        lp = self.ledger_path(b)
        led = paper.load(lp, b)
        if not led["positions"]:
            return [], []
        mk = b.get("market", "us")
        try:
            q = self.quotes(mk, [p["symbol"] for p in led["positions"]]) or {}
        except Exception:  # noqa: BLE001
            q = {}
        done, left = [], []
        for p in list(led["positions"]):
            x = q.get(p["symbol"]) or {}
            if not paper.exit_quote(p, x):
                left.append(p["symbol"])
                continue
            fid = self.fill_id(b)
            fill = paper.close(led, now, p, x.get("bid"), x.get("ask"), reason, {"file": rel(lp), "key": fid})
            fill["event_id"] = fid
            g = f"「{b.get('name_hant') or b.get('name')}」被移出陣容休息，{'回補空單' if fill['side'] == 'short' else '賣出'} {p['symbol']} 照市價平倉"
            self.emit({"ts": now.isoformat(), "bot": b["id"], "market": mk, "type": "decision", "action": fill["action"],
                       "side": fill["side"], "symbol": p["symbol"], "text": g, "plain": {"k": "exit", "g": g}, "ref": fill["ref"]})
            self.emit({**self.fill_event(b, fill, g, "exit", now), "market": mk})
            done.append(p["symbol"])
        if done:
            self.remark(led, now, q)
            paper.save(lp, led)
        return done, left

    def rest(self, b, now):
        self.resting.add(b["id"])
        self.race["resting"] = sorted(self.resting)
        self.race.setdefault("rest_since", {})[b["id"]] = now.isoformat()
        done, left = self.flatten(b, now, "rest")
        g = f"「{b.get('name_hant') or b.get('name')}」被移出比分走勢的陣容，從這一輪起休息：不開新倉，帳本保留"
        if left:
            g += f"；{'、'.join(left)} 這次抓不到報價，先由停損看著，下一輪再平倉"
        self.emit({"ts": now.isoformat(), "bot": b["id"], "market": b.get("market", "us"), "type": "lineup", "action": "rest",
                   "symbol": None, "text": g, "plain": {"k": "rest", "g": g}, "rest_since": now.isoformat(),
                   "closed": done, "ref": {"file": rel(self.data / "lineup.json")}})

    def resume(self, b, now):
        self.resting.discard(b["id"])
        self.race["resting"] = sorted(self.resting)
        since = (self.race.get("rest_since") or {}).pop(b["id"], None)
        self.race.setdefault("rest_log", {}).setdefault(b["id"], []).append({"from": since, "to": now.isoformat()})
        g = f"「{b.get('name_hant') or b.get('name')}」回到比分走勢的陣容，從這一輪起繼續跑，帳本接著用；休息的那段沒有交易，不回補"
        self.emit({"ts": now.isoformat(), "bot": b["id"], "market": b.get("market", "us"), "type": "lineup", "action": "resume",
                   "symbol": None, "text": g, "plain": {"k": "resume", "g": g}, "rested": {"from": since, "to": now.isoformat()},
                   "ref": {"file": rel(self.data / "lineup.json")}})

    # ---------- traders configured on the web page join mid-race ----------
    def intake(self, now):
        """Read data/submissions/*.json (written by serve.py). Check each again here; a good one joins from this
        round on with a fresh 10,000 U ledger, nothing before is back-filled; a bad one is logged with the reason."""
        sub = self.data / "submissions"
        if not sub.is_dir():
            return
        for p in sorted(sub.glob("*.json")):
            s, errs = None, []
            try:
                raw = p.read_bytes()
                if len(raw) > 65536:
                    errs.append("檔案太大")
                else:
                    s = json.loads(raw)
                    if not isinstance(s, dict):
                        s, errs = None, ["格式不對：不是物件"]
            except (OSError, ValueError):
                errs.append("不是合法的 JSON")
            bot, warn = (None, [])
            if s is not None:
                bot, errs, warn = self.check_submission(s)
            bid = s.get("id") if isinstance(s, dict) and isinstance(s.get("id"), str) else None
            name = (s or {}).get("name_hant") if isinstance((s or {}).get("name_hant"), str) else bid or p.stem
            dest = sub / ("accepted" if bot else "rejected")
            dest.mkdir(exist_ok=True)
            out = dest / f"{now.strftime('%Y%m%dT%H%M%S')}_{p.name}"
            wr(out, {"checked_at": now.isoformat(), "accepted": bool(bot), "errors": errs, "warnings": warn, "submission": s})
            p.unlink()
            ref = {"file": rel(out)}
            if not bot:
                g = f"網頁送來的交易員「{name}」沒上場：" + "；".join(errs)
                self.emit({"ts": now.isoformat(), "bot": bid or "web_unknown", "market": "crypto", "type": "submission",
                           "action": "rejected", "symbol": None, "text": g, "plain": {"k": "rejected", "g": g}, "source": "web",
                           "errors": errs, "ref": ref})
                continue
            self.join(bot, now)
            act = read_lineup(self.data, "crypto")
            if act is not None and bot["id"] not in act:     # keep the page's lineup in step, or the next round would rest it
                lu = rd(self.data / "lineup.json", {})
                lu["crypto"] = {**lu.get("crypto", {}), "active": act + [bot["id"]], "max": MAX_ACTIVE,
                                "updated_at": now.isoformat(), "updated_by": "race:submission"}
                wr(self.data / "lineup.json", lu)
            g = f"網頁送來的交易員「{bot['name_hant']}」從這一輪加入：帳本 {self.start_equity:,} U，之前的時間不回補"
            if warn:
                g += "。注意：" + "；".join(warn)
            self.emit({"ts": now.isoformat(), "bot": bot["id"], "market": "crypto", "type": "submission", "action": "joined",
                       "symbol": None, "text": g, "plain": {"k": "joined", "g": g}, "source": "web", "joined_at": now.isoformat(),
                       "warnings": warn, "ref": ref})
        self.save_state()

    def check_submission(self, s):
        """(bot or None, errors, warnings). Whitelisted fields only; anything else in the file is ignored."""
        errs, warn = [], []
        import re
        bid = s.get("id")
        if not isinstance(bid, str) or not re.fullmatch(r"web_[a-z0-9_]{1,40}", bid):
            errs.append("id 要是 web_ 開頭，只能用小寫英文、數字、底線")
        elif bid in {b["id"] for b in self.bots} or (self.bots_dir / bid).exists():
            errs.append(f"{bid} 已經有同名交易員")
        if s.get("market") != "crypto" or "crypto" not in self.markets:
            errs.append("這場是加密貨幣比賽，只收 market = crypto")
        name = s.get("name_hant")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 24:
            errs.append("名字要 1–24 個字")
        if not isinstance(s.get("color"), str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", s["color"]):
            errs.append("顏色要是 #RRGGBB")
        # start_equity from the page is ignored: every trader in a race starts from that race's capital
        if s.get("brain") not in ("rules", "hybrid"):
            errs.append("brain 只能是 rules 或 hybrid")
        if (s.get("sides") or ["long"]) != ["long"]:
            errs.append("網頁配的交易員目前只能做多")
        crypto_ids = {f for f, m in self.meta.items() if "crypto" in (m.get("markets") or [])}
        fs = s.get("factors")
        if not isinstance(fs, dict) or not 1 <= len(fs) <= 8:
            errs.append("因子要選 1–8 個")
            fs = {}
        for f, w in fs.items():
            if f not in crypto_ids:
                errs.append(f"{f} 不是加密市場能用的因子")
            elif not isinstance(w, (int, float)) or isinstance(w, bool) or not 0 < w <= 1:
                errs.append(f"{f} 的權重要在 0–1 之間")
        vs = s.get("vetoes") or []
        if not isinstance(vs, list) or len(vs) > 6 or any(v not in crypto_ids for v in vs):
            errs.append("禁止條件最多 6 個，而且要是加密市場能用的因子")
            vs = []
        ru = s.get("rules") or {}
        lim = {"buy_score": (0.1, 1), "stop_pct": (0.3, 5), "reward_risk": (1, 5), "max_hold_min": (15, 1440)}
        for k, (lo, hi) in lim.items():
            v = ru.get(k) if isinstance(ru, dict) else None
            if not isinstance(v, (int, float)) or isinstance(v, bool) or not lo <= v <= hi:
                errs.append(f"rules.{k} 要在 {lo}–{hi}")
        card = s.get("card") or {}
        if not isinstance(card, dict) or not isinstance(card.get("tagline", ""), str) or not isinstance(card.get("summary", ""), str) \
                or len(card.get("tagline", "")) > 60 or len(card.get("summary", "")) > 300:
            errs.append("卡片文字太長（標語 60 字、說明 300 字內）")
            card = {}
        web_now = sum(1 for v in (self.race.get("sources") or {}).values() if v == "web")
        if web_now >= WEB_MAX:
            errs.append(f"這場網頁交易員已滿 {WEB_MAX} 位")
        elif self.active_count("crypto") >= MAX_ACTIVE:
            errs.append(f"同時跑的交易員已滿 {MAX_ACTIVE} 個（對照組不算），請先在比分走勢拿掉一個再送")
        if errs:
            return None, errs, warn
        tot = sum(fs.values())
        live = sum(w for f, w in fs.items() if f in CRYPTO_LIVE)
        if live / tot < 0.6:
            warn.append(f"選的因子裡有數據的只佔 {live / tot * 100:.0f}% 權重（要 60%），那些數據接上之前不會交易")
        dead = [f for f in [*fs, *vs] if f not in CRYPTO_LIVE]
        if dead:
            warn.append("還沒接數據的因子：" + "、".join(self.meta.get(f, {}).get("name", f) for f in dict.fromkeys(dead)))
        note = s.get("note") if isinstance(s.get("note"), str) else ""
        bot = {"id": bid, "name": name.strip(), "name_hant": name.strip(), "name_en": "YOUR BOT", "market": "crypto",
               "color": s["color"], "model": "gpt-6.3-astra", "effort": "medium", "watchlist": list(CRYPTO_COINS),
               "start_equity": self.start_equity, "factors": {f: float(w) for f, w in fs.items()}, "vetoes": list(dict.fromkeys(vs)),
               "card": {"tagline": card.get("tagline", ""), "summary": card.get("summary", "")}, "brain": s["brain"],
               "rules": {**{k: float(ru[k]) for k in lim}, "max_hold_min": int(ru["max_hold_min"]), "min_coverage": 0.6, "exit_score": -0.15},
               "sides": ["long"], "ai": dict(HYBRID_AI), "source": "web",
               "submitted_at": s.get("submitted_at") if isinstance(s.get("submitted_at"), str) else None,
               "note": note[:500], "first_race": self.race["id"]}
        return bot, [], warn

    def join(self, bot, now, write_cfg=True):
        src = bot.get("source", "system")
        if write_cfg:
            bot["joined_at"] = now.isoformat()
            d = self.bots_dir / bot["id"]
            d.mkdir(parents=True, exist_ok=True)
            (d / "bot.json").write_text(json.dumps(bot, ensure_ascii=False, indent=1) + "\n")
        if write_cfg and bot["brain"] == "hybrid":
            (d / "prompt.md").write_text(f"<!-- 網頁配的交易員，brain=hybrid：規則和禁止條件都過了，才把這段加上當次讀數送給它主人自己的模型確認（主人自己的 API key，不用站長的 GPT-6.3）。 -->\n\n"
                                         + brain.build_prompt(bot, self.meta, self.risk) + "\n")
        self.bots.append(bot)
        self.race["bots"].append(bot["id"])
        self.race.setdefault("joined", {})[bot["id"]] = now.isoformat()
        self.race.setdefault("sources", {})[bot["id"]] = src
        self.race.setdefault("brains", {})[bot["id"]] = "astra" if bot.get("astra_rules") else bot.get("brain", "rules")
        wr(self.data / "race.json", self.race)
        lp = self.ledger_path(bot)
        led = paper.load(lp, bot)
        led.update(joined_at=now.isoformat(), source=src)
        led["curve"] = [{"ts": now.isoformat(), "equity": led["start_equity"]}]
        paper.save(lp, led)

    # ---------- Astra bots: rules by GPT-6.3 Astra, decisions by GPT-6.3 ----------
    def ai_cfg(self, b):
        ai = b["astra_rules"].get("ai") or {}
        return {"checkin_min": max(30, int(ai.get("checkin_min") or 30)), "min_gap_min": int(ai.get("min_gap_min") or 15),
                "max_calls": int(ai.get("max_calls_24h") or 60), "may_buy_without_signal": bool(ai.get("may_buy_without_signal")),
                "may_close_early": bool(ai.get("may_close_early")), "size": ai.get("size_pct_of_max") or [25, 100]}

    def stats(self, b):
        s = self.state.setdefault("ai_stats", {}).setdefault(b["id"], {
            "calls": 0, "ok": 0, "no_decision": 0, "by_kind": {}, "seconds": 0.0, "max_seconds": 0.0,
            "input_tokens": 0, "cached_input_tokens": 0, "output_tokens": 0, "reasoning_output_tokens": 0, "last_at": None})
        return s

    def recover_pending(self, now):
        """An AI call that was in flight when the program stopped is lost: record it, never redo it."""
        for bid, p in list((self.state.get("pending_ai") or {}).items()):
            g = "程式重新啟動，上一次交給 GPT-6.3 的決策中斷了，記成沒有決策，不補"
            self.emit({"ts": now.isoformat(), "bot": bid, "market": "crypto", "type": "decision", "action": "no_decision",
                       "symbol": p.get("symbol"), "text": g, "plain": {"k": "no_decision", "g": g},
                       "ai": {"call_id": p.get("id"), "trigger": p.get("trigger"), "error": "interrupted"}, "ref": p.get("ref")})
            s = self.stats({"id": bid})
            s["no_decision"] += 1
            s["by_kind"]["interrupted"] = s["by_kind"].get("interrupted", 0) + 1
        self.state["pending_ai"] = {}
        self.save_state()

    def board(self, b, ind, side="long"):
        """Signal / veto status for every symbol the bot watches ({} if the bot has no rules for that side)."""
        r = A.side_rules(b["astra_rules"], side)
        out = {}
        if not r:
            return out
        for s in b["watchlist"]:
            v = I.view(ind, s)
            lit, rows = A.signal(r, v)
            vt = A.vetoes(r, v)
            out[s] = {"lit": lit, "signal": rows, "vetoes": vt, "blocked": any(x["hit"] for x in vt), "v": v}
        return out

    def entries_today(self, led, now):
        return sum(1 for f in led["fills"] if f["action"] in ("open_long", "open_short")
                   and (now - datetime.fromisoformat(f["ts"])).total_seconds() < 86400)

    def cooldown_left(self, b, led, now):
        cd = int(b["astra_rules"].get("cooldown_min_after_exit") or 0)
        closes = [f for f in led["fills"] if f["action"] in ("close", "close_short")]
        if not cd or not closes:
            return 0
        left = cd - (now - datetime.fromisoformat(closes[-1]["ts"])).total_seconds() / 60
        return max(0, left)

    def run_astra(self, b, snap, ind, now, run):
        r = b["astra_rules"]
        cfg = self.ai_cfg(b)
        lp = self.ledger_path(b)
        led = paper.load(lp, b)
        self.first_ledger(b, led)
        bd = self.board(b, ind)
        bs = self.board(b, ind, "short")
        ref = {"file": rel(run), "key": f"{b['id']}@{now.strftime('%H%M%S')}"}
        pos = (led["positions"] or [None])[0]
        st = self.stats(b)
        last_ai = st.get("last_at")
        # +0.2 min: ticks are scheduled from time.time(), a few ms of jitter must not push a call to the next tick
        since_ai = (now - datetime.fromisoformat(last_ai)).total_seconds() / 60 + 0.2 if last_ai else 1e9
        budget_left = cfg["max_calls"] - st["calls"]
        fill, d, ask = None, None, None

        def cands(board, rs):
            sig = rs.get("signal") or {}
            rank, desc = sig.get("rank_by"), sig.get("rank_desc", True)
            lit = [s for s in b["watchlist"] if board[s]["lit"]]
            lit.sort(key=lambda s: (board[s]["v"].get(rank) if board[s]["v"].get(rank) is not None else (-1e9 if desc else 1e9)),
                     reverse=desc)
            return lit, [s for s in lit if not board[s]["blocked"]][: int(sig.get("top_n") or 1)]

        if pos:
            s = pos["symbol"]
            side = paper.side_of(pos)
            rs = A.side_rules(r, side) or r
            sym = snap["symbols"].get(s) or {}
            if side == "short":
                pos["last_funding_rate"] = ((snap.get("extras") or {}).get("funding") or {}).get(s)
                paper.accrue_funding(pos, now, pos["last_funding_rate"], sym.get("last"))
            v = (bs if side == "short" else bd).get(s, {}).get("v") or I.view(ind, s)
            hits = A.exits_now(rs, v)
            mx = (rs.get("exit") or {}).get("max_hold_min")
            verb = "回補空單" if side == "short" else "賣出"
            why = None
            if hits:
                why = ("rule_exit", f"{s} 出場條件成立（{hits[0]}），照規則{verb}")
            elif mx and paper.held_minutes(pos, now) >= mx:
                why = ("time", f"{s} 拿了 {mx} 分鐘，時間到，照規則{verb}")
            if why and paper.exit_quote(pos, sym):
                fid = self.fill_id(b)
                fill = paper.close(led, now, pos, sym.get("bid"), sym.get("ask"), why[0], {"file": rel(lp), "key": fid})
                fill["event_id"], fill["decision_ref"] = fid, ref
                d = {"action": fill["action"], "side": side, "symbol": s, "k": "exit", "g": why[1]}
            elif cfg["may_close_early"] and since_ai >= cfg["checkin_min"] and b["id"] not in self.pending and budget_left > 0:
                ask = ("checkin", [], [])
                d = {"action": "ask_ai", "side": side, "symbol": s, "k": "ask",
                     "g": f"定時檢查：{'空著' if side == 'short' else '拿著'} {s}，交給 GPT-6.3 看要不要提早{'回補' if side == 'short' else '賣'}"}
            else:
                d = {"action": "hold", "side": side, "symbol": s, "k": "hold",
                     "g": f"{'空著' if side == 'short' else '拿著'} {s}，還沒到停損、目標或出場條件"}
        else:
            lit_l, top_l = cands(bd, r)
            lit_s, top_s = cands(bs, A.side_rules(r, "short")) if bs else ([], [])
            lit, top = lit_l + lit_s, top_l + top_s
            word = (lambda x: f"{x} {'做空' if x in lit_s and x not in lit_l else ''}信號".replace("  ", " ")) if bs else (lambda x: f"{x} 信號")
            cd = self.cooldown_left(b, led, now)
            cap = r.get("max_entries_per_24h")
            busy = b["id"] in self.pending
            if lit and not top:
                board0 = bd if lit_l else bs
                x = next(v for v in board0[lit[0]]["vetoes"] if v["hit"])
                d = {"action": "no_trade", "symbol": lit[0], "k": "block", "g": f"{word(lit[0])}亮了，但禁止條件擋下：{x['note']}"}
            elif top and cd:
                d = {"action": "no_trade", "symbol": top[0], "k": "block", "g": f"{word(top[0])}亮了，但剛出場還在冷靜期（再 {cd:.0f} 分鐘）"}
            elif top and cap is not None and self.entries_today(led, now) >= cap:
                d = {"action": "no_trade", "symbol": top[0], "k": "block", "g": f"{word(top[0])}亮了，但 24 小時內已經進場 {cap} 次，到上限"}
            elif top and (r.get("ai") or {}).get("direct_on_signal") and not busy:
                # demo setting: a lit signal trades straight away by the rules, GPT-6.3 is not asked (and cannot veto)
                s0, side0 = (top_l[0], "long") if top_l else (top_s[0], "short")
                fill, d = self.rule_entry(b, led, lp, s0, side0, snap, (bs if side0 == "short" else bd)[s0]["v"], now, ref, word(s0))
            elif top and busy:
                d = {"action": "hold", "symbol": top[0], "k": "ask", "g": f"{word(top[0])}亮著，GPT-6.3 還在想上一題"}
            elif top and budget_left <= 0:
                d = {"action": "no_trade", "symbol": top[0], "k": "block", "g": f"{word(top[0])}亮了，但這個 bot 的 AI 呼叫次數用完（{cfg['max_calls']} 次），不交易"}
            elif top and since_ai < cfg["min_gap_min"]:
                d = {"action": "no_trade", "symbol": top[0], "k": "wait",
                     "g": f"{word(top[0])}亮著，距離上次問 GPT-6.3 才 {since_ai:.0f} 分鐘（至少隔 {cfg['min_gap_min']} 分鐘），先等"}
            elif top:
                ask = ("signal", top_l, top_s)
                if top_s:
                    parts = ([f"做多信號 {'、'.join(top_l)}"] if top_l else []) + [f"做空信號 {'、'.join(top_s)}"]
                    g = f"{'；'.join(parts)} 亮了，禁止條件都沒亮，交給 GPT-6.3 決定做多、做空還是不做、用多少"
                else:
                    g = f"{'、'.join(top)} 信號亮了，禁止條件都沒亮，交給 GPT-6.3 決定買不買、買多少"
                d = {"action": "ask_ai", "symbol": top[0], "k": "ask", "g": g}
            elif (cfg["may_buy_without_signal"] and since_ai >= cfg["checkin_min"] and not busy and not cd and budget_left > 0
                  and (cap is None or self.entries_today(led, now) < cap)):
                allowed = [s for s in b["watchlist"] if not bd[s]["blocked"]]
                allowed_s = [s for s in b["watchlist"] if not bs[s]["blocked"]] if bs else []
                if allowed or allowed_s:
                    ask = ("checkin", allowed, allowed_s)
                    d = {"action": "ask_ai", "symbol": (allowed or allowed_s)[0], "k": "ask", "g": f"定時檢查：沒有信號，把數字交給 GPT-6.3 看看"}
            if d is None:
                n_all = len((r.get("signal") or {}).get("all") or [])
                best = max(b["watchlist"], key=lambda s: sum(1 for x in bd[s]["signal"] if x["met"] and not x.get("any")))
                got = sum(1 for x in bd[best]["signal"] if x["met"] and not x.get("any"))
                miss = next((x["text"] for x in bd[best]["signal"] if not x["met"] and not x.get("any")), None)
                d = {"action": "no_trade", "symbol": best, "k": "wait",
                     "g": f"沒有幣亮信號；最接近的是 {best}（{got}/{n_all} 條成立{'，差：' + miss if miss else ''}），不交易"}
        paper.mark(led, now, snap["symbols"])
        led["curve_marked"] = (led.get("curve_marked") or [])[-2000:] + [{"ts": now.isoformat(), "equity": led["equity_marked"]}]
        paper.save(lp, led)

        sym0 = d["symbol"]
        inds = A.rule_inds(r)
        ev = {"ts": now.isoformat(), "bot": b["id"], "market": "crypto", "type": "decision",
              "action": d["action"], "symbol": sym0, "text": d["g"], "plain": {"k": d["k"], "g": d["g"]},
              "factors_used": A.factors_used(inds), "vetoes_hit": [x["text"] for x in bd.get(sym0, {}).get("vetoes", []) if x["hit"]],
              "readings": {i: bd[sym0]["v"].get(i) for i in inds} if sym0 in bd else {},
              "signal": [{"text": x["text"], "met": x["met"]} for x in bd.get(sym0, {}).get("signal", [])],
              "brain": "astra", "ref": ref}
        if d.get("side"):
            ev["side"] = d["side"]
        if bs:
            ev["short_signal"] = [{"text": x["text"], "met": x["met"]} for x in bs.get(sym0, {}).get("signal", [])]
            ev["short_vetoes_hit"] = [x["text"] for x in bs.get(sym0, {}).get("vetoes", []) if x["hit"]]
        last = self.last_emit.get(b["id"]) or {}
        quiet = not last or (now - datetime.fromisoformat(last["ts"])).total_seconds() >= QUIET_MIN * 60
        if fill or ask or d["k"] in ("block", "exit") or d["k"] != last.get("k") or quiet:
            self.emit(ev)
        if fill:
            self.emit(self.fill_event(b, fill, d["g"], "pass" if d["k"] == "pass" else "exit", now))
        if ask:
            self.ask_ai(b, ask[0], ask[1], bd, led, now, ref, ask[2], bs)
        brd = lambda board: {s: {"lit": x["lit"], "blocked": x["blocked"], "signal": [y["text"] + (" ✓" if y["met"] else " ✗") for y in x["signal"]],
                                 "vetoes": [y["note"] for y in x["vetoes"] if y["hit"]]} for s, x in board.items()}
        out = {"action": d["action"], "symbol": sym0, "k": d["k"], "g": d["g"], "outcome": self.outcome(ev), "board": brd(bd)}
        if bs:
            out["board_short"] = brd(bs)
        return out

    def rule_entry(self, b, led, lp, s, side, snap, v, now, ref, label):
        """Open a position straight from a lit signal (astra_rules.ai.direct_on_signal): same stop/target, gate and costs."""
        rs = A.side_rules(b["astra_rules"], side)
        q = snap["symbols"].get(s) or {}
        verb = "做空" if side == "short" else "買入"
        if not q.get("bid") or not q.get("ask"):
            return None, {"action": "no_trade", "symbol": s, "k": "block", "g": f"{label}亮了，但抓不到報價，沒成交"}
        entry_est = q["bid"] * (1 - paper.PAPER["slippage_bps"] / 1e4) if side == "short" else q["ask"] * (1 + paper.PAPER["slippage_bps"] / 1e4)
        stop, target, sp = A.stop_target(rs, entry_est, v, side)
        gt = paper.gate(led, b, self.risk, q, stop, now, "crypto", len(led["positions"]), side=side)
        if not gt["ok"]:
            bad = [c for c in gt["checks"] if not c["ok"]]
            return None, {"action": "no_trade", "symbol": s, "k": "block", "g": f"{label}亮了，但風控擋下：{bad[0]['text']}"}
        fid = self.fill_id(b)
        fill = paper.open_position(led, now, s, gt, stop, target, {"file": rel(lp), "key": fid}, side, self.risk)
        led["positions"][-1].update(trail=(rs.get("exit") or {}).get("trail"), peak=gt["entry"], stop_pct=sp)
        if side == "short":
            fr = (((self.last_ind.get("crypto") or {}).get("symbols") or {}).get(s) or {}).get("funding_rate")
            led["positions"][-1]["last_funding_rate"] = fr / 100 if fr is not None else None
        fill["event_id"], fill["decision_ref"], fill["size_pct"] = fid, ref, 100
        g = (f"{label}亮了，禁止條件都沒亮，照規則直接{verb} {s}"
             f"（停損 {stop:,.6g}{f'、目標 {target:,.6g}' if target else ''}；示範設定：信號亮就成交，不問 GPT-6.3）")
        return fill, {"action": fill["action"], "side": side, "symbol": s, "k": "pass", "g": g}

    def fill_event(self, b, fill, text, k, now, **extra):
        ev = {"ts": now.isoformat(), "bot": b["id"], "market": b.get("market", "crypto"), "type": "fill", "action": fill["action"],
              "side": fill.get("side", "long"), "symbol": fill["symbol"], "price": fill["price"], "quantity": fill["quantity"],
              "pnl": fill["pnl"], "text": text, "plain": {"k": k, "g": text}, "ref": fill["ref"]}
        for f in ("funding", "liq_price", "stop", "target"):
            if fill.get(f) is not None:
                ev[f] = fill[f]
        ev.update(extra)
        return ev

    def situation(self, b, trigger, allowed, bd, led, now, allowed_short=None, bs=None):
        r = b["astra_rules"]
        cfg = self.ai_cfg(b)
        pos = (led["positions"] or [None])[0]
        inds = A.rule_inds(r) + ["price", "ret_60m", "ret_4h", "ret_24h", "rsi_14", "vol_ratio_30m", "atr_pct_14", "spread_bps"]
        inds = list(dict.fromkeys(inds))
        sit = {"time_utc": now.isoformat(timespec="seconds"), "trigger": "信號亮了" if trigger == "signal" else "定時檢查",
               "race_ends_utc": self.race["ends_at"],
               "account": {"equity_realized": round(led["equity"], 2), "equity_marked": led.get("equity_marked"),
                           "realized_today": round(paper.realized_today(led, now, "crypto"), 2),
                           "entries_last_24h": self.entries_today(led, now)},
               "risk_fixed": {"max_loss_per_trade_u": self.risk["max_loss_per_trade_usdt"], "max_daily_loss_u": self.risk["max_daily_loss_usdt"],
                              "max_position_pct_of_equity": self.risk["max_position_pct"]},
               "allowed_buy": allowed, "size_pct_range": cfg["size"], "may_close_early": cfg["may_close_early"],
               "symbols": {}}
        if bs:
            sit["allowed_short"] = allowed_short or []
            sit["short_note"] = "做空是模擬永續合約 1 倍（不加槓桿）：價格跌才賺，漲就虧，每 8 小時結算一次資金費率"
        if pos:
            px = bd.get(pos["symbol"], {}).get("v", {}).get("price")
            short = paper.side_of(pos) == "short"
            sit["position"] = {"symbol": pos["symbol"], "entry": round(pos["entry"], 6), "stop": pos.get("stop"), "target": pos.get("target"),
                               "held_min": round(paper.held_minutes(pos, now)),
                               "unrealized_pct": round((1 - px / pos["entry"] if short else px / pos["entry"] - 1) * 100, 3) if px else None}
            if bs:
                sit["position"]["side"] = "short" if short else "long"
                if short:
                    sit["position"]["funding_paid_u"] = round(pos.get("funding") or 0.0, 4)
        show = [pos["symbol"]] if pos else list(dict.fromkeys((allowed or []) + (allowed_short or []))) or b["watchlist"]
        for s in show:
            x = bd[s]
            sit["symbols"][s] = {"signal_lit": x["lit"], "signal_checks": [y["text"] + (" 成立" if y["met"] else " 不成立") for y in x["signal"]],
                                 "vetoes_hit": [y["note"] for y in x["vetoes"] if y["hit"]],
                                 "indicators": {i: x["v"].get(i) for i in inds}}
            if bs:
                y = bs[s]
                sit["symbols"][s].update(short_signal_lit=y["lit"],
                                         short_signal_checks=[z["text"] + (" 成立" if z["met"] else " 不成立") for z in y["signal"]],
                                         short_vetoes_hit=[z["note"] for z in y["vetoes"] if z["hit"]])
        return sit

    def ask_ai(self, b, trigger, allowed, bd, led, now, ref, allowed_short=None, bs=None):
        sit = self.situation(b, trigger, allowed, bd, led, now, allowed_short, bs)
        prompt = A.build_prompt(b, b["astra_rules"], sit)
        cid = f"{b['id']}-ai-{now.strftime('%Y%m%d-%H%M%S')}"
        meta = {"id": cid, "trigger": trigger, "ts": now.isoformat(),
                "symbol": (allowed or allowed_short or [None])[0] or (sit.get("position") or {}).get("symbol"),
                "allowed": allowed, "situation": sit, "ref": ref, "prompt_chars": len(prompt)}
        if bs:
            meta["allowed_short"] = allowed_short or []
        st = self.stats(b)
        st["calls"] += 1
        st["last_at"] = now.isoformat()
        self.state.setdefault("pending_ai", {})[b["id"]] = {k: meta[k] for k in ("id", "trigger", "ts", "symbol", "ref")}
        self.save_state()
        if is_web(b):     # the owner's own model only; the schema is the one the site owner's call gets
            call = lambda bb, pr, to: self.web_ai(bb, pr, to, schema=A.schema_for(bb["astra_rules"]))
        else:
            call = self.ai_call
        if self.sync_ai:
            fut = _Done(call(b, prompt, self.ai_timeout))
        else:
            fut = self.pool.submit(call, b, prompt, self.ai_timeout)
        self.pending[b["id"]] = {"future": fut, "meta": meta, "prompt": prompt}

    def collect_ai(self, now=None):
        for bid in list(self.pending):
            p = self.pending[bid]
            if not p["future"].done():
                continue
            del self.pending[bid]
            try:
                rec = p["future"].result()
            except Exception as e:  # noqa: BLE001
                rec = {"ok": False, "error": f"{type(e).__name__}: {e}", "kind": "error", "duration_s": None, "usage": None}
            self.handle_ai(next(b for b in self.bots if b["id"] == bid), p, rec, now or datetime.now(timezone.utc))

    def handle_ai(self, b, p, rec, now):
        meta, r = p["meta"], b["astra_rules"]
        st = self.stats(b)
        u = rec.get("usage") or {}
        for k in ("input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens"):
            st[k] += int(u.get(k) or 0)
        dur = rec.get("duration_s") or 0
        st["seconds"] = round(st["seconds"] + dur, 1)
        st["max_seconds"] = max(st["max_seconds"], dur)
        a = rec.get("answer")
        good, why = (A.check_answer(a, meta["situation"], r) if rec.get("ok") else (False, ""))
        aimeta = {"call_id": meta["id"], "trigger": meta["trigger"], "duration_s": rec.get("duration_s"),
                  "tokens": {k: u.get(k) for k in ("input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens")} if u else None,
                  "model": rec.get("model"), "effort": rec.get("effort")}
        log = {"ts": now.isoformat(), "bot": b["id"], **aimeta, "asked_at": meta["ts"], "ok": bool(rec.get("ok") and good),
               "error": rec.get("error") or (why or None), "kind": rec.get("kind") or (None if good else "bad_answer"),
               "answer": a, "prompt_chars": meta["prompt_chars"], "allowed": meta["allowed"], "allowed_short": meta.get("allowed_short"),
               "rate_limits": rec.get("rate_limits"), "event_types": rec.get("event_types")}
        with open(self.data / "ai_calls.jsonl", "a") as fh:
            fh.write(json.dumps(log, ensure_ascii=False) + "\n")
        aref = {"file": rel(self.data / "ai_calls.jsonl"), "key": meta["id"]}
        self.state.get("pending_ai", {}).pop(b["id"], None)
        sym = meta["symbol"]
        base = {"ts": now.isoformat(), "bot": b["id"], "market": "crypto", "type": "decision", "brain": "astra"}
        if not (rec.get("ok") and good):
            label = ("格式不對或越權：" + why if rec.get("ok") else
                     rec.get("error") if is_web(b) and rec.get("kind") in WEB_KINDS else A.classify(rec.get("error"))[1])
            st["no_decision"] += 1
            kind = log["kind"]
            st["by_kind"][kind] = st["by_kind"].get(kind, 0) + 1
            g = f"GPT-6.3 這次沒有給出決策（{label}），記成沒有決策，不補"
            self.emit({**base, "action": "no_decision", "symbol": sym, "text": g, "plain": {"k": "no_decision", "g": g},
                       "ai": {**aimeta, "error": log["error"]}, "ref": aref})
            self.save_state()
            return
        st["ok"] += 1
        aimeta.update(decision=a["decision"], reason_plain=(a.get("reason_plain") or "")[:400], size_pct=a.get("size_pct"),
                      indicators_used=[i for i in a.get("indicators_used") or [] if i in I.NAMES])
        fu = A.factors_used(aimeta["indicators_used"])
        lp = self.ledger_path(b)
        led = paper.load(lp, b)
        pos = (led["positions"] or [None])[0]
        reason = aimeta["reason_plain"]
        dec = a["decision"]
        if dec in ("skip", "hold"):
            k = "ai_skip" if dec == "skip" else "hold"
            g = (f"GPT-6.3 決定不{'做' if r.get('short') else '買'}：{reason}" if dec == "skip" else f"GPT-6.3 決定繼續拿著：{reason}")
            self.emit({**base, "action": "no_trade" if dec == "skip" else "hold", "symbol": a.get("symbol") or sym, "text": g,
                       "plain": {"k": k, "g": g}, "factors_used": fu, "ai": aimeta, "ref": aref})
            self.save_state()
            return
        s = a["symbol"]
        try:
            q = (self.quotes("crypto", [s]) or {}).get(s) or {}
        except Exception:  # noqa: BLE001
            q = {}
        if dec == "close":
            verb = "回補" if pos and paper.side_of(pos) == "short" else "賣"
            if not pos or pos["symbol"] != s:
                g = f"GPT-6.3 想{verb} {s}，但持倉已經被停損或規則出場了"
                self.emit({**base, "action": "no_trade", "symbol": s, "text": g, "plain": {"k": "hold", "g": g}, "ai": aimeta, "ref": aref})
            elif not paper.exit_quote(pos, q):
                g = f"GPT-6.3 決定{verb} {s}，但這次抓不到報價，沒成交，交給規則和下次檢查"
                self.emit({**base, "action": "hold", "side": paper.side_of(pos), "symbol": s, "text": g, "plain": {"k": "hold", "g": g},
                           "ai": aimeta, "ref": aref})
            else:
                fid = self.fill_id(b)
                fill = paper.close(led, now, pos, q.get("bid"), q.get("ask"), "ai_close", {"file": rel(lp), "key": fid})
                fill["event_id"], fill["decision_ref"] = fid, aref
                self.remark(led, now, {s: q})
                paper.save(lp, led)
                g = f"GPT-6.3 決定提早{verb} {s}：{reason}"
                self.emit({**base, "action": fill["action"], "side": fill["side"], "symbol": s, "text": g, "plain": {"k": "exit", "g": g},
                           "factors_used": fu, "ai": aimeta, "ref": aref})
                self.emit({**self.fill_event(b, fill, g, "exit", now), "brain": "astra"})
            self.save_state()
            return
        # ---- buy / short: re-check everything on the newest numbers, then the hard risk gate ----
        side = "short" if dec == "short" else "long"
        rs = A.side_rules(r, side)
        verb = "空" if side == "short" else "買"
        ind = self.last_ind.get("crypto") or {"symbols": {}, "market": {}}
        v = I.view(ind, s)
        hits = [x for x in A.vetoes(rs, v) if x["hit"]]
        blocked = None
        if b["id"] in self.resting:
            blocked = "這個交易員已經被移出陣容在休息"
        elif pos:
            blocked = "手上已經有持倉"
        elif hits:
            blocked = f"等 AI 回覆的這段時間，禁止條件亮了：{hits[0]['note']}"
        elif not q.get("bid") or not q.get("ask"):
            blocked = "抓不到最新報價，無法模擬成交"
        g0, gt = None, None
        if not blocked:
            if side == "short":
                entry_est = q["bid"] * (1 - paper.PAPER["slippage_bps"] / 1e4)
            else:
                entry_est = q["ask"] * (1 + paper.PAPER["slippage_bps"] / 1e4)
            stop, target, sp = A.stop_target(rs, entry_est, v, side)
            gt = paper.gate(led, b, self.risk, q, stop, now, "crypto", len(led["positions"]), side=side)
            if not gt["ok"]:
                bad = [c for c in gt["checks"] if not c["ok"]]
                blocked = "風控擋下：" + bad[0]["text"]
            else:
                f = float(a["size_pct"]) / 100
                gt["qty"] *= f
                gt["planned_loss"] = (gt["planned_loss"] or 0) * f
                if gt["qty"] * gt["entry"] < paper.PAPER["min_notional"]:
                    blocked = "風控擋下：金額太小"
                else:
                    g0 = gt
        if blocked:
            g = f"GPT-6.3 決定{verb} {s}（{reason}），但{blocked}，沒成交"
            self.emit({**base, "action": "no_trade", "side": side, "symbol": s, "text": g, "plain": {"k": "block", "g": g},
                       "factors_used": fu, "ai": aimeta, "checks": gt["checks"] if gt else None, "ref": aref})
            self.save_state()
            return
        fid = self.fill_id(b)
        fill = paper.open_position(led, now, s, g0, stop, target, {"file": rel(lp), "key": fid}, side, self.risk)
        tr = (rs.get("exit") or {}).get("trail")
        led["positions"][-1].update(trail=tr, peak=g0["entry"], stop_pct=sp, ai_call=meta["id"])
        if side == "short":
            led["positions"][-1]["last_funding_rate"] = (((self.last_ind.get("crypto") or {}).get("symbols") or {}).get(s) or {}).get("funding_rate")
            if led["positions"][-1]["last_funding_rate"] is not None:
                led["positions"][-1]["last_funding_rate"] /= 100     # indicators keep it in % per 8 h
        fill["event_id"], fill["decision_ref"], fill["size_pct"] = fid, aref, a["size_pct"]
        self.remark(led, now, {s: q})
        paper.save(lp, led)
        g = (f"GPT-6.3 決定做空 {s}（模擬永續合約 1 倍），用最大倉位的 {float(a['size_pct']):.0f}%：{reason}" if side == "short"
             else f"GPT-6.3 決定買 {s}，用最大倉位的 {float(a['size_pct']):.0f}%：{reason}")
        self.emit({**base, "action": fill["action"], "side": side, "symbol": s, "text": g, "plain": {"k": "pass", "g": g}, "factors_used": fu,
                   "ai": aimeta, "checks": g0["checks"], "stop": stop, "target": target, "ref": aref})
        self.emit({**self.fill_event(b, fill, g, "pass", now), "brain": "astra"})
        self.save_state()

    # ---------- stop monitor ----------
    def watch_stops(self, now):
        for mk in self.markets:
            held = []
            for b in self.bots:
                if b.get("market", "us") != mk:
                    continue
                led = paper.load(self.ledger_path(b), b)
                for p in led["positions"]:
                    if p.get("stop") or p.get("target") or p.get("trail") or p.get("liq_price"):
                        held.append((b, led, p))
            if not held:
                continue
            try:
                q = self.quotes(mk, sorted({p["symbol"] for _, _, p in held}))
            except Exception:  # noqa: BLE001 - the next full tick will try again
                continue
            for b, led, p in held:
                x = q.get(p["symbol"]) or {}
                bid = x.get("bid")
                why = None
                if paper.side_of(p) == "short":
                    why = self.short_exit(b, led, p, x.get("ask"))
                elif bid and p.get("stop") and bid <= p["stop"]:
                    why = ("stop", f"{p['symbol']} 跌到停損 {p['stop']:,.4g}，照規則賣出")
                elif bid and p.get("target") and bid >= p["target"]:
                    why = ("target", f"{p['symbol']} 漲到目標 {p['target']:,.4g}，照規則賣出")
                elif bid and p.get("trail"):
                    t = p["trail"]
                    if bid > (p.get("peak") or 0):
                        p["peak"] = bid
                        paper.save(self.ledger_path(b), led)
                    if p["peak"] >= p["entry"] * (1 + t["activate_pct"] / 100) and bid <= p["peak"] * (1 - t["giveback_pct"] / 100):
                        why = ("trail", f"{p['symbol']} 從最高 {p['peak']:,.4g} 回落 {t['giveback_pct']}%，移動停損賣出")
                if not why:
                    continue
                run = self.data / "runs" / now.strftime("%Y-%m-%d") / f"{now.strftime('%H%M%S')}_{mk}_stop.json"
                wr(run, {"market": mk, "ts": now.isoformat(), "kind": "stop_monitor", "quotes": q, "bot": b["id"], "reason": why[0]})
                fid = self.fill_id(b)
                fill = paper.close(led, now, p, bid, x.get("ask"), why[0], {"file": rel(self.ledger_path(b)), "key": fid})
                fill["event_id"] = fid
                self.remark(led, now, q)
                paper.save(self.ledger_path(b), led)
                ref = {"file": rel(run)}
                self.emit({"ts": now.isoformat(), "bot": b["id"], "market": mk, "type": "decision", "action": fill["action"],
                           "side": fill["side"], "symbol": p["symbol"], "text": why[1], "plain": {"k": "exit", "g": why[1]},
                           "factors_used": [], "ref": ref})
                self.emit(self.fill_event(b, fill, why[1], "exit", now))
        self.mark_all(now)
        self.save_state()

    def mark_all(self, now):
        """Between ticks: re-mark every ledger at the latest quotes so the money curves move with the market."""
        for mk in self.markets:
            if mk != "crypto":
                continue
            bots = [b for b in self.bots if b.get("market", "us") == mk and b["id"] not in self.resting]
            leds = {b["id"]: paper.load(self.ledger_path(b), b) for b in bots}
            syms = sorted({p["symbol"] for led in leds.values() for p in led["positions"]})
            if not syms:
                continue
            try:
                q = self.quotes(mk, syms) or {}
            except Exception:  # noqa: BLE001 - no quote, no point: the curve skips it
                continue
            if not q:
                continue
            for b in bots:
                led = leds[b["id"]]
                if not led["positions"] or not led["curve"]:
                    continue
                paper.mark(led, now, q)
                led["curve_marked"] = (led.get("curve_marked") or [])[-2000:] + [{"ts": now.isoformat(), "equity": led["equity_marked"]}]
                paper.save(self.ledger_path(b), led)

    def short_exit(self, b, led, p, ask):
        """Stop / liquidation / target / trailing stop for a short, on the ask (what buying back costs)."""
        if not ask:
            return None
        s = p["symbol"]
        if p.get("liq_price") and ask >= p["liq_price"]:
            return ("liquidation", f"{s} 漲到強平價 {p['liq_price']:,.4g}，空單被強制平倉")
        if p.get("stop") and ask >= p["stop"]:
            return ("stop", f"{s} 漲到停損 {p['stop']:,.4g}，照規則回補空單")
        if p.get("target") and ask <= p["target"]:
            return ("target", f"{s} 跌到目標 {p['target']:,.4g}，照規則回補空單")
        t = p.get("trail")
        if t:
            if ask < (p.get("peak") or 1e18):       # for a short "peak" is the best (lowest) price seen
                p["peak"] = ask
                paper.save(self.ledger_path(b), led)
            if p["peak"] <= p["entry"] * (1 - t["activate_pct"] / 100) and ask >= p["peak"] * (1 + t["giveback_pct"] / 100):
                return ("trail", f"{s} 從最低 {p['peak']:,.4g} 反彈 {t['giveback_pct']}%，移動停損回補空單")
        return None

    @staticmethod
    def remark(led, now, quotes):
        """Re-mark right after a close, so the marked equity and curve never lag a settled trade."""
        paper.mark(led, now, quotes)
        led["curve_marked"] = (led.get("curve_marked") or [])[-2000:] + [{"ts": now.isoformat(), "equity": led["equity_marked"]}]

    def finish(self, now, note="比賽結束"):
        for bid, p in list(self.pending.items()):
            g = "比賽結束時 GPT-6.3 還在想，這次決策沒用上"
            self.emit({"ts": now.isoformat(), "bot": bid, "market": "crypto", "type": "decision", "action": "no_decision",
                       "symbol": p["meta"]["symbol"], "text": g, "plain": {"k": "no_decision", "g": g},
                       "ai": {"call_id": p["meta"]["id"], "error": "race_end"}, "ref": p["meta"]["ref"]})
        self.pending.clear()
        self.state["pending_ai"] = {}
        self.pool.shutdown(wait=False, cancel_futures=True)
        late = (now - datetime.fromisoformat(self.race["ends_at"])).total_seconds() / 60
        if late > 2 * self.interval / 60:
            self.race["finished_late_min"] = round(late)
            note += f"（比原定晚了 {late:.0f} 分鐘才收盤：那段時間比賽程式沒在跑，例如電腦睡著）"
        unsettled = []
        for b in self.bots:
            led = paper.load(self.ledger_path(b), b)
            if not led["positions"]:
                continue
            q = {}
            for i in range(3):     # a dropped connection at the very end must not decide the result: try a few times
                try:
                    q = self.quotes(b.get("market", "us"), [p["symbol"] for p in led["positions"]]) or {}
                except Exception:  # noqa: BLE001
                    q = {}
                if all(paper.exit_quote(p, q.get(p["symbol"])) for p in led["positions"]):
                    break
                if self.retry_wait:
                    time.sleep(self.retry_wait)
            for p in list(led["positions"]):
                x = q.get(p["symbol"]) or {}
                if not paper.exit_quote(p, x):
                    unsettled.append({"bot": b["id"], "symbol": p["symbol"], "mark_px": p.get("mark_px"), "mark_at": p.get("mark_at")})
                    g = (f"{note}，但抓不到 {p['symbol']} 的價格，這筆持倉沒有平倉結算；"
                         + (f"帳面用最後一次抓到的價格 {p['mark_px']:,.6g}（{p['mark_at'][:16].replace('T', ' ')} UTC）估值，不是成交價"
                            if p.get("mark_px") else "從來沒抓到它的報價，帳面無法估值"))
                    self.emit({"ts": now.isoformat(), "bot": b["id"], "market": b.get("market", "us"), "type": "decision",
                               "action": "unsettled", "symbol": p["symbol"], "text": g, "plain": {"k": "unsettled", "g": g},
                               "mark_px": p.get("mark_px"), "mark_at": p.get("mark_at"), "ref": {"file": rel(self.ledger_path(b))}})
                    continue
                fid = self.fill_id(b)
                fill = paper.close(led, now, p, x.get("bid"), x.get("ask"), "race_end", {"file": rel(self.ledger_path(b)), "key": fid})
                fill["event_id"] = fid
                g = f"{note}，{'回補空單' if fill['side'] == 'short' else '賣出'} {p['symbol']} 結算"
                self.emit({**self.fill_event(b, fill, g, "exit", now), "market": b.get("market", "us")})
            self.remark(led, now, q)
            paper.save(self.ledger_path(b), led)
        if unsettled:
            self.race["unsettled"] = unsettled
        self.race["status"] = "finished"
        self.race["finished_at"] = now.isoformat()
        wr(self.data / "race.json", self.race)
        self.heartbeat(now, "finished", note)
        self.save_state()


class _Done:
    """A finished 'future' for synchronous AI calls (tests)."""
    def __init__(self, v):
        self.v = v

    def done(self):
        return True

    def result(self):
        return self.v


def archive_old(data):
    race = rd(data / "race.json")
    if not race:
        return None
    dest = data / "archive" / race["id"]
    dest.mkdir(parents=True, exist_ok=True)
    for name in ("race.json", "events.jsonl", "state.json", "heartbeat.json", "ledgers", "runs", "ai_calls.jsonl"):
        p = data / name
        if p.exists():
            shutil.move(str(p), str(dest / name))
    return dest


def cmd_run(a):
    if not EQUITY_RANGE[0] <= a.start_equity <= EQUITY_RANGE[1]:
        raise SystemExit(f"--start-equity 要在 {EQUITY_RANGE[0]}–{EQUITY_RANGE[1]} U 之間")
    data = (ROOT / a.data).resolve() if not Path(a.data).is_absolute() else Path(a.data)
    data.relative_to(ROOT / "data")      # the race only ever writes under data/
    data.mkdir(parents=True, exist_ok=True)
    markets = a.markets.split(",")
    old = rd(data / "race.json")
    if old and (a.new or old.get("status") != "running"):
        print("舊比賽已封存到", archive_old(data))
    cur = rd(data / "race.json")
    if cur and cur.get("status") == "running" and not a.new:
        # resuming: exactly the traders already in this race (newer ones join only through the lineup or the web page)
        bots = load_bots(markets, cur.get("bots") or [])
    else:
        bots = load_bots(markets, a.bots.split(",") if a.bots else None)
        picked = []
        for mk in markets:
            mine = [b for b in bots if b.get("market", "us") == mk]
            act = read_lineup(data, mk)
            if act is None:
                pool = [b for b in mine if not is_bench(b) and b.get("source") != "web"]
            else:
                by = {b["id"]: b for b in mine}
                pool = [by[i] for i in act if i in by and not is_bench(by[i])]
            if len(pool) > MAX_ACTIVE:
                print(f"{mk}：陣容超過 {MAX_ACTIVE} 個，只帶前 {MAX_ACTIVE} 個")
            picked += [b for b in mine if is_bench(b)] + pool[:MAX_ACTIVE]
        bots = picked
    if not bots:
        sys.exit("沒有找到這個市場的 bot")
    if a.rules:
        if data == (ROOT / "data").resolve():
            sys.exit("--rules 只給測試用，不能寫到正式的 data/")
        over = rd(ROOT / a.rules if not Path(a.rules).is_absolute() else a.rules)
        for b in bots:
            if b["id"] in (over or {}).get("bots", {}):
                b["astra_rules"] = over["bots"][b["id"]]
    for b in bots:
        if b.get("astra_rules"):
            errs = A.validate(b["astra_rules"])
            if errs:
                sys.exit(f"{b['id']} 的規則有問題：" + "；".join(errs))
    if not a.no_caffeinate:
        try:   # keep the Mac awake while this process lives (lid closed on battery can still sleep)
            subprocess.Popen(["caffeinate", "-dims", "-w", str(os.getpid())])
            print("已啟動 caffeinate：程式跑著的時候 Mac 不會睡著")
        except OSError as e:
            print("caffeinate 沒啟動：", e)
    race = Race(data, markets, bots, a.interval, a.stop_check, a.hours, a.backend, ai_timeout=a.ai_timeout,
                race_id=a.race_id or None, start_equity=a.start_equity)
    print(f"比賽 {race.race['id']}：{','.join(markets)}，{len(bots)} 個 bot，到 {race.race['ends_at']} 結束，寫到 {rel(data)}")
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: STOP.update(flag=True))
    ends = datetime.fromisoformat(race.race["ends_at"])
    next_tick = time.time()
    while not STOP["flag"]:
        now = datetime.now(timezone.utc)
        if now >= ends:
            race.finish(now)
            print("比賽結束")
            return
        race.collect_ai(now)
        if time.time() >= next_tick:
            race.tick(now)
            race.heartbeat(now, "running")
            print(now.astimezone().strftime("%H:%M:%S"), "tick ok")
            if a.once:
                return
            next_tick += a.interval
        else:
            race.watch_stops(now)
        time.sleep(max(1, min(a.stop_check if not race.pending else 2, next_tick - time.time())))
    race.pool.shutdown(wait=False, cancel_futures=True)
    race.heartbeat(datetime.now(timezone.utc), "stopped", "手動停止，持倉保留，重新執行會接著跑")
    print("已停止（持倉保留）")


def cmd_finish(a):
    """End a running race now: positions closed at market, race marked finished (early). The race program must be stopped first."""
    data = (ROOT / a.data).resolve() if not Path(a.data).is_absolute() else Path(a.data)
    data.relative_to(ROOT / "data")
    cur = rd(data / "race.json")
    if not cur or cur.get("status") != "running":
        sys.exit("這個資料夾沒有進行中的比賽")
    hb = rd(data / "heartbeat.json", {}) or {}
    if hb.get("status") == "running" and not a.force:
        age = (datetime.now(timezone.utc) - datetime.fromisoformat(hb["ts"])).total_seconds()
        if age < 2 * int(cur.get("interval_s") or 300):
            sys.exit("比賽程式看起來還在跑，先停掉它（kill $(cat data/race_run.pid)），或加 --force")
    markets = cur.get("markets") or ["crypto"]
    bots = load_bots(markets, cur.get("bots") or [])
    now = datetime.now(timezone.utc)
    race = Race(data, markets, bots, int(cur.get("interval_s") or 300), 60, 0, "codex", now=now)
    note = a.note or "比賽提前結束"
    race.race.update(finished_early=True, planned_ends_at=race.race["ends_at"], ends_at=now.isoformat(), early_note=note)
    race.finish(now, note)
    print(f"{race.race['id']} 已結束：{note}（原定 {race.race['planned_ends_at']}）")


def cmd_install(a):
    src = Path(a.rules) if Path(a.rules).is_absolute() else ROOT / a.rules
    rules = rd(src)
    if not rules or "bots" not in rules:
        sys.exit("讀不到 rules.json 或格式不對")
    for bid, r in rules["bots"].items():
        errs = A.validate(r)
        if errs:
            sys.exit(f"{bid} 的規則有問題，沒有寫入：" + "；".join(errs))
    for bid, r in rules["bots"].items():
        p = ROOT / "bots" / bid / "bot.json"
        b = rd(p)
        if not b:
            sys.exit(f"找不到 bots/{bid}/bot.json")
        b["astra_rules"] = r
        b["astra_rules_source"] = {"file": rel(src), "designed_by": rules.get("designed_by"), "installed_at": datetime.now(timezone.utc).isoformat()}
        b["brain"] = "hybrid"
        p.write_text(json.dumps(b, ensure_ascii=False) + "\n")
        print("寫入", rel(p))


def cmd_prompts(_):
    meta = {f["id"]: f for f in rd(ROOT / "config" / "factors.json", {}).get("factors", [])}
    risk = rd(ROOT / "config" / "risk.json", {})
    for b in load_bots(["us", "crypto"]):
        if brain.rules_of(b).get("benchmark"):
            continue
        if b.get("astra_rules"):
            head = (f"<!-- 由 tools/race.py prompts 產生。前半段是 GPT-6.3 Astra 寫的交易員指令（bots/{b['id']}/bot.json 的 astra_rules.trader_brief），"
                    f"後半段是程式固定附上的格式說明；比賽中信號亮了，程式把這段加上當時算好的數字送給 GPT-6.3。 -->\n\n")
            body = A.build_prompt(b, b["astra_rules"], {"說明": "（比賽中這裡會放當時的時間、帳戶、持倉、信號、禁止條件和指標數字）"})
            (ROOT / "bots" / b["id"] / "prompt.md").write_text(head + body + "\n")
            print("寫入", f"bots/{b['id']}/prompt.md")
            continue
        head = (f"<!-- 由 tools/race.py prompts 依 bots/{b['id']}/bot.json 產生。brain=hybrid 時，規則和禁止條件都過了，"
                f"才把這段原文加上當次讀數送給 AI 確認；brain=rules 時不呼叫 AI。目前 brain={b.get('brain', 'rules')}。 -->\n\n")
        (ROOT / "bots" / b["id"] / "prompt.md").write_text(head + brain.build_prompt(b, meta, risk) + "\n")
        print("寫入", f"bots/{b['id']}/prompt.md")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--markets", default="crypto")
    r.add_argument("--bots", default="")
    r.add_argument("--hours", type=float, default=24)
    r.add_argument("--interval", type=int, default=300)
    r.add_argument("--stop-check", type=int, default=60)
    r.add_argument("--data", default="data")
    r.add_argument("--backend", default="codex", choices=["codex", "api"])
    r.add_argument("--once", action="store_true")
    r.add_argument("--new", action="store_true", help="封存目前的比賽，開新的一場")
    r.add_argument("--rules", default="", help="測試用：用這個 rules.json 取代 bot.json 的 astra_rules（不能寫到 data/）")
    r.add_argument("--ai-timeout", type=int, default=180)
    r.add_argument("--no-caffeinate", action="store_true")
    r.add_argument("--race-id", default="", help="新比賽的編號（不填就用開跑時間）")
    r.add_argument("--start-equity", type=int, default=BASE_EQUITY,
                   help=f"這場每個交易員的本金（U，{EQUITY_RANGE[0]}–{EQUITY_RANGE[1]}），單筆和單日虧損上限照比例縮放；只在開新場時有用")
    r.set_defaults(fn=cmd_run)
    fi = sub.add_parser("finish", help="提前結束進行中的比賽：持倉照市價平倉結算（比賽程式要先停掉）")
    fi.add_argument("--data", default="data")
    fi.add_argument("--note", default="")
    fi.add_argument("--force", action="store_true")
    fi.set_defaults(fn=cmd_finish)
    ir = sub.add_parser("install-rules", help="把 GPT-6.3 Astra 的 rules.json 加進 bot.json（只加欄位）")
    ir.add_argument("rules")
    ir.set_defaults(fn=cmd_install)
    sub.add_parser("prompts").set_defaults(fn=cmd_prompts)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
