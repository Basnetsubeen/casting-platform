"""Host services run as root, so each one must keep the operating system read-only to itself."""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# network-config-service replaces /etc/nftables.conf by rename, which needs a writable /etc.
PROTECT = {"network-config-service": "yes"}
SERVICES = ["device-manager", "device-status", "headend-service", "iptv-hls", "iptv-probe", "network-config-service", "pms-service", "portal-service",
            "security-service"]


class ServiceSandbox(unittest.TestCase):
    def test_every_host_service_is_sandboxed(self):
        for name in SERVICES:
            lines = (ROOT / name / "deploy" / f"{name}.service").read_text().splitlines()
            for setting in ("NoNewPrivileges=yes", "ProtectHome=yes", "PrivateTmp=yes",
                            "ProtectSystem=" + PROTECT.get(name, "strict")):
                with self.subTest(service=name, setting=setting):
                    self.assertIn(setting, lines)

    def test_portal_can_still_write_the_guest_dhcp_settings(self):
        unit = (ROOT / "portal-service/deploy/portal-service.service").read_text()
        self.assertIn("ReadWritePaths=/etc/dnsmasq.d\n", unit)

    def test_the_traffic_engine_is_unprivileged_because_it_reads_hostile_traffic(self):
        lines = (ROOT / "security-service/deploy/security-engine.service").read_text().splitlines()
        for setting in ("User=security-engine", "CapabilityBoundingSet=CAP_NET_ADMIN", "NoNewPrivileges=yes",
                        "ProtectSystem=strict", "ProtectHome=yes", "PrivateTmp=yes", "PrivateDevices=yes"):
            with self.subTest(setting=setting):
                self.assertIn(setting, lines)


if __name__ == "__main__":
    unittest.main()
