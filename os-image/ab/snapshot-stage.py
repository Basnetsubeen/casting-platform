"""Stream a frozen stage from a shared build mount where directory mtimes are unreliable."""
import os
import stat
import sys
import tarfile
from pathlib import Path


def inventory(root):
    result = {}
    for entry in root.rglob("*"):
        name = entry.relative_to(root)
        if any(part == ".DS_Store" or part.startswith("._") for part in name.parts):
            continue
        info = entry.lstat()
        if stat.S_ISDIR(info.st_mode):
            result[name] = (info.st_mode,)
        elif stat.S_ISLNK(info.st_mode):
            result[name] = (info.st_mode, os.readlink(entry))
        elif stat.S_ISREG(info.st_mode):
            result[name] = (info.st_mode, info.st_size, info.st_mtime_ns, info.st_ino)
        else:
            raise ValueError(f"Unexpected staged object {name}")
    return result


def snapshot(root, stream):
    before = inventory(root)
    with tarfile.open(mode="w|", fileobj=stream, bufsize=1024 * 1024) as archive:
        for name in sorted(before):
            archive.add(root / name, arcname=str(name), recursive=False)
        if before != inventory(root):
            raise RuntimeError("Stage changed during assembly")


if __name__ == "__main__":
    snapshot(Path(sys.argv[1]), sys.stdout.buffer)
