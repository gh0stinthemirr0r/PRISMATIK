"""Isolated scheduler checks. No private account or network calls."""
import json
import runpy
import tempfile
import unittest
from pathlib import Path

news = runpy.run_path(str(Path(__file__).with_name("collect_news.py")))
T = 1797482913000

class TestCollector(unittest.TestCase):
    def setUp(self):
        sandbox=tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.root=Path(sandbox.name)
        self.state=news["configure"](self.root,T,None)

    def tick(self,now,answer="ok",wait=0):
        def probe(root,start,source):
            self.assertEqual(root,self.root)
            prepared=json.loads((root/"status.json").read_bytes())
            self.assertEqual(prepared["status"],"requesting")
            self.assertGreaterEqual(prepared["next"], now+60000)
            self.assertIsNotNone(answer)
            return answer,wait
        return news["step"](self.state,self.root,probe,lambda:now)

    def test_exact_grant_and_per_topic_policy(self):
        grant=json.loads((self.root/str(T)/"grant.json").read_bytes())
        self.assertEqual(grant["validUntil"]-grant["validFrom"],86400000)
        self.assertEqual(len(set(grant["sources"])),16)
        for s in grant["sources"]:
            policy=json.loads((self.root/str(T)/(s+".json")).read_bytes())
            self.assertEqual(policy["sourceId"],s)
            self.assertEqual(policy["retention"],"metadata_only")
            self.assertEqual(policy["redistribution"],"prohibited")
        with self.assertRaises(RuntimeError):
            news["configure"](self.root,T+5000,self.state)

    def test_shared_backoff_and_resuming_without_bursts(self):
        self.assertTrue(self.tick(T,"busy"))
        self.assertEqual(self.state["next"],T+300000)
        self.assertTrue(self.tick(T+299999,None))
        self.assertEqual(self.state["attempts"],1)
        self.assertTrue(self.tick(T+300000,"busy",800))
        self.assertEqual(self.state["next"],T+1100000)
        self.state=json.loads((self.root/"status.json").read_bytes())
        self.assertTrue(self.tick(T+1100000,"ok"))
        self.assertEqual(self.state["successes"],1)
        self.assertEqual(self.state["failures"],0)
        self.assertTrue(self.tick(T+1169999,None))
        self.assertEqual(self.state["attempts"],3)
        self.assertTrue(self.tick(T+2000000))
        self.assertEqual(self.state["attempts"],4)
        self.assertGreater(self.state["next"],T+2060000)

    def test_read_only_diagnosis_preserves_backoff_and_counts_consecutive_failures(self):
        path = self.root / "status.json"
        diagnose = news["diagnose"]
        self.assertEqual(diagnose(path, T), {"phase": "unconfigured"})
        self.assertFalse(path.exists())
        self.assertTrue(self.tick(T, "busy", 1800))
        before = path.read_bytes()
        report = diagnose(path, T + 202)
        self.assertEqual(report["phase"], "rate_limited")
        self.assertEqual(report["lastSource"], "gdelt")
        self.assertEqual(report["nextSource"], "gdelt-us-stocks")
        self.assertEqual(report["waitSeconds"], 1800)
        self.assertEqual(report["nextEligibleAt"], news["stamp"](T + 1_800_000))
        self.assertEqual(report["directChecksReservedUntil"], report["grantEndsAt"])
        self.assertEqual(report["consecutiveFailures"], 1)
        stalled = diagnose(path, T + 65_000)
        self.assertEqual(stalled["phase"], "heartbeat_stale")
        self.assertIsNone(stalled["nextSource"])
        self.assertEqual(stalled["directChecksReservedUntil"], report["grantEndsAt"])
        self.assertEqual(path.read_bytes(), before)
        self.assertTrue(self.tick(T + 1_800_000, "ok"))
        updated = diagnose(path, T + 1_800_000)
        self.assertEqual(updated["phase"], "scheduled")
        self.assertEqual(updated["waitSeconds"], 70)
        self.assertEqual(updated["consecutiveFailures"], 0)
        self.assertEqual(updated["successes"], 1)

    def test_read_only_diagnosis_never_promises_retry_after_expiry_or_revocation(self):
        path = self.root / "status.json"
        self.assertTrue(self.tick(T + 60_000, "upstream", 86400))
        report = news["diagnose"](path, T + 60_001)
        self.assertEqual(report["phase"], "no_time_left_for_retry")
        self.assertIsNone(report["waitSeconds"])
        self.assertIsNone(report["nextEligibleAt"])
        self.assertGreater(report["directChecksReservedUntil"], report["grantEndsAt"])
        (self.root / ("stop-" + str(T))).touch()
        self.assertFalse(self.tick(T + 60_002, None))
        stopped = news["diagnose"](path, T + 60_003)
        self.assertEqual(stopped["phase"], "stopped")
        self.assertIsNone(stopped["nextSource"])
        self.assertEqual(stopped["directChecksReservedUntil"], report["directChecksReservedUntil"])

    def test_diagnosis_rejects_malformed_or_untrusted_status(self):
        path = self.root / "status.json"
        for patch in ({"status": "untrusted"}, {"source": "unknown"}, {"attempts": True},
                      {"successes": 1}, {"next": 0}, {"heartbeat": T + 1}, {"extra": 0}):
            path.write_text(json.dumps({**self.state, **patch}), encoding="ascii")
            with self.assertRaises(ValueError):
                news["diagnose"](path, T)
        for value in ['{"attempts":0,' + json.dumps(self.state)[1:], " " * 4097]:
            path.write_text(value, encoding="ascii")
            with self.assertRaises(ValueError):
                news["diagnose"](path, T)

    def test_expiry_rollback_and_revocation_fail_closed(self):
        original=self.state.copy()
        for now,reason in [(T-1,"policy"),(T+86400000-20000,"expired")]:
            self.state=original.copy()
            self.assertFalse(self.tick(now,None))
            self.assertEqual(self.state["status"],reason)
        self.state=original.copy()
        (self.root/("stop-"+str(T))).touch()
        self.assertFalse(self.tick(T,None))
        self.assertEqual(self.state["status"],"stopped")
        self.assertEqual(self.state["attempts"],0)

    def test_no_parallel_owner(self):
        with news["exclusive"](self.root):
            with self.assertRaises(RuntimeError):
                with news["exclusive"](self.root):
                    self.fail("Lock must reject a second writer")

    def test_coverage_and_tone_rotation(self):
        seen=[]
        for i in range(16):
            self.assertTrue(self.tick(T+i*70000))
            seen.append(self.state["source"])
        self.assertEqual(tuple(seen),news["SOURCES"])
        self.assertEqual(self.state["successes"],16)
        self.assertFalse(self.tick(T+16*70000,"denied"))

if __name__=="__main__":
    unittest.main()
