"""Rules written by GPT-6.3 Astra, and the AI decision call during the race.

Split of work (fixed before the race):
  - Astra (before the race) wrote each bot's signal / vetoes / exits as numbers
    in bot.json "astra_rules" (copied from data/design/crypto_strategy/rules.json).
  - The program (every 5 min) computes indicators and evaluates those rules.
    No AI involved, same input → same answer.
  - GPT-6.3 (when a signal lights, or at a check-in) decides buy / skip /
    close and how much, from the numbers the program computed. A timeout, a
    bad answer or an exhausted quota is recorded as "沒有決策" and never
    filled in later.
  - The risk gate in core/paper.py has the last word. Nothing here can change it.

Short side (optional): astra_rules may carry a "short" block with its own
signal / vetoes / exit, same format as the long side; a stop pct means price
going UP that far, a take profit means price going DOWN. Without that block a
bot never shorts. Cooldown, 24 h entry cap, AI budget and size range are shared.
"""
import json
import subprocess
import tempfile
import time
from pathlib import Path

from .indicators import NAMES, FACTOR_OF

CODEX = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
OPS = {">": lambda a, b: a > b, ">=": lambda a, b: a >= b, "<": lambda a, b: a < b, "<=": lambda a, b: a <= b}


# ---------- validation ----------
def check_cond(c, where):
    errs = []
    if c.get("ind") not in NAMES:
        errs.append(f"{where}: 不認得的指標 {c.get('ind')}")
    if c.get("op") not in OPS:
        errs.append(f"{where}: 不認得的比較 {c.get('op')}")
    if "ref" in c:
        if c["ref"] not in NAMES:
            errs.append(f"{where}: 不認得的指標 {c['ref']}")
    elif not isinstance(c.get("value"), (int, float)):
        errs.append(f"{where}: 缺少數字 value")
    return errs


def side_rules(r, side):
    """The rule set for one side: the top level for long, the "short" block for short (None if absent)."""
    if side != "short":
        return r
    sh = r.get("short")
    if not sh:
        return None
    return {**{k: v for k, v in r.items() if k != "short"}, "signal": sh.get("signal"), "vetoes": sh.get("vetoes"),
            "exit": sh.get("exit")}


def validate(r):
    """List of problems (empty = usable)."""
    errs = validate_side(r)
    if r.get("short") is not None:
        if not isinstance(r["short"], dict):
            errs.append("short 要是物件或不寫")
        else:
            errs += ["short." + e for e in validate_side(side_rules(r, "short"))
                     if not e.startswith(("ai.", "缺少 trader_brief"))]
    return errs


def validate_side(r):
    errs = []
    sig = r.get("signal") or {}
    if not sig.get("all") and not sig.get("any"):
        errs.append("signal 沒有任何條件")
    for i, c in enumerate(sig.get("all") or []):
        errs += check_cond(c, f"signal.all[{i}]")
    for i, c in enumerate(sig.get("any") or []):
        errs += check_cond(c, f"signal.any[{i}]")
    if sig.get("rank_by") and sig["rank_by"] not in NAMES:
        errs.append(f"rank_by 不認得 {sig['rank_by']}")
    for i, c in enumerate(r.get("vetoes") or []):
        errs += check_cond(c, f"vetoes[{i}]")
        if c.get("if_missing") not in ("block", "ignore"):
            errs.append(f"vetoes[{i}]: if_missing 要是 block 或 ignore")
    ex = r.get("exit") or {}
    st = ex.get("stop") or {}
    if st.get("type") == "pct":
        if not 0.1 <= float(st.get("value") or 0) <= 10:
            errs.append("exit.stop.value 要在 0.1–10 %")
    elif st.get("type") == "atr":
        if not st.get("mult") or st.get("min_pct") is None or st.get("max_pct") is None:
            errs.append("exit.stop atr 要有 mult、min_pct、max_pct")
    else:
        errs.append("exit.stop 一定要設（pct 或 atr）")
    tp = ex.get("take_profit")
    if tp is not None and tp.get("type") not in ("rr", "pct"):
        errs.append("exit.take_profit 要是 rr、pct 或 null")
    for i, c in enumerate(ex.get("exit_when_any") or []):
        errs += check_cond(c, f"exit.exit_when_any[{i}]")
    ai = r.get("ai") or {}
    if int(ai.get("checkin_min") or 0) < 30:
        errs.append("ai.checkin_min 最少 30")
    sz = ai.get("size_pct_of_max") or []
    if len(sz) != 2 or not 0 < sz[0] <= sz[1] <= 100:
        errs.append("ai.size_pct_of_max 要是 [最小, 最大]，0–100")
    if not (r.get("trader_brief") or "").strip():
        errs.append("缺少 trader_brief")
    return errs


# ---------- evaluation ----------
def cond(c, v):
    """(met, a, b). None on either side = not met."""
    a = v.get(c["ind"])
    b = v.get(c["ref"]) if "ref" in c else c.get("value")
    if a is None or b is None:
        return None, a, b
    return OPS[c["op"]](a, b), a, b


def fmt(x):
    if x is None:
        return "沒數據"
    if isinstance(x, float):
        return f"{x:,.4g}" if abs(x) >= 1000 else f"{x:.4g}"
    return str(x)


def cond_text(c, a, b):
    rhs = c["ref"] if "ref" in c else fmt(c["value"])
    return f"{c['ind']} {fmt(a)} {c['op']} {rhs}{'（' + fmt(b) + '）' if 'ref' in c else ''}"


def signal(r, v):
    sig = r.get("signal") or {}
    rows = []
    ok_all = True
    for c in sig.get("all") or []:
        m, a, b = cond(c, v)
        rows.append({"cond": c, "met": bool(m), "a": a, "b": b, "text": cond_text(c, a, b)})
        ok_all = ok_all and bool(m)
    anys = sig.get("any") or []
    ok_any = True
    if anys:
        hits = []
        for c in anys:
            m, a, b = cond(c, v)
            hits.append(bool(m))
            rows.append({"cond": c, "met": bool(m), "a": a, "b": b, "text": cond_text(c, a, b), "any": True})
        ok_any = any(hits)
    return ok_all and ok_any, rows


def vetoes(r, v):
    out = []
    for c in r.get("vetoes") or []:
        m, a, b = cond(c, v)
        hit = (c.get("if_missing") == "block") if m is None else m
        note = c.get("plain") or cond_text(c, a, b)
        if m is None:
            note += "（沒數據，" + ("照規則擋下" if hit else "這條這次不管") + "）"
        out.append({"cond": c, "hit": bool(hit), "missing": m is None, "a": a, "text": cond_text(c, a, b), "note": note})
    return out


def exits_now(r, v):
    """exit_when_any rows that are met right now."""
    out = []
    for c in (r.get("exit") or {}).get("exit_when_any") or []:
        m, a, b = cond(c, v)
        if m:
            out.append(cond_text(c, a, b))
    return out


def stop_target(r, entry, v, side="long"):
    """(stop, target, stop_pct). For a short the stop is above the entry and the target below."""
    ex = r.get("exit") or {}
    st = ex["stop"]
    if st["type"] == "pct":
        sp = float(st["value"])
    else:
        atr = v.get("atr_pct_14")
        sp = st["min_pct"] if atr is None else min(st["max_pct"], max(st["min_pct"], atr * st["mult"]))
    sgn = -1 if side == "short" else 1
    stop = entry * (1 - sgn * sp / 100)
    tp = ex.get("take_profit")
    target = None
    if tp and tp["type"] == "rr":
        target = entry * (1 + sgn * sp * float(tp["value"]) / 100)
    elif tp and tp["type"] == "pct":
        target = entry * (1 + sgn * float(tp["value"]) / 100)
    return stop, target, sp


def factors_used(inds):
    return list(dict.fromkeys(FACTOR_OF[i] for i in inds if i in FACTOR_OF))


def rule_inds(r):
    out = []
    for rs in (r, side_rules(r, "short")):
        if not rs:
            continue
        s = rs.get("signal") or {}
        for c in [*(s.get("all") or []), *(s.get("any") or []), *(rs.get("vetoes") or []),
                  *((rs.get("exit") or {}).get("exit_when_any") or [])]:
            out += [c["ind"]] + ([c["ref"]] if "ref" in c else [])
        if s.get("rank_by"):
            out.append(s["rank_by"])
    return list(dict.fromkeys(out))


# ---------- the AI decision ----------
SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["decision", "symbol", "size_pct", "reason_plain", "indicators_used"],
    "properties": {
        "decision": {"type": "string", "enum": ["buy", "skip", "hold", "close"]},
        "symbol": {"type": "string"},
        "size_pct": {"type": "number"},
        "reason_plain": {"type": "string"},
        "indicators_used": {"type": "array", "items": {"type": "string"}},
    },
}


def schema_for(r):
    """The JSON schema for this bot: "short" is only a choice when its rules have a short block."""
    sc = json.loads(json.dumps(SCHEMA))
    if r and r.get("short"):
        sc["properties"]["decision"]["enum"] = ["buy", "short", "skip", "hold", "close"]
    return sc


def build_prompt(bot, r, situation):
    ai = r.get("ai") or {}
    lo, hi = ai.get("size_pct_of_max") or [25, 100]
    if r.get("short"):
        kind = "加密貨幣紙面交易（可以買入做多，也可以模擬永續合約 1 倍做空，不加槓桿）"
        no_pos = "buy（只能買 allowed_buy 裡的幣）、short（只能空 allowed_short 裡的幣）或 skip"
        sym = "buy / short / close 的幣"
        size = "buy / short 時填"
    else:
        kind, no_pos, sym, size = ("加密貨幣現貨紙面交易", "buy（只能買 allowed_buy 裡的幣）或 skip",
                                   "buy / close 的幣", "buy 時填")
    return f"""{r['trader_brief'].strip()}

---
以下由比賽程式附上（固定格式，每次都一樣）：
- 你是 ASTRA ARENA 的「{bot.get('name_hant') or bot['name']}」，{kind}，全部虛擬資金，你沒有任何下單權限，只回一個 JSON。
- 不要執行任何指令、不要讀檔、不要上網，直接根據下面的數字回答。
- 數字是程式照你的規則算好的；禁止條件和風控由程式執行，你推翻不了。
- decision：
  - 沒有持倉時：{no_pos}。
  - 有持倉時：hold，或 close（只有 may_close_early 為 true 才能選）。
- symbol：{sym}；skip / hold 填你主要看的那個幣。
- size_pct：{size} {lo}–{hi}（「風控允許的最大倉位」的 %），其他填 0。
- reason_plain：一到兩句繁體中文白話，不懂交易的觀眾也看得懂。
- indicators_used：你真正依據的指標名稱（照下面數字裡的名稱）。

這次的情況：
{json.dumps(situation, ensure_ascii=False, indent=1)}"""


def parse_usage(events):
    """Token usage from `codex exec --json` events (last one that has it)."""
    u = None
    for e in events:
        if isinstance(e, dict):
            if isinstance(e.get("usage"), dict):
                u = e["usage"]
            elif isinstance((e.get("turn") or {}).get("usage"), dict):
                u = e["turn"]["usage"]
    return u


def find_key(obj, key):
    """Last value of `key` anywhere inside nested dicts/lists (Codex event shapes change between versions)."""
    found = None
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k == key:
                found = v
            else:
                x = find_key(v, key)
                found = x if x is not None else found
    elif isinstance(obj, list):
        for v in obj:
            x = find_key(v, key)
            found = x if x is not None else found
    return found


def classify(err):
    e = (err or "").lower()
    if "usage limit" in e or "rate limit" in e or "quota" in e:
        return "quota", "額度用完"
    if "timeout" in e:
        return "timeout", "超時"
    return "error", "沒有正常回覆"


def ask_codex(bot, prompt, timeout=180, model=None, effort=None, schema=None):
    """Run one codex exec. Returns a record: ok, answer, error, kind, duration_s, usage."""
    t0 = time.time()
    rec = {"ok": False, "answer": None, "error": None, "kind": None, "usage": None,
           "model": model or bot.get("model") or "gpt-6.3-astra", "effort": effort or bot.get("effort") or "medium"}
    with tempfile.TemporaryDirectory(prefix="arena-ai-") as d:
        sp, out = Path(d) / "schema.json", Path(d) / "last.json"
        sp.write_text(json.dumps(schema or schema_for(bot.get("astra_rules"))))
        cmd = [CODEX, "exec", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config",
               "-s", "read-only", "-C", d, "-m", rec["model"],
               "-c", f'model_reasoning_effort="{rec["effort"]}"', "-c", 'approval_policy="never"',
               "--json", "--output-schema", str(sp), "-o", str(out), prompt]
        events = []
        try:
            p = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout)
            for line in p.stdout.splitlines():
                try:
                    events.append(json.loads(line))
                except json.JSONDecodeError:
                    pass
            rec["usage"] = parse_usage(events)
            rec["rate_limits"] = find_key(events, "rate_limits")
            rec["event_types"] = sorted({str(e.get("type")) for e in events if isinstance(e, dict)})
            errs = [e.get("message") or (e.get("error") or {}).get("message") for e in events
                    if e.get("type") in ("error", "turn.failed")]
            errs = [x for x in errs if x]
            if errs:
                rec["error"] = errs[-1][:300]
            elif p.returncode != 0:
                rec["error"] = f"exit {p.returncode}: {(p.stderr or '')[-300:]}"
            elif not out.exists() or not out.read_text().strip():
                rec["error"] = "沒有輸出"
            else:
                try:
                    rec["answer"] = json.loads(out.read_text())
                    rec["ok"] = True
                except json.JSONDecodeError:
                    rec["error"] = "格式錯誤：不是 JSON：" + out.read_text()[:200]
        except subprocess.TimeoutExpired:
            rec["error"] = f"timeout {timeout}s"
        except OSError as e:
            rec["error"] = f"{type(e).__name__}: {e}"
    if not rec["ok"]:
        rec["kind"] = classify(rec["error"])[0]
    rec["duration_s"] = round(time.time() - t0, 1)
    return rec


def check_answer(a, situation, r):
    """Validate the AI's JSON against what it was allowed to do. Returns (ok, why)."""
    if not isinstance(a, dict):
        return False, "格式錯誤：不是物件"
    d = a.get("decision")
    held = situation.get("position")
    allowed = situation.get("allowed_buy") or []
    ai = r.get("ai") or {}
    lo, hi = ai.get("size_pct_of_max") or [25, 100]
    if held:
        if d not in ("hold", "close"):
            return False, f"格式錯誤：有持倉時只能 hold / close，回了 {d}"
        if d == "close" and not ai.get("may_close_early"):
            return False, "規則不允許 AI 提早賣"
        return True, ""
    can_short = bool(r.get("short"))
    if d not in (("buy", "short", "skip") if can_short else ("buy", "skip")):
        return False, f"格式錯誤：沒有持倉時只能 {'buy / short / skip' if can_short else 'buy / skip'}，回了 {d}"
    if d == "short":
        shorts = situation.get("allowed_short") or []
        if a.get("symbol") not in shorts:
            return False, f"想空 {a.get('symbol')}，不在這次可空的名單 {shorts} 裡"
    if d == "buy" and a.get("symbol") not in allowed:
        return False, f"想買 {a.get('symbol')}，不在這次可買的名單 {allowed} 裡"
    if d in ("buy", "short"):
        try:
            s = float(a.get("size_pct"))
        except (TypeError, ValueError):
            return False, "格式錯誤：size_pct 不是數字"
        if not lo <= s <= hi:
            return False, f"格式錯誤：size_pct {s} 不在 {lo}–{hi}"
    return True, ""
