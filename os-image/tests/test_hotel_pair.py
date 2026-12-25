"""When a spare takes over, and above all when it must not."""
import importlib.machinery
import importlib.util
import tempfile
import types
import unittest
from pathlib import Path

FILE = Path(__file__).resolve().parents[1] / "live-build-config/config/includes.chroot/usr/local/sbin/hotel-pair"
loader = importlib.machinery.SourceFileLoader("hotel_pair", str(FILE))
p = importlib.util.module_from_spec(importlib.util.spec_from_loader("hotel_pair", loader))
loader.exec_module(p)

GOOD = {"ready": True, "lan": True}


class World:
    """Two devices and the two ways they hear each other. Time moves in tenths of a second."""

    def __init__(self, a=("active", 1), b=("spare", 1)):
        self.now, self.up, self.cable, self.lan = 0.0, {"a", "b"}, True, True
        self.local = {"a": dict(GOOD), "b": dict(GOOD)}
        self.m = {side: p.Machine(side, {"was": was, "term": term, "copied": True}, 0.0) for side, (was, term) in (("a", a), ("b", b))}
        self.answers = {"a": False, "b": False}  # someone else answers on the gateway's address

    def start(self, side):
        old = self.m[side]
        self.m[side] = p.Machine(side, {"was": old.was, "term": old.term, "copied": True}, self.now)
        self.up.add(side)

    def run(self, seconds):
        both = 0
        for _ in range(round(seconds * 10)):
            self.now += 0.1
            for side in sorted(self.up):
                me, other = self.m[side], "b" if side == "a" else "a"
                if other in self.up:
                    for path, works in (("cable", self.cable), ("lan", self.lan)):
                        if works:
                            me.heard(path, self.m[other].says(self.local[other]), self.now)
                if me.step(self.now, self.local[side]) == "ask":
                    gateway = other in self.up and self.m[other].role == "active" and self.lan
                    me.answer(gateway or self.answers[side], self.now)
            both += {self.m[s].role for s in self.up} == {"active"} and len(self.up) == 2
        return both

    def roles(self):
        return {s: self.m[s].role for s in sorted(self.up)}


class Deciding(unittest.TestCase):
    def test_starts_as_it_ended(self):
        w = World()
        w.run(10)
        self.assertEqual(w.roles(), {"a": "active", "b": "spare"})

    def test_neither_serves_before_it_has_listened(self):
        w = World()
        w.up = {"a"}
        w.run(5)
        self.assertEqual(w.roles(), {"a": "listen"})
        w.run(10)
        self.assertEqual(w.roles(), {"a": "active"})

    def test_the_spare_takes_over_within_seconds_when_the_first_dies(self):
        w = World()
        w.run(10)
        w.up.remove("a")
        w.run(p.DEAD - 0.5)
        self.assertEqual(w.roles(), {"b": "spare"})
        w.run(1.5)
        self.assertEqual(w.roles(), {"b": "active"})
        self.assertEqual(w.m["b"].term, 2)

    def test_says_protected_only_while_the_spare_could_take_over_now(self):
        w, pair = World(), types.SimpleNamespace(release="1")
        w.run(10)

        def problem():
            w.m["a"].heard("cable", {**w.m["b"].says(GOOD), "able": w.m["b"].able(w.now), "release": "1"}, w.now)
            return p.Pair.problem(pair, w.m["a"], w.now, True)
        self.assertIsNone(problem())
        w.m["b"].seen["cable"] = w.now - 20  # the cable is back, but the spare has not heard anything over it yet
        self.assertEqual(problem(), "The spare is not ready to take over yet.")
        w.run(1)
        self.assertIsNone(problem())
        w.m["b"].become("gone", w.now)  # its last words while it shuts down
        self.assertEqual(problem(), "The spare is not ready to take over yet.")

    def test_the_old_one_comes_back_as_the_spare(self):
        w = World()
        w.run(10)
        w.up.remove("a")
        w.run(10)
        w.start("a")
        self.assertEqual(w.run(30), 0)
        self.assertEqual(w.roles(), {"a": "spare", "b": "active"})

    def test_a_pulled_cable_is_not_a_dead_device(self):
        w = World()
        w.run(10)
        w.cable = False
        self.assertEqual(w.run(600), 0)
        self.assertEqual(w.roles(), {"a": "active", "b": "spare"})

    def test_a_hotel_network_fault_is_not_a_dead_device(self):
        w = World()
        w.run(10)
        w.lan = False
        self.assertEqual(w.run(600), 0)
        self.assertEqual(w.roles(), {"a": "active", "b": "spare"})

    def test_losing_one_path_and_later_the_other_never_makes_two_gateways(self):
        for first, second in (("cable", "lan"), ("lan", "cable")):
            w = World()
            w.run(10)
            setattr(w, first, False)
            w.run(60)
            setattr(w, second, False)
            self.assertEqual(w.run(900), 0, first)

    def test_an_answer_from_the_gateway_address_stops_a_takeover(self):
        w = World()
        w.run(10)
        w.answers["b"] = True  # the pair service on the first died, its gateway did not
        w.up.remove("a")
        w.run(120)
        self.assertEqual(w.roles(), {"b": "spare"})
        self.assertIn("still answers", w.m["b"].why)
        w.answers["b"] = False
        w.run(5)
        self.assertEqual(w.roles(), {"b": "active"})

    def test_a_spare_without_a_copy_or_a_network_stays_out(self):
        for missing in ("ready", "lan"):
            w = World()
            w.run(10)
            w.local["b"][missing] = False
            w.up.remove("a")
            w.run(400)
            self.assertEqual(w.roles(), {"b": "spare"}, missing)

    def test_both_active_after_a_split_ends_with_the_newer_one(self):
        w = World(a=("active", 1), b=("active", 2))
        w.cable = w.lan = False
        w.run(20)
        self.assertEqual(w.roles(), {"a": "active", "b": "active"})
        w.cable = True
        w.run(1)
        self.assertEqual(w.roles(), {"a": "spare", "b": "active"})

    def test_after_a_power_cut_the_one_that_served_serves_again(self):
        w = World(a=("spare", 7), b=("active", 7))
        self.assertEqual(w.run(30), 0)
        self.assertEqual(w.roles(), {"a": "spare", "b": "active"})

    def test_after_a_power_cut_a_spare_alone_waits_then_serves(self):
        w = World()
        w.up = {"b"}
        w.run(p.ALONE - 5)
        self.assertEqual(w.roles(), {"b": "listen"})
        w.run(10)
        self.assertEqual(w.roles(), {"b": "active"})

    def test_switching_on_purpose_never_leaves_two(self):
        w = World()
        w.run(10)
        self.assertIsNone(w.m["a"].leave(w.now, "Someone asked"))
        self.assertEqual(w.run(20), 0)
        self.assertEqual(w.roles(), {"a": "spare", "b": "active"})

    def test_a_switch_nobody_takes_is_taken_back(self):
        w = World()
        w.run(10)
        w.answers["b"] = True
        w.m["a"].leave(w.now, "Someone asked")
        w.run(p.HANDOVER + 20)
        self.assertEqual(w.roles(), {"a": "active", "b": "spare"})

    def test_no_switch_without_a_spare_that_is_ready(self):
        w = World()
        w.run(10)
        w.local["b"]["ready"] = False
        w.run(1)
        self.assertIn("not ready", w.m["a"].leave(w.now, "Someone asked"))
        self.assertEqual(w.roles()["a"], "active")

    def test_losing_every_hotel_cable_hands_over_once(self):
        w = World()
        w.run(10)
        w.local["a"]["lan"] = False
        self.assertEqual(w.run(20), 0)
        self.assertEqual(w.roles(), {"a": "spare", "b": "active"})
        w.local["a"]["lan"], w.local["b"]["lan"] = True, False
        w.run(60)
        self.assertEqual(w.roles()["b"], "active", "a second handover waits, or a loose cable would swap them all day")

    def test_a_removed_spare_never_wakes_up(self):
        w = World()
        w.run(10)
        w.m["b"].retire()
        w.up.remove("a")
        w.run(1000)
        self.assertEqual(w.roles(), {"b": "removed"})


class Messages(unittest.TestCase):
    def setUp(self):
        self.a, self.b = p.Voice(b"k" * 20, "a"), p.Voice(b"k" * 20, "b")

    def test_a_message_counts_once_the_other_has_answered(self):
        self.assertIsNone(self.b.read(self.a.write({"role": "active"}, 1), 1)[1])
        first = self.b.write({"role": "spare"}, 1)
        self.assertEqual(self.a.read(first, 1)[1], {"role": "spare"})
        self.assertEqual(self.b.read(self.a.write({"role": "active"}, 2), 2)[1], {"role": "active"})

    def test_a_recording_played_back_later_proves_nothing(self):
        self.b.read(self.a.write({}, 1), 1)
        self.a.read(self.b.write({}, 1), 1)
        recorded = self.a.write({"role": "active"}, 1)
        self.assertIsNotNone(self.b.read(recorded, 1)[1])
        self.b.write({}, 20)
        self.b.write({}, 30)
        self.assertIsNone(self.b.read(recorded, 30)[1])

    def talk(self, start, seconds):
        heard = {"a": 0, "b": 0}
        for t in range(start, start + seconds):
            for me, other, name in ((self.a, self.b, "b"), (self.b, self.a, "a")):
                heard[name] += other.read(me.write({}, t), t)[1] is not None
        return heard

    def test_they_find_each_other_again_after_one_restarts(self):
        self.talk(0, 10)
        self.b = p.Voice(b"k" * 20, "b")
        heard = self.talk(10, 10)
        self.assertGreaterEqual(min(heard.values()), 5)

    def test_they_find_each_other_again_after_the_cable_was_out(self):
        self.talk(0, 10)
        for t in range(10, 30):
            self.a.write({}, t), self.b.write({}, t)
        self.assertGreaterEqual(min(self.talk(30, 10).values()), 5)

    def test_playing_back_old_messages_does_not_deafen_them(self):
        self.talk(0, 5)
        old = self.a.write({}, 5)
        self.talk(5, 10)
        for t in range(15, 25):
            self.b.read(self.a.write({}, t), t)
            self.b.read(old, t)
            self.assertIsNotNone(self.a.read(self.b.write({}, t), t)[1])

    def test_wrong_key_own_echo_and_rubbish_are_ignored(self):
        other = p.Voice(b"x" * 20, "a")
        for data in (other.write({}, 1), self.b.write({}, 1), b"", b"x" * 40, self.a.write({}, 1)[:-1], b"\0" * 1500):
            self.assertEqual(self.b.read(data, 1), (False, None))


class Setup(unittest.TestCase):
    def test_the_key_carries_the_port_and_refuses_a_typing_mistake(self):
        key = p.new_key("port4")
        self.assertEqual(p.read_key(key)[0], "port4")
        self.assertEqual(p.read_key(" " + key.lower().replace("-", " ") + "\n"), p.read_key(key))
        swapped = key[:-1] + ("A" if key[-1] != "A" else "B")
        for wrong in ("", "4", swapped, key + "A", "9" + key[1:]):
            with self.assertRaises(p.Refused):
                p.read_key(wrong)

    def test_silent_settings_keep_the_cabling_and_lose_the_addresses(self):
        text = "[Match]\nName=port3\n\n[Network]\nLLDP=yes\nLinkLocalAddressing=no\nAddress=10.20.0.1/24\nDHCP=ipv4\nDHCPServer=yes\nVLAN=vlan30\nBond=lag3\nIPForward=ipv4\n\n[DHCPServer]\nPoolOffset=10\n\n[Route]\nGateway=10.0.0.1\n"
        quiet = p.silent(text)
        self.assertEqual(quiet, "[Match]\nName=port3\n\n[Network]\nLinkLocalAddressing=no\nIPv6AcceptRA=no\nVLAN=vlan30\nBond=lag3\n")

    def test_finds_the_hotel_networks_of_old_and_new_plans(self):
        old = {"ports": [{"interfaceName": "port1", "role": "WAN"}, {"interfaceName": "port2", "role": "HOTSPOT", "vlanIds": [20]},
                         {"interfaceName": "port3", "role": "VLAN_TRUNK", "vlanIds": [30]}, {"interfaceName": "port5", "role": "CORPORATE", "vlanIds": [40]}]}
        self.assertEqual(p.hotel_networks(old), {"port2": "10.10.20.1", "vlan30": "10.10.30.1", "port5": "10.10.40.1"})
        new = {"version": 2, "ports": [{"interfaceName": "port1", "role": "WAN", "subnet": None}, {"interfaceName": "port4", "role": "PAIR"},
                                       {"interfaceName": "port3", "role": "VLAN_TRUNK", "tags": [{"id": 120, "subnet": "10.12.0.0/22", "service": "GUEST"}]},
                                       {"interfaceName": "port5", "role": "CORPORATE", "subnet": "10.10.40.0/24"}]}
        self.assertEqual(p.hotel_networks(new), {"vlan120": "10.12.0.1", "port5": "10.10.40.1"})

    def test_only_listed_files_are_ever_written(self):
        with tempfile.TemporaryDirectory() as root:
            for name in ("etc/shadow", "../x", "etc/systemd/network/90-evil.network", "etc/systemd/network/10-port1.network/../../x", "opt/casting-platform/docker-compose.yml"):
                self.assertFalse(p.allowed(name), name)
            for name in ("etc/network-config-service/ports.json", "etc/systemd/network/10-port1.network", "etc/systemd/network/20-vlan30.netdev", "var/lib/portal-service/dnsmasq.leases"):
                self.assertTrue(p.allowed(name), name)
            self.assertEqual(p.list_files(Path(root)), {})

    def test_a_file_that_already_says_so_is_left_alone(self):
        # networkd resets a link whose file was touched, and the cable between the two is deaf for seconds after that.
        with tempfile.TemporaryDirectory() as folder:
            path, same = Path(folder) / "x", lambda: path.stat().st_ino
            p.write(path, "one", 0o644)
            first = same()
            p.write(path, "one", 0o644)
            self.assertEqual(same(), first)
            p.write(path, "one", 0o600)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            p.write(path, "two", 0o600)
            self.assertEqual(path.read_text(), "two")

    def test_arp_question_and_answer(self):
        ask = p.arp(1, b"\2\0\0\0\0\1", "0.0.0.0", b"\0" * 6, "10.10.40.1")
        self.assertEqual(len(ask), 28)
        self.assertEqual(p.arp_answer(p.arp(2, b"\2\0\0\0\0\2", "10.10.40.1", b"\2\0\0\0\0\1", "0.0.0.0"), "10.10.40.1"), b"\2\0\0\0\0\2")
        self.assertIsNone(p.arp_answer(ask, "10.10.40.1"))
        self.assertIsNone(p.arp_answer(b"x", "10.10.40.1"))

    def test_a_stranger_who_claims_the_gateway_cannot_keep_the_spare_out(self):
        own, partner, stranger = b"\2\0\0\0\0\1", b"\2\0\0\0\0\2", b"\2\0\0\0\0\3"
        self.assertTrue(p.is_gateway(partner, own, [partner.hex()]))
        self.assertFalse(p.is_gateway(stranger, own, [partner.hex()]))
        self.assertTrue(p.is_gateway(stranger, own, []), "never met the partner: any answer counts")
        for nobody in (None, own):
            self.assertFalse(p.is_gateway(nobody, own, []))


if __name__ == "__main__":
    unittest.main()
