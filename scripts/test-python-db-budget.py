import concurrent.futures
import pathlib
import sqlite3
import sys
import tempfile
import threading
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "stfc-backend" / "src"))
import db

with tempfile.TemporaryDirectory(prefix="stfc-db-budget-") as root:
    db.DB_PATH = str(pathlib.Path(root) / "test.db")
    with db.connect() as conn:
        conn.execute("CREATE TABLE evidence(value INTEGER)")
        conn.execute("INSERT INTO evidence VALUES(1)")
    active = 0
    peak = 0
    lock = threading.Lock()

    def read(_):
        global active, peak
        with db.connect(read_only=True) as conn:
            with lock:
                active += 1
                peak = max(peak, active)
            try:
                time.sleep(0.03)
                assert conn.execute("SELECT value FROM evidence").fetchone()[0] == 1
            finally:
                with lock:
                    active -= 1

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(read, range(6)))
    assert peak == 1
    try:
        with db.connect(read_only=True) as conn:
            conn.execute("DELETE FROM evidence")
        raise AssertionError("read-only connection accepted a write")
    except sqlite3.OperationalError:
        pass
    with db.connect(read_only=True) as conn:
        assert conn.execute("SELECT COUNT(*) FROM evidence").fetchone()[0] == 1

print("Python database budget, read-only protection and exception cleanup passed")
