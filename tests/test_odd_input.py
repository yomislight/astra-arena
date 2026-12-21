"""Odd input must get a plain 400, never a crashed request."""
import http.client
import json
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import accounts   # noqa: E402
import serve   # noqa: E402

BODY = {"id": "t", "name_hant": "測試", "market": "crypto", "color": "#ffffff", "factors": {"f_mom": 1},
        "rules": {"buy_score": .3, "stop_pct": 1, "reward_risk": 2, "max_hold_min": 60}}


class OddInput(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        live = Path(tmp.name)
        acc = accounts.Accounts(live / "accounts", mail_file=live / "none.env")
        acc.mail_ready = lambda: False   # no real mail, ever
        for name, value in (("LIVE", live), ("ACC", acc)):
            m = mock.patch.object(serve, name, value)
            m.start()
            self.addCleanup(m.stop)
        with accounts._lock:
            self.cookie = {"Cookie": f"{serve.COOKIE}={acc._session_for('a@example.com', serve.time.time())}"}
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)

    def post(self, path, raw, **headers):
        c = http.client.HTTPConnection("127.0.0.1", self.srv.server_port, timeout=10)
        try:
            c.request("POST", path, raw, {**self.cookie, **headers})
            return c.getresponse().status
        finally:
            c.close()

    def test_body_that_is_not_an_object(self):
        for path in ("/api/submit", "/api/lineup", "/api/auth/request", "/api/auth/google", "/api/auth/logout", "/api/me/keys",
                     "/api/me/keys/revoke", "/api/me/rest", "/api/me/aikey", "/api/race/reset", "/api/race/stop"):
            for raw in ("[1]", '"x"', "null", "7", "{", "[" * 7000, "9" * 5000):
                self.assertEqual(self.post(path, raw), 400, (path, raw[:5]))
        self.assertEqual(self.post("/api/submit", "{}", **{"Content-Length": "abc"}), 400)

    def test_wrong_type_inside_a_trader(self):
        for key in (*BODY, "vetoes", "card", "brain"):
            for odd in (None, [], {}, [{}], "x", 10 ** 400, True):
                self.assertIn(self.post("/api/submit", json.dumps({**BODY, key: odd})), (200, 400, 409), (key, str(odd)[:9]))


if __name__ == "__main__":
    unittest.main()
