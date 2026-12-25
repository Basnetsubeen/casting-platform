"""Who wants which channel, from the messages TVs and other routers send."""
import importlib.machinery
import importlib.util
import json
import struct
import tempfile
import time
import unittest
from pathlib import Path

FILE = Path(__file__).resolve().parents[1] / "live-build-config/config/includes.chroot/usr/local/sbin/hotel-multicast"
loader = importlib.machinery.SourceFileLoader("hotel_multicast", str(FILE))
m = importlib.util.module_from_spec(importlib.util.spec_from_loader("hotel_multicast", loader))
loader.exec_module(m)

G, TV = "239.1.1.5", "10.20.1.9"


def v2(kind, group):
    return m.message(kind, 0, group)


def v3(*records):
    body = b"".join(struct.pack("!BBH4s", t, 0, len(sources), m.packed(g)) + b"".join(map(m.packed, sources)) for t, g, sources in records)
    data = struct.pack("!BBHHH", 0x22, 0, 0, 0, len(records)) + body
    return data[:2] + struct.pack("!H", m.checksum(data)) + data[4:]


class Wanted(unittest.TestCase):
    def setUp(self):
        self.w = m.Wanted({"vlan1": "10.20.1.1", "vlan2": "10.20.2.1"})

    def test_a_report_counts_until_the_tv_stops_answering(self):
        self.w.heard("vlan1", TV, v2(0x16, G), 0)
        self.assertEqual(self.w.networks(G, 100), ["vlan1"])
        self.assertEqual(self.w.networks(G, 131), [])

    def test_leaving_asks_whether_anyone_else_is_watching(self):
        self.w.heard("vlan1", TV, v2(0x16, G), 0)
        self.assertEqual(self.w.heard("vlan1", TV, v2(0x17, G), 10), [G])
        self.assertEqual(self.w.networks(G, 11), ["vlan1"])
        self.assertEqual(self.w.networks(G, 13), [])

    def test_another_tv_keeps_the_channel(self):
        self.w.heard("vlan1", TV, v2(0x16, G), 0)
        self.w.heard("vlan1", TV, v2(0x17, G), 10)
        self.w.heard("vlan1", "10.20.1.8", v2(0x16, G), 11)
        self.assertEqual(self.w.networks(G, 60), ["vlan1"])

    def test_leaving_a_channel_nobody_asked_for_does_nothing(self):
        self.assertEqual(self.w.heard("vlan1", TV, v2(0x17, G), 0), [])

    def test_newer_reports_join_and_leave(self):
        self.w.heard("vlan2", TV, v3((4, G, []), (6, "239.1.1.6", [])), 0)
        self.assertEqual(self.w.networks(G, 1), ["vlan2"])
        self.assertEqual(self.w.networks("239.1.1.6", 1), [])
        self.assertEqual(self.w.heard("vlan2", TV, v3((3, G, [])), 5), [G])
        self.w.heard("vlan2", TV, v3((5, G, ["10.9.9.9"])), 6)
        self.assertEqual(self.w.networks(G, 60), ["vlan2"])

    def test_the_lowest_address_asks(self):
        self.assertIsNone(self.w.other("vlan2", 0))
        self.w.heard("vlan2", "10.20.2.9", m.message(0x11, 100, "0.0.0.0"), 0)
        self.assertIsNone(self.w.other("vlan2", 1))
        self.w = m.Wanted({"vlan2": "10.20.2.10"})
        self.w.heard("vlan2", "10.20.2.9", m.message(0x11, 100, "0.0.0.0"), 0)
        self.assertEqual(self.w.other("vlan2", 1), "10.20.2.9")
        self.assertIsNone(self.w.other("vlan2", 300))
        # A switch that asks without an address of its own never takes over.
        self.w.heard("vlan2", "0.0.0.0", m.message(0x11, 100, "0.0.0.0"), 400)
        self.assertIsNone(self.w.other("vlan2", 401))

    def test_damaged_and_unknown_messages_are_ignored(self):
        good = v2(0x16, G)
        for data in (b"", good[:7], good[:-1] + b"\x07", v3((4, G, []))[:-2], b"\x22" + b"\xff" * 40, v2(0x16, "10.1.1.1"), v2(0x16, "224.0.0.251"), v2(0x16, "239.255.255.250")):
            self.assertEqual(self.w.heard("vlan1", TV, data, 0), [])
        self.assertEqual(self.w.groups(1), [])
        self.w.heard("vlan1", "10.20.1.1", good, 0)
        self.assertEqual(self.w.groups(1), [], "our own message")

    def test_one_device_cannot_fill_the_memory(self):
        for n in range(3000):
            self.w.heard("vlan1", TV, v2(0x16, f"239.5.{n // 250}.{n % 250}"), 0)
        self.assertEqual(len(self.w.groups(1)), m.MOST)


class Settings(unittest.TestCase):
    def read(self, data):
        with tempfile.NamedTemporaryFile("w", suffix=".json") as f:
            f.write(data if isinstance(data, str) else json.dumps(data))
            f.flush()
            return m.settings(f.name)

    def test_reads_what_the_network_service_saved(self):
        s = self.read({"version": 2, "multicast": {"networks": ["vlan1"], "from": "vlan4", "channels": ["239.1.1.0/24"], "sources": ["10.20.4.9"]}})
        self.assertEqual((s.networks, s.source), (["vlan1"], "vlan4"))
        self.assertTrue(s.listed("239.1.1.5"))
        self.assertFalse(s.listed("239.1.2.5"))
        self.assertTrue(s.sender("10.20.4.9"))
        self.assertFalse(s.sender("10.20.4.8"))

    def test_off_when_there_is_nothing_to_do(self):
        for data in ({"version": 2}, {"ports": []}, "", "{"):
            self.assertIsNone(self.read(data))
        self.assertIsNone(m.settings("/nonexistent"))

    def test_any_sender_when_none_is_named(self):
        self.assertTrue(self.read({"multicast": {"networks": ["vlan1"], "from": "port1", "channels": ["239.1.1.1"]}}).sender("192.0.2.1"))



class Floods(unittest.TestCase):
    def test_one_message_can_only_name_what_fits_in_a_packet(self):
        w = m.Wanted({"vlan1": "10.20.1.1"})
        w.heard("vlan1", TV, v3(*[(4, f"239.1.{i // 250}.{i % 250}", []) for i in range(400)]), 0)
        self.assertEqual(len(w.until), m.RECORDS)

    def test_a_device_that_never_stops_sending_cannot_stop_the_questions(self):
        class Flood:
            end = time.monotonic() + 5

            def recvmsg(self, *_):
                assert time.monotonic() < self.end, "it kept reading"
                return bytes([0x45]) + bytes(8) + b"\x02" + bytes(10) + v2(0x16, G), [], 0, (TV, 0)

        router = m.Router.__new__(m.Router)
        router.raw, router.by_index, router.wanted = Flood(), {}, m.Wanted({})
        router.receive(0)


if __name__ == "__main__":
    unittest.main()
