"""Single-worker image surveillance. A failed scan never replaces a finding."""
import json
import shutil
import subprocess
import tempfile
import threading
import time

import image_security as security

INTERVAL = 86400
RETRY = 3600
wake = threading.Event()
lock = threading.Lock()
active = None


def targets(manager):
    images = {}
    for kind, items in (("template", [t["profile"] for t in manager.catalog().values()]),
                        ("profile", manager.profiles().values())):
        for item in items:
            images.setdefault(item["image"], []).append(kind + " · " + item["name"])
    return images


def records(manager):
    path = manager.STORE / "monitor" / "images.json"
    return json.loads(path.read_bytes()) if path.exists() else {}


def save(manager, rows):
    manager.save(manager.STORE / "monitor" / "images.json", rows)


def blocked(manager):
    return {image for image, row in records(manager).items() if row.get("last", {}).get("passed") is False}


def guard(manager, image):
    if image in blocked(manager):
        raise ValueError("Image blocked by a vulnerability scan. Review the findings or submit a patched image.")


def queue(manager, image):
    if image not in targets(manager):
        raise ValueError("Refresh the image inventory")
    if not security.status():
        raise ValueError("Refresh the scanner feed first")
    with lock:
        rows = records(manager)
        row = rows.setdefault(image, {})
        if image == active or row.get("queued"):
            raise ValueError("Scan already requested")
        row["queued"] = True
        save(manager, rows)
    wake.set()
    return {"image": image}


def due(row, feed, now):
    if row.get("queued"):
        return True
    if row.get("error") and now - row["attempt"] < RETRY and row.get("feed") == list(feed):
        return False
    last = row.get("last")
    return (not last or (last["scanner"], last["database"]) != feed or
            not 0 <= now - last["scanned"] < INTERVAL)


def overview(manager):
    with lock:
        rows = records(manager)
        scanning = active
    try:
        feed = security.scanner()
    except (ValueError, OSError, KeyError, TypeError):
        feed = None
    result = []
    for image, names in targets(manager).items():
        row = rows.get(image, {})
        last = row.get("last")
        if image == scanning:
            state = "scanning"
        elif not feed:
            state = "stale"
        elif row.get("queued"):
            state = "queued"
        elif row.get("error"):
            state = "failed"
        elif due(row, feed, time.time()):
            state = "pending"
        else:
            state = "clear" if last["passed"] else "review"
        # Keep the summary bounded even at 64 templates plus 64 distinct instances.
        result.append(dict(image=image, names=names, state=state, error=row.get("error"),
                           scanned=last and last["scanned"], database=last and last["database"],
                           counts=last and last["counts"], unsupported=bool(last and last["unsupported"]),
                           findings=last["findings"][:3] if last else []))
    return result


def inspect(manager, image):
    size = int(manager.docker("image", "inspect", "--format", "{{.Size}}", image))
    if size <= 0 or size > 1024**3 or shutil.disk_usage(manager.STORE).free < 2*size + 512*1024**2:
        raise ValueError("Check image size (1 GiB limit) and free disk space")
    with tempfile.TemporaryDirectory(dir=manager.STORE, prefix="scan-") as scratch:
        archive = scratch + "/image.tar"
        manager.docker("image", "save", "-o", archive, image)
        return security.scan(manager, archive, image)


def cycle(manager):
    global active
    if not security.status():
        return False
    feed = security.scanner()
    images = targets(manager)
    with lock:
        rows = records(manager)
        rows = {k:v for k,v in rows.items() if k in images}
        ready = [i for i in images if due(rows.get(i, {}), feed, time.time())]
        if not ready:
            return False
        image = min(ready, key=lambda i: (not rows.get(i, {}).get("queued"), rows.get(i, {}).get("attempt",0)))
        active = image
    try:
        try:
            last = inspect(manager, image)
            outcome = {"last": last}
            state = "clear" if last["passed"] else "review"
        except (ValueError, OSError, subprocess.SubprocessError, KeyError, TypeError):
            outcome = {"error": "Check the local image, 1 GiB limit, disk space and scanner journal."}
            state = "failed"
        with lock:
            current = records(manager)
            rows = {k:v for k,v in current.items() if k in images}
            row = rows.setdefault(image, {})
            row.pop("queued", None)
            row.pop("error", None)
            row.update(outcome, attempt=int(time.time()), feed=list(feed))
            save(manager, rows)
        print("image-monitor", image, state, feed[1], flush=True)
    finally:
        with lock:
            active = None
    return True


def run(manager):
    while True:
        wake.clear()
        try:
            delay = 5 if cycle(manager) else 60
        except Exception as exc:
            print("image-monitor unavailable", type(exc).__name__, flush=True)
            delay = 60
        wake.wait(delay)
