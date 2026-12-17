from concurrent.futures import ThreadPoolExecutor
import importlib.machinery
import importlib.util
import json
import sys
from unittest.mock import patch
from pathlib import Path
import tempfile
import unittest

PROGRAM = Path(__file__).resolve().parents[1] / "live-build-config/config/includes.chroot/usr/local/sbin/casting-backup-health"
loader = importlib.machinery.SourceFileLoader("backup_health", str(PROGRAM))
health = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(health)


class BackupHealthTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.private = Path(temp.name) / "private"
        self.public = Path(temp.name) / "report"
        self.private.mkdir()

    def run_job(self, action, now, result="", boot="boot1", send=lambda *_: None):
        health.update(action, self.private, self.public, now, boot, result, send)
        return json.loads((self.public / "status.json").read_text())

    def test_failed_overdue_and_recovery_transitions(self):
        self.assertEqual(self.run_job("check", 100)["alerts"], [])
        (self.private / "backup.json").write_text("{}")
        initial = self.run_job("check", 200)
        self.assertIsNone(initial["lastSuccessAt"])
        self.assertEqual(initial["overdueAt"], health.timestamp(200 + health.MAX_AGE))
        self.assertEqual(self.run_job("start", 210)["runningSince"], health.timestamp(210))
        failed = self.run_job("finish", 220, "exit-code")
        self.assertEqual([a["kind"] for a in failed["alerts"]], ["failed"])
        both = self.run_job("check", 200 + health.MAX_AGE)
        self.assertEqual([a["kind"] for a in both["alerts"]], ["failed", "overdue"])
        recovered = self.run_job("finish", 240 + health.MAX_AGE, "success")
        self.assertEqual(recovered["alerts"], [])
        self.assertEqual(recovered["lastSuccessAt"], health.timestamp(240 + health.MAX_AGE))

    def test_interrupted_run_survives_reboot_and_new_attempt(self):
        (self.private / "backup.json").write_text("{}")
        self.run_job("start", 100)
        run = self.run_job("start", 200, boot="boot2")
        self.assertEqual(run["lastAttempt"]["outcome"], "failed")
        self.assertEqual(run["runningSince"], health.timestamp(200))

    def test_manual_request_history_survives_failure_restart_and_rotation(self):
        actor = {"id": "user-1", "username": "alice"}
        self.assertEqual(health.enqueue(self.private, actor), "unconfigured")
        (self.private / "backup.json").write_text("{}")
        self.assertEqual(health.enqueue(self.private, actor), "queued")
        self.assertEqual(health.enqueue(self.private, actor), "busy")
        self.run_job("start", 110)
        self.assertEqual(health.enqueue(self.private, actor), "busy")
        report = self.run_job("check", 120, boot="boot2")
        self.assertNotIn("alice", json.dumps(report))
        history = self.public / "history.json"
        run = json.loads(history.read_text())[0]
        self.assertEqual((run["actor"], run["source"], run["outcome"]), (actor, "manual", "failed"))
        self.assertEqual(history.stat().st_mode & 0o777, 0o600)
        for i in range(51):
            self.run_job("start", 130 + i)
            self.run_job("finish", 131 + i, "success")
        records = json.loads(history.read_text())
        self.assertEqual(len(records), 50)
        self.assertEqual(records[0]["source"], "automatic")
        self.assertEqual(len({r["id"] for r in records}), 50)

    def test_concurrent_admin_requests_preserve_one_initiator(self):
        (self.private / "backup.json").write_text("{}")
        actors = [{"id": str(n), "username": f"admin-{n}"} for n in range(8)]
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda actor: health.enqueue(self.private, actor), actors))
        self.assertEqual(results.count("queued"), 1)
        self.assertEqual(results.count("busy"), 7)
        winner = actors[results.index("queued")]
        self.run_job("start", 100, boot="new-boot")
        self.run_job("finish", 110, "success", boot="new-boot")
        history = json.loads((self.public / "history.json").read_text())
        self.assertEqual([record["actor"] for record in history], [winner])

    def test_migrates_pre_history_last_attempt_once(self):
        (self.private / "health.json").write_text(json.dumps({
            "lastAttempt": {"startedAt": 1, "finishedAt": 2, "outcome": "succeeded"}
        }))
        self.run_job("check", 3)
        self.run_job("check", 4)
        records = json.loads((self.public / "history.json").read_text())
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["source"], "unknown")

    def test_verification_links_exact_archive_and_account_and_keeps_backup_result(self):
        import hashlib
        with patch.object(sys, "path", [str(PROGRAM.parent), *sys.path]):
            from casting_restore_verify import verify
            archive = self.private / "backup.age"
            archive.write_bytes(b"fixture")
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            (self.private / "archive-receipt.json").write_text(json.dumps({
                "invocation": "job1", "path": str(archive), "sha256": digest
            }))
            with patch.dict("os.environ", INVOCATION_ID="job1"):
                self.run_job("start", 10)
                self.run_job("finish", 11, "success")
            def latest():
                return json.loads((self.public / "history.json").read_text())[0]
            run = latest()
            self.assertTrue(run["archiveAvailable"])
            self.assertNotIn("archive", run)
            actor = {"id": "account-1", "username": "operator"}
            key = self.private / "key"
            def request():
                return health.enqueue_verify(self.private, self.public, run["id"], actor, self.private, key)
            self.assertEqual(request(), "unconfigured")
            for name in ["kernel", "initrd", "root.ext4", "key"]:
                (self.private / name).write_bytes(b"fixture")
            key.chmod(0o600)
            self.assertEqual(request(), "queued")
            self.assertEqual(latest()["verification"]["status"], "queued")
            self.assertEqual(request(), "busy")
            def runner(receipt):
                self.assertEqual(latest()["verification"]["status"], "running")
                self.assertEqual(receipt, {"path": str(archive), "sha256": digest})
            health.verify_job(self.private, self.public, runner)
            self.assertEqual(latest()["verification"]["status"], "succeeded")
            self.assertEqual(request(), "queued")
            archive.write_bytes(b"changed")
            health.verify_job(self.private, self.public, lambda receipt: verify(receipt, self.private, key, self.private))
            self.assertEqual(latest()["verification"]["actor"], actor)
            self.assertEqual(latest()["verification"]["status"], "failed")
            self.assertIn("checksum", latest()["verification"]["message"])
            self.assertEqual(latest()["outcome"], "succeeded")
            archive.unlink()
            self.assertEqual(request(), "missing")

    def test_interrupted_verification_is_finalized_without_a_second_restore(self):
        with patch.object(sys, "path", [str(PROGRAM.parent), *sys.path]):
            archive = self.private / "archive.age"
            archive.touch()
            self.run_job("start", 10)
            self.run_job("finish", 11, "success")
            with health.state(self.private) as (path, data):
                row = data["history"][0]
                job = {"id": "verification-1", "backupId": row["id"], "status": "queued",
                       "actor": {"id": "user-1", "username": "alex"}, "requestedAt": health.timestamp(11)}
                row["archive"] = {"path": str(archive), "sha256": "0" * 64}
                row["verification"] = {**job, "status": "running", "startedAt": health.timestamp(12)}
                health.write_json(path, data, 0o600)
                health.write_json(self.private / "verify-request.json", job, 0o600)
            health.verify_job(self.private, self.public, lambda _: self.fail("unexpected restore"), interrupted=True)
            run = json.loads((self.public / "history.json").read_text())[0]
            self.assertEqual(run["verification"]["status"], "failed")
            self.assertEqual(run["verification"]["actor"], job["actor"])
            self.assertIn("interrupted", run["verification"]["message"])
            self.assertFalse((self.private / "verify-request.json").exists())

    def test_stale_receipt_is_never_linked_to_a_later_backup(self):
        (self.private / "archive-receipt.json").write_text('{"invocation":"previous"}')
        with patch.dict("os.environ", INVOCATION_ID="current"):
            self.run_job("start", 10)
            self.run_job("finish", 11, "success")
        self.assertFalse(json.loads((self.public / "history.json").read_text())[0]["archiveAvailable"])

    def test_webhook_retries_using_one_episode_id_and_sends_once_after_success(self):
        (self.private / "backup.json").write_text("{}")
        (self.private / "alerts.json").write_text('{"url":"https://localhost/","token":"fixture"}')
        deliveries = []

        def send(config, kind, episode, _):
            deliveries.append((kind, episode["id"]))
            if len(deliveries) == 1:
                raise OSError("receiver offline")
            self.assertEqual(config["token"], "fixture")

        self.run_job("start", 100)
        self.run_job("finish", 110, "exit-code")
        self.run_job("check", 120, send=send)
        report = self.run_job("check", 130, send=send)
        self.run_job("check", 140, send=send)
        self.assertEqual(len(deliveries), 2)
        self.assertEqual(deliveries[0], deliveries[1])
        self.assertNotIn("fixture", json.dumps(report))


if __name__ == "__main__":
    unittest.main()
