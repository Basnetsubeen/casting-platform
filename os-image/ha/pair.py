#!/usr/bin/env python3
"""Fenced active/passive virtual appliance pair. Run under a service manager."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import signal
import subprocess
import time


def event(name, **info):
    print(json.dumps(dict(time=int(time.time()), event=name, **info)), flush=True)


def save(path, data):
    temp = path.with_suffix('.new')
    with temp.open('w') as f:
        json.dump(data, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(temp, path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def supervise(args):
    stopping = False

    def stop(*_):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    os.umask(0o077)
    path = Path(args.state)
    lock = path.with_suffix('.lock').open('a')
    # Even after a controller crash, the VM retains the lease until it exits.
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    state = json.loads(path.read_text()) if path.exists() else dict(node='a', failures=[])
    domains = None
    if args.libvirt:
        from domains import Domains, ManagementUnavailable
        domains = Domains(args.launch)
    while not stopping:
        node = state['node']
        now = time.time()
        state['failures'] = [t for t in state['failures'] if now-t < args.window]
        if len(state['failures']) >= args.limit:
            event('maintenance-required', node=node)
            return 2
        save(path, state)
        if domains:
            # A failed read is not a guest crash. Stay with the recorded owner,
            # even beyond the health timeout. Never replay a power command on
            # an uncertain outcome without first observing both domains.
            try:
                proc = domains.start(node)
                event('supervising', node=node)
            except ManagementUnavailable as exc:
                event('management-unavailable', node=str(exc))
                time.sleep(args.interval)
                continue
        else:
            event('boot', node=node)
            proc = subprocess.Popen([args.launch, node], pass_fds=(lock.fileno(),), stdin=subprocess.DEVNULL)
        started = time.monotonic()
        ready = False
        missed = 0
        try:
            while not stopping:
                if domains:
                    try:
                        if proc.poll() is not None:
                            break
                    except ManagementUnavailable as exc:
                        event('management-unavailable', node=str(exc))
                        missed = 0
                        time.sleep(args.interval)
                        continue
                elif proc.poll() is not None:
                    break
                try:
                    ok = subprocess.run([args.probe, node], timeout=args.timeout,
                                        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                        stderr=subprocess.DEVNULL).returncode == 0
                except subprocess.TimeoutExpired:
                    ok = False
                if ok:
                    if not ready:
                        event('ready', node=node, seconds=round(time.monotonic()-started, 1))
                    ready, missed = True, 0
                elif ready or time.monotonic()-started >= args.grace:
                    missed += 1
                    event('missed', node=node, attempts=missed)
                    if missed >= args.attempts:
                        break
                if stopping:
                    break
                if domains:
                    time.sleep(args.interval)
                    continue
                try:
                    proc.wait(timeout=args.interval)
                except subprocess.TimeoutExpired:
                    pass
        finally:
            if domains:
                # An API timeout must never cause an implicit power cut. Only
                # fence after a positive guest failure and a reachable host.
                if stopping or (missed < args.attempts and proc.returncode is None):
                    event('management-stopped', node=node)
                elif proc.returncode is None:
                    # A power transition is never retried. If either host
                    # cannot verify it, stop for operator reconciliation.
                    proc.fence()
            elif proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=30)  # abort on uncertain fencing
            if proc.returncode is not None:
                event('fenced', node=node, code=proc.returncode)
        if not stopping:
            state['failures'].append(time.time())
            state['node'] = 'b' if node == 'a' else 'a'
            save(path, state)
    return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--libvirt', action='store_true', help='launch is a domain JSON file')
    parser.add_argument('state')
    parser.add_argument('launch', help='exec QEMU in foreground, given node a or b')
    parser.add_argument('probe', help='exit zero on readiness, given node a or b')
    for name, default in dict(interval=5, timeout=25, grace=1800, attempts=3, window=3600, limit=3).items():
        parser.add_argument('--'+name, type=int, default=default)
    options = parser.parse_args()
    if any(type(v) is int and v < 1 for v in vars(options).values()):
        parser.error('timings and failure counts must be positive')
    raise SystemExit(supervise(options))
