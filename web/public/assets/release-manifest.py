#!/usr/bin/env python3
"""Measure final Mach-O files and sign a CI release manifest.

The digest intentionally matches RootLicenseIntegrity.m's macho-text-v1
algorithm.  Run this only after the final link/strip/obfuscation step and
before publishing those exact bytes.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import stat
import struct
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Iterable


DOMAIN = b"IpLicense-binary-integrity-release-v1\0"
DIGEST_DOMAIN = b"RootLicenseIntegrity/macho-text-v1\0"
FILE_LIMIT = 1024 * 1024 * 1024
MH_MAGIC_64 = 0xFEEDFACF
MH_EXECUTE, MH_DYLIB, MH_BUNDLE = 2, 6, 8
LC_SEGMENT_64, LC_UUID = 0x19, 0x1B
CPU_TYPE_ARM64, CPU_TYPE_X86_64 = 0x0100000C, 0x01000007
CPU_SUBTYPE_MASK = 0xFF000000
S_ZEROFILL, S_GB_ZEROFILL, S_THREAD_LOCAL_ZEROFILL = 1, 12, 18
EC_PUBLIC_KEY_OID = bytes.fromhex("06072a8648ce3d0201")
P256_CURVE_OID = bytes.fromhex("06082a8648ce3d030107")


class ManifestError(RuntimeError):
    pass


@dataclass(frozen=True)
class FileStamp:
    device: int
    inode: int
    size: int
    mtime_ns: int
    ctime_ns: int


@dataclass(frozen=True)
class Slice:
    offset: int
    size: int
    cpu: int
    subtype: int
    arch: str


def _stamp(value: os.stat_result) -> FileStamp:
    return FileStamp(value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_ctime_ns)


def _read_exact(handle: BinaryIO, offset: int, length: int) -> bytes:
    if offset < 0 or length < 0:
        raise ManifestError("negative file range")
    handle.seek(offset)
    data = handle.read(length)
    if len(data) != length:
        raise ManifestError("truncated Mach-O")
    return data


def _range(start: int, length: int, total: int) -> bool:
    return 0 <= start <= total and 0 <= length <= total - start


def _architecture(cpu: int, subtype: int) -> str | None:
    normalized = subtype & ~CPU_SUBTYPE_MASK
    if cpu == CPU_TYPE_ARM64:
        return "arm64e" if normalized == 2 else "arm64"
    if cpu == CPU_TYPE_X86_64:
        return "x86_64"
    return None


def _fat_slices(handle: BinaryIO, file_size: int) -> list[Slice] | None:
    magic = _read_exact(handle, 0, 4)
    formats = {
        b"\xca\xfe\xba\xbe": (">", False),
        b"\xbe\xba\xfe\xca": ("<", False),
        b"\xca\xfe\xba\xbf": (">", True),
        b"\xbf\xba\xfe\xca": ("<", True),
    }
    if magic not in formats:
        return None
    endian, wide = formats[magic]
    count = struct.unpack(endian + "I", _read_exact(handle, 4, 4))[0]
    width = 32 if wide else 20
    table_end = 8 + count * width
    if count < 1 or count > 64 or not _range(8, count * width, file_size):
        raise ManifestError("invalid fat architecture table")

    raw: list[tuple[int, int, int, int]] = []
    for index in range(count):
        entry = _read_exact(handle, 8 + index * width, width)
        if wide:
            cpu, subtype, offset, size, alignment, _reserved = struct.unpack(endian + "iiQQII", entry)
        else:
            cpu, subtype, offset, size, alignment = struct.unpack(endian + "iiIII", entry)
        cpu &= 0xFFFFFFFF
        subtype &= 0xFFFFFFFF
        if alignment > 30 or offset % (1 << alignment) or offset < table_end or size < 32 or not _range(offset, size, file_size):
            raise ManifestError("invalid or unaligned fat slice")
        for other_offset, other_size, _cpu, _subtype in raw:
            if offset < other_offset + other_size and other_offset < offset + size:
                raise ManifestError("overlapping fat slices")
        raw.append((offset, size, cpu, subtype))

    slices: list[Slice] = []
    seen: set[tuple[int, int]] = set()
    for offset, size, cpu, subtype in raw:
        arch = _architecture(cpu, subtype)
        if arch is None:
            continue
        identity = (cpu, subtype & ~CPU_SUBTYPE_MASK)
        if identity in seen:
            raise ManifestError("duplicate supported architecture")
        seen.add(identity)
        slices.append(Slice(offset, size, cpu, subtype, arch))
    if not slices:
        raise ManifestError("no supported Mach-O architecture")
    return slices


def _thin_slice(handle: BinaryIO, file_size: int) -> Slice:
    header = _read_exact(handle, 0, 32)
    magic, cpu, subtype, _filetype, _ncmds, _sizeofcmds, _flags, _reserved = struct.unpack("<IiiIIIII", header)
    if magic != MH_MAGIC_64:
        raise ManifestError("only little-endian 64-bit Mach-O is supported")
    cpu &= 0xFFFFFFFF
    subtype &= 0xFFFFFFFF
    arch = _architecture(cpu, subtype)
    if arch is None:
        raise ManifestError("unsupported Mach-O architecture")
    return Slice(0, file_size, cpu, subtype, arch)


def _slices(handle: BinaryIO, file_size: int) -> list[Slice]:
    return _fat_slices(handle, file_size) or [_thin_slice(handle, file_size)]


def _measure_slice(handle: BinaryIO, image_name: str, scope: str, item: Slice) -> dict[str, str]:
    header = _read_exact(handle, item.offset, 32)
    magic, cpu, subtype, filetype, ncmds, sizeofcmds, _flags, _reserved = struct.unpack("<IiiIIIII", header)
    cpu &= 0xFFFFFFFF
    subtype &= 0xFFFFFFFF
    if (
        magic != MH_MAGIC_64
        or cpu != item.cpu
        or (subtype & ~CPU_SUBTYPE_MASK) != (item.subtype & ~CPU_SUBTYPE_MASK)
        or filetype not in (MH_EXECUTE, MH_DYLIB, MH_BUNDLE)
        or ncmds < 1
        or ncmds > 8192
        or sizeofcmds > 16 * 1024 * 1024
        or not _range(32, sizeofcmds, item.size)
    ):
        raise ManifestError(f"invalid Mach-O header for {item.arch}")

    commands_end = 32 + sizeofcmds
    cursor = 32
    sections: list[tuple[int, int, bytes, bytes]] = []
    uuids: list[bytes] = []
    for _ in range(ncmds):
        if not _range(cursor, 8, commands_end):
            raise ManifestError("truncated load command")
        cmd, cmdsize = struct.unpack("<II", _read_exact(handle, item.offset + cursor, 8))
        if cmdsize < 8 or cmdsize % 8 or not _range(cursor, cmdsize, commands_end):
            raise ManifestError("invalid load command size")
        if cmd == LC_UUID:
            if cmdsize != 24:
                raise ManifestError("invalid LC_UUID size")
            uuids.append(_read_exact(handle, item.offset + cursor + 8, 16))
        elif cmd == LC_SEGMENT_64:
            if cmdsize < 72:
                raise ManifestError("invalid LC_SEGMENT_64")
            segment = _read_exact(handle, item.offset + cursor, 72)
            (
                _cmd,
                _cmdsize,
                segment_name,
                _vmaddr,
                _vmsize,
                fileoff,
                filesize,
                _maxprot,
                _initprot,
                nsects,
                _segflags,
            ) = struct.unpack("<II16sQQQQiiII", segment)
            if nsects > 4096 or 72 + nsects * 80 != cmdsize or not _range(fileoff, filesize, item.size):
                raise ManifestError("invalid segment range")
            if segment_name.rstrip(b"\0") in (b"__TEXT", b"__TEXT_EXEC"):
                for section_index in range(nsects):
                    section = _read_exact(handle, item.offset + cursor + 72 + section_index * 80, 80)
                    (
                        section_name,
                        section_segment,
                        _addr,
                        section_size,
                        section_offset,
                        _align,
                        _reloff,
                        _nreloc,
                        section_flags,
                        _reserved1,
                        _reserved2,
                        _reserved3,
                    ) = struct.unpack("<16s16sQQIIIIIIII", section)
                    kind = section_flags & 0xFF
                    if section_size == 0 or kind in (S_ZEROFILL, S_GB_ZEROFILL, S_THREAD_LOCAL_ZEROFILL):
                        continue
                    if (
                        section_segment != segment_name
                        or section_offset < commands_end
                        or not _range(section_offset, section_size, item.size)
                        or section_offset < fileoff
                        or not _range(section_offset - fileoff, section_size, filesize)
                    ):
                        raise ManifestError("invalid text section range")
                    if len(sections) >= 4096:
                        raise ManifestError("too many text sections")
                    sections.append((section_offset, section_size, segment_name, section_name))
        cursor += cmdsize

    if cursor != commands_end:
        raise ManifestError("load command size mismatch")
    if len(uuids) != 1 or uuids[0] == b"\0" * 16:
        raise ManifestError("each Mach-O slice must contain one non-zero LC_UUID")
    if not sections:
        raise ManifestError("Mach-O has no measurable text sections")

    sections.sort(key=lambda value: value[0])
    previous_end = 0
    total = 0
    digest = hashlib.sha256()
    digest.update(DIGEST_DOMAIN)
    digest.update(item.arch.encode("ascii") + b"\0")
    digest.update(struct.pack(">I", len(sections)))
    for section_offset, section_size, segment_name, section_name in sections:
        if section_offset < previous_end or section_size > FILE_LIMIT - total:
            raise ManifestError("overlapping or oversized text sections")
        previous_end = section_offset + section_size
        total += section_size
        digest.update(segment_name)
        digest.update(section_name)
        digest.update(struct.pack(">Q", section_size))
        remaining = section_size
        absolute = item.offset + section_offset
        while remaining:
            length = min(remaining, 65536)
            digest.update(_read_exact(handle, absolute, length))
            absolute += length
            remaining -= length

    return {
        "scheme": "macho-text-v1",
        "sha256": digest.hexdigest(),
        "scope": scope,
        "arch": item.arch,
        "image_name": image_name,
        "macho_uuid": uuids[0].hex(),
    }


def measure(path: Path, scope: str) -> list[dict[str, str]]:
    image_name = path.name
    if not image_name or len(image_name.encode("utf-8")) > 128 or image_name in (".", "..") or any(
        character in "\\/:" or ord(character) < 32 or ord(character) == 127 for character in image_name
    ):
        raise ManifestError(f"invalid Mach-O image name: {image_name!r}")
    flags = os.O_RDONLY | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        descriptor = os.open(path, flags)
    except OSError as error:
        raise ManifestError(f"cannot open {path}: {error}") from error
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or before.st_size < 32 or before.st_size > FILE_LIMIT:
            raise ManifestError(f"invalid file size or type: {path}")
        with os.fdopen(descriptor, "rb", closefd=False) as handle:
            result = [_measure_slice(handle, image_name, scope, item) for item in _slices(handle, before.st_size)]
        after = os.fstat(descriptor)
        path_after = os.lstat(path)
        if _stamp(before) != _stamp(after) or _stamp(after) != _stamp(path_after):
            raise ManifestError(f"file changed while measuring: {path}")
        return result
    finally:
        os.close(descriptor)


def _canonical(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _base64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _openssl(command: list[str], *, input_data: bytes | None = None) -> bytes:
    try:
        completed = subprocess.run(command, input=input_data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    except OSError as error:
        raise ManifestError(f"cannot execute openssl: {error}") from error
    if completed.returncode != 0:
        detail = completed.stderr.decode("utf-8", "replace").strip()
        raise ManifestError(f"openssl failed ({completed.returncode}): {detail}")
    return completed.stdout


def _private_key(path: Path) -> tuple[bytes, str]:
    try:
        key_stat = os.lstat(path)
    except OSError as error:
        raise ManifestError(f"cannot inspect private key: {error}") from error
    if not stat.S_ISREG(key_stat.st_mode):
        raise ManifestError("private key must be a regular, non-symlink file")
    if stat.S_IMODE(key_stat.st_mode) & 0o077:
        raise ManifestError("private key permissions must not grant group or other access")
    pem = _openssl(["openssl", "pkey", "-in", str(path), "-pubout"])
    der = _openssl(["openssl", "pkey", "-in", str(path), "-pubout", "-outform", "DER"])
    if EC_PUBLIC_KEY_OID not in der or P256_CURVE_OID not in der:
        raise ManifestError("private key must use ECDSA P-256 (prime256v1)")
    if not pem.endswith(b"\n") or b"BEGIN PUBLIC KEY" not in pem:
        raise ManifestError("openssl returned a non-canonical public key")
    return pem, hashlib.sha256(pem).hexdigest()


def _atomic_write(path: Path, content: bytes, mode: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        os.fchmod(descriptor, mode)
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except BaseException:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
        raise


def _artifact(value: str) -> tuple[str, Path]:
    if "=" not in value:
        raise argparse.ArgumentTypeError("artifact must be SCOPE=PATH")
    scope, path = value.split("=", 1)
    if scope not in ("main", "sdk") or not path:
        raise argparse.ArgumentTypeError("artifact scope must be main or sdk")
    return scope, Path(path)


def _same_path(first: Path, second: Path) -> bool:
    try:
        if first.expanduser().resolve(strict=False) == second.expanduser().resolve(strict=False):
            return True
    except OSError as error:
        raise ManifestError(f"cannot resolve release path: {error}") from error
    try:
        return first.exists() and second.exists() and os.path.samefile(first, second)
    except OSError as error:
        raise ManifestError(f"cannot compare release paths: {error}") from error


def _validate_paths(args: argparse.Namespace) -> None:
    paths: list[tuple[str, Path]] = [("private key", args.private_key), ("manifest output", args.output)]
    if args.public_key_output is not None:
        paths.append(("public key output", args.public_key_output))
    paths.extend((f"artifact {index + 1}", path) for index, (_scope, path) in enumerate(args.artifact))
    for index, (left_name, left_path) in enumerate(paths):
        for right_name, right_path in paths[index + 1 :]:
            if _same_path(left_path, right_path):
                raise ManifestError(f"{left_name} and {right_name} must use different paths")
    for label, path in (("manifest output", args.output), ("public key output", args.public_key_output)):
        if path is not None and os.path.lexists(path) and path.is_symlink():
            raise ManifestError(f"{label} must not be a symbolic link")


def build(args: argparse.Namespace) -> tuple[dict[str, object], bytes]:
    _validate_paths(args)
    if not (2 <= len(args.app_id) <= 18) or not args.app_id.isdigit() or args.app_id[0] == "0":
        raise ManifestError("app id must be a 2-18 digit positive decimal integer")
    if not (1 <= len(args.app_version.encode("utf-8")) <= 128) or args.app_version.strip() != args.app_version:
        raise ManifestError("app version has an invalid length or surrounding whitespace")
    if len(args.app_version) > 32 or any(ord(character) < 32 or ord(character) == 127 for character in args.app_version):
        raise ManifestError("app version has invalid characters")
    if len(args.integration_id) != 16 or set(args.integration_id) - set("0123456789abcdef") or args.integration_id == "0" * 16:
        raise ManifestError("integration id must be 16 lower-case hex characters and non-zero")
    if not (8 <= len(args.sdk_template_version) <= 16) or not args.sdk_template_version.isdigit():
        raise ManifestError("SDK template version must contain 8-16 digits")
    if args.git_commit and (not 7 <= len(args.git_commit) <= 64 or set(args.git_commit) - set("0123456789abcdef")):
        raise ManifestError("git commit must be 7-64 lower-case hex characters")
    if (
        not args.toolchain
        or len(args.toolchain.encode("utf-8")) > 128
        or args.toolchain.strip() != args.toolchain
        or any(ord(character) < 32 or ord(character) == 127 for character in args.toolchain)
    ):
        raise ManifestError("toolchain must be 1-128 bytes without control characters or surrounding whitespace")

    releases: list[dict[str, str]] = []
    for scope, path in args.artifact:
        releases.extend(measure(path, scope))
    releases.sort(key=lambda value: (value["scope"], value["image_name"], value["arch"], value["sha256"]))
    identities = {(row["scheme"], row["sha256"], row["scope"], row["arch"], row["image_name"]) for row in releases}
    if len(identities) != len(releases):
        raise ManifestError("duplicate release measurement")
    if not releases or len(releases) > 32:
        raise ManifestError("manifest must contain 1-32 release measurements")

    stable_identity = {
        "app_id": args.app_id,
        "app_version": args.app_version,
        "git_commit": args.git_commit,
        "integration_id": args.integration_id,
        "releases": releases,
        "sdk_template_version": args.sdk_template_version,
        "toolchain": args.toolchain,
    }
    derived_build_id = hashlib.sha256(_canonical(stable_identity)).hexdigest()
    build_id = args.build_id or derived_build_id
    if len(build_id) != 64 or set(build_id) - set("0123456789abcdef"):
        raise ManifestError("build id must be 64 lower-case hex characters")
    generated_at = args.generated_at if args.generated_at is not None else int(time.time())
    if generated_at < 0:
        raise ManifestError("generated-at must be non-negative")

    manifest: dict[str, object] = {
        "schema": "root-release-manifest-v1",
        "app_id": args.app_id,
        "app_version": args.app_version,
        "integration_id": args.integration_id,
        "sdk_template_version": args.sdk_template_version,
        "build_id": build_id,
        "generated_at": generated_at,
        "git_commit": args.git_commit,
        "toolchain": args.toolchain,
        "releases": releases,
    }
    payload = _canonical(manifest)
    public_key, key_id = _private_key(args.private_key)
    signature = _openssl(
        ["openssl", "dgst", "-sha256", "-sign", str(args.private_key)],
        input_data=DOMAIN + payload,
    )
    envelope: dict[str, object] = {
        "v": 1,
        "alg": "ecdsa-p256-sha256",
        "key_id": key_id,
        "payload": _base64url(payload),
        "signature": _base64url(signature),
    }
    return envelope, public_key


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description="Create a signed final Mach-O release manifest")
    result.add_argument("--artifact", action="append", required=True, type=_artifact, metavar="SCOPE=PATH", help="final main or SDK Mach-O; repeat as needed")
    result.add_argument("--app-id", required=True)
    result.add_argument("--app-version", required=True)
    result.add_argument("--integration-id", required=True)
    result.add_argument("--sdk-template-version", required=True)
    result.add_argument("--private-key", required=True, type=Path)
    result.add_argument("--output", required=True, type=Path)
    result.add_argument("--public-key-output", type=Path)
    result.add_argument("--build-id", default="")
    result.add_argument("--git-commit", default="")
    result.add_argument("--toolchain", default="xcode")
    result.add_argument("--generated-at", type=int, help=argparse.SUPPRESS)
    return result


def main(argv: Iterable[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        envelope, public_key = build(args)
        _atomic_write(args.output, _canonical(envelope) + b"\n", 0o600)
        if args.public_key_output:
            _atomic_write(args.public_key_output, public_key, 0o644)
    except ManifestError as error:
        print(f"release-manifest: {error}", file=sys.stderr)
        return 2
    print(f"manifest={args.output}")
    if args.public_key_output:
        print(f"public_key={args.public_key_output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
