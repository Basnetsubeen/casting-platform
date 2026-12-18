"""Two predefined persistent libvirt domains, managed by a single external witness."""
import json
import os
from pathlib import Path
import subprocess
import uuid


class ManagementUnavailable(RuntimeError):
    """An observation failed. Do not infer that either guest is off."""


class Domains:
    def __init__(self, config):
        self.nodes = json.loads(Path(config).read_text())
        if set(self.nodes) != {'a', 'b'}:
            raise ValueError('exactly two domains required')
        ids = set()
        for node in self.nodes.values():
            ids.add(uuid.UUID(node['uuid']))
            if not node['uri'].startswith(('qemu+ssh://', 'qemu+tls://', 'qemu:///system')):
                raise ValueError('authenticated libvirt connection required')
        if len(ids) != 2:
            raise ValueError('distinct domain UUIDs required')

    def command(self, node, verb):
        item = self.nodes[node]
        # Never infer power-off from loss of the management link.
        return subprocess.run(['virsh', '--connect', item['uri'], verb, item['uuid']],
                              env={**os.environ, 'LC_ALL': 'C'}, timeout=30, check=True,
                              stdin=subprocess.DEVNULL, capture_output=True, text=True).stdout.strip()

    def status(self, node):
        try:
            state = self.command(node, 'domstate')
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError, OSError) as exc:
            raise ManagementUnavailable(node) from exc
        if state not in ('running', 'shut off'):
            raise RuntimeError('ambiguous domain state, manual fencing required')
        return state

    def check_standby(self, node):
        other = 'b' if node == 'a' else 'a'
        if self.status(other) != 'shut off':
            raise RuntimeError('standby not fenced')

    def start(self, node):
        self.check_standby(node)
        if self.status(node) == 'shut off':
            self.command(node, 'start')
        return Domain(self, node)


class Domain:
    def __init__(self, owner, node):
        self.owner = owner
        self.node = node
        self.returncode = None

    def poll(self):
        self.returncode = 0 if self.owner.status(self.node) == 'shut off' else None
        return self.returncode

    def fence(self):
        # Avoid cutting power to the only known live guest if we cannot
        # confirm the standby is reachable and shut off.
        self.owner.check_standby(self.node)
        if self.poll() is None:
            self.owner.command(self.node, 'destroy')
        if self.poll() is None:
            raise RuntimeError('hypervisor did not confirm power off')
