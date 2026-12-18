"""No hypervisor permissions required. Exercise ownership, fencing and partition handling."""
import json
import os
from pathlib import Path
import runpy
import signal
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]
PAIR = ROOT / 'ha' / 'pair.py'
Domains = runpy.run_path(str(ROOT / 'ha' / 'domains.py'))['Domains']
relay = runpy.run_path(str(ROOT / 'support' / 'relay.py'))


class TestPair(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.state = self.root / 'pair.json'

    def test_partition_or_other_owner_prevents_activation(self):
        config = self.root / 'domains.json'
        config.write_text(json.dumps({n: dict(uuid=str(uuid.uuid4()),uri="qemu:///system") for n in "ab"}))
        cluster = Domains(config)
        for state in ('running','paused','unknown'):
            cluster.command = Mock(return_value=state)
            with self.assertRaises(RuntimeError):
                cluster.start('b')
            cluster.command.assert_called_once_with('a','domstate')
        cluster.command = Mock(side_effect=TimeoutError())
        with self.assertRaises(TimeoutError):
            cluster.start('a')
        cluster.command.assert_called_once_with('b','domstate')
        cluster.command = Mock(side_effect=['shut off','running','running','ok','running'])
        domain = cluster.start('b')
        with self.assertRaises(RuntimeError):
            domain.fence()
        self.assertIsNone(domain.returncode)

    def test_exit_budget_persists(self):
        cmd=[sys.executable,str(PAIR),str(self.state),'/usr/bin/false','/usr/bin/true','--limit','2']
        for count in [2,0]:
            result=subprocess.run(cmd,timeout=10,capture_output=True,text=True)
            self.assertEqual(result.returncode,2)
            self.assertEqual(result.stdout.count('"event": "boot"'),count)
            self.assertIn('maintenance-required',result.stdout)

    def test_missing_probes_fence_before_promotion(self):
        for name,body in [('launch','exec sleep 60'),('probe','test "$1" = b || test ! -f outage')]:
            p=self.root/name
            p.write_text('#!/bin/sh\n'+body+'\n')
            p.chmod(0o700)
        cmd=[sys.executable,str(PAIR),str(self.state),'./launch','./probe','--interval','1','--attempts','2']
        log=self.root/'events'
        def wait(text):
            for _ in range(120):
                if text in log.read_text():
                    return
                time.sleep(.1)
            self.fail(log.read_text())
        with log.open('w') as out:
            p=subprocess.Popen(cmd,cwd=self.root,stdout=out)
            try:
                wait('"ready", "node": "a"')
                concurrent=subprocess.run(cmd,cwd=self.root,timeout=3,capture_output=True)
                self.assertNotEqual(concurrent.returncode,0)
                (self.root/'outage').touch()
                wait('"ready", "node": "b"')
                events=[json.loads(line)['event'] for line in log.read_text().splitlines()]
                self.assertEqual(events,['boot','ready','missed','missed','fenced','boot','ready'])
                self.assertEqual(json.loads(self.state.read_text())['node'],'b')
            finally:
                p.terminate()
                p.wait(timeout=15)

    def test_relay_rejects_bad_scope_and_stale_documents(self):
        import base64
        key=lambda:base64.b64encode(os.urandom(32)).decode()
        now=100000
        site=dict(key=key(),address='10.252.0.3')
        grant=dict(key=key(),address='10.253.0.1',port=22,target=site['address'],until=now+80000)
        doc=dict(sites=[site],grants=[grant],at=now)
        peers,rules=relay['plan'](doc,now)
        self.assertEqual(len(peers),2)
        self.assertIn('timeout 60000ms',rules[0])
        with self.assertRaises(ValueError):
            relay['plan'](doc,now+31000)
        for change in [dict(key=site['key']),dict(address='192.168.1.1'),dict(port=80),dict(target='10.252.0.5')]:
            with self.assertRaises(ValueError):
                relay['plan']({**doc,'grants':[{**grant,**change}]},now)
