"""Accounts for the arena site: sign in by email (a one-time link), own the traders you send in, and keys for Hermes.

Everything is stored under <data>/accounts/ (git-ignored):
  users.json     {uid: {email, created}}
  links.json     {sha256(token): {email, exp}}        one-time sign-in links, 15 minutes
  sessions.json  {sha256(token): {uid, exp}}           browser sessions, 30 days, HttpOnly cookie
  keys.json      {sha256(key): {uid, id, created, last4}}   personal keys for Hermes (shown once)
  owners.json    {trader_id: uid}                      who sent which trader
  outbox/        sign-in mails written here when no mail server is set (local testing)
Only hashes of links, sessions and keys are stored. Email addresses are never logged.

Mail goes through Resend (https://resend.com): RESEND_API_KEY and MAIL_FROM, from the server's environment or from the
file mail.env at the project root (git-ignored; only these two names are read from it, and it is read again on each
mail, so filling it in needs no restart). SMTP_HOST / SMTP_USER / SMTP_PASS / SMTP_FROM still work instead.
With neither, the link is written to outbox/; with ARENA_DEV_LOGIN=1 the page also gets the link back so it can be
tested on this machine. Never set ARENA_DEV_LOGIN on a public server. The key is never logged or returned.
"""
import hashlib
import json
import os
import re
import secrets
import smtplib
import threading
import sys
import time
import urllib.error
import urllib.request
from email.message import EmailMessage
from pathlib import Path

LINK_TTL, SESSION_TTL = 15 * 60, 30 * 24 * 3600
MAX_LINKS_PER_EMAIL, LINK_WINDOW = 3, 10 * 60
MAX_LINKS_PER_HOUR = 30            # all addresses together: keeps a stranger from using up the mail quota
MAX_LINKS_PER_SOURCE = 5           # per visitor address per hour, so one person cannot use up the shared 30
MAX_KEYS = 5
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,24}$")
_lock = threading.Lock()


def _h(s):
    return hashlib.sha256(s.encode()).hexdigest()


MAIL_KEYS = ("RESEND_API_KEY", "MAIL_FROM")


class Accounts:
    def __init__(self, folder, mail_file=None):
        self.dir = Path(folder)
        self.by_source = {}   # {visitor address: [times]}, memory only: addresses are never written to disk
        self.mail_file = Path(os.environ.get("ARENA_MAIL_FILE") or mail_file or self.dir / "mail.env")

    # ---- files ----
    def _read(self, name):
        try:
            return json.loads((self.dir / name).read_text())
        except (OSError, json.JSONDecodeError):
            return {}

    def _write(self, name, data):
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = self.dir / (name + ".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")
        os.chmod(tmp, 0o600)
        tmp.replace(self.dir / name)

    def resend_conf(self):
        """RESEND_API_KEY and MAIL_FROM: the environment first, then mail.env (KEY=value lines; nothing else is read)."""
        conf = {k: os.environ.get(k) or "" for k in MAIL_KEYS}
        if not all(conf.values()):
            try:
                for line in self.mail_file.read_text().splitlines():
                    k, eq, v = line.strip().partition("=")
                    if eq and k.strip() in MAIL_KEYS and not conf[k.strip()]:
                        conf[k.strip()] = v.strip().strip('"').strip("'")
            except OSError:
                pass
        return conf if conf["RESEND_API_KEY"].startswith("re_") and "@" in conf["MAIL_FROM"] else None

    def mail_ready(self):
        return bool(self.resend_conf()) or all(os.environ.get(k) for k in ("SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"))

    def send_mail(self, to, subject, body):
        """Returns None when sent, else a reason for the page (in Chinese). The key and the address are never printed."""
        rc = self.resend_conf()
        if rc:
            req = urllib.request.Request("https://api.resend.com/emails", method="POST",
                                         data=json.dumps({"from": rc["MAIL_FROM"], "to": [to], "subject": subject, "text": body}).encode(),
                                         headers={"Authorization": "Bearer " + rc["RESEND_API_KEY"], "Content-Type": "application/json",
                                                  "User-Agent": "astra-arena/1.0"})
            try:
                with urllib.request.urlopen(req, timeout=15) as r:
                    return None if 200 <= r.status < 300 else "信寄不出去，稍後再試"
            except urllib.error.HTTPError as e:
                try:
                    name = (json.loads(e.read() or b"{}") or {}).get("name") or ""
                except ValueError:
                    name = ""
                print(f"[mail] Resend refused: HTTP {e.code} {name}", file=sys.stderr)   # e.g. 403 validation_error: domain not verified
                if e.code in (401, 403) and name in ("invalid_api_key", "missing_api_key", "restricted_api_key"):
                    return "寄信服務的金鑰不對，請管理員檢查"
                if e.code == 403:
                    return "寄件網域還沒在 Resend 驗證，現在只能寄給註冊 Resend 的那個信箱"
                if e.code == 422:
                    return "這個信箱收不到信，檢查一下有沒有打錯"
                if e.code == 429:
                    return "寄太多次了，等一下再試"
                return "信寄不出去，稍後再試"
            except (OSError, ValueError):
                print("[mail] Resend unreachable", file=sys.stderr)
                return "信寄不出去，稍後再試"
        msg = EmailMessage()
        msg["Subject"], msg["From"], msg["To"] = subject, os.environ["SMTP_FROM"], to
        msg.set_content(body)
        try:
            with smtplib.SMTP(os.environ["SMTP_HOST"], int(os.environ.get("SMTP_PORT", "587")), timeout=15) as s:
                s.starttls()
                s.login(os.environ["SMTP_USER"], os.environ["SMTP_PASS"])
                s.send_message(msg)
        except (OSError, smtplib.SMTPException):
            return "信寄不出去，稍後再試"
        return None

    @staticmethod
    def dev_login():
        return os.environ.get("ARENA_DEV_LOGIN") == "1"

    # ---- sign in by email ----
    def request_link(self, email, base_url, source=None):
        """Make a one-time link for this email and mail it. Returns (dev_link or None, error or None)."""
        email = str(email or "").strip().lower()
        if not EMAIL_RE.match(email):
            return None, "Email 格式不對"
        now = time.time()
        with _lock:
            # expired links are kept for an hour so the hourly cap counts them (verify_link still refuses them)
            links = {k: v for k, v in self._read("links.json").items() if v.get("exp", 0) > now or v.get("made", 0) > now - 3600}
            recent = [v for v in links.values() if v.get("email") == email and v.get("made", 0) > now - LINK_WINDOW]
            if len(recent) >= MAX_LINKS_PER_EMAIL:
                return None, "寄太多次了，10 分鐘後再試"
            if sum(1 for v in links.values() if v.get("made", 0) > now - 3600) >= MAX_LINKS_PER_HOUR:
                return None, "這一小時寄出的登入信太多了，晚點再試"
            if source:
                self.by_source = {s: k for s, ts in self.by_source.items() if (k := [t for t in ts if t > now - 3600])}
                if len(self.by_source.get(source, [])) >= MAX_LINKS_PER_SOURCE:
                    return None, "你這一小時要的登入信太多了，晚點再試"
                self.by_source.setdefault(source, []).append(now)
            token = secrets.token_urlsafe(32)
            links[_h(token)] = {"email": email, "exp": now + LINK_TTL, "made": now}
            self._write("links.json", links)
        link = f"{base_url}/auth/verify?t={token}"
        body = (f"按這個連結登入 ASTRA ARENA（15 分鐘內有效，只能用一次）：\n\n{link}\n\n"
                "如果不是你要登入，忽略這封信就好。\nASTRA ARENA 只用 Demo 資金，不接真錢、不下真單。\n")
        if self.mail_ready() and not self.dev_login():   # test mode (this machine only) never sends real mail
            why = self.send_mail(email, "登入 ASTRA ARENA", body)
            return None, why
        out = self.dir / "outbox"
        out.mkdir(parents=True, exist_ok=True)
        f = out / f"{int(now)}_{secrets.token_hex(3)}.txt"
        f.write_text(f"To: {email}\n\n{body}")
        os.chmod(f, 0o600)
        return (link if self.dev_login() else None), None

    def verify_link(self, token):
        """Use a one-time link. Returns a new session token, or None."""
        now = time.time()
        with _lock:
            links = self._read("links.json")
            hit = links.pop(_h(str(token or "")), None)
            self._write("links.json", {k: v for k, v in links.items() if v.get("exp", 0) > now})
            if not hit or hit.get("exp", 0) < now:
                return None
            return self._session_for(hit["email"], now)

    def _session_for(self, email, now, via="email"):
        """Find or make the user for this email and open a session. Call with _lock held."""
        users = self._read("users.json")
        uid = next((u for u, v in users.items() if v.get("email") == email), None)
        if not uid:
            uid = "u_" + secrets.token_hex(6)
            users[uid] = {"email": email, "created": now, "via": via}
            self._write("users.json", users)
        sess = {k: v for k, v in self._read("sessions.json").items() if v.get("exp", 0) > now}
        token = secrets.token_urlsafe(32)
        sess[_h(token)] = {"uid": uid, "exp": now + SESSION_TTL}
        self._write("sessions.json", sess)
        return token

    # ---- sign in with Google (free: Google Identity Services, only the public client id is needed) ----
    def google_login(self, credential, client_id):
        """Check a Google ID token with Google's tokeninfo endpoint. Returns (session token, None) or (None, error)."""
        import json as _json
        import urllib.parse
        import urllib.request
        if not client_id:
            return None, "這個網站還沒設定 Google 登入"
        cred = str(credential or "")
        if not cred or len(cred) > 4096:
            return None, "Google 登入沒有成功"
        try:
            url = "https://oauth2.googleapis.com/tokeninfo?" + urllib.parse.urlencode({"id_token": cred})
            with urllib.request.urlopen(url, timeout=10) as r:
                info = _json.loads(r.read().decode())
        except Exception:
            return None, "Google 登入沒有成功，再試一次"
        now = time.time()
        if (info.get("aud") != client_id or info.get("iss") not in ("accounts.google.com", "https://accounts.google.com")
                or str(info.get("email_verified")).lower() != "true" or float(info.get("exp") or 0) < now):
            return None, "Google 登入沒有成功"
        email = str(info.get("email") or "").strip().lower()
        if not EMAIL_RE.match(email):
            return None, "Google 帳號沒有 Email"
        with _lock:
            return self._session_for(email, now, via="google"), None

    def end_session(self, token):
        with _lock:
            sess = self._read("sessions.json")
            if sess.pop(_h(str(token or "")), None):
                self._write("sessions.json", sess)

    # ---- who is asking ----
    def uid_from(self, session=None, key=None):
        now = time.time()
        if session:
            s = self._read("sessions.json").get(_h(session))
            if s and s.get("exp", 0) > now:
                return s["uid"]
        if key:
            k = self._read("keys.json").get(_h(key))
            if k:
                return k["uid"]
        return None

    def email_of(self, uid):
        return (self._read("users.json").get(uid) or {}).get("email")

    # ---- traders you own ----
    def set_owner(self, trader_id, uid):
        with _lock:
            o = self._read("owners.json")
            o[trader_id] = uid
            self._write("owners.json", o)

    def traders_of(self, uid):
        return [t for t, u in self._read("owners.json").items() if u == uid]

    def owner_of(self, trader_id):
        return self._read("owners.json").get(trader_id)

    # ---- keys for Hermes ----
    def new_key(self, uid):
        with _lock:
            keys = self._read("keys.json")
            if sum(1 for v in keys.values() if v["uid"] == uid) >= MAX_KEYS:
                return None, f"最多 {MAX_KEYS} 把金鑰，先停用一把"
            key = "aa_" + secrets.token_urlsafe(30)
            kid = "k_" + secrets.token_hex(4)
            keys[_h(key)] = {"uid": uid, "id": kid, "created": time.time(), "last4": key[-4:]}
            self._write("keys.json", keys)
            return {"id": kid, "key": key, "last4": key[-4:]}, None

    def keys_of(self, uid):
        return [{"id": v["id"], "created": v["created"], "last4": v["last4"]} for v in self._read("keys.json").values() if v["uid"] == uid]

    def revoke_key(self, uid, kid):
        with _lock:
            keys = self._read("keys.json")
            left = {h: v for h, v in keys.items() if not (v["uid"] == uid and v["id"] == kid)}
            if len(left) == len(keys):
                return False
            self._write("keys.json", left)
            return True


def mask(email):
    if not email or "@" not in email:
        return ""
    name, dom = email.split("@", 1)
    return (name[:2] + "•" * max(1, len(name) - 2)) + "@" + dom
