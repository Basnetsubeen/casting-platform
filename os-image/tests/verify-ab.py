"""Check serial evidence. Use B- for a rejected trial, B-cut for an interruption, A-retry for a failed fallback or restore for manual System Restore."""
import argparse
import re
from pathlib import Path


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def verify(log, sequence):
    log = re.sub(r"\033\[[0-9;]*[A-Za-z]", "", log)
    boots = log.split("Command line: BOOT_IMAGE=")[1:]
    require(len(boots) == len(sequence), f"Expected {len(sequence)} boots, found {len(boots)}")
    previous = None
    recovery = False
    failures = 0
    interruptions = 0
    retries = 0
    restored = 0
    known = {}
    for i, (boot, spec) in enumerate(zip(boots, sequence), 1):
        if spec == "restore":
            require(not recovery and previous and i < len(boots), "Incomplete restore sequence")
            target = "B" if previous[0] == "A" else "A"
            require(target in known, "No confirmed previous release")
            cmd = boot.splitlines()[0].split()
            require("root=PARTLABEL=casting-recovery" in cmd and "casting.recovery=manual" in cmd
                    and "systemd.unit=auto-repair.target" in cmd, "Wrong recovery environment")
            require(re.search(r"PASS +Console .* authentication", boot), "Unauthenticated recovery")
            require(f"Boot previous OS and kernel in {target} ({known[target]})" in boot
                    and re.search(r"PASS +GRUB .* save boot selection", boot)
                    and "reboot: machine restart" in boot, "Restore was not committed")
            previous = (target, known[target])
            restored += 1
            recovery = True
            continue
        match = re.fullmatch(r"([AB])(?::(\d+\.\d+\.\d+))?(-retry|-cut|-)?", spec)
        require(match, f"Invalid slot specification {spec}")
        slot, version, outcome = match.groups()
        cmd = boot.splitlines()[0].split()
        require("root=PARTLABEL=casting-root-" + slot.lower() in cmd, f"Wrong root on boot {i}")
        require("rauc.slot=" + slot in cmd and "boot=live" not in cmd, f"Wrong boot slot on boot {i}")
        checks = re.findall(r"slot=([AB]) version=(\S+) checking", boot)
        if outcome == "-cut":
            require(not recovery and previous and slot != previous[0], "No previous healthy fallback")
            require("reboot: machine restart" not in boot and
                    not re.search(r"slot=[AB] version=\S+ (confirmed|failed)|marked slot rootfs\.\d as (good|bad)", boot),
                    f"Trial already ended on boot {i}")
            if checks or version:
                require(len(set(checks)) == 1 and checks[0][0] == slot and
                        (not version or checks[0][1] == version), f"Unverified interrupted release on boot {i}")
            known.pop(slot, None)
            interruptions += 1
            recovery = True
            continue
        require(len(set(checks)) == 1 and checks[0][0] == slot, f"Missing or ambiguous health check on boot {i}")
        require(not version or checks[0][1] == version, f"Unexpected version on boot {i}")
        if outcome == "-retry":
            require(recovery and checks[0] == previous, "Unexpected fallback retry")
            require("reboot: machine restart" in boot, "No restart after failed fallback")
            retries += 1
        elif recovery:
            require(not outcome and checks[0] == previous, f"Did not recover the last good release on boot {i}")
        outcomes = re.findall(r"slot=([AB]) version=(\S+) (confirmed|failed [^\n\r]+)", boot)
        if outcome == "-retry":
            expected = "failed no-confirmed-fallback"
        elif outcome == "-":
            known.pop(slot, None)
            failures += 1
            require(previous and slot != previous[0], "No previous healthy fallback")
            expected = "failed rollback=" + previous[0]
            require(f"marked slot rootfs.{'AB'.index(slot)} as bad" in boot, "Trial not disabled")
        else:
            expected = "confirmed"
            previous = checks[0]
            known[slot] = previous[1]
        require(outcomes == [(*checks[0], expected)] * len(checks), f"Expected {expected} on boot {i}, got {outcomes}")
        recovery = bool(outcome)
        if i < len(boots):
            require("reboot: machine restart" in boot, f"No reboot after boot {i}")
    require(not recovery, "Missing recovery boot")
    for warning in ("Failed unmounting", "Cannot finalize remaining file systems",
                    "Could not detach loopback", "Please remove the live-medium"):
        require(warning not in log, warning)
    extra = f", interrupted trials {interruptions}" if interruptions else ""
    if retries:
        extra += f", fallback retries {retries}"
    if restored:
        extra += f", manual restores {restored}"
    print(f"PASS: {len(boots)} boots, {failures} rollbacks{extra}, no live-medium warnings")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("serial", type=Path)
    parser.add_argument("sequence", nargs="*", default=["A", "B-", "A"])
    args = parser.parse_args()
    verify(args.serial.read_text(errors="replace"), args.sequence)
