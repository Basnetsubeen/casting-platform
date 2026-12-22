"""Persistent Linux TCP sampler. Each JSON line is one simultaneous round."""
import errno
import json
import selectors
import socket
import sys
import time
from contextlib import ExitStack

TIMEOUT = 0.35


def sample(links):
    results = [None] * len(links)
    with ExitStack() as stack:
        poll = stack.enter_context(selectors.DefaultSelector())
        deadline = time.monotonic() + TIMEOUT
        for i, (name, address, target, port) in enumerate(links):
            sock = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_STREAM))
            sock.setblocking(False)
            try:
                # Keep the lookup and SYN on this NIC even if a policy rule
                # disappears between checks. The source selects its WAN table.
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, name.encode() + b"\0")
                sock.bind((address, 0))
                with open("/sys/class/net/" + name + "/carrier", encoding="ascii") as carrier:
                    if carrier.read().strip() == "0":
                        results[i] = "down"
                        continue
            except OSError as exc:
                if exc.errno in (errno.ENODEV, errno.ENETDOWN, errno.EADDRNOTAVAIL, errno.EINVAL):
                    results[i] = "down"
                    continue
                if exc.errno != errno.ENOENT:
                    raise
            start = time.monotonic()
            status = sock.connect_ex((target, port))
            if status == 0:
                results[i] = 0
            elif status == errno.EINPROGRESS:
                poll.register(sock, selectors.EVENT_WRITE, (i, start))
            elif status == errno.ENETDOWN:
                results[i] = "down"
            elif status in (errno.ENOMEM, errno.ENOBUFS, errno.EADDRNOTAVAIL):
                raise OSError(status, "local probe resource failure")
        while poll.get_map():
            events = poll.select(max(0, deadline - time.monotonic()))
            if not events:
                break
            for key, _ in events:
                poll.unregister(key.fileobj)
                if not key.fileobj.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR):
                    i, start = key.data
                    results[i] = round((time.monotonic() - start) * 1000)
    return results


if __name__ == "__main__":
    for line in sys.stdin:
        print(json.dumps(sample(json.loads(line))), flush=True)
