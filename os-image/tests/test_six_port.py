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
        self.assertEqual([p["subnet"] for p in guests], [d["subnet"] for d in test["DESIGNS"]])
        self.assertEqual([d["access"] for d in test["DESIGNS"]], ["terms", "code"])
        with patch.dict("os.environ", {"AURORA_QA_SIX_PORT": "0"}), self.assertRaises(SystemExit):
            test["main"]("setup")
