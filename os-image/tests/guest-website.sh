#!/bin/bash
# Called by qemu-test.sh after guest-attack.sh, which gives the guest port its addresses.
# The guest page gets the hotel website, and bad addresses are refused.
cat > /tmp/site.py <<'P'
import json, urllib.request, urllib.error
env = dict(l.rstrip("\n").split("=", 1) for l in open("/opt/casting-platform/.env") if "=" in l and l[0] != "#")
def call(method, path, body=None, token=None):
    h = {"content-type": "application/json", **({"authorization": "Bearer " + token} if token else {})}
    try:
        return json.load(urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:3000/casting-api" + path, json.dumps(body).encode() if body is not None else None, h, method=method), timeout=60))
    except urllib.error.HTTPError as e: return {"status": e.code}
t = call("POST", "/api/auth/login", {"username": env["ADMIN_USERNAME"], "password": env["ADMIN_PASSWORD"]})["token"]
before = call("GET", "/api/landing-page")
bad = call("PUT", "/api/landing-page", {"websiteUrl": "javascript:alert(1)"}, t).get("status")
print(json.dumps({"empty": before["websiteUrl"] is None, "bad": bad, "saved": call("PUT", "/api/landing-page", {"websiteUrl": "www.example-hotel.com"}, t).get("websiteUrl")}))
P
scp -q "${@/-p/-P}" /tmp/site.py root@localhost:/root/site.py
r=$(ssh "$@" root@localhost python3 /root/site.py 2>&1 | tail -1); echo "website: $r"
g=$(curl -s -m 25 --interface 10.10.20.37 http://10.10.20.1:4000/api/portal/config | grep -o '"websiteUrl":"[^"]*"')
ssh "$@" root@localhost rm -f /root/site.py
if [ "$r" = '{"empty": true, "bad": 400, "saved": "https://www.example-hotel.com"}' ] && [ "$g" = '"websiteUrl":"https://www.example-hotel.com"' ]; then echo "PASS: hotel website saves, refuses unsafe addresses and reaches a guest device"; else echo "FAIL: hotel website [$g]"; exit 1; fi
