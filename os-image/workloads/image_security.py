"""Offline image checks. Only appliance-managed trust material is consulted."""
import base64
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import threading

SCAN_SLOT = threading.Lock()

ROOT = Path("/srv/casting/workloads/security")
MAX_AGE = 72 * 3600


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def publishers():
    return {p.stem: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted((ROOT / "publishers").glob("*.pem"))
            if re.fullmatch("[a-z][a-z0-9-]{0,39}", p.stem) and p.is_file() and not p.is_symlink()}


def engine_id():
    image = (ROOT / "trivy.id").read_text().strip()
    require(re.fullmatch("sha256:[a-f0-9]{64}", image), "Invalid scanner identity")
    return image


def database():
    pointer = ROOT / "active-feed"
    if not pointer.exists():
        return ROOT / "db"
    name = pointer.read_text().strip()
    require(re.fullmatch(r"feed-[0-9]{10}", name), "Invalid database release")
    return ROOT / name


def timestamp(directory):
    require((directory / "trivy.db").is_file(), "Missing vulnerability database")
    meta = json.loads((directory / "metadata.json").read_bytes())
    # Trivy uses nanosecond timestamps. Python 3.9 accepts only 3 or 6 fractional digits.
    value = re.sub(r"\.\d+(?=Z$|[+-]\d\d:\d\d$)", "", meta["UpdatedAt"])
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(parsed.tzinfo is not None, "Missing database timezone")
    return int(parsed.timestamp())


def scanner(directory=None):
    image = engine_id()
    stamp = timestamp(directory or database())
    require(-300 <= time.time() - stamp <= MAX_AGE,
            "Refresh the vulnerability database (maximum age 72 hours)")
    return image, stamp


def status():
    try:
        return scanner()[1]
    except (OSError, KeyError, TypeError, ValueError):
        return None


def verify(path, item):
    name = item.get("publisher")
    require(name and publishers().get(name) == item.get("keyHash") and item.get("keyHash"),
            "Publisher key unavailable or changed. Resubmit with a trusted publisher.")
    signature = base64.b64decode(item["signature"], validate=True)
    require(32 <= len(signature) <= 1024, "Invalid signature length")
    with tempfile.NamedTemporaryFile() as sig:
        sig.write(signature)
        sig.flush()
        result = subprocess.run(["/usr/bin/openssl", "dgst", "-sha256", "-verify",
                                 str(ROOT / "publishers" / (name + ".pem")), "-signature", sig.name,
                                 str(path)], capture_output=True, timeout=15)
    require(result.returncode == 0, "Publisher signature invalid. Check the exact archive and signing key.")


def evaluate(report, image, stamp, engine):
    require(report["SchemaVersion"] == 2 and report["Metadata"]["ImageID"] == image,
            "Scanner did not confirm the image ID")
    results = report.get("Results")
    require(isinstance(results, list) and any(r.get("Class") in ("os-pkgs", "lang-pkgs") for r in results),
            "Scanner could not identify a supported package inventory")
    counts = dict(CRITICAL=0, HIGH=0, MEDIUM=0, LOW=0, UNKNOWN=0)
    findings = []
    for result in results:
        for issue in result.get("Vulnerabilities", []):
            severity = issue["Severity"]
            counts[severity] += 1
            if severity in ("HIGH", "CRITICAL", "UNKNOWN") and len(findings) < 8:
                findings.append((issue["VulnerabilityID"] + " · " + issue["PkgName"] +
                                 " · " + (issue.get("FixedVersion") or "no fix listed"))[:140])
    unsupported = bool((report["Metadata"].get("OS") or {}).get("EOSL"))
    return dict(passed=not findings and not unsupported, counts=counts, findings=findings,
                unsupported=unsupported, scanned=int(time.time()), database=stamp, scanner=engine, image=image)


def scan(manager, archive, image):
    with SCAN_SLOT:
        return _scan(manager, archive, image)


def _scan(manager, archive, image):
    directory = database()
    engine, stamp = scanner(directory)
    os.chmod(archive, 0o444)  # File stays in a 0700 directory. Only the scanner gets this bind.
    try:
        raw = manager.docker("run", "--rm", "--network=none", "--read-only", "--cap-drop=ALL",
                             "--security-opt=no-new-privileges", "--user=65534:65534", "--memory=640m",
                             "--cpus=1", "--pids-limit=96", "--tmpfs=/tmp:mode=1777,size=192m",
                             "--volume", str(directory) + ":/cache/db:ro",
                             "--volume", str(archive) + ":/scan.tar:ro", engine,
                             "image", "--input", "/scan.tar", "--cache-dir", "/cache",
                             "--cache-backend", "memory", "--offline-scan", "--skip-db-update",
                             "--skip-java-db-update", "--skip-check-update", "--disable-telemetry",
                             "--scanners", "vuln", "--no-progress", "--format", "json")
        return evaluate(json.loads(raw), image, stamp, engine)
    except (KeyError, TypeError, subprocess.SubprocessError, OSError, json.JSONDecodeError) as exc:
        raise ValueError("Vulnerability scan failed. Check the pinned scanner and database.") from exc
    finally:
        os.chmod(archive, 0o600)


def approved(item):
    result = item.get("scan")
    require(result and result["passed"], "A successful vulnerability scan is required")
    require(scanner() == (result["scanner"], result["database"]) and
            0 <= time.time() - result["scanned"] <= 86400, "Scan changed or expired. Resubmit the image.")
