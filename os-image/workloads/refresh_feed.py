"""Staging-host helper. Never give the appliance API a network or a Docker socket."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

import image_security as security


def probe(engine, directory, archive):
    result = subprocess.run([
        "docker", "run", "--rm", "--pull=never", "--network=none", "--read-only",
        "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=65534:65534",
        "--memory=640m", "--cpus=1", "--pids-limit=96", "--tmpfs=/tmp:mode=1777,size=192m",
        "-v", str(directory)+":/cache/db:ro", "-v", str(archive)+":/sample.tar:ro",
        engine, "image", "--input", "/sample.tar", "--cache-dir", "/cache",
        "--cache-backend", "memory", "--offline-scan", "--skip-db-update",
        "--skip-java-db-update", "--skip-check-update", "--disable-telemetry",
        "--scanners", "vuln", "--no-progress", "--format", "json"
    ], capture_output=True, timeout=180, check=True)
    data = json.loads(result.stdout)
    security.require(data.get("SchemaVersion") == 2 and
                     any(r.get("Class") in ("os-pkgs","lang-pkgs") for r in data.get("Results") or []),
                     "Database probe failed")


def activate(candidate, archive, engine):
    root = security.ROOT
    current = security.database()
    stamp = security.timestamp(candidate)
    security.require(-300 <= time.time()-stamp <= security.MAX_AGE, "Candidate is stale")
    previous = security.timestamp(current) if current.exists() else 0
    security.require(stamp >= previous, "Refusing an older database")
    candidate.chmod(0o755)
    for name in ("metadata.json", "trivy.db"):
        if (candidate / name).stat().st_mode & 0o444 != 0o444:
            (candidate / name).chmod(0o644)
    probe(engine, candidate, archive)
    if previous == stamp:
        print("Database already current", stamp, flush=True)
        return
    target = root / ("feed-" + str(stamp))
    candidate.rename(target)
    with tempfile.NamedTemporaryFile(dir=root, mode="w", delete=False) as marker:
        marker.write(target.name)
        marker.flush()
        os.fsync(marker.fileno())
    os.replace(marker.name, root / "active-feed")
    print("Activated verified feed", stamp, flush=True)
    # Retain the previous version for in-flight scans and operator recovery.
    for old in root.glob("feed-*"):
        if (old not in (target, current) and old.name[5:].isdigit() and not old.is_symlink()
                and old.is_dir() and time.time()-old.stat().st_mtime > 86400):
            # Only remove files owned by this helper.
            if (old / ".staged").is_file() and set(p.name for p in old.iterdir()) == {
                    ".staged", "metadata.json", "trivy.db"}:
                shutil.rmtree(old)


def refresh(archive):
    root = security.ROOT
    engine = security.engine_id()
    security.require(archive.is_file(), "Missing offline test archive")
    with (root / ".feed-lock").open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        security.require(shutil.disk_usage(root).free > 5*1024**3, "Need 5 GiB of free staging space")
        with tempfile.TemporaryDirectory(dir=root) as folder:
            subprocess.run([
                "docker", "run", "--rm", "--pull=never", "--cap-drop=ALL", "--read-only",
                "--user", f"{os.getuid()}:{os.getgid()}", "--security-opt=no-new-privileges",
                "--tmpfs=/tmp:mode=1777,size=384m", "--memory=768m", "--cpus=1",
                "-v", folder+":/cache", engine, "image", "--cache-dir", "/cache",
                "--download-db-only", "--no-progress", "--disable-telemetry"
            ], timeout=900, check=True)
            candidate = Path(folder) / "db"
            (candidate / ".staged").touch()
            activate(candidate, archive, engine)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("security_dir", type=Path)
    parser.add_argument("test_archive", type=Path)
    parser.add_argument("--watch", action="store_true", help="Refresh every 12 hours and retry failed updates after an hour")
    args = parser.parse_args()
    security.ROOT = args.security_dir.resolve(strict=True)
    sample = args.test_archive.resolve(strict=True)
    if not args.watch:
        refresh(sample)
    else:
        while True:
            try:
                refresh(sample)
                time.sleep(12 * 3600)
            except Exception as exc:
                print("Refresh failed, retaining the previous feed:", type(exc).__name__, flush=True)
                time.sleep(3600)
