"""Test suite package bootstrap — isolates SQLite writes into a temporary database."""

import atexit
import os
import shutil
import tempfile
from pathlib import Path

if not os.environ.get("DATABASE_PATH"):
    _TEST_DB_DIR = tempfile.mkdtemp(prefix="pathfinder_test_db_")
    os.environ["DATABASE_PATH"] = str(Path(_TEST_DB_DIR) / "test_pathfinder.db")
    atexit.register(shutil.rmtree, _TEST_DB_DIR, True)
