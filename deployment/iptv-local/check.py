"""Exercise the isolated Compose headend via the localhost guest API."""
import argparse
import array
import json
import os
import re
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, HTTPRedirectHandler, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


client = build_opener(ProxyHandler({}), NoRedirect())


def get(path, payload=None):
    body = json.dumps(payload).encode() if payload else None
    request = Request("http://127.0.0.1:4000" + path, body, {"Content-Type": "application/json"})
    try:
        with client.open(request, timeout=5) as response:
            return response.read(8 * 1024 * 1024)
    except HTTPError as error:
        if error.code == 503 and path.endswith(".m3u8"):
            return b""
        raise RuntimeError(f"Guest API returned HTTP {error.code}") from None


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=15).strip()


def simulator(project):
    # Only issue watch requests when the backend uses the isolated sockets.
    endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
    if not os.environ.get("DOCKER_HOST", endpoint).startswith(("unix://", "npipe://")):
        raise RuntimeError("Use a local Docker context")
    def container(service):
        cid = docker("ps", "-q", "--filter", f"label=com.docker.compose.project={project}",
                     "--filter", f"label=com.docker.compose.service={service}")
        if not re.fullmatch("[0-9a-f]{12,64}", cid):
            raise RuntimeError(f"Expected one local {service} container")
        return json.loads(docker("inspect", cid))[0]

    sim, backend = container("iptv-local"), container("backend")
    if sim["HostConfig"]["NetworkMode"] != "none" or not backend["NetworkSettings"]["Ports"].get("4000/tcp"):
        raise RuntimeError("Check the simulator network and local API mapping")
    if not any(p["HostPort"] == "4000" and p["HostIp"] in ("0.0.0.0", "127.0.0.1")
               for p in backend["NetworkSettings"]["Ports"]["4000/tcp"]):
        raise RuntimeError("Expected API published to localhost on port 4000")
    for service in ("hls", "probe"):
        path = "/run/iptv-" + service
        def volume(c):
            return next((m["Name"] for m in c["Mounts"] if m["Destination"] == path and m["Type"] == "volume"), None)
        prefix = "IPTV_" + service.upper() + "_URL="
        if not volume(sim) or volume(sim) != volume(backend) or any(
                v.startswith(prefix) and v != prefix for v in backend["Config"]["Env"]):
            raise RuntimeError(f"Backend is not connected to the local {service} worker")
    return sim["Id"]


def sample(path, switches=0):
    start = time.monotonic()
    while time.monotonic() - start < 30:
        playlist = get(path)
        segments = re.findall(rb"(?m)^seg[0-9]+\.ts\r?$", playlist)
        # An older switch may have rolled off the live window.
        offset = re.search(rb"#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)", playlist)
        changes = int(offset[1] if offset else 0) + playlist.count(b"#EXT-X-DISCONTINUITY\n")
        if segments and changes >= switches:
            media = get(path.rsplit("/", 1)[0] + "/" + segments[-1].decode().strip())
            return media, time.monotonic() - start
        time.sleep(.12)
    raise RuntimeError("Timed out waiting for a new playable segment")


def verify(media, number, expected):
    info = subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name",
                                    "-of", "json", "pipe:0"], input=media, timeout=10)
    codecs = {s["codec_name"] for s in json.loads(info)["streams"]}
    if codecs != ({"aac"} if number == 10 else {"h264", "aac"}):
        raise RuntimeError(f"Channel {number} has unexpected codecs {codecs}")
    audio = subprocess.check_output(["ffmpeg", "-v", "error", "-i", "pipe:0", "-vn", "-ar", "8000",
                                     "-ac", "1", "-f", "s16le", "-"], input=media, timeout=10)
    pcm = array.array("h", audio)
    if sys.byteorder != "little":
        pcm.byteswap()
    if len(pcm) < 2000:
        raise RuntimeError("Insufficient decoded audio")
    hz = sum(a < 0 <= b for a, b in zip(pcm, pcm[1:])) * 8000 / len(pcm)
    if abs(hz - expected) > 25:
        raise RuntimeError(f"Channel {number} expected {expected} Hz, got {hz:.0f} Hz. Wait for existing streams to expire.")


def wait_for_standby(cid, channel):
    # Only inspect the isolated test worker. Leave the guest ticket intact.
    script = """
    require("node:http").get({socketPath:"/run/iptv-hls/hls.sock", path:"/status"}, r=>{
      let text="";
      r.on("data", chunk=>text+=chunk);
      r.on("end",()=>{
        const entry=JSON.parse(text).channels.find(c=>c.id===process.argv[1]);
        console.log(entry?.protection?.standby ?? "missing");
      });
    });
    """
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        if docker("exec", cid, "node", "-e", script, channel) == "ready":
            return
        time.sleep(.5)
    raise RuntimeError("The original source did not rejoin as a healthy standby")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", default="castingplatform")
    args = parser.parse_args()
    cid = simulator(args.project)
    lineup = {int(c["number"]): c["id"] for c in json.loads(get("/api/iptv/hls/channels"))}
    if not {1, 2, 3, 10}.issubset(lineup):
        raise RuntimeError("Sample channels unavailable. Check the first probe cycle and the development lineup.")
    for number, tone in ((1, 330), (2, 440), (3, 660), (10, 392)):
        ticket = json.loads(get("/api/iptv/watch", {"channelId": lineup[number]}))
        path = ticket["url"]
        if not re.fullmatch(r"/live/[A-Za-z0-9_-]+/index\.m3u8", path):
            raise RuntimeError("Unexpected guest playlist address")
        media, elapsed = sample(path)
        verify(media, number, tone)
        print(f"Channel {number} verified in {elapsed:.2f}s after ticket issuance", flush=True)
        if number == 1:
            if not ticket.get("hasFallback"):
                raise RuntimeError("No alternate feed available")
            for switches, tone, expected in ((1, 330, 550), (2, 550, 330)):
                if switches == 2:
                    wait_for_standby(cid, lineup[number])
                # Bound the interruption even if the checker exits.
                marker = f"/tmp/pause-{tone}"
                command = ["docker", "exec", cid, "sh", "-ec",
                           f"mkdir {marker}; trap 'rmdir {marker}' EXIT; echo paused; sleep 10"]
                with subprocess.Popen(command, stdout=subprocess.PIPE) as pause:
                    if pause.stdout.readline() != b"paused\n":
                        raise RuntimeError("Unable to pause the local test signal")
                    media, elapsed = sample(path, switches)
                    if pause.wait(timeout=15):
                        raise RuntimeError("Check the simulator pause marker")
                verify(media, number, expected)
                print(f"TV 1 switch {switches} on same ticket in {elapsed:.2f}s", flush=True)


if __name__ == "__main__":
    main()
