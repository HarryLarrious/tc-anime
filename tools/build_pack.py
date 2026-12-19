#!/usr/bin/env python3
"""Zip resourcepack/ into resourcepack.zip.

The plot sends players the zip from the pack-dist branch on GitHub (the URL
is in src/events/startup.tc). After changing the pack: run this, commit the
zip, and put the same zip on the pack-dist branch. GitHub's cache and
DiamondFire's pack proxy can keep serving the old zip for that URL; to be sure
players get the new one, publish it under a new file name and change the URL.

The zip is deterministic (sorted entries, fixed timestamps): an unchanged pack
gives an identical file.

Usage:  python3 tools/build_pack.py
"""
import hashlib
import pathlib
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "resourcepack"


def build(out):
    files = sorted(p for p in SRC.rglob("*") if p.is_file())
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for p in files:
            info = zipfile.ZipInfo(p.relative_to(SRC).as_posix(), date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, p.read_bytes())
    return len(files)


if __name__ == "__main__":
    out = ROOT / "resourcepack.zip"
    n = build(out)
    print(f"{out.name}: {n} files, {out.stat().st_size} bytes, sha1 {hashlib.sha1(out.read_bytes()).hexdigest()}")
