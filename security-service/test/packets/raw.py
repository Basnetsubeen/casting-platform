# Bytes that belong to no known protocol, sent to port 443. Prints how many came back.
import socket
n = 0
try:
    s = socket.create_connection(("198.51.100.10", 443), 3); s.settimeout(3)
    for _ in range(20): s.sendall(b"\x00\x99hidden!"); n += len(s.recv(9))
except OSError: pass
print(n)
