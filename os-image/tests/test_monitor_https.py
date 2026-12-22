"""Exercise the appliance webhook over loopback TLS using an ephemeral certificate."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import ssl
import subprocess
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError


def load_monitor():
    file = Path(__file__).resolve().parents[1] / "live-build-config/config/includes.chroot/usr/local/sbin/casting-monitor"
    loader = importlib.machinery.SourceFileLoader("monitor_https", str(file))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(module)
    return module


class WebhookTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.watch = load_monitor()
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        root = Path(folder.name)
        config = root / "cert.conf"
        config.write_text("""[req]
prompt=no
distinguished_name=subject
x509_extensions=ext
[subject]
CN=127.0.0.1
[ext]
subjectAltName=IP:127.0.0.1
basicConstraints=critical,CA:TRUE
""")
        key, cert = root / "key.pem", root / "cert.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
                        "-config", str(config), "-keyout", str(key), "-out", str(cert)],
                       check=True, capture_output=True)
        cls.cert = str(cert)

        class Receiver(BaseHTTPRequestHandler):
            def do_POST(self):
                cls.requests.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                self.send_response(cls.codes.pop(0) if cls.codes else 204)
                self.send_header("Location", "/unexpected")
                self.end_headers()

            def log_message(self, *args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Receiver)
        cls.addClassCleanup(server.server_close)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(server.shutdown)
        cls.url = f"https://127.0.0.1:{server.server_port}/desk"

    def setUp(self):
        type(self).codes = []
        type(self).requests = []
        self.data = {"at": 1000, "services": {k: {} for k in self.watch.TARGETS}}

    def send(self, seconds=0):
        self.data["at"] += seconds
        with patch.dict(os.environ, SSL_CERT_FILE=self.cert):
            self.watch.notify(self.data, {"url": self.url, "property": "QA"}, self.watch.post_alert)
        # Emulate a new oneshot process reading the on-disk report.
        self.data = json.loads(json.dumps(self.data))

    def test_delayed_recovery_summary(self):
        self.codes.append(503)
        self.data["services"]["iptv-probe"]["incident"] = 1000
        self.send()
        self.assertEqual(self.data["webhook"], "retrying")
        self.assertNotIn(self.url, json.dumps(self.data))
        self.data["services"]["iptv-probe"].clear()
        self.data["services"]["cms"]["incident"] = 1060
        self.send(60)
        self.assertEqual(len(self.requests), 1)
        self.send(60)
        self.assertEqual(self.data["webhook"], "delivered")
        self.assertEqual(self.requests[-1], ("/desk", {"property": "QA", "at": 1120,
            "open": ["cms"], "restored": ["iptv-probe"], "recoveredBeforeDelivery": {"iptv-probe": 1000}}))
        self.send(60)
        self.assertEqual(len(self.requests), 2)
        self.data["services"]["cms"].clear()
        self.send(30)
        self.assertEqual(self.requests[-1][1]["restored"], ["cms"])
        self.assertEqual(len(self.requests), 3)

    def test_outage_entirely_within_backoff(self):
        self.codes.append(503)
        self.data["services"]["backend"]["incident"] = 1000
        self.send()
        self.data["services"]["casting-proxy"]["incident"] = 1030
        self.send(30)
        self.data["services"]["backend"].clear()
        self.data["services"]["casting-proxy"].clear()
        self.send(90)
        self.send(120)
        self.assertEqual(len(self.requests), 2)
        self.assertEqual(self.requests[-1][1]["open"], [])
        self.assertEqual(self.requests[-1][1]["recoveredBeforeDelivery"], {"backend": 1000, "casting-proxy": 1030})

    def test_config_and_no_delivery(self):
        self.send()
        self.assertEqual(self.data["webhook"], "waiting")
        for invalid in (None, {}, {"url": "http://127.0.0.1", "property": "test"},
                        {"url": "https://127.0.0.1:bad", "property": "test"}):
            self.watch.notify(self.data, invalid, self.watch.post_alert)
            self.assertEqual(self.data["webhook"], "invalid")
        self.send()
        self.assertEqual(self.data["webhook"], "waiting")
        self.assertEqual(self.requests, [])

    def test_reject_untrusted_receiver_and_redirect(self):
        with self.assertRaises(URLError):
            self.watch.post_alert(self.url, {})
        self.codes.append(307)
        with patch.dict(os.environ, SSL_CERT_FILE=self.cert), self.assertRaises(HTTPError):
            self.watch.post_alert(self.url, {})
        self.assertEqual(self.requests, [("/desk", {})])


if __name__ == "__main__":
    unittest.main()
