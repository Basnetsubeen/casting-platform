"""Boot a disposable, networkless appliance for one authenticated archive."""
from hashlib import sha256
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile


class VerifyError(Exception):
    """A short diagnostic suitable for the administrator dashboard."""


def provisioned(template, identity):
    try:
        key = identity.lstat()
        return (all((template / name).is_file() for name in ("kernel", "initrd", "root.ext4"))
                and stat.S_ISREG(key.st_mode) and key.st_uid == os.geteuid()
                and not key.st_mode & 0o077 and 0 < key.st_size <= 65536)
    except OSError:
        return False


def verify(receipt, template, identity, scratch):
    if not provisioned(template, identity):
        raise VerifyError("Install the clean appliance template and mount its verification identity.")
    scratch.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch, prefix="restore-") as directory:
        work = Path(directory)
        disk = work / "archive.raw"
        try:
            fd = os.open(receipt["path"], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except OSError as exc:
            raise VerifyError("The selected backup archive is unavailable.") from exc
        with os.fdopen(fd, "rb") as source, disk.open("xb") as output:
            info = os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size < 1:
                raise VerifyError("The selected backup archive is unavailable.")
            # Keep space for the guest's copy-on-write changes on the local host.
            capacity = (template / "root.ext4").stat().st_size
            if shutil.disk_usage(work).free < info.st_size + capacity + capacity // 50 + 256 * 1024**2:
                raise VerifyError("The local verifier has insufficient staging space.")
            digest = sha256()
            for chunk in iter(lambda: source.read(1024**2), b""):
                digest.update(chunk)
                output.write(chunk)
            size = output.tell()
            if digest.hexdigest() != receipt["sha256"]:
                raise VerifyError("The archive checksum differs from the completed backup.")
            output.write(bytes(-size % 512))

        # Direct kernel boot and explicitly raw drives avoid image format probing.
        # The root snapshot is discarded on exit. Only ciphertext is on the input drive.
        result = work / "result"
        args = ["qemu-system-x86_64", "-machine", "q35,accel=tcg", "-cpu", "max",
                "-m", "1536", "-smp", "2", "-display", "none", "-nic", "none",
                "-monitor", "none", "-no-reboot", "-serial", "stdio", "-serial", "file:" + str(result),
                "-kernel", str(template / "kernel"), "-initrd", str(template / "initrd"),
                "-append", "root=/dev/vda rw console=ttyS0 systemd.unit=casting-restore-guest.service "
                           f"casting.verify casting.archive_bytes={size}",
                "-drive", f"if=virtio,format=raw,snapshot=on,file={template / 'root.ext4'}",
                "-drive", f"if=virtio,format=raw,readonly=on,file={disk}",
                "-fw_cfg", f"name=opt/casting/identity,file={identity}"]
        try:
            completed = subprocess.run(args, stdin=subprocess.DEVNULL, timeout=6300,
                                       env={**os.environ, "TMPDIR": str(work)})
        except subprocess.TimeoutExpired as exc:
            raise VerifyError("The local appliance restore timed out.") from exc
        if completed.returncode:
            raise VerifyError(f"The local emulator exited with status {completed.returncode}. Check verifier resources and journal.")
        with result.open("rb") as channel:
            marker = channel.read(64).strip()
        if marker == b"restore-failed":
            raise VerifyError("The appliance restore command failed. Check the verifier journal for the failed step.")
        if marker != b"verified":
            raise VerifyError("The disposable appliance shut down without confirming a restore.")
