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
        with self.assertRaisesRegex(RuntimeError,'b'):
            cluster.start('a')
        cluster.command.assert_called_once_with('b','domstate')
        cluster.command = Mock(side_effect=['shut off','running','shut off','running','ok','running'])
        domain = cluster.start('b')
        with self.assertRaises(RuntimeError):
            domain.fence()
        self.assertIsNone(domain.returncode)

    def test_transient_hypervisor_outage_does_not_promote_or_spend_budget(self):
        config = self.root / 'domains.json'
        ids = {n: str(uuid.uuid4()) for n in 'ab'}
        config.write_text(json.dumps({n: dict(uuid=uid, uri="qemu:///system") for n,uid in ids.items()}))
        # Read-only fake virsh. Fail the first standby and first active poll.
        virsh = self.root / 'virsh'
        virsh.write_text(f"""#!/bin/sh
echo "$3 $4" >> commands
test "$3" = domstate || exit 2
if test "$4" = {ids['b']}; then
  if ! test -f first; then touch first; exit 1; fi
  echo 'shut off'
else
  if test -f running && ! test -f second; then touch second; exit 1; fi
  touch running
  echo running
fi
""")
        virsh.chmod(0o700)
        cmd = [sys.executable, str(PAIR), '--libvirt', str(self.state), str(config),
               '/usr/bin/true', '--interval', '1', '--attempts', '1', '--limit', '1']
        log = self.root / 'events'
        with log.open('w') as out:
            proc = subprocess.Popen(cmd, cwd=self.root, stdout=out,
                                    env={**os.environ, 'PATH': str(self.root)+os.pathsep+os.environ['PATH']})
            try:
                for _ in range(100):
                    if '"ready", "node": "a"' in log.read_text():
                        break
                    time.sleep(.1)
                self.assertIn('"ready", "node": "a"', log.read_text())
                self.assertEqual(log.read_text().count('management-unavailable'), 2)
                self.assertEqual(json.loads(self.state.read_text()), dict(node="a", failures=[]))
                self.assertTrue(all(c.startswith('domstate ') for c in (self.root/'commands').read_text().splitlines()))
            finally:
                proc.terminate()
                proc.wait(timeout=10)

    def test_mirror_profile_will_not_reopen_stale_primary(self):
        vm = self.root/'vm'
        vm.mkdir()
        qemu = self.root/'qemu-system-x86_64'
        qemu.write_text('#!/bin/sh\necho "$@"\n')
        qemu.chmod(0o700)
        def launch(node):
            return subprocess.run(['bash', str(ROOT/'tests/pair/launch.sh'), node], cwd=self.root,
                                  env={**os.environ, 'PAIR_STORAGE':'mirror',
                                       'PATH':str(self.root)+os.pathsep+os.environ['PATH']},
                                  text=True,capture_output=True)
        self.assertNotEqual(launch('b').returncode,0)
        a = launch('a')
        self.assertIn('vote-threshold=2',a.stdout)
        self.assertIn('vm/disk.img',a.stdout)
        self.assertIn('vm/b.img',a.stdout)
        (vm/'seeded').touch()
        b = launch('b')
        self.assertIn('vm/b.img',b.stdout)
        self.assertNotIn('vm/disk.img',b.stdout)
        self.assertNotEqual(launch('a').returncode,0)
        self.assertNotEqual(launch('b').returncode,0)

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
