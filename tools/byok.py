"""Viewers' own model keys ("bring your own key") for web traders that ask AI.

2026-12-17, design note. A web trader (source=web) never
asks the site owner's model (tools/race.py locks that); if it wants AI it asks its owner's model with its owner's key.

How a key is kept:
  * the key itself lives only in the macOS login keychain (service "astra-arena-byok", account = the owner's uid),
    written through `security -i` on stdin so it never appears in a command line or the process list;
  * <data>/accounts/byok.json keeps only what the page may show: service, model, last 4 characters, when saved;
  * <data>/accounts/byok_use.json: when the race last used it and the last error (written by the race engine);
  * nothing here logs, prints or returns a key; error text from a provider is cut short and any copy of the key
    in it is masked.
Calls go only to the fixed addresses in PROVIDERS (no user-supplied URL). Paper trading only: the model is asked
"buy or skip" for a simulated order; no key here can place a real order.
"""
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SERVICE = "astra-arena-byok"
PROVIDERS = {
    "openai":     {"name": "OpenAI",          "base": "https://api.openai.com/v1",                                "style": "openai"},
    "anthropic":  {"name": "Anthropic Claude", "base": "https://api.anthropic.com/v1",                            "style": "anthropic"},
    "gemini":     {"name": "Google Gemini",   "base": "https://generativelanguage.googleapis.com/v1beta/openai",  "style": "openai"},
    "deepseek":   {"name": "DeepSeek",        "base": "https://api.deepseek.com/v1",                              "style": "openai"},
    "openrouter": {"name": "OpenRouter",      "base": "https://openrouter.ai/api/v1",                             "style": "openai"},
}
KEY_RE = re.compile(r"^[A-Za-z0-9_\-.:]{20,300}$")
UID_RE = re.compile(r"^[A-Za-z0-9_\-]{4,80}$")
MODEL_RE = re.compile(r"^[A-Za-z0-9_\-.:/@]{1,120}$")
SKIP_MODEL = re.compile(r"embed|tts|whisper|dall-e|davinci|babbage|moderation|image|audio|realtime|transcribe|search|computer-use|aqa|imagen|veo|-vision-preview", re.I)
LOCK = threading.Lock()


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ---------- keychain (the only place a key is stored) ----------
def _kc_set(uid, key):
    if not (UID_RE.match(uid) and KEY_RE.match(key)):
        raise ValueError("bad uid or key")
    r = subprocess.run(["/usr/bin/security", "-i"], input=f"add-generic-password -s {SERVICE} -a {uid} -w {key} -U\n",
                       capture_output=True, text=True, timeout=20)
    if r.returncode or _kc_get(uid) != key:
        raise RuntimeError("鑰匙圈存不進去")


def _kc_get(uid):
    if not UID_RE.match(uid or ""):
        return None
    r = subprocess.run(["/usr/bin/security", "find-generic-password", "-s", SERVICE, "-a", uid, "-w"],
                       capture_output=True, text=True, timeout=20)
    return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else None


def _kc_del(uid):
    if UID_RE.match(uid or ""):
        subprocess.run(["/usr/bin/security", "delete-generic-password", "-s", SERVICE, "-a", uid],
                       capture_output=True, text=True, timeout=20)


# ---------- the page-safe record ----------
def _read(path):
    try:
        return json.loads(Path(path).read_text())
    except Exception:   # noqa: BLE001
        return {}


def _write(path, data):
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")
    os.chmod(tmp, 0o600)
    tmp.replace(p)


def status(folder, uid):
    """What the page may show about this account's key, or None. Never the key."""
    rec = _read(Path(folder) / "byok.json").get(uid)
    if not rec:
        return None
    use = _read(Path(folder) / "byok_use.json").get(uid) or {}
    p = PROVIDERS.get(rec.get("provider"), {})
    return {"provider": rec.get("provider"), "provider_name": p.get("name", rec.get("provider")), "model": rec.get("model"),
            "last4": rec.get("last4"), "saved_at": rec.get("saved_at"),
            "last_used_at": use.get("last_used_at"), "last_error": use.get("last_error"), "calls": use.get("calls", 0)}


def has_key(folder, uid):
    return bool(uid and status(folder, uid) and _kc_get(uid))


def delete(folder, uid):
    with LOCK:
        _kc_del(uid)
        d = _read(Path(folder) / "byok.json")
        d.pop(uid, None)
        _write(Path(folder) / "byok.json", d)


def providers():
    return [{"id": k, "name": v["name"]} for k, v in PROVIDERS.items()]


# ---------- talking to a provider ----------
def _mask(text, key):
    t = str(text or "")
    if key:
        t = t.replace(key, "***")
    t = re.sub(r"(sk-|sk-ant-|sk-or-|AIza)[A-Za-z0-9_\-]{6,}", r"\1***", t)
    return t[:240]


def _http(method, url, key, provider, body=None, timeout=30):
    h = {"Content-Type": "application/json", "User-Agent": "astra-arena/1"}
    if PROVIDERS[provider]["style"] == "anthropic":
        h.update({"x-api-key": key, "anthropic-version": "2023-06-01"})
    else:
        h["Authorization"] = "Bearer " + key
    req = urllib.request.Request(url, method=method, headers=h, data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode() or "{}")
        except Exception:   # noqa: BLE001
            msg = {}
        return e.code, msg
    except Exception as e:   # noqa: BLE001
        return 0, {"error": {"message": type(e).__name__}}


def _why(code, body, key):
    err = (body or {}).get("error")
    msg = err.get("message") if isinstance(err, dict) else err
    plain = {401: "API key 不對或已經被撤銷", 403: "這把 key 沒有權限", 402: "這個帳號沒有餘額", 404: "找不到這個模型",
             429: "額度或速率用完了（到服務商那邊看餘額和上限）", 0: "連不上服務商"}.get(code, f"服務商回了 {code}")
    return plain + (f"：{_mask(msg, key)}" if msg and code not in (0,) else "")


def check(provider, key):
    """Try the key (a free call: list models). Returns (models, error)."""
    if provider not in PROVIDERS:
        return None, "不支援這個服務商"
    key = (key or "").strip()
    if not KEY_RE.match(key):
        return None, "這看起來不像一把 API key（不能有空白，長度 20–300）"
    base = PROVIDERS[provider]["base"]
    if provider == "openrouter":   # its model list is public, so check the key itself first
        code, body = _http("GET", base + "/key", key, provider, timeout=20)
        if code != 200:
            return None, _why(code, body, key)
    code, body = _http("GET", base + "/models", key, provider, timeout=20)
    if code != 200:
        return None, _why(code, body, key)
    ids = []
    for m in (body.get("data") or body.get("models") or []):
        mid = str(m.get("id") or m.get("name") or "")
        if mid.startswith("models/"):
            mid = mid[7:]
        if mid and MODEL_RE.match(mid) and not SKIP_MODEL.search(mid):
            ids.append(mid)
    ids = sorted(set(ids))[:400]
    if not ids:
        return None, "這把 key 看得到的模型裡，沒有能拿來對話的"
    return ids, None


def save(folder, uid, provider, key, model):
    """Check the key again, make sure the model is one it can use, then keep it. Returns (status, error)."""
    key = (key or "").strip()
    if not UID_RE.match(uid or ""):
        return None, "先登入"
    if not MODEL_RE.match(model or ""):
        return None, "先選一個模型"
    models, why = check(provider, key)
    if why:
        return None, why
    if model not in models:
        return None, "這把 key 用不了這個模型"
    with LOCK:
        _kc_set(uid, key)
        d = _read(Path(folder) / "byok.json")
        d[uid] = {"provider": provider, "model": model, "last4": key[-4:], "saved_at": _now()}
        _write(Path(folder) / "byok.json", d)
    return status(folder, uid), None


def _ask(provider, key, model, instructions, content, timeout):
    """One question. Returns (text, usage, error)."""
    base = PROVIDERS[provider]["base"]
    if PROVIDERS[provider]["style"] == "anthropic":
        code, body = _http("POST", base + "/messages", key, provider, timeout=timeout,
                           body={"model": model, "max_tokens": 800, "system": instructions, "messages": [{"role": "user", "content": content}]})
        if code != 200:
            return None, None, _why(code, body, key)
        text = "".join(c.get("text", "") for c in body.get("content") or [] if c.get("type") == "text")
        u = body.get("usage") or {}
        return text, {"input_tokens": u.get("input_tokens"), "output_tokens": u.get("output_tokens")}, None
    msg = {"model": model, "messages": [{"role": "system", "content": instructions}, {"role": "user", "content": content}],
           "response_format": {"type": "json_object"}}
    code, body = _http("POST", base + "/chat/completions", key, provider, body=msg, timeout=timeout)
    if code == 400:   # some models refuse response_format: ask once more without it
        msg.pop("response_format")
        code, body = _http("POST", base + "/chat/completions", key, provider, body=msg, timeout=timeout)
    if code != 200:
        return None, None, _why(code, body, key)
    ch = (body.get("choices") or [{}])[0].get("message") or {}
    u = body.get("usage") or {}
    return ch.get("content") or "", {"input_tokens": u.get("prompt_tokens"), "output_tokens": u.get("completion_tokens")}, None


def _json_in(text):
    t = str(text or "")
    a, z = t.find("{"), t.rfind("}")
    if a < 0 or z <= a:
        return None
    try:
        v = json.loads(t[a:z + 1])
        return v if isinstance(v, dict) else None
    except ValueError:
        return None


def make_caller(data_dir):
    """For tools/race.py: a confirm_call(b, body, timeout, schema=None) that asks the trader's OWNER's model with the
    owner's own key. Same record shape as core/astra_rules.ask_codex: ok, answer, error, kind, usage, duration_s, model."""
    folder = Path(data_dir) / "accounts"
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from accounts import Accounts   # noqa: E402
    acc = Accounts(folder)

    def confirm_call(b, body, timeout=120, schema=None):
        t0 = time.time()
        rec = {"ok": False, "answer": None, "error": None, "kind": None, "usage": None, "model": None, "effort": None, "duration_s": 0}
        uid = acc.owner_of(b.get("id"))
        st = status(folder, uid) if uid else None
        key = _kc_get(uid) if st else None
        if not key:
            rec.update(kind="no_key", error="這個交易員的主人沒有填自己的 API key，這一輪不問 AI")
            return rec
        rec["model"] = f"{st['provider']}:{st['model']}"
        instr = ("你是紙面交易比賽裡一個交易員的確認員（Demo 資金，不會真的下單）。只回一個 JSON 物件，不要多寫別的字。"
                 + (" 這個 JSON 要符合這個 JSON Schema：" + json.dumps(schema, ensure_ascii=False) if schema else ""))
        text, usage, why = _ask(st["provider"], key, st["model"], instr, body, max(10, min(int(timeout or 120), 180)))
        rec["duration_s"] = round(time.time() - t0, 1)
        rec["usage"] = usage
        if why:
            rec.update(kind="provider_error", error=why)
        else:
            a = _json_in(text)
            if a is None:
                rec.update(kind="bad_answer", error="模型回的不是 JSON")
            else:
                rec.update(ok=True, answer=a)
        with LOCK:
            d = _read(folder / "byok_use.json")
            u = d.get(uid) or {}
            u.update(last_used_at=_now(), last_error=None if rec["ok"] else rec["error"], calls=int(u.get("calls", 0)) + 1)
            d[uid] = u
            _write(folder / "byok_use.json", d)
        return rec

    return confirm_call
