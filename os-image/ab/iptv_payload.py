"""Catch an old or partial IPTV worker between live staging and A/B packaging."""
import hashlib
import json
import sys
from pathlib import Path


def digest(file):
    if file.is_symlink() or not file.is_file() or not file.stat().st_size:
        raise ValueError(f"Missing or invalid IPTV file {file}")
    checksum = hashlib.sha256()
    with file.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(chunk)
    return checksum.hexdigest()


def validate(source, root, record=False, *, service="iptv-hls"):
    if service not in ("iptv-hls", "iptv-probe"):
        raise ValueError("Unknown IPTV service")
    staged = root / "opt" / service
    unit = Path("etc/systemd/system") / f"{service}.service"
    command = f"ExecStart=/usr/local/bin/node /opt/{service}/dist/index.js"
    if command not in (root / unit).read_text().splitlines():
        raise ValueError("IPTV worker must use the bundled Node runtime")
    for name in ("package.json", "package-lock.json"):
        if digest(source / name) != digest(staged / name):
            raise ValueError(f"Stale IPTV dependency metadata in {name}")
    sources = sorted((source / "src").rglob("*.ts"))
    expected = {p.relative_to(source / "src").with_suffix(".js") for p in sources
                if not p.name.endswith(".d.ts")}
    output = staged / "dist"
    actual = {p.relative_to(output) for p in output.rglob("*.js")}
    if Path("index.js") not in expected or expected != actual:
        raise ValueError(f"IPTV module mismatch, missing {sorted(expected-actual)}, unexpected {sorted(actual-expected)}")
    inputs = sources + [source / name for name in ("tsconfig.json", "package.json", "package-lock.json",
                                                   f"deploy/{service}.service")]
    files = [root / unit, root / "usr/local/bin/node"] + [output / name for name in sorted(actual)]
    manifest = {
        "inputs": {str(p.relative_to(source)): digest(p) for p in inputs},
        "payload": {str(p.relative_to(root)): digest(p) for p in files},
    }
    path = staged / "build-hashes.json"
    if record:
        for name in actual:
            if digest(source / "dist" / name) != manifest["payload"][str((output / name).relative_to(root))]:
                raise ValueError(f"Staged IPTV module differs from compiler output: {name}")
        if path.is_symlink():
            raise ValueError("Invalid IPTV build manifest path")
        path.write_text(json.dumps(manifest, sort_keys=True, indent=2) + "\n")
    elif path.is_symlink() or not path.is_file() or json.loads(path.read_text()) != manifest:
        raise ValueError("IPTV build hashes do not match. Rebuild the live image from this checkout.")


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in ("record", "check"):
        raise SystemExit("Usage: iptv_payload.py record|check STAGING_ROOT")
    try:
        for name in ("iptv-hls", "iptv-probe"):
            validate(Path(__file__).resolve().parents[2] / name, Path(sys.argv[2]),
                     sys.argv[1] == "record", service=name)
    except (OSError, ValueError) as exc:
        raise SystemExit(str(exc))
