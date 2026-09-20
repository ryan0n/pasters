#!/usr/bin/env python3
"""Give the pre-expiry pastes a lifetime.

Every paste that predates the expiry feature has no bucket link and so would
live forever. This assigns each one a due date, spread evenly between one and
two years out, oldest paste first, so the archive drains gradually instead of
dying on a single day.

Dry run by default; pass --apply to actually link.
"""

import argparse
import os
import sys
from datetime import date, timedelta

EXPIRE_DIR = ".expire"
JAIL_DIR = ".jail"
XATTR = "user.paste.expires"


def candidates(upload):
    """Pastes with no expiry yet: plain files, not dotfiles, not already linked."""
    out = []
    with os.scandir(upload) as it:
        for entry in it:
            if entry.name.startswith(".") or not entry.is_file(follow_symlinks=False):
                continue
            try:
                os.getxattr(entry.path, XATTR)
                continue  # already scheduled
            except OSError:
                pass
            out.append((entry.stat().st_mtime, entry.name))
    out.sort()  # oldest first, so the oldest pastes expire first
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("upload", help="the paste directory, e.g. /root/docker/storage/paste")
    ap.add_argument("--apply", action="store_true", help="actually create links (default: dry run)")
    ap.add_argument("--start-days", type=int, default=365, help="first due date, days from today")
    ap.add_argument("--spread-days", type=int, default=365, help="window to spread across")
    args = ap.parse_args()

    upload = os.path.abspath(args.upload)
    if not os.path.isdir(upload):
        sys.exit(f"not a directory: {upload}")

    pastes = candidates(upload)
    if not pastes:
        print("nothing to do — every paste already has an expiry")
        return

    today = date.today()
    total = len(pastes)
    buckets = {}
    for rank, (_, name) in enumerate(pastes):
        offset = args.start_days + (rank * args.spread_days) // total
        buckets.setdefault(today + timedelta(days=offset), []).append(name)

    first, last = min(buckets), max(buckets)
    print(f"{total} paste(s) with no expiry")
    print(f"spread over {len(buckets)} day(s): {first} .. {last}")
    print(f"~{total // max(len(buckets), 1)} per day")
    if not args.apply:
        print("\nDRY RUN — nothing written. Re-run with --apply.")
        for d in sorted(buckets)[:3]:
            print(f"  {d}: {len(buckets[d])} e.g. {buckets[d][:3]}")
        return

    linked = failed = 0
    for due, names in sorted(buckets.items()):
        bucket = os.path.join(upload, EXPIRE_DIR, due.isoformat())
        os.makedirs(bucket, exist_ok=True)
        for name in names:
            src = os.path.join(upload, name)
            try:
                try:
                    os.link(src, os.path.join(bucket, name))
                except FileExistsError:
                    pass
                os.setxattr(src, XATTR, due.isoformat().encode())
                linked += 1
            except OSError as e:
                print(f"  ! {name}: {e}", file=sys.stderr)
                failed += 1

    print(f"linked {linked}, failed {failed}")


if __name__ == "__main__":
    main()
