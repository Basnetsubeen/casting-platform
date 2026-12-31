import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import manager
import catalog_network as network


class CatalogNetwork(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        for obj, field, value in ((manager, "STORE", root), (network, "PLAN", root / "network/ports.json")):
            patched = patch.object(obj, field, value)
            patched.start()
            self.addCleanup(patched.stop)
        self.zone = dict(vlan=405, address="172.30.45.12/24", network="hotel-net-vlan405",
                         trunk="port3", device="svc0.405")
        self.client = "10.10.40.15/32"
        self.plan = dict(zones=[dict(name="Services",networks=["vlan405"])], ports=[
            dict(portId="port3", role="VLAN_TRUNK", vlanIds=[405], tags=[
                dict(id=405, service="LAN", dhcp=False, internet=False, subnet="172.30.45.0/24")]),
            dict(portId="port5", role="CORPORATE")],
            rules=[dict(action="accept", protocol="udp", port=1812, to="vlan405",
                        sourceList="nas", destinationList="endpoint", **{"from":"port5"})],
            addressLists=[dict(name="nas", entries=[self.client]),dict(name="endpoint",entries=["172.30.45.12"])])
        manager.save(root / "network/zones.json", [self.zone])
        manager.save(network.PLAN, self.plan)
        self.item = dict(Id="a"*64, Image="sha256:"+"b"*64)
        self.request = dict(action="attach",service="radius",vlan=405,
            revision=manager.identity([self.item["Id"],None,{405:self.zone}]),
            peers=[dict(via="port5",source=self.client,target=1812)],actor={"id":"operator"})

    def test_policy(self):
        self.assertEqual(network.permitted(self.plan,self.zone,"radius"),[("port5",self.client,1812)])
        for changes in [{"from":"port1"},{"port":1161},{"portEnd":1813},{"protocol":"tcp"},{"action":"drop"},
                        {"when":"Office hours"},{"until":1},{"to":"zone:Services"},{"from":"zone:Back office"}]:
            with self.assertRaises(ValueError):
                network.permitted({**self.plan,"rules":[{**self.plan["rules"][0],**changes}]},self.zone,"radius")
        broad=dict(action="accept",to="zone:Services",**{"from":"port1"})
        with self.assertRaises(ValueError):
            network.permitted({**self.plan,"rules":[*self.plan["rules"],broad]},self.zone,"radius")
        with self.assertRaises(ValueError):
            network.permitted({**self.plan,"mappings":[{"to":"172.30.45.12"}]},self.zone,"radius")
        self.plan["addressLists"][0]["entries"]=["10.10.0.0/16"]
        with self.assertRaises(ValueError):
            network.permitted(self.plan,self.zone,"radius")

    def test_changed_destination_and_pending_trial_block_connection(self):
        net = dict(Driver="macvlan", Labels={"io.casting.appliance.network":"approved"})
        with patch.object(network,"inspect",return_value=(self.item,{})), patch.object(manager,"check_image"), \
             patch.object(manager,"docker",return_value=json.dumps([net])) as engine:
            for update in [{"actor":{"id":"fleet-relay"}},{"revision":"b"*64},{"peers":[]}]:
                with self.assertRaises(ValueError):
                    manager.manage("review",profile={**self.request,**update})
            network.PLAN.with_suffix(".json.pending").touch()
            with self.assertRaises(ValueError):
                manager.manage("review",profile=self.request)
            self.assertTrue(all(call.args[:2]==("network","inspect") for call in engine.call_args_list))

    def test_failed_postcheck_disconnects_only_the_new_link(self):
        net = dict(Driver="macvlan", Id="n"*64, Labels={"io.casting.appliance.network":"approved"})
        with patch.object(network,"inspect",return_value=(self.item,{})), patch.object(manager,"check_image"), \
             patch.object(manager,"docker",side_effect=[json.dumps([net]),"",
                json.dumps([{"NetworkSettings":{"Networks":{}}}]),""]) as engine:
            with self.assertRaisesRegex(ValueError,"could not be verified"):
                manager.manage("review",profile=self.request)
            engine.assert_called_with("network","disconnect",net["Id"],self.item["Id"])
