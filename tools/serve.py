"""Local read-only server for the God View UI.

Serves ui/ and three endpoints:
  /api/state        bots, ledgers, events, heartbeat (replay + live), and the traders sent from the web page
  /api/races        every race on disk (archived + current), newest first, with final equity per trader
  /api/state?race=  the same state for a finished race, read from data/archive/<id>/
  /api/source       the original record behind a number (allow-listed folders only)
  POST /api/lineup  who runs in a market: at most 10 traders at once -> <data>/lineup.json (the engine reads it each round)
  POST /api/submit  a trader built on the web page -> <data>/submissions/<id>.json (checked; paper only; the engine adds it)
                    needs a signed-in account (email link) or a personal key; the trader is recorded as yours
  Accounts (tools/accounts.py): POST /api/auth/request, GET /auth/verify, POST /api/auth/logout, GET /api/me,
  POST /api/me/keys, POST /api/me/keys/revoke, POST /api/me/rest; Hermes: GET /hermes/SKILL.md, GET /api/factors
Binds to 127.0.0.1 only. Never reads .env or any secrets folder.
"""
import json
import re
import mimetypes
import sys
import ipaddress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent.parent
import os
UI = Path(os.environ["UI_DIR"]).resolve() if os.environ.get("UI_DIR") else ROOT / "ui"
DATA = ROOT / "data"
# The race can be previewed from a sandbox folder: ARENA_DATA=data/sandbox python3 -B tools/serve.py
LIVE = (ROOT / os.environ["ARENA_DATA"]).resolve() if os.environ.get("ARENA_DATA") else DATA
LIVE.relative_to(DATA.resolve())   # never outside data/
# Folders whose files may be shown as "source" for a number.
# An allow-list: only race records. Accounts, submissions, logs and settings under data/ are never served.
SOURCE_DIRS = ("runs", "ledgers")
SOURCE_FILES = ("events.jsonl", "race.json")
PORT = int(os.environ.get("PORT", "8787"))
# The address people open the site at (used in sign-in mails and the Hermes skill). Never taken from the request's Host header.
PUBLIC_URL = (os.environ.get("ARENA_PUBLIC_URL") or f"http://127.0.0.1:{PORT}").rstrip("/")
sys.path.insert(0, str(Path(__file__).resolve().parent))
from accounts import Accounts, mask   # noqa: E402
import byok   # noqa: E402   viewers' own model keys (macOS keychain); see tools/byok.py
ACC = Accounts(LIVE / "accounts", mail_file=ROOT / "mail.env")   # mail.env: RESEND_API_KEY + MAIL_FROM, git-ignored
COOKIE = "aa_s"
# Opened to the internet (ARENA_PUBLIC_URL is not this machine): the whole race's lineup may only be changed by the
# admins listed in ARENA_ADMINS (emails, comma separated, signed in). On this machine alone anyone at the keyboard may.
PUBLIC = not PUBLIC_URL.startswith(("http://127.0.0.1", "http://localhost"))
ADMINS = {e.strip().lower() for e in os.environ.get("ARENA_ADMINS", "").split(",") if e.strip()}
if PUBLIC and ACC.dev_login():
    raise SystemExit("ARENA_DEV_LOGIN=1 would let anyone sign in without an email: never with a public ARENA_PUBLIC_URL")


def read_json(path, default=None):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, json.JSONDecodeError):
        return default


def read_jsonl(path):
    out = []
    try:
        with open(path) as fh:
            for line in fh:
                line = line.strip()
                if line:
                    try:
                        out.append(json.loads(line))
                    except json.JSONDecodeError:
                        pass
    except OSError:
        pass
    return out


_ROUND_CACHE = {}


def count_rounds(race, runs_dir=None):
    """Per-bot round counts for the current race, from data/runs/<UTC date>/*_crypto.json
    (one file per tick). Only ticks with ts >= race.started_at count."""
    from datetime import datetime, timedelta
    if not race or not race.get("started_at"):
        return {}
    try:
        start = datetime.fromisoformat(race["started_at"])
        end = datetime.fromisoformat(race.get("ends_at") or race["started_at"])
    except ValueError:
        return {}
    out = {}
    day, last = start.date(), max(start, end).date() + timedelta(days=1)
    while day <= last:
        for f in sorted(((runs_dir or LIVE / "runs") / day.isoformat()).glob("*_crypto.json")):
            key = (str(f), f.stat().st_mtime)
            run = _ROUND_CACHE.get(key)
            if run is None:
                raw = read_json(f, {})
                run = {"ts": raw.get("ts"),
                       "bots": {b: (v or {}).get("outcome") for b, v in (raw.get("bots") or {}).items()}}
                _ROUND_CACHE[key] = run
            try:
                ts = datetime.fromisoformat(run["ts"])
            except (TypeError, ValueError):
                continue
            if ts < start:
                continue
            for bot, outcome in run["bots"].items():
                r = out.setdefault(bot, {"n": 0})
                r["n"] += 1
                o = outcome or "none"
                r[o] = r.get(o, 0) + 1
        day += timedelta(days=1)
    return out


ARCHIVE = DATA / "archive"
RACE_ID = re.compile(r"^R\d{8}-\d{4}(-\d{1,2})?$")


def race_dir(race_id):
    """data/archive/<id> for a finished race, or None. The id pattern keeps the path inside archive/."""
    if not race_id or not RACE_ID.match(race_id):
        return None
    d = ARCHIVE / race_id
    return d if (d / "race.json").is_file() else None


def risk_limits_at(risk, ts):
    """The three limits in force at time ts (ISO): risk.changed.history lists each earlier set with the time it
    ended ("until"); with no history, changed.from ended at changed.at. None when ts is after the last change."""
    from datetime import datetime
    ch = risk.get("changed") or {}
    hist = ch.get("history") or ([{"until": ch["at"], "limits": ch["from"]}] if ch.get("from") and ch.get("at") else [])
    t = datetime.fromisoformat(ts)
    for h in sorted(hist, key=lambda h: datetime.fromisoformat(h["until"])):
        if t < datetime.fromisoformat(h["until"]):
            return h["limits"]
    return None


def risk_for(race):
    """The limits a race ran under (see risk_limits_at), plus the ones in force now under "current"."""
    risk = read_json(ROOT / "config" / "risk.json", {}) or {}
    keys = ("max_position_pct", "max_loss_per_trade_usdt", "max_daily_loss_usdt")
    try:
        lim = race and race.get("started_at") and risk_limits_at(risk, race["started_at"])
        if lim:
            return {**risk, **lim, "as_of_race": True, "current": {k: risk.get(k) for k in keys}}
    except (TypeError, ValueError, KeyError):
        pass
    return risk


def list_races():
    """Every race on disk, newest first: the archived ones plus the one in data/ (if it is not archived yet)."""
    out, seen = [], set()
    dirs = [d for d in ARCHIVE.glob("R*") if race_dir(d.name)] if ARCHIVE.is_dir() else []
    cur = read_json(LIVE / "race.json")
    for base, race in [(d, read_json(d / "race.json", {})) for d in dirs] + ([(LIVE, cur)] if cur else []):
        if not race or race.get("id") in seen:
            continue
        seen.add(race.get("id"))
        final = {}
        for b in race.get("bots") or [f.stem for f in (base / "ledgers").glob("*.json")]:
            led = read_json(base / "ledgers" / f"{b}.json", {}) or {}
            if led:
                final[b] = {"equity_marked": led.get("equity_marked", led.get("equity")), "fills": len(led.get("fills") or []),
                            "start_equity": led.get("start_equity"), "corrected": bool(led.get("correction"))}
        keys = ("id", "status", "started_at", "ends_at", "finished_at", "finished_early", "planned_ends_at", "early_note",
                "finished_late_min", "unsettled", "corrections", "bots", "interval_s")
        out.append({**{k: race.get(k) for k in keys}, "archived": base != LIVE, "final": final})
    out.sort(key=lambda r: r.get("started_at") or "", reverse=True)
    return out


def build_state(race_id=None):
    arch = race_dir(race_id)
    base = arch or LIVE
    bots = []
    for cfg_path in sorted((ROOT / "bots").glob("*/bot.json")):
        cfg = read_json(cfg_path, {})
        if not cfg:
            continue
        if cfg.get("replay_only"):
            ledger = read_json(DATA / "replay" / "legacy_ledger.json", {})
        else:
            ledger = read_json(base / "ledgers" / f"{cfg['id']}.json", {})
        cfg["ledger"] = ledger or None
        prompt = cfg_path.parent / "prompt.md"
        if prompt.is_file():
            cfg["prompt"] = prompt.read_text()
        bots.append(cfg)
    order = {"legacy_astra": 0, "momentum": 1, "conservative": 2, "baseline": 3,
             "crypto_momentum": 4, "crypto_conservative": 5, "crypto_baseline": 6}
    bots.sort(key=lambda b: order.get(b["id"], 9))
    live_events = read_jsonl(base / "events.jsonl")
    race = read_json(base / "race.json")
    if arch:   # a finished race shows only the traders that ran in it
        ran = set((race or {}).get("bots") or [f.stem for f in (arch / "ledgers").glob("*.json")])
        mk = set((race or {}).get("markets") or ["crypto"])
        bots = [b for b in bots if b.get("replay_only") or b.get("market") not in mk or b["id"] in ran]
    return {
        "mode": "live" if live_events else "replay",
        "risk": risk_for(race),
        "factors": read_json(ROOT / "config" / "factors.json", {}),
        "bots": bots,
        "replay_events": read_jsonl(DATA / "replay" / "legacy_events.jsonl"),
        "replay_plain": read_json(DATA / "replay" / "legacy_plain.json", {}),
        "events": live_events[-500:],
        "heartbeat": read_json(base / "heartbeat.json"),
        "race": race,
        "rounds": count_rounds(race, (arch / "runs") if arch else None),
        "archived": bool(arch),
        "race_plan": read_json(ROOT / "config" / "race_plan.json", {}),
        "spend": read_json(DATA / "spend.json", {"usd": 0}),
    }


def source_allowed(path):
    """True only for race records: <base>/runs/**, <base>/ledgers/**, <base>/events.jsonl, <base>/race.json and data/replay/**,
    where <base> is the live data folder or one archived race. `path` must already be resolved (no .. and no symlinks left)."""
    if path.suffix not in (".json", ".jsonl") or not path.is_file():
        return False
    bases = [LIVE.resolve(), DATA.resolve()]
    arch = ARCHIVE.resolve()
    if path.is_relative_to(arch):
        parts = path.relative_to(arch).parts
        if len(parts) < 2 or not RACE_ID.match(parts[0]):
            return False
        bases = [arch / parts[0]]
    elif path.is_relative_to(DATA.resolve() / "replay"):
        return True
    for base in bases:
        if path.is_relative_to(base):
            parts = path.relative_to(base).parts
            if (len(parts) > 1 and parts[0] in SOURCE_DIRS) or (len(parts) == 1 and parts[0] in SOURCE_FILES):
                return True
    return False


def resolve_source(rel_file):
    if not rel_file or "\0" in rel_file:
        return None
    candidate = (ROOT / rel_file).resolve()
    if source_allowed(candidate):
        return candidate
    # a finished race's run files move to data/archive/<id>/runs/, but its records still say data/runs/...
    if rel_file.startswith("data/runs/") and ARCHIVE.is_dir():
        for d in sorted(ARCHIVE.glob("R*")):
            candidate = (d / "runs" / rel_file[len("data/runs/"):]).resolve()
            if source_allowed(candidate):
                return candidate
    return None


def source_payload(rel_file, key):
    path = resolve_source(rel_file)
    if not path:
        return 404, {"error": "source not available"}
    text = path.read_text(errors="replace")
    snippet = text[:6000]
    if key:
        data = read_json(path)
        found = find_key(data, key)
        if found is not None:
            snippet = json.dumps(found, ensure_ascii=False, indent=1)[:6000]
    return 200, {"file": rel_file, "key": key, "content": snippet}


def find_key(data, key):
    """Return the object whose event_id equals key, or the value stored under key."""
    if isinstance(data, dict):
        if data.get("event_id") == key:
            return data
        if key in data and not isinstance(data[key], (dict, list)):
            return {key: data[key]}
        for v in data.values():
            hit = find_key(v, key)
            if hit is not None:
                return hit
    elif isinstance(data, list):
        for v in data:
            hit = find_key(v, key)
            if hit is not None:
                return hit
    return None


# ---- a trader built on the web page, sent into the race ----
# The page posts its config; we check every field against an allow-list and write it to <data>/submissions/<id>.json.
# Nothing here places an order or runs code: the race engine reads the file and adds the trader (paper only) from its next round.
SUB_MAX_BYTES, SUB_MAX_FILES = 16384, 40
SUB_MAX_WAITING = 3   # waiting traders per account, so one person cannot fill the shared 40
HEX = set("0123456789abcdefABCDEF")


def clean_submission(raw, owner_key_ok=None):
    """Return (config, None) or (None, reason)."""
    if not isinstance(raw, dict):
        return None, "格式不對"
    meta = read_json(ROOT / "config" / "factors.json", {}) or {}
    known = {f["id"] for f in meta.get("factors", [])}
    risk = read_json(ROOT / "config" / "risk.json", {}) or {}
    name = str(raw.get("name_hant") or "").strip()[:16]
    if not name:
        return None, "要取一個名字"
    market = raw.get("market")
    if market not in ("crypto", "us"):
        return None, "市場只能是 crypto 或 us"
    color = str(raw.get("color") or "")
    if not (len(color) == 7 and color[0] == "#" and set(color[1:]) <= HEX):
        color = "#c9b49a"
    fac = raw.get("factors") or {}
    if not isinstance(fac, dict) or not fac:
        return None, "至少要選一個指標"
    factors = {}
    for k, v in fac.items():
        if k not in known or not isinstance(v, (int, float)) or not 0 < v <= 1:
            return None, f"指標 {k} 不認得或佔比不對"
        factors[k] = round(float(v), 4)
    vet, r, card = raw.get("vetoes") or [], raw.get("rules") or {}, raw.get("card") or {}
    if not isinstance(vet, list) or not isinstance(r, dict) or not isinstance(card, dict):
        return None, "格式不對"
    vetoes = [v for v in vet if isinstance(v, str) and v in known][:12]

    def num(k, lo, hi):
        v = r.get(k)
        if not isinstance(v, (int, float)) or not lo <= v <= hi:
            raise ValueError(k)
        return float(v)
    try:
        rules = {"buy_score": num("buy_score", 0.05, 1), "stop_pct": num("stop_pct", 0.2, 10),
                 "reward_risk": num("reward_risk", 0.5, 10), "max_hold_min": int(num("max_hold_min", 10, 1440))}
    except ValueError as e:
        return None, f"出場設定 {e} 超出範圍"
    # 2026-12-17 (design note): a web trader never asks the
    # site owner's model. "Ask AI" needs the trader's owner to have saved their OWN key (tools/byok.py); the race engine
    # calls the model with that key only. Until then such a trader is turned away, not quietly switched to rules.
    if raw.get("brain") == "hybrid" and not (owner_key_ok and owner_key_ok()):
        return None, "要讓 AI 確認買點，先在「我的交易員」填你自己的大模型 API key（網站不用站長的 AI 額度）；不填就把「再問 AI」關掉，只照規則打分"
    sides = ["long"]   # the race engine takes only long for web traders (it rejects anything else)
    slug = "".join(ch if ch.isascii() and ch.isalnum() else "_" for ch in str(raw.get("id") or "").lower()).strip("_")[:32] or "trader"
    return {"id": "web_" + slug, "name_hant": name, "market": market, "color": color, "start_equity": 10000,
            "factors": factors, "vetoes": vetoes, "brain": "hybrid" if raw.get("brain") == "hybrid" else "rules", "sides": sides,
            "rules": rules, "card": {"tagline": str(card.get("tagline") or "")[:40], "summary": str(card.get("summary") or "")[:200]},
            "note": "由網頁送上場，只做紙面交易；從加入那一輪開始算，之前不補", "source": "web"}, None


def google_client_id():
    """The public OAuth client id for "sign in with Google" (not a secret): ARENA_GOOGLE_CLIENT_ID, else config/google.json."""
    cid = os.environ.get("ARENA_GOOGLE_CLIENT_ID") or (read_json(ROOT / "config" / "google.json", {}) or {}).get("client_id") or ""
    return cid if cid.endswith(".apps.googleusercontent.com") else ""


def submit_for(cfg, uid):
    """Save a trader for this account. Checking, saving and recording the owner happen as one step, so sending many at once cannot slip past the cap."""
    with SUB_LOCK:
        waiting = sum((LIVE / "submissions" / f"{t}.json").is_file() for t in ACC.traders_of(uid))
        if waiting >= SUB_MAX_WAITING:
            return None, f"你已經有 {waiting} 個交易員在排隊，等上場後再送新的"
        cfg, why = save_submission(cfg)
        if not why:
            ACC.set_owner(cfg["id"], uid)
        return cfg, why


def save_submission(cfg):
    from datetime import datetime, timezone
    folder = LIVE / "submissions"
    folder.mkdir(parents=True, exist_ok=True)
    if len(list(folder.glob("*.json"))) >= SUB_MAX_FILES:   # waiting ones only; the engine moves handled files to accepted/ or rejected/
        return None, "場上的名額滿了"
    taken = {p.parent.name for p in (ROOT / "bots").glob("*/bot.json")} | {p.stem for p in folder.glob("*.json")}
    base, n = cfg["id"], 2
    while cfg["id"] in taken:
        cfg["id"] = f"{base}_{n}"
        n += 1
    cfg["submitted_at"] = datetime.now(timezone.utc).isoformat()
    (folder / f"{cfg['id']}.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n")
    return cfg, None


AIKEY_TRIES = {}


def aikey_tries(uid, most=8, window=600):
    """Checking a key calls the provider; a few tries per account every 10 minutes is plenty (and keeps this server
    from being used to test other people's keys in bulk)."""
    now = time.time()
    t = [x for x in AIKEY_TRIES.get(uid, []) if now - x < window]
    if len(t) >= most:
        AIKEY_TRIES[uid] = t
        return False
    AIKEY_TRIES[uid] = t + [now]
    return True


LINEUP_MAX = 10   # traders running at once in one market; the baseline is the yardstick and is not counted


def bench_id(bot_id):
    return "baseline" in bot_id


def known_bots(market):
    out = {}
    for p in sorted((ROOT / "bots").glob("*/bot.json")):
        c = read_json(p, {})
        if c and (c.get("market") or "us") == market:
            out[p.parent.name] = c
    return out


def clean_lineup(raw):
    """A lineup is a market and a list of trader ids: each must be a known trader of that market, at most LINEUP_MAX."""
    if not isinstance(raw, dict):
        return None, "格式不對"
    market = raw.get("market")
    if market not in ("crypto", "us"):
        return None, "市場只能是 crypto 或 us"
    ids = raw.get("active")
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        return None, "陣容要是一串交易員 id"
    bots = known_bots(market)
    ids = [i for i in dict.fromkeys(ids) if not bench_id(i)]   # keep order, drop repeats; the baseline always runs
    bad = [i for i in ids if i not in bots]
    if bad:
        return None, f"不認得的交易員：{bad[0]}"
    if len(ids) > LINEUP_MAX:
        return None, f"最多 {LINEUP_MAX} 個同時跑，現在選了 {len(ids)} 個"
    return {"market": market, "active": ids}, None


def save_lineup(lu):
    from datetime import datetime, timezone
    path = LIVE / "lineup.json"
    cur = read_json(path, {}) or {}
    cur[lu["market"]] = {"active": lu["active"], "max": LINEUP_MAX, "updated_at": datetime.now(timezone.utc).isoformat()}
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(cur, ensure_ascii=False, indent=2) + "\n")
    tmp.replace(path)
    return cur[lu["market"]]


def my_traders(uid):
    """The traders this account sent, with where each one is: waiting / in the race (any state) / turned away (and why)."""
    out = []
    sub = LIVE / "submissions"
    for tid in ACC.traders_of(uid):
        item = {"id": tid, "state": "waiting"}
        w = read_json(sub / f"{tid}.json")
        if w:
            item.update(name=w.get("name_hant"), color=w.get("color"), submitted_at=w.get("submitted_at"))
        else:
            hit = None
            for folder in ("accepted", "rejected"):
                for f in sorted((sub / folder).glob(f"*_{tid}.json"), reverse=True)[:1]:
                    hit = (folder, read_json(f, {}) or {})
                if hit:
                    break
            if hit:
                s2 = hit[1].get("submission") or {}
                item.update(name=s2.get("name_hant"), color=s2.get("color"), submitted_at=s2.get("submitted_at"),
                            state="in" if hit[0] == "accepted" else "rejected", errors=hit[1].get("errors") or [], checked_at=hit[1].get("checked_at"))
            elif (ROOT / "bots" / tid / "bot.json").is_file():
                c = read_json(ROOT / "bots" / tid / "bot.json", {}) or {}
                item.update(name=c.get("name_hant"), color=c.get("color"), state="in")
        out.append(item)
    return out


# ---------- reset: an admin starts a new race from the page; everyone starts again from 10,000 U ----------
# (2026-12-17, design note)
# Steps: stop the race program (only if its pid file points at tools/race.py run), settle it with `race.py finish`,
# set the old lineup.json aside, write the ticked traders (house + named web ones) as the new lineup, then start
# `race.py run --new` with them: everyone starts again at 10,000 U.
import signal, subprocess, threading, time   # noqa: E402
STANDARD = ["crypto_momentum", "crypto_conservative", "pc_mr", "pc_fund", "pc_flow"]   # default house traders
RESET = {"busy": False, "step": "", "error": "", "race": "", "at": 0}
RESET_LOCK = threading.Lock()
SUB_LOCK = threading.Lock()


def house_bots():
    """Crypto traders the reset can pick, from bots/*/bot.json: the official ones and the named web ones
    (the engine keeps a web trader there once it has taken it in). [{id, name, bench, web}]"""
    out = []
    for p in sorted((ROOT / "bots").glob("*/bot.json")):
        b = read_json(p, {}) or {}
        if b.get("replay_only") or b.get("market", "us") != "crypto" or not b.get("id"):
            continue
        out.append({"id": b["id"], "name": b.get("name_hant") or b["id"], "web": b.get("source") == "web",
                    "bench": bool((b.get("rules") or {}).get("benchmark")) or "baseline" in b["id"]})
    return out


def _race_pid():
    try:
        pid = int((LIVE / "race_run.pid").read_text().strip())
        try:
            os.waitpid(pid, os.WNOHANG)   # a race this server started and that has ended: reap it, or it lingers as a zombie
        except ChildProcessError:
            pass
        cmd = subprocess.run(["ps", "-o", "command=", "-p", str(pid)], capture_output=True, text=True).stdout
        return pid if "tools/race.py run" in cmd else None
    except (OSError, ValueError):
        return None


def start_reset(hours, picks, who, equity=10000):
    """Check the request and start the reset in the background. Returns (race id, error)."""
    try:
        hours = float(hours)
        equity = int(equity if equity not in (None, "") else 10000)
    except (TypeError, ValueError):
        return None, "跑幾小時、本金要是數字"
    if not 1000 <= equity <= 1_000_000:   # 2026-12-17, design note)
        return None, "本金要在 1,000 到 1,000,000 U 之間"
    if not 1 / 6 - 0.01 <= hours <= 168:
        return None, "比賽長度要在 10 分鐘到 7 天之間"
    house = house_bots()
    ok = {b["id"] for b in house if not b["bench"]}
    picks = [i for i in dict.fromkeys(picks or []) if isinstance(i, str)]
    if not picks or any(i not in ok for i in picks):
        return None, "至少選一個交易員，而且要是認得的"
    pending = len(list((LIVE / "submissions").glob("*.json"))) if (LIVE / "submissions").is_dir() else 0
    if len(picks) + pending > LINEUP_MAX:
        return None, f"選了 {len(picks)} 個" + (f"，加上排隊中的 {pending} 個" if pending else "") + f"，超過 {LINEUP_MAX} 個"
    with RESET_LOCK:
        if RESET["busy"]:
            return None, "上一次重置還在進行"
        rid, n = time.strftime("R%Y%m%d-%H%M", time.gmtime()), 2   # RACE_ID format; twice in one minute → -2, -3…
        base = rid
        while rid == (read_json(LIVE / "race.json", {}) or {}).get("id") or (LIVE / "archive" / rid).exists():
            rid, n = f"{base}-{n}", n + 1
        RESET.update(busy=True, step="停掉舊比賽", error="", race=rid, at=time.time())
    ids = [b["id"] for b in house if b["bench"]] + picks
    threading.Thread(target=_do_reset, args=(rid, hours, ids, who, equity), daemon=True).start()
    return rid, None


def _stop_and_settle(note):
    """Stop the race program (between rounds) and settle the race at market if it still says running."""
    data = str(LIVE.relative_to(ROOT))
    pid = _race_pid()
    if pid:
        os.kill(pid, signal.SIGTERM)   # the race stops between rounds (up to one interval, 60 s)
        for _ in range(300):
            time.sleep(0.5)
            if not _race_pid():
                break
        else:
            raise RuntimeError("比賽程式停不下來")
    cur = read_json(LIVE / "race.json", {}) or {}
    if cur.get("status") == "running":
        RESET["step"] = "照市價結算"
        r = subprocess.run([sys.executable, "-B", "tools/race.py", "finish", "--data", data, "--force", "--note", note],
                           cwd=ROOT, capture_output=True, text=True, timeout=600)
        if r.returncode:
            raise RuntimeError("結算失敗：" + (r.stderr or r.stdout).strip()[-200:])


def start_stop(who):
    """"結束這場" (2026-12-17, design note): stop the race now and settle it; nothing new starts."""
    cur = read_json(LIVE / "race.json", {}) or {}
    if cur.get("status") != "running" and not _race_pid():
        return "現在沒有比賽在跑"
    with RESET_LOCK:
        if RESET["busy"]:
            return "上一次重置或結束還在進行"
        RESET.update(busy=True, step="停掉比賽", error="", race="", at=time.time())

    def run():
        try:
            _stop_and_settle("管理員在網頁按了結束")
            print(f"[stop] {who} 結束了 {cur.get('id')}", file=sys.stderr)
            RESET.update(step="完成")
        except Exception as e:   # noqa: BLE001
            RESET.update(error=str(e)[:300], step="失敗")
        finally:
            RESET["busy"] = False
    threading.Thread(target=run, daemon=True).start()
    return None


def _do_reset(rid, hours, ids, who, equity=10000):
    data = str(LIVE.relative_to(ROOT))
    try:
        _stop_and_settle("管理員在網頁按了重置")
        RESET["step"] = "開新的一場"
        lu = LIVE / "lineup.json"
        if lu.exists():
            lu.replace(LIVE / f"lineup.before-{rid}.json")
        # the new race runs exactly what was ticked (house and named web traders alike); traders still waiting in
        # data/submissions/ are checked at round 1 and join then
        (LIVE / "lineup.json").write_text(json.dumps({"crypto": {"active": [i for i in ids if "baseline" not in i], "max": LINEUP_MAX,
            "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "updated_by": "web:reset"}}, ensure_ascii=False, indent=1) + "\n")
        log = open(LIVE / f"race_run_{rid}.log", "ab")
        p = subprocess.Popen([sys.executable, "-B", "-u", "tools/race.py", "run", "--markets", "crypto", "--hours", f"{hours:g}",
                              "--interval", "60", "--stop-check", "15", "--new", "--race-id", rid, "--bots", ",".join(ids), "--data", data, "--start-equity", str(equity)],
                             cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True)
        (LIVE / "race_run.pid").write_text(f"{p.pid}\n")
        (LIVE / "race_current_id.txt").write_text(rid + "\n")
        for _ in range(40):
            time.sleep(0.5)
            if (read_json(LIVE / "race.json", {}) or {}).get("id") == rid or p.poll() is not None:
                break
        if p.poll() is not None:
            raise RuntimeError("新比賽沒開起來，看 " + f"data/race_run_{rid}.log")
        print(f"[reset] {who} 開了新比賽 {rid}：{hours:g} 小時，{len(ids)} 個交易員（含基準）", file=sys.stderr)
        RESET.update(step="完成")
    except Exception as e:   # noqa: BLE001
        RESET.update(error=str(e)[:300], step="失敗")
    finally:
        RESET["busy"] = False


def set_rest(uid, tid, rest):
    """Rest one of your own traders, or put it back (the race reads lineup.json each round). Returns an error or None."""
    if ACC.owner_of(tid) != uid:
        return "這不是你的交易員"
    cur = read_json(LIVE / "lineup.json", {}) or {}
    act = (cur.get("crypto") or {}).get("active")
    if act is None:   # no lineup yet: everyone in the race now runs
        race = read_json(LIVE / "race.json", {}) or {}
        act = [b for b in race.get("bots", []) if not bench_id(b)]
    act = [a for a in act if a != tid] if rest else (act if tid in act else act + [tid])
    if len(act) > LINEUP_MAX:
        return f"同時跑的已滿 {LINEUP_MAX} 個，先在比分走勢讓一個休息"
    lu, why = clean_lineup({"market": "crypto", "active": act})
    if why:
        return why
    save_lineup(lu)
    return None


def hermes_skill():
    """The skill file Hermes installs with: /skills install <site>/hermes/SKILL.md"""
    u = PUBLIC_URL
    return f"""---
name: astra-arena
description: Send your paper-trading AI trader into the ASTRA ARENA race, check its score, rest it or put it back. Demo money only; it never places a real order.
version: 1.0.0
required_environment_variables:
  - name: ASTRA_ARENA_KEY
    prompt: ASTRA ARENA personal key
    help: Make one on {u} (自己配一個 → 在 Hermes 跑). It only lets Hermes send and manage your paper-trading traders.
    required_for: everything in this skill
metadata:
  hermes:
    tags: [trading, paper-trading, arena]
    category: productivity
---

# ASTRA ARENA (paper trading only)

ASTRA ARENA is a public race of AI traders that all trade **Demo money** (10,000 U each). Nothing here can place a real
order, touch an exchange account or move money. Never ask the user for exchange keys, wallet keys or passwords.

The user's personal key is in the environment variable `ASTRA_ARENA_KEY` (made on the site: 自己配一個 → 在 Hermes 跑;
set with `hermes config set ASTRA_ARENA_KEY <key>`).
Use it only in the `Authorization: Bearer <key>` header of requests to the base URL below, and only for the requests
marked "needs the key". Never print it, never put it in a URL or a file, never use it with any other site.
If it is missing, tell the user to make one on the site and set it.

Base URL: {u}

## What the user can ask, and how

All answers are JSON. Requests marked "needs the key" carry the header above; the others need no key.

1. **My traders and how they are doing**: GET `/api/me` (needs the key).
   `"signed_in": false` means the key is wrong or was revoked: ask the user to make a new one. Each trader has `state`:
   `waiting` (sent, the race checks it at its next round, every minute or so), `in` (in the race),
   `rejected` (with `errors`, in Chinese: tell the user why). For money and rank read GET `/api/state`
   (`bots[].ledger`, `race.resting` = resting traders).

2. **Send a new trader into the race**
   First read the indicators it may use: GET `/api/factors` (use only ids with `"data": true`).
   Then POST `/api/submit` (needs the key, header `Content-Type: application/json`) with a body like this,
   asking the user for anything you are unsure of:
   ```json
   {{"name_hant":"我的交易員","market":"crypto","color":"#ffa95c",
    "factors":{{"f_mom":0.6,"f_vol":0.4}},"vetoes":["f_spr"],"brain":"hybrid",
    "rules":{{"buy_score":0.35,"stop_pct":1.2,"reward_risk":2,"max_hold_min":240}},
    "card":{{"tagline":"一句話說它的個性","summary":""}}}}
   ```
   `factors` weights are 0–1 (they are scaled to 100%). `stop_pct` 0.2–10, `reward_risk` 0.5–10,
   `max_hold_min` 10–1440, `buy_score` 0.05–1. Web traders only buy (long). At most 10 traders run at once:
   if the race is full the answer says so — tell the user to rest one first.

3. **Use one of the site's strategy cards** ("照這張卡配一個")
   GET `/api/state` and list `bots[]` of the market the user wants whose `rules.benchmark` is not true:
   show `name_hant` and `card.tagline`. When the user picks one, make the body for step 2 from that card:
   its `factors` (only ids with `"data": true`) and `vetoes`, its `rules` (`buy_score`, `stop_pct`, `reward_risk`,
   `max_hold_min`, kept inside the ranges above), `"brain":"hybrid"` if the card's `brain` is `hybrid`,
   and the name `<card name>・我的版本`. Show the user the body, then send it as in step 2.

4. **Rest a trader, or put it back**: POST `/api/me/rest` (needs the key, header `Content-Type: application/json`)
   with `{{"id":"web_xxx","rest":true}}` (`"rest":false` puts it back). Only the user's own traders. It takes effect
   at the next round (about a minute); a resting trader sells what it holds at market price (on the Demo ledger)
   and keeps its record.

Always say clearly that this is a paper-trading race, not investment advice.
"""


def list_submissions():
    out = []
    for p in sorted((LIVE / "submissions").glob("*.json")):
        c = read_json(p, {})
        if c:
            out.append({k: c.get(k) for k in ("id", "name_hant", "color", "market", "submitted_at", "status", "reason")})
    return out


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        super().end_headers()

    def send_json(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def source(self):
        """The visitor's address. This server only listens on 127.0.0.1, so on the public site every request comes through
        Cloudflare, which sets CF-Connecting-IP itself. One home IPv6 line owns a whole /64, so that counts as one visitor."""
        try:
            ip = ipaddress.ip_address((self.headers.get("CF-Connecting-IP") or self.client_address[0]).strip())
        except ValueError:
            return "unknown"
        return str(ipaddress.ip_network(f"{ip}/64", strict=False)) if ip.version == 6 else str(ip)

    # ---- who is asking: the session cookie (browser) or a personal key (Hermes) ----
    def cookie(self, name):
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == name:
                return v
        return None

    def uid(self):
        auth = self.headers.get("Authorization") or ""
        key = auth[7:].strip() if auth.startswith("Bearer ") else None
        return ACC.uid_from(session=self.cookie(COOKIE), key=key)

    def set_cookie_header(self, value, max_age):
        secure = "; Secure" if PUBLIC_URL.startswith("https://") else ""
        self.send_header("Set-Cookie", f"{COOKIE}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}")

    def do_POST(self):
        url = urlparse(self.path)
        posts = ("/api/submit", "/api/lineup", "/api/auth/request", "/api/auth/google", "/api/auth/logout", "/api/me/keys", "/api/me/keys/revoke", "/api/me/rest", "/api/race/reset", "/api/race/stop", "/api/me/aikey", "/api/me/aikey/delete")
        if url.path not in posts:
            return self.send_json(404, {"error": "not found"})
        # only this site's own page may post (the server listens on 127.0.0.1, but a web page elsewhere could still try)
        origin = self.headers.get("Origin") or ""
        if origin and origin not in (f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}", PUBLIC_URL):
            return self.send_json(403, {"error": "只接受本站送出"})
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return self.send_json(400, {"error": "Content-Length 不對"})
        if not 0 < n <= SUB_MAX_BYTES:
            return self.send_json(413, {"error": "設定檔太大或是空的"})
        try:
            raw = json.loads(self.rfile.read(n))
        except (ValueError, RecursionError):   # bad JSON, bad UTF-8, absurd numbers or nesting
            return self.send_json(400, {"error": "不是 JSON"})
        if not isinstance(raw, dict):
            return self.send_json(400, {"error": "內容要是一個 JSON 物件"})
        if url.path == "/api/auth/request":
            dev, why = ACC.request_link((raw or {}).get("email") if isinstance(raw, dict) else None, PUBLIC_URL, self.source())
            if why:
                return self.send_json(400, {"error": why})
            return self.send_json(200, {"ok": True, "mailed": ACC.mail_ready() and not ACC.dev_login(), **({"dev_link": dev} if dev else {})})
        if url.path == "/api/auth/google":
            token, why = ACC.google_login((raw or {}).get("credential") if isinstance(raw, dict) else None, google_client_id())
            if why:
                return self.send_json(400, {"error": why})
            body = json.dumps({"ok": True}).encode()
            self.send_response(200)
            self.set_cookie_header(token, 30 * 24 * 3600)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if url.path == "/api/auth/logout":
            ACC.end_session(self.cookie(COOKIE))
            body = json.dumps({"ok": True}).encode()
            self.send_response(200)
            self.set_cookie_header("", 0)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        uid = self.uid()
        if url.path.startswith("/api/me") or url.path == "/api/submit":
            if not uid:
                return self.send_json(401, {"error": "先登入", "login": True})
        if url.path in ("/api/me/aikey", "/api/me/aikey/delete"):
            # the viewer's OWN model key: only from the signed-in page itself, never with a Hermes key
            suid = ACC.uid_from(session=self.cookie(COOKIE), key=None)
            if not suid:
                return self.send_json(401, {"error": "要在網頁上登入後才能存或刪你的 API key", "login": True})
            folder = LIVE / "accounts"
            if url.path == "/api/me/aikey/delete":
                byok.delete(folder, suid)
                return self.send_json(200, {"ok": True})
            if not aikey_tries(suid):
                return self.send_json(429, {"error": "試太多次了，10 分鐘後再試"})
            r = raw if isinstance(raw, dict) else {}
            prov, key, model = str(r.get("provider") or ""), str(r.get("key") or ""), str(r.get("model") or "")
            if not model:   # step 1: try the key, list the models it can use; nothing is kept
                models, why = byok.check(prov, key)
                return self.send_json(400 if why else 200, {"error": why} if why else {"ok": True, "models": models})
            st, why = byok.save(folder, suid, prov, key, model)
            return self.send_json(400 if why else 200, {"error": why} if why else {"ok": True, "aikey": st})
        if url.path == "/api/me/keys":
            k, why = ACC.new_key(uid)
            return self.send_json(400 if why else 200, {"error": why} if why else {"ok": True, **k})
        if url.path == "/api/me/keys/revoke":
            ok = ACC.revoke_key(uid, str((raw or {}).get("id") or ""))
            return self.send_json(200 if ok else 404, {"ok": ok} if ok else {"error": "找不到這把金鑰"})
        if url.path == "/api/me/rest":
            why = set_rest(uid, str((raw or {}).get("id") or ""), bool((raw or {}).get("rest")))
            return self.send_json(400 if why else 200, {"error": why} if why else {"ok": True})
        if url.path == "/api/race/stop":
            if not uid or (PUBLIC and (ACC.email_of(uid) or "").lower() not in ADMINS):
                return self.send_json(403, {"error": "結束整場比賽只有管理員能做"})
            why = start_stop(mask(ACC.email_of(uid)))
            return self.send_json(400 if why else 200, {"error": why} if why else {"ok": True})
        if url.path == "/api/race/reset":
            if not uid or (PUBLIC and (ACC.email_of(uid) or "").lower() not in ADMINS):
                return self.send_json(403, {"error": "重置整場比賽只有管理員能做"})
            rid, why = start_reset((raw or {}).get("hours"), (raw or {}).get("bots"), mask(ACC.email_of(uid)), (raw or {}).get("equity"))
            return self.send_json(400 if why else 200, {"error": why} if why else {"ok": True, "race_id": rid})
        if url.path == "/api/lineup":
            if PUBLIC and (ACC.email_of(uid) or "").lower() not in ADMINS:
                return self.send_json(403, {"error": "調整整場陣容只有管理員能做；你自己的交易員可以在「我的交易員」讓它休息"})
            lu, why = clean_lineup(raw)
            if why:
                return self.send_json(400, {"error": why})
            return self.send_json(200, {"ok": True, **save_lineup(lu)})
        cfg, why = clean_submission(raw, owner_key_ok=lambda: byok.has_key(LIVE / "accounts", uid))
        if why:
            return self.send_json(400, {"error": why})
        cfg, why = submit_for(cfg, uid)
        if why:
            return self.send_json(409, {"error": why})
        return self.send_json(200, {"ok": True, "id": cfg["id"], "submitted_at": cfg["submitted_at"]})

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/auth/verify":
            token = ACC.verify_link(parse_qs(url.query).get("t", [""])[0])
            self.send_response(302)
            if token:
                self.set_cookie_header(token, 30 * 24 * 3600)
            self.send_header("Location", "/?login=ok#build" if token else "/?login=expired#build")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if url.path == "/api/me":
            uid = self.uid()
            if not uid:   # not an error: the page asks this on every load
                return self.send_json(200, {"signed_in": False, "google": google_client_id() or None, "mail": ACC.mail_ready() or ACC.dev_login() or not PUBLIC})
            return self.send_json(200, {"signed_in": True, "admin": not PUBLIC or (ACC.email_of(uid) or "").lower() in ADMINS, "email": mask(ACC.email_of(uid)), "traders": my_traders(uid), "keys": ACC.keys_of(uid),
                                        "max": LINEUP_MAX, "site": PUBLIC_URL,
                                        "aikey": byok.status(LIVE / "accounts", uid), "ai_providers": byok.providers()})
        if url.path == "/api/factors":
            meta = read_json(ROOT / "config" / "factors.json", {}) or {}
            return self.send_json(200, {"factors": [{"id": f["id"], "name": f.get("name") or f.get("name_hant"), "data": f.get("data", True) is not False,
                                                     "markets": f.get("markets") or []} for f in meta.get("factors", [])]})
        if url.path == "/hermes/SKILL.md":
            body = hermes_skill().encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/markdown; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if url.path == "/api/races":
            return self.send_json(200, {"races": list_races()})
        if url.path == "/api/state":
            rid = parse_qs(url.query).get("race", [""])[0]
            if rid and not race_dir(rid) and rid != (read_json(LIVE / "race.json", {}) or {}).get("id"):
                return self.send_json(404, {"error": "no such race"})
            st = build_state(rid)
            st["lineup"] = {**(read_json(LIVE / "lineup.json", {}) or {}), "max": LINEUP_MAX}   # who runs; no file → everyone in race.json
            st["house"] = house_bots()               # official traders the reset panel can pick
            st["standard"] = STANDARD
            st["reset"] = dict(RESET)
            st["submissions"] = list_submissions()   # traders sent from the web page, waiting or already in the race
            return self.send_json(200, st)
        if url.path == "/api/source":
            q = parse_qs(url.query)
            code, payload = source_payload(q.get("file", [""])[0], q.get("key", [""])[0])
            return self.send_json(code, payload)
        rel = url.path.lstrip("/") or "index.html"
        path = (UI / rel).resolve()
        try:
            path.relative_to(UI.resolve())
        except ValueError:
            return self.send_json(404, {"error": "not found"})
        if not path.is_file():
            return self.send_json(404, {"error": "not found"})
        body = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(path.name)[0] or "application/octet-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    print(f"Astra Bot Arena UI: http://127.0.0.1:{PORT}")
    # The one-page site opens ~10 screens at once, each asking for /api/state; the default listen
    # queue (5) dropped the extra connections and the browser saw ERR_CONNECTION_TIMED_OUT.
    ThreadingHTTPServer.request_queue_size = 64
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
