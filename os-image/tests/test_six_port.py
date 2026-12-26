from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch


class GatewayFixture(unittest.TestCase):
    def test_six_port_plan(self):
        tests = Path(__file__).parent
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for file in (tests / "multiwan/summit.py", tests / "full-appliance.py"):
                (root / file.name).write_bytes(file.read_bytes())
            test = runpy.run_path(str(root / "summit.py"))
        initial = {"ports": [{"portId": f"port{i}", "role": "SPARE"} for i in range(1, 7)]}
        initial["ports"][2]["role"] = "VLAN_TRUNK"
        initial["ports"][4]["role"] = "CORPORATE"
        plan = test["fixture"](initial)
        self.assertNotIn("routes", initial)
        self.assertEqual(plan, test["fixture"](plan))
        self.assertEqual([p["role"] for p in plan["ports"]],
                         ["WAN", "HOTSPOT", "VLAN_TRUNK", "WAN", "CORPORATE", "HOTSPOT"])
        self.assertEqual([p["uplink"]["weight"] for p in plan["ports"] if "uplink" in p], [2, 1])
        self.assertEqual(plan["routes"][0]["portId"], "port5")
        guests = [p for p in plan["ports"] if p["role"] == "HOTSPOT"]
        records = {"wifi/plans": [dict(test["FREE"], id="free")], "wifi/areas": [], "wifi/portals": []}

        def api(method, route, data=None):
            if method == "GET":
                return records[route]
            self.assertEqual(method, "POST")
            row = dict(data, id=str(len(records[route]) + 1))
            records[route].append(row)
            return row

        test["portals"](api, create=True)
        test["portals"](api)
        areas = records["wifi/areas"]
        self.assertEqual([p["subnet"] for p in guests], [a["bindings"][0]["subnet"] for a in areas])
        self.assertEqual([a["bindings"][0]["network"] for a in areas], ["port2", "port6"])
        self.assertEqual([a["methods"] for a in areas], [["terms"], ["code"]])
        self.assertEqual([a["freePlanId"] for a in areas], ["free", None])
        self.assertEqual([a["portalId"] for a in areas], [p["id"] for p in records["wifi/portals"]])
        with patch.dict("os.environ", {"AURORA_QA_SIX_PORT": "0"}), self.assertRaises(SystemExit):
            test["main"]("setup")
