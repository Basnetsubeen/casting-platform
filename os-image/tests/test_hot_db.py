import importlib.util
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch
import runpy

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('hot', root / 'ha/hot_db.py')
hot = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hot)


class HotDB(unittest.TestCase):
    def test_no_promotion_without_verified_owner_and_replay(self):
        for states, answer in [(['running'], 't'), (['exited','exited'], 't'),
                               (['exited','running'], 'f'), (['exited','running','running'], 't')]:
            with patch.object(hot, 'status', side_effect=states), patch.object(hot,'query',return_value=answer) as q, patch.object(hot,'docker') as docker:
                with self.assertRaises(RuntimeError):
                    hot.promote('old','new','service',('123','0/FF'))
                self.assertNotIn('pg_promote', str(q.call_args_list))
                docker.assert_not_called()

    def test_insufficient_proof(self):
        for result in [[''], ['123|0/AB','f'], ['123|0/AB','t']]:
            with patch.object(hot,'query',side_effect=result):
                self.assertEqual(bool(hot.armed('a','b')), result[-1]=='t')

    def test_monitor_sends_only_aggregates(self):
        watch=runpy.run_path(str(root/'live-build-config/config/includes.chroot/usr/local/sbin/casting-monitor'))
        sample=watch['security_sample']
        journal=json.dumps({'MESSAGE':'Failed password for invalid user example from 192.0.2.5'})
        rules=[dict(chain=dict(table='hotelgw', family='inet', type='filter', policy='drop', hook=h))
               for h in ['input','forward']]
        for entries, policy in [(rules, 'drop'),(rules[:1], 'changed'),([], 'changed')]:
            with patch.dict(sample.__globals__,run=lambda *a,**kw: journal if a[0]=='journalctl' else json.dumps(dict(nftables=entries))):
                self.assertEqual(sample(),dict(ssh=1,firewall=policy))
        def fail(*a,**kw):
            raise subprocess.TimeoutExpired('test',1)
        with patch.dict(sample.__globals__,run=fail):
            self.assertEqual(sample(),dict(ssh=None,firewall='unknown'))
