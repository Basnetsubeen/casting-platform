"""A computer on the staff network. Five times a second: who answers as the gateway, and does the internet work?"""
import json, select, socket, struct, time

GATEWAY, OUTSIDE = "10.10.40.1", ("198.51.100.9", 80)
mac = bytes.fromhex(open("/sys/class/net/staff0/address").read().strip().replace(":", ""))
line = socket.socket(socket.AF_PACKET, socket.SOCK_DGRAM, socket.htons(0x0806))
line.bind(("staff0", 0x0806))
ask = struct.pack("!HHBBH6s4s6s4s", 1, 0x0800, 6, 4, 1, mac, socket.inet_aton("10.10.40.50"), b"\0" * 6, socket.inet_aton(GATEWAY))
log = open("/watch.log", "w", buffering=1)
while True:
    now, macs = time.time(), set()
    line.sendto(ask, ("staff0", 0x0806, 0, 1, b"\xff" * 6))
    try:
        socket.create_connection(OUTSIDE, 0.15).close()
        online = True
    except OSError:
        online = False
    while time.time() < now + 0.2:
        if select.select([line], [], [], max(0, now + 0.2 - time.time()))[0]:
            data = line.recv(64)
            if struct.unpack("!H", data[6:8])[0] == 2 and data[14:18] == socket.inet_aton(GATEWAY):
                macs.add(data[8:14].hex(":"))
    log.write(json.dumps([round(now, 2), sorted(macs), online]) + "\n")
