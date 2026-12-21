"""Minimal OpenAI Responses API client (stdlib only) with a hard budget lock.

The API key is read from .env inside this process only. It is never printed,
logged, or written anywhere else.
"""
import base64
import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPEND = ROOT / "data" / "spend.json"
API_URL = "https://api.openai.com/v1/responses"
# USD per 1M tokens, from OpenAI's GPT-6.3 Astra launch post (2026-12-11).
PRICE = {"input": 8.0, "cached_input": 0.40, "output": 40.0}


class BudgetExceeded(RuntimeError):
    pass


def load_env():
    env = {}
    path = ROOT / ".env"
    if path.exists():
        for line in path.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    for k in ("OPENAI_API_KEY", "OPENAI_MODEL", "BUDGET_USD"):
        if os.environ.get(k):
            env[k] = os.environ[k]
    return env


def key_present():
    return bool(load_env().get("OPENAI_API_KEY"))


def spent():
    try:
        return json.loads(SPEND.read_text()).get("usd", 0.0)
    except (OSError, json.JSONDecodeError):
        return 0.0


def record_spend(usage, purpose):
    cached = (usage.get("input_tokens_details") or {}).get("cached_tokens", 0)
    fresh = usage.get("input_tokens", 0) - cached
    out = usage.get("output_tokens", 0)
    cost = (fresh * PRICE["input"] + cached * PRICE["cached_input"] + out * PRICE["output"]) / 1e6
    data = {"usd": 0.0, "calls": []}
    try:
        data = json.loads(SPEND.read_text())
    except (OSError, json.JSONDecodeError):
        pass
    data["usd"] = round(data.get("usd", 0.0) + cost, 6)
    data.setdefault("calls", []).append({
        "ts": datetime.now(timezone.utc).isoformat(), "purpose": purpose,
        "input": usage.get("input_tokens", 0), "cached": cached, "output": out, "usd": round(cost, 6),
    })
    SPEND.parent.mkdir(parents=True, exist_ok=True)
    SPEND.write_text(json.dumps(data, ensure_ascii=False, indent=1))
    return cost


def image_part(path):
    raw = Path(path).read_bytes()
    mime = "image/jpeg" if raw[:3] == b"\xff\xd8\xff" else "image/png"
    b64 = base64.b64encode(raw).decode()
    return {"type": "input_image", "image_url": f"data:{mime};base64,{b64}"}


def ask(instructions, content, purpose, effort="medium", schema=None, timeout=600):
    """Send one request. `content` is a list of input parts (text/image)."""
    env = load_env()
    key = env.get("OPENAI_API_KEY")
    if not key:
        raise RuntimeError("OPENAI_API_KEY 还没填在 .env")
    budget = float(env.get("BUDGET_USD") or 30)
    if spent() >= budget:
        raise BudgetExceeded(f"已花 {spent():.2f} 美元，达到上限 {budget} 美元，停止调用")
    body = {
        "model": env.get("OPENAI_MODEL") or "gpt-6.3-astra",
        "instructions": instructions,
        "input": [{"role": "user", "content": content}],
        "reasoning": {"effort": effort},
    }
    if schema:
        body["text"] = {"format": {"type": "json_schema", "name": schema["name"], "schema": schema["schema"], "strict": True}}
    req = urllib.request.Request(API_URL, data=json.dumps(body).encode(), method="POST", headers={
        "Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read())
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:800]
        raise RuntimeError(f"API HTTP {e.code}: {detail}") from None
    cost = record_spend(data.get("usage") or {}, purpose)
    text = "".join(
        part.get("text", "")
        for item in data.get("output", []) if item.get("type") == "message"
        for part in item.get("content", []) if part.get("type") == "output_text"
    )
    return {"model": data.get("model"), "text": text, "usage": data.get("usage"), "cost_usd": cost}
