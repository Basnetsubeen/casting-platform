"""Check serial evidence from the A -> bad B -> recovered A full appliance test."""
import re
import sys
from pathlib import Path


def require(condition, message):
    if not condition:
        raise SystemExit(message)


log = Path(sys.argv[1]).read_text(errors="replace")
log = re.sub(r"\033\[[0-9;]*[A-Za-z]", "", log)
boots = re.split(r"Command line: BOOT_IMAGE=", log)[1:]
require(len(boots) == 3, "Expected three boots of the same disk")
for boot, slot in zip(boots, "ABA"):
    cmd = boot.splitlines()[0]
    require("root=PARTLABEL=casting-root-" + slot.lower() in cmd, "Wrong root")
    require("rauc.slot=" + slot in cmd and "boot=live" not in cmd, "Wrong boot slot")
    require("slot=" + slot + " version=" in boot, "No health gate output")
    if slot == "A":
        require(re.search(r"slot=A version=\S+ confirmed", boot), "Missing confirmation")
    else:
        require(re.search(r"slot=B version=\S+ failed rollback=A", boot), "Missing rollback")
        require("marked slot rootfs.1 as bad" in boot, "Trial not disabled")
        require(not re.search(r"slot=B version=\S+ confirmed", boot), "Failed trial accepted")
for boot in boots[:2]:
    require("reboot: machine restart" in boot, "Did not reboot automatically")
for warning in ("Failed unmounting", "Cannot finalize remaining file systems",
                "Could not detach loopback", "Please remove the live-medium"):
    require(warning not in log, warning)
print("PASS: A confirmed, B failed, A recovered, two restarts without live-medium warnings")
