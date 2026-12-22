"""Debian 12 with OpenSSL 3 and stunnel4. Ephemeral CA and private loopback only."""
import hashlib
import os
from pathlib import Path
import socket
import ssl
import subprocess
import tempfile
import unittest

from rotate_tls import rotate, run, verify_remote


class TestRotation(unittest.TestCase):
    def test_switch_and_rollback(self):
        with tempfile.TemporaryDirectory() as folder, socket.socket() as sock:
            root = Path(folder)
            name = "support.example.invalid"
            src = root/"acme/live"/name
            src.mkdir(parents=True)
            sock.bind(("127.0.0.1", 0))
            address = sock.getsockname()
            sock.close()
            ca = root/"issuer.pem"
            managed = root/"managed.pem"
            key = src/"privkey.pem"
            chain = src/"fullchain.pem"
            run("openssl","req","-new","-x509","-nodes","-newkey","ec","-pkeyopt","ec_paramgen_curve:prime256v1",
                "-keyout", root/"ca.key","-out",ca,"-days","60","-subj","/CN=TestCA")
            def issue(days, host=name):
                (root/"ext").write_text("subjectAltName=DNS:"+host+"\nextendedKeyUsage=serverAuth\n")
                run("openssl","req","-new","-nodes","-newkey","ec","-pkeyopt","ec_paramgen_curve:prime256v1",
                    "-out",root/"req","-keyout",key,"-subj","/CN="+host)
                run("openssl","x509","-req","-in",root/"req","-CA",ca,"-CAkey",root/"ca.key",
                    "-days",str(days),"-extfile",root/"ext","-out",chain)
                return hashlib.sha256(run("openssl","x509","-in",chain,"-outform","DER")).digest()
            server = None
            def stop():
                if server:
                    server.terminate()
                    server.wait(timeout=5)
            def restart():
                nonlocal server
                stop()
                conf = root/"stunnel.conf"
                conf.write_text(f"""foreground = yes
pid =
[management]
accept = 127.0.0.1:{address[1]}
connect = 127.0.0.1:1
cert = {managed}
key = {managed}
""")
                server = subprocess.Popen(["stunnel4", conf], stderr=subprocess.DEVNULL)
            self.addCleanup(stop)
            def deploy(**kwargs):
                return rotate(root,name,address,restart,**kwargs)
            issue(10)
            self.assertTrue(deploy())
            self.assertFalse(deploy())
            current = issue(20)
            self.assertTrue(deploy())
            previous = managed.read_bytes()
            self.assertEqual(managed.stat().st_mode & 0o777,0o600)
            issue(5)
            with self.assertRaises(ValueError):
                deploy()
            issue(30,"wrong.example.invalid")
            with self.assertRaises(subprocess.CalledProcessError):
                deploy()
            issue(30)
            def fail(*args):
                raise RuntimeError("Probe failure")
            with self.assertRaises(RuntimeError):
                deploy(probe=fail)
            self.assertEqual(managed.read_bytes(),previous)
            verify_remote(address,name,ca,current)
            key.write_bytes((root/"ca.key").read_bytes())
            with self.assertRaises(ssl.SSLError):
                deploy()
            self.assertEqual(managed.read_bytes(),previous)


if __name__ == "__main__":
    unittest.main()
