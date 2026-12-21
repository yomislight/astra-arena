"""/api/source must only ever show race records, never accounts, submissions, logs or settings."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import serve   # noqa: E402


class SourcePrivacy(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        data = self.root / "data"
        self.ok = ["data/runs/2026-01-01/a_crypto.json", "data/ledgers/x.json", "data/events.jsonl", "data/race.json",
                   "data/replay/legacy_ledger.json", "data/archive/R20260101-0000/ledgers/x.json"]
        self.no = ["data/accounts/users.json", "data/accounts/links.json", "data/accounts/sessions.json", "data/accounts/owners.json",
                   "data/accounts/byok.json", "data/accounts/keys.json", "data/submissions/web_a.json", "data/lineup.json",
                   "data/race_run_x.log", "data/sandbox/accounts/users.json", "data/archive/R20260101-0000/accounts/users.json",
                   ".env", "mail.env", "config/risk.json", "tools/serve.py"]
        for f in self.ok + self.no:
            p = self.root / f
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(json.dumps({"f": f}))
        (data / "runs" / "link.json").symlink_to(data / "accounts" / "users.json")
        for k, v in {"ROOT": self.root, "DATA": data, "LIVE": data, "ARCHIVE": data / "archive"}.items():
            m = mock.patch.object(serve, k, v)
            m.start()
            self.addCleanup(m.stop)
        self.addCleanup(self.tmp.cleanup)

    def test_records_are_served(self):
        for f in self.ok:
            self.assertEqual(serve.source_payload(f, "")[0], 200, f)

    def test_private_files_are_not(self):
        tricks = ["data/runs/../accounts/users.json", "data/runs/link.json", str(self.root / "data/accounts/users.json"),
                  "data/ACCOUNTS/users.json", "data/runs/", "data", "", "data/runs/a\0.json"]
        for f in self.no + tricks:
            self.assertEqual(serve.source_payload(f, "")[0], 404, f)
            self.assertEqual(serve.source_payload(f, "email")[0], 404, f)


if __name__ == "__main__":
    unittest.main()
