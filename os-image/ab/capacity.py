"""Read-only planning for Aurora factory-image.sh. No mount or keys needed."""
import argparse
from pathlib import Path
import stat
import struct

MIB = 1 << 20
GIB = 1 << 30


def disk_bytes(root, state):
    # One leading MiB, 64 MiB EFI, A, B, state, recovery and final GPT space.
    def aligned(size):
        return (size + MIB - 1) // MIB
    return (66 + 3 * aligned(root) + aligned(state)) * MIB


def ext4_usage(header, size):
    if len(header) < 1024 or header[56:58] != b"\x53\xef":
        raise ValueError("expected a standalone ext4 root filesystem")

    def u32(offset):
        return struct.unpack_from("<I", header, offset)[0]

    total, free, shift = u32(4), u32(12), u32(24)
    if u32(96) & 0x80:  # EXT4_FEATURE_INCOMPAT_64BIT
        total += u32(336) << 32
        free += u32(344) << 32
    if not total or shift > 6 or free > total or (total << (10 + shift)) > size:
        raise ValueError("inconsistent ext4 size or truncated image")
    return (total - free) << (10 + shift), free << (10 + shift)


def measure(path, root=False):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not info.st_size:
        raise ValueError("use a nonempty regular image file, never a link or block device")
    print(f"{path.name} · logical {info.st_size/GIB:.3f} GiB · allocated on host {info.st_blocks*512/GIB:.3f} GiB")
    if root:
        with path.open("rb") as image:
            image.seek(1024)
            used, free = ext4_usage(image.read(1024), info.st_size)
        print(f"Root filesystem · {used/GIB:.3f} GiB in use including metadata · {free/GIB:.3f} GiB free including reserved blocks")
    return info.st_size


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, help="optional unmounted release root.ext4")
    parser.add_argument("--state", type=Path, help="optional state image, only file metadata is read")
    parser.add_argument("--disk-gb", type=int, help="target drive size in decimal GB")
    args = parser.parse_args()
    if args.disk_gb is not None and args.disk_gb <= 0:
        parser.error("target drive size must be positive")
    try:
        root = measure(args.root, True) if args.root else 6 * GIB
        state = measure(args.state) if args.state else 16 * GIB
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    required = disk_bytes(root, state)
    print(f"A + B + recovery · 3 × {root/GIB:.3f} GiB · state {state/GIB:.3f} GiB · EFI and alignment 66 MiB")
    print(f"Factory layout requires {required:,} bytes ({required/GIB:.3f} GiB or {required/1e9:.3f} GB)")
    if args.disk_gb is not None:
        delta = args.disk_gb * 10**9 - required
        if delta < 0:
            parser.exit(1, f"Too small by {-delta/GIB:.3f} GiB\n")
        print(f"{delta/GIB:.3f} GiB outside the layout. This does not expand the state partition.")


if __name__ == "__main__":
    main()
