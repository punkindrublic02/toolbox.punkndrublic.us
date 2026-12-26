import os
import sqlite3
import sys
import time


def format_pages(done, total):
    if total <= 0:
        return "0.0%"
    return f"{(done / total) * 100:.1f}%"


def main():
    if len(sys.argv) not in (4, 6):
        print(
            "usage: sqlite-online-backup.py <source-db> <dest-db> <max-minutes> [pages-per-step sleep-seconds]",
            file=sys.stderr,
        )
        return 2

    source_db = os.path.abspath(sys.argv[1])
    dest_db = os.path.abspath(sys.argv[2])
    max_minutes = max(5.0, float(sys.argv[3]))
    pages_per_step = max(1, int(sys.argv[4])) if len(sys.argv) >= 5 else 50000
    sleep_seconds = max(0.0, float(sys.argv[5])) if len(sys.argv) >= 6 else 0.0
    started = time.monotonic()
    last_log = 0.0

    os.makedirs(os.path.dirname(dest_db), exist_ok=True)
    if os.path.exists(dest_db):
        os.remove(dest_db)

    source_uri = "file:" + source_db.replace("\\", "/") + "?mode=ro"
    src = sqlite3.connect(source_uri, uri=True, timeout=60)
    dst = sqlite3.connect(dest_db, timeout=60)

    try:
        src.execute("PRAGMA busy_timeout=60000")
        dst.execute("PRAGMA busy_timeout=60000")

        def progress(status, remaining, total):
            nonlocal last_log
            elapsed = time.monotonic() - started
            if elapsed > max_minutes * 60:
                raise TimeoutError(f"backup exceeded {max_minutes:.0f} minutes")

            now = time.monotonic()
            if now - last_log >= 10 or remaining == 0:
                done = total - remaining
                print(f"[backup] {format_pages(done, total)} ({done}/{total} pages)", flush=True)
                last_log = now

        print(
            f"[backup] settings pages_per_step={pages_per_step} sleep_seconds={sleep_seconds} max_minutes={max_minutes:.0f}",
            flush=True,
        )
        src.backup(dst, pages=pages_per_step, progress=progress, sleep=sleep_seconds)
        dst.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        check = dst.execute("PRAGMA quick_check").fetchone()[0]
        if check.lower() != "ok":
            raise RuntimeError(f"backup quick_check failed: {check}")
    finally:
        dst.close()
        src.close()

    bytes_out = os.path.getsize(dest_db)
    if bytes_out <= 0:
        raise RuntimeError("backup produced an empty file")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
