#!/usr/bin/env python3
"""Opt-in overlay for the bundled services. Read the stock overlay on stdin."""
import sys


def render(original):
    isolated = "  network_mode: none\n"
    if original.count(isolated) != 1 or "\nnetworks:\n" in original:
        raise ValueError("Expected the isolated service overlay")
    output = original.replace(isolated, "")
    networks = ["networks:"]
    for service in ("radius", "snmp", "pms"):
        marker = f"  service-{service}:\n"
        if output.count(marker) != 1:
            raise ValueError("Missing service section")
        label = "io.casting.appliance.catalog=" + service
        output = output.replace(marker, marker + f"    labels: [{label}]\n    networks: [{service}-private]\n")
        networks += [f"  {service}-private:", "    internal: true", f"    labels: [{label}]"]
    return output.rstrip() + "\n" + "\n".join(networks) + "\n"


if __name__ == "__main__":
    sys.stdout.write(render(sys.stdin.read()))
