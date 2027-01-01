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

    def test_ab_security_keeps_only_shared_guest_dns_after_state_reset(self):
        prepare = (ROOT / "os-image/ab/prepare-root.sh").read_text()
        state = prepare.split("for name in security-service ", 1)[1].split("case ", 1)[0]
        self.assertIn("StateDirectory=\nReadWritePaths=/srv/casting/$name", state)
        after = state.split("done\n", 1)[1]
        self.assertIn("""printf 'StateDirectory=guest-names\\n' >> "$root/etc/systemd/system/security-service.service.d/state.conf" """.strip(), after)
        self.assertNotIn("ReadWritePaths=/var/lib\n", state)

    def test_the_traffic_engine_is_unprivileged_because_it_reads_hostile_traffic(self):
        lines = (ROOT / "security-service/deploy/security-engine.service").read_text().splitlines()
        for setting in ("User=security-engine", "CapabilityBoundingSet=CAP_NET_ADMIN", "NoNewPrivileges=yes",
                        "ProtectSystem=strict", "ProtectHome=yes", "PrivateTmp=yes", "PrivateDevices=yes"):
            with self.subTest(setting=setting):
                self.assertIn(setting, lines)

    def test_multicast_reads_packets_from_tvs_with_only_the_two_powers_it_needs(self):
        base = ROOT / "os-image/live-build-config/config"
        lines = (base / "includes.chroot/etc/systemd/system/hotel-multicast.service").read_text().splitlines()
        for setting in ("CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW", "NoNewPrivileges=yes", "ProtectSystem=strict",
                        "ProtectHome=yes", "PrivateTmp=yes", "PrivateDevices=yes"):
            with self.subTest(setting=setting):
                self.assertIn(setting, lines)
        self.assertIn("systemctl enable hotel-multicast.service", (base / "hooks/live/0026-enable-hotel-multicast.hook.chroot").read_text())

    def test_an_internet_line_is_dialled_with_only_the_powers_it_needs_and_never_by_a_silent_spare(self):
        base = ROOT / "os-image/live-build-config/config"
        lines = (base / "includes.chroot/etc/systemd/system/hotel-pppoe@.service").read_text().splitlines()
        for setting in ("CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW", "NoNewPrivileges=yes", "ProtectSystem=strict", "ProtectHome=yes",
                        "PrivateTmp=yes", "DevicePolicy=closed", "ConditionPathExists=!/run/hotel-pair/standby"):
            with self.subTest(setting=setting):
                self.assertIn(setting, lines)
        self.assertIn("ppp", (base / "package-lists/hotel-gateway.list.chroot").read_text().splitlines())

    def test_a_silent_spare_runs_none_of_the_hotel(self):
        base = ROOT / "os-image/live-build-config/config"
        units = base / "includes.chroot/etc/systemd/system"
        for name in [*(f"{s}.service" for s in SERVICES if s != "device-status"), "hotel-multicast.service", "strongswan.service", "frr.service", "casting-platform.service",
                     "casting-backup.service", "casting-backup.timer", "aurora-copy.service", "aurora-copy.timer", "casting-monitor.service", "casting-monitor.timer"]:
            with self.subTest(unit=name):
                lines = (units / f"{name}.d/hotel-pair.conf").read_text().splitlines()
                self.assertIn("ConditionPathExists=!/run/hotel-pair/standby", lines)
                self.assertIn("After=hotel-pair-gate.service", lines)
        # Silent has to come before the first address.
        self.assertIn("systemd-networkd.service", (units / "hotel-pair-gate.service").read_text().split("Before=", 1)[1].split("\n")[0])
        for setting in ("NoNewPrivileges=yes", "ProtectSystem=strict", "ProtectHome=yes", "PrivateTmp=yes"):
            self.assertIn(setting, (units / "hotel-pair.service").read_text().splitlines())
        self.assertIn("hotel-pair-gate.service hotel-pair.service", (base / "hooks/live/0028-enable-hotel-pair.hook.chroot").read_text())

    def test_updates_write_only_to_the_start_up_choice_and_the_data_disk(self):
        base = ROOT / "os-image/live-build-config/config"
        lines = (base / "includes.chroot/etc/systemd/system/hotel-update.service").read_text().splitlines()
        for setting in ("NoNewPrivileges=yes", "ProtectSystem=strict", "ReadWritePaths=/run -/boot/efi -/srv/casting", "ProtectHome=yes", "PrivateTmp=yes"):
            with self.subTest(setting=setting):
                self.assertIn(setting, lines)
        self.assertIn("systemctl enable hotel-update.service", (base / "hooks/live/0029-enable-hotel-update.hook.chroot").read_text())
        # Its memory has to survive the change of system disk, or an update that failed would be tried every night.
        self.assertIn("hotel-pair hotel-update; do", (ROOT / "os-image/ab/prepare-root.sh").read_text())
        # A release that can't be updated again must not be kept.
        self.assertIn(" hotel-update ", (ROOT / "os-image/ab/casting-boot-health").read_text().split("for service in containerd", 1)[1].split("; do")[0].replace("\\\n", " "))

    def test_ssl_inspection_has_no_privileges_and_its_key_is_not_in_the_unit(self):
        text = (ROOT / "security-service/deploy/security-tls.service").read_text()
        for setting in ("User=security-tls", "CapabilityBoundingSet=", "NoNewPrivileges=yes", "ProtectSystem=strict",
                        "ProtectHome=yes", "PrivateTmp=yes", "PrivateDevices=yes"):
            with self.subTest(setting=setting):
                self.assertIn(setting, text.splitlines())
        self.assertNotIn("ca.key", text)
        # Reachable only through this computer's own firewall.
        self.assertIn("ListenStream=127.0.0.1:9443", (ROOT / "security-service/deploy/security-tls.socket").read_text())


if __name__ == "__main__":
    unittest.main()
