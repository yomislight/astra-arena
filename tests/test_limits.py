"""One person must not be able to fill the waiting list or use up everyone's sign-in mails."""
import http.client
import json
import os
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


class Limits(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.live = Path(tmp.name)
        self.acc = accounts.Accounts(self.live / "accounts", mail_file=self.live / "none.env")
        self.sent = []
        self.acc.send_mail = lambda to, *a: self.sent.append(to)   # no real mail, ever
        self.acc.mail_ready = lambda: True
        for m in (mock.patch.object(serve, "LIVE", self.live), mock.patch.object(serve, "ACC", self.acc),
                  mock.patch.dict(os.environ, {"ARENA_DEV_LOGIN": "0"})):
            m.start()
            self.addCleanup(m.stop)
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)

    def post(self, path, body, **headers):
        c = http.client.HTTPConnection("127.0.0.1", self.srv.server_port, timeout=10)
        c.request("POST", path, json.dumps(body), headers)
        r = c.getresponse()
        out = r.status, json.loads(r.read())
        c.close()
        return out

    def login(self, email):
        with accounts._lock:
            return {"Cookie": f"{serve.COOKIE}={self.acc._session_for(email, serve.time.time())}"}

    def trader(self):
        return {"id": "t", "name_hant": "測試", "market": "crypto", "factors": {"f_mom": 1},
                "rules": {"buy_score": .3, "stop_pct": 1, "reward_risk": 2, "max_hold_min": 60}}

    def test_waiting_cap_holds_when_sent_all_at_once(self):
        a, codes = self.login("a@example.com"), []
        ts = [threading.Thread(target=lambda: codes.append(self.post("/api/submit", self.trader(), **a)[0])) for _ in range(12)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        self.assertEqual(sorted(codes), [200] * 3 + [409] * 9)
        self.assertEqual(self.post("/api/submit", self.trader(), **self.login("b@example.com"))[0], 200)   # others still get in

    def test_a_place_opens_when_a_trader_leaves_the_queue(self):
        a = self.login("a@example.com")
        ids = [self.post("/api/submit", self.trader(), **a)[1]["id"] for _ in range(3)]
        self.assertEqual(self.post("/api/submit", self.trader(), **a)[0], 409)
        (self.live / "submissions" / f"{ids[0]}.json").unlink()
        self.assertEqual(self.post("/api/submit", self.trader(), **a)[0], 200)

    def ask(self, n, ip):
        return self.post("/api/auth/request", {"email": f"u{n}@example.com"}, **{"CF-Connecting-IP": ip})[0]

    def test_one_visitor_cannot_use_up_the_mails(self):
        self.assertEqual([self.ask(i, "203.0.113.7") for i in range(8)], [200] * 5 + [400] * 3)
        self.assertEqual(self.ask(50, "203.0.113.8"), 200)
        self.assertEqual(len(self.sent), 6)

    def test_ipv6_neighbours_are_one_visitor(self):
        self.assertEqual([self.ask(i, f"2001:db8:1:2::{i + 1}") for i in range(6)], [200] * 5 + [400])
        self.assertEqual(self.ask(60, "2001:db8:1:3::1"), 200)

    def test_refused_requests_do_not_count(self):
        for _ in range(9):
            self.post("/api/auth/request", {"email": "not-an-email"}, **{"CF-Connecting-IP": "203.0.113.9"})
        self.assertEqual(self.ask(1, "203.0.113.9"), 200)


if __name__ == "__main__":
    unittest.main()
