"""How a bot decides. Two modes, set per bot in bot.json "brain":

  rules   Score every symbol from its factors (signal x weight), check the
          vetoes, buy the best one that clears the bar. No AI call. Same input,
          same answer, so anyone can re-run it from the run file.
  hybrid  Same scoring and vetoes first. Only when a buy survives them is the
          AI asked to confirm it and to set stop/target. The AI can say no; it
          can never skip a veto or the risk gate. Backend "codex" (ChatGPT plan
          via Codex CLI) or "api" (OpenAI API, budget-locked in astra_client).

Exits are always rule-based: stop, target, signal fades, max hold, close of
the US session. Fast exits should never wait on an AI call.
"""
import json
import subprocess
import tempfile
from pathlib import Path

from . import factors as F
from .paper import held_minutes, us_session

ROOT = Path(__file__).resolve().parent.parent
CODEX = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
DEFAULT_RULES = {"buy_score": 0.35, "exit_score": -0.15, "min_coverage": 0.6, "stop_pct": 1.0,
                 "reward_risk": 2.0, "max_hold_min": 240, "flatten_us_min": 15}


def rules_of(bot):
    return {**DEFAULT_RULES, **(bot.get("rules") or {})}


def score(bot, table):
    """Weighted mean of the signals that have data. Returns (score, coverage, parts)."""
    w = bot.get("factors") or {}
    tot = sum(v for v in w.values() if v)
    have = [(f, v, table[f]) for f, v in w.items() if v and table.get(f, {}).get("status") == "ok"]
    cov = sum(v for _, v, _ in have) / tot if tot else 0
    if not have:
        return None, cov, []
    s = sum(v * t["s"] for _, v, t in have) / sum(v for _, v, _ in have)
    parts = [{"id": f, "w": v, "s": t["s"], "text": t["text"]} for f, v, t in have]
    return round(s, 3), round(cov, 3), parts


def vetoes(bot, table):
    out = []
    for f in bot.get("vetoes") or []:
        hit, note = F.veto_check(f, table[f])
        out.append({"id": f, "hit": hit, "note": note, "checked": table[f]["status"] == "ok" or hit})
    return out


def names(ids, meta):
    return "、".join(meta.get(i, {}).get("name", i) for i in ids)


def decide(bot, tables, ledger, snap, now, meta):
    """Return a decision dict. tables = {symbol: {factor_id: reading}}."""
    R = rules_of(bot)
    market = bot.get("market", "us")
    pos = (ledger["positions"] or [None])[0]
    scored = {}
    for s, t in tables.items():
        sc, cov, parts = score(bot, t)
        scored[s] = {"symbol": s, "score": sc, "coverage": cov, "parts": parts, "vetoes": vetoes(bot, t)}

    # ---- benchmark: buy once, hold to the end ----
    if R.get("benchmark"):
        s = bot["watchlist"][0]
        if pos:
            return {"action": "hold", "symbol": s, "k": "hold", "g": f"拿著 {s}，對照組不做任何決定", "scored": scored}
        if ledger["fills"]:
            return {"action": "no_trade", "symbol": s, "k": "hold", "g": "對照組已經買過又賣掉，不再買", "scored": scored}
        return {"action": "open_long", "symbol": s, "k": "pass", "stop": None, "target": None,
                "g": f"比賽開始，買入 {s} 拿到結束（對照組）", "scored": scored, "used": [], "vetoes": []}

    # ---- holding: rule exits ----
    if pos and pos.get("side") == "short":
        s = pos["symbol"]
        ask = (snap["symbols"].get(s) or {}).get("ask")
        sc = scored.get(s, {}).get("score")
        why = None
        if ask and pos.get("stop") and ask >= pos["stop"]:
            why = ("stop", f"{s} 漲到停損 {pos['stop']:,.4g}，照規則回補空單")
        elif ask and pos.get("target") and ask <= pos["target"]:
            why = ("target", f"{s} 跌到目標 {pos['target']:,.4g}，照規則回補空單")
        elif sc is not None and sc >= -R["exit_score"]:
            why = ("signal", f"{s} 分數回到 {sc:+.2f}（高於 {-R['exit_score']:+.2f}），做空的理由不在了，回補")
        elif held_minutes(pos, now) >= R["max_hold_min"]:
            why = ("time", f"{s} 空了 {R['max_hold_min']} 分鐘還沒到目標，時間到回補")
        if why:
            return {"action": "close", "symbol": s, "reason": why[0], "k": "exit", "g": why[1], "scored": scored,
                    "used": scored.get(s, {}).get("parts", [])}
        return {"action": "hold", "symbol": s, "k": "hold",
                "g": f"空著 {s}，分數 {sc:+.2f}，還沒到停損或目標" if sc is not None else f"空著 {s}，還沒到停損或目標",
                "scored": scored, "used": scored.get(s, {}).get("parts", [])}
    if pos:
        s = pos["symbol"]
        sym = snap["symbols"].get(s) or {}
        bid = sym.get("bid")
        sc = scored.get(s, {}).get("score")
        why = None
        if bid and pos.get("stop") and bid <= pos["stop"]:
            why = ("stop", f"{s} 跌到停損 {pos['stop']:,.4g}，照規則賣出")
        elif bid and pos.get("target") and bid >= pos["target"]:
            why = ("target", f"{s} 漲到目標 {pos['target']:,.4g}，照規則賣出")
        elif sc is not None and sc <= R["exit_score"]:
            why = ("signal", f"{s} 分數掉到 {sc:+.2f}（低於 {R['exit_score']:+.2f}），理由不在了，賣出")
        elif held_minutes(pos, now) >= R["max_hold_min"]:
            why = ("time", f"{s} 拿了 {R['max_hold_min']} 分鐘還沒到目標，時間到賣出")
        elif market == "us":
            is_open, to_close = us_session(now)
            if not is_open or to_close <= R["flatten_us_min"]:
                why = ("flatten", f"快收盤了，不留隔夜，賣出 {s}")
        if why:
            return {"action": "close", "symbol": s, "reason": why[0], "k": "exit", "g": why[1], "scored": scored,
                    "used": scored.get(s, {}).get("parts", [])}
        return {"action": "hold", "symbol": s, "k": "hold",
                "g": f"拿著 {s}，分數 {sc:+.2f}，還沒到停損或目標" if sc is not None else f"拿著 {s}，還沒到停損或目標",
                "scored": scored, "used": scored.get(s, {}).get("parts", [])}

    # ---- flat: look for an entry ----
    ranked = sorted((v for v in scored.values() if v["score"] is not None), key=lambda v: -v["score"])
    if not ranked:
        why = list(dict.fromkeys(r["text"] for r in (tables.get(bot["watchlist"][0]) or {}).values()
                                 if r.get("status") != "ok" and r.get("text")))
        return {"action": "no_trade", "symbol": bot["watchlist"][0], "k": "nodata", "scored": scored,
                "g": "這次所有幣/股票都沒有可用的因子數據，不交易" + ("：" + "；".join(why[:3]) if why else "")}
    top = ranked[0]
    thin = [v for v in ranked if v["coverage"] < R["min_coverage"]]
    cands = [v for v in ranked if v["score"] >= R["buy_score"] and v["coverage"] >= R["min_coverage"]]
    if not cands and "short" in (bot.get("sides") or ["long"]) and market == "crypto":
        # mirror of the buy rule: a score at or below minus the buy line is a reason to short
        shorts = [v for v in reversed(ranked) if v["score"] <= -R["buy_score"] and v["coverage"] >= R["min_coverage"]]
        for c in shorts:
            if [v for v in c["vetoes"] if v["hit"]]:
                continue
            last = snap["symbols"][c["symbol"]]["last"]
            return {"action": "open_short", "symbol": c["symbol"], "k": "pass", "score": c["score"],
                    "stop": last * (1 + R["stop_pct"] / 100), "target": last * (1 - R["stop_pct"] * R["reward_risk"] / 100),
                    "scored": scored, "used": c["parts"], "vetoes": c["vetoes"],
                    "g": f"{c['symbol']} 分數 {c['score']:+.2f}，低於做空線 {-R['buy_score']:+.2f}，禁止條件都沒亮 → 做空（模擬永續合約 1 倍）"}
    if not cands:
        why = f"最好的是 {top['symbol']}，分數 {top['score']:+.2f}，沒到買入線 {R['buy_score']:+.2f}，不交易"
        if top["coverage"] < R["min_coverage"]:
            why = f"{top['symbol']} 有數據的因子只佔 {top['coverage'] * 100:.0f}% 權重（要 {R['min_coverage'] * 100:.0f}%），數據不夠，不交易"
        return {"action": "no_trade", "symbol": top["symbol"], "k": "wait", "g": why, "scored": scored,
                "used": top["parts"], "vetoes": top["vetoes"], "score": top["score"]}
    for c in cands:
        hits = [v for v in c["vetoes"] if v["hit"]]
        if hits:
            continue
        last = snap["symbols"][c["symbol"]]["last"]
        stop = last * (1 - R["stop_pct"] / 100)
        target = last * (1 + R["stop_pct"] * R["reward_risk"] / 100)
        return {"action": "open_long", "symbol": c["symbol"], "k": "pass", "score": c["score"],
                "stop": stop, "target": target, "scored": scored, "used": c["parts"], "vetoes": c["vetoes"],
                "g": f"{c['symbol']} 分數 {c['score']:+.2f}，過了買入線 {R['buy_score']:+.2f}，禁止條件都沒亮 → 買入"}
    c = cands[0]
    hits = [v for v in c["vetoes"] if v["hit"]]
    return {"action": "no_trade", "symbol": c["symbol"], "k": "block", "score": c["score"], "scored": scored,
            "used": c["parts"], "vetoes": c["vetoes"],
            "g": f"{c['symbol']} 分數 {c['score']:+.2f} 本來夠買，但「{names([h['id'] for h in hits], meta)}」亮了：{hits[0]['note']}，不交易"}


# ---------- AI confirm (hybrid) ----------
SCHEMA = {"name": "entry_review", "schema": {
    "type": "object", "additionalProperties": False,
    "required": ["decision", "factors_used", "reason_plain", "stop_pct", "reward_risk"],
    "properties": {
        "decision": {"type": "string", "enum": ["buy", "skip"]},
        "factors_used": {"type": "array", "items": {"type": "string"}},
        "reason_plain": {"type": "string"},
        "stop_pct": {"type": "number"},
        "reward_risk": {"type": "number"},
    }}}


def build_prompt(bot, meta, risk):
    R = rules_of(bot)
    fl = "\n".join(f"- {meta[f]['name']}（{f}，權重 {w}）：{meta[f].get('plain') or meta[f].get('short')}" for f, w in (bot.get("factors") or {}).items())
    vl = "\n".join(f"- {meta[f]['name']}（{f}）：{meta[f].get('short')}" for f in bot.get("vetoes") or [])
    return f"""你是 ASTRA ARENA 裡的「{bot.get('name_hant') or bot['name']}」交易員，只做模擬交易（paper trading），沒有真錢，也沒有任何下單權限。
你的風格：{(bot.get('card') or {}).get('summary') or bot.get('style')}

程式已經先做完兩件事：
1. 用下面的因子替每個標的打分（訊號 −1 到 +1，乘上權重取平均），這個標的分數 ≥ {R['buy_score']}。
2. 檢查了下面的禁止條件，全部沒亮。

你看的因子：
{fl}

禁止條件（程式已檢查，你不能推翻）：
{vl}

你的工作：根據下面這次的因子讀數，決定要不要買這一筆，並設定停損和報酬風險比。
- decision：buy 或 skip。拿不準就 skip。
- factors_used：你真正依據的因子 id。
- reason_plain：一到兩句白話中文，讓完全不懂交易的觀眾看得懂，不要用英文縮寫以外的術語。
- stop_pct：停損距離（買入價往下幾 %），0.3 到 3 之間。
- reward_risk：目標是停損距離的幾倍，至少 {R['reward_risk']}。

倉位大小、單筆最多虧 {risk['max_loss_per_trade_usdt']} U、單日最多虧 {risk['max_daily_loss_usdt']} U、點差上限，這些由風控程式決定，你改不了。
只回 JSON，不要其他文字。"""


def ask_ai(bot, prompt, payload, backend="codex", timeout=240):
    body = prompt + "\n\n這次的讀數：\n" + json.dumps(payload, ensure_ascii=False, indent=1)
    if backend == "api":
        from .astra_client import ask
        res = ask(prompt, [{"type": "input_text", "text": json.dumps(payload, ensure_ascii=False)}],
                  purpose=f"race:{bot['id']}", effort=bot.get("effort") or "medium", schema=SCHEMA)
        return json.loads(res["text"])
    with tempfile.TemporaryDirectory() as d:
        sp, out = Path(d) / "schema.json", Path(d) / "last.json"
        sp.write_text(json.dumps(SCHEMA["schema"]))
        cmd = [CODEX, "exec", "--skip-git-repo-check", "-s", "read-only", "-C", d, "-m", bot.get("model") or "gpt-6.3-astra",
               "-c", f'model_reasoning_effort="{bot.get("effort") or "medium"}"', "--output-schema", str(sp), "-o", str(out), body]
        subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout, check=True)
        return json.loads(out.read_text())


class NoDecision(Exception):
    """The AI gave no usable answer (timeout, quota, bad format). Message is plain Chinese for the event log."""


def confirm(bot, d, tables, meta, risk, snap, backend, asker=ask_ai):
    """Ask the AI about a buy that already passed scoring and vetoes. Any failure = no trade."""
    s = d["symbol"]
    payload = {"symbol": s, "price": snap["symbols"][s]["last"], "score": d["score"],
               "factors": {f: {"text": r["text"], "signal": r["s"], "status": r["status"]} for f, r in tables[s].items()}}
    try:
        a = asker(bot, build_prompt(bot, meta, risk), payload, backend)
    except NoDecision as e:
        return {**d, "action": "no_trade", "k": "no_decision", "ai": {"error": str(e)},
                "g": f"{s} 過了規則，但 GPT-6.3 這次沒有給出決策（{e}），記成沒有決策，不交易"}
    except Exception as e:  # noqa: BLE001 - any AI failure means "don't trade"
        return {**d, "action": "no_trade", "k": "block", "ai": {"error": type(e).__name__},
                "g": f"{s} 過了規則，但 AI 沒有正常回覆（{type(e).__name__}），這次不交易"}
    used = [f for f in a.get("factors_used") or [] if f in tables[s]]
    ai = {"decision": a.get("decision"), "factors_used": used, "reason_plain": a.get("reason_plain", "")[:300]}
    if a.get("decision") != "buy":
        return {**d, "action": "no_trade", "k": "block", "ai": ai, "g": f"規則說可以買 {s}，AI 判斷不買：{ai['reason_plain']}"}
    R = rules_of(bot)
    sp = min(3.0, max(0.3, float(a.get("stop_pct") or R["stop_pct"])))
    rr = max(R["reward_risk"], float(a.get("reward_risk") or R["reward_risk"]))
    last = snap["symbols"][s]["last"]
    return {**d, "ai": {**ai, "stop_pct": sp, "reward_risk": rr}, "stop": last * (1 - sp / 100), "target": last * (1 + sp * rr / 100),
            "g": f"{s} 過了規則，AI 也同意：{ai['reason_plain']}"}
