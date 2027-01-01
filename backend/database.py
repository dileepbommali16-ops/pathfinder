"""SQLite WAL persistence layer for user profiles, readiness history, and cohort records."""

import os
import json
import time
import sqlite3
import logging
import threading
from pathlib import Path
from typing import Optional, Dict, Any
from datetime import datetime, timezone

from backend.supabase_store import (
    cloud_upsert_profile,
    cloud_get_profile_by_id,
    cloud_get_profile_by_identifier,
    cloud_delete_profile,
    cloud_get_student_memory,
    cloud_save_student_memory,
)

logger = logging.getLogger("pathfinder.database")

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

DB_PATH = Path(os.getenv("DATABASE_PATH", str(DATA_DIR / "pathfinder_production.db")))
DATABASE_URL = os.getenv("DATABASE_URL", "").strip()

_wal_lock = threading.Lock()
_wal_configured = False
_db_write_lock = threading.RLock()


def _ensure_wal_once(conn: sqlite3.Connection) -> None:
    global _wal_configured
    if _wal_configured:
        return
    with _wal_lock:
        if _wal_configured:
            return
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
        except Exception as exc:
            logger.debug(f"[Database] WAL setup notice: {exc}")
        _wal_configured = True


class _ClosingConnection(sqlite3.Connection):
    """SQLite connection that commits/rolls back AND closes reliably on `with` exit."""
    def __exit__(self, exc_type, exc_val, exc_tb):
        try:
            return super().__exit__(exc_type, exc_val, exc_tb)
        finally:
            self.close()


def get_db_connection() -> sqlite3.Connection:
    """Returns a SQLite connection configured with busy timeout, WAL (once), foreign keys, and auto-close on context exit."""
    conn = sqlite3.connect(str(DB_PATH), timeout=30.0, check_same_thread=False, factory=_ClosingConnection)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 25000;")
    _ensure_wal_once(conn)
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA cache_size = -32000;")
    conn.execute("PRAGMA temp_store = MEMORY;")
    return conn


_database_initialized = False


def init_database():
    """Initializes tables and indexes for profiles and cohort records."""
    global _database_initialized
    if _database_initialized:
        return
    logger.info(f"[Database] Initializing persistent database at: {DB_PATH}")
    with get_db_connection() as conn:
        cursor = conn.cursor()
        
        # 1. User Profiles Table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS user_profiles (
                user_id TEXT PRIMARY KEY,
                username TEXT,
                email TEXT,
                full_name TEXT,
                branch TEXT,
                cgpa REAL,
                percentage REAL,
                active_backlogs INTEGER DEFAULT 0,
                onboarding_completed INTEGER DEFAULT 0,
                profile_data TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        # Indexes for fast filtering and lookups
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_user_profiles_user_id ON user_profiles(user_id);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_user_profiles_email ON user_profiles(email);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_user_profiles_branch ON user_profiles(branch);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_user_profiles_updated_at ON user_profiles(updated_at);")

        # 2. Placement Cohort Table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS cohort_placements (
                source_id INTEGER PRIMARY KEY,
                year INTEGER NOT NULL,
                branch TEXT NOT NULL,
                gender TEXT NOT NULL,
                skill_category TEXT NOT NULL,
                placed INTEGER NOT NULL,
                placed_label TEXT NOT NULL,
                salary_lpa REAL DEFAULT 0.0,
                cgpa REAL NOT NULL,
                coding_score REAL NOT NULL,
                communication_score REAL NOT NULL,
                internships INTEGER DEFAULT 0,
                backlogs INTEGER DEFAULT 0
            );
        """)

        # Database Indexes requested: (branch, year)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_cohort_branch_year ON cohort_placements(branch, year);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_cohort_branch ON cohort_placements(branch);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_cohort_year ON cohort_placements(year);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_cohort_placed ON cohort_placements(placed);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_cohort_composite ON cohort_placements(branch, year, placed);")

        # 3. Student Readiness Progression History Table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS readiness_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT NOT NULL,
                chance REAL NOT NULL,
                cgpa REAL NOT NULL,
                coding REAL NOT NULL,
                communication REAL NOT NULL,
                internships INTEGER DEFAULT 0,
                backlogs INTEGER DEFAULT 0,
                target_role TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_readiness_history_user ON readiness_history(user_id);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_readiness_history_created ON readiness_history(created_at);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_readiness_history_composite ON readiness_history(user_id, created_at DESC);")

        # 4. Student Conversational Memory Table (Lightweight persistent SQLite store)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS student_memory (
                user_id TEXT PRIMARY KEY,
                goals TEXT DEFAULT '[]',
                weak_areas TEXT DEFAULT '[]',
                topics TEXT DEFAULT '[]',
                last_summary TEXT DEFAULT '',
                last_session_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_student_memory_user ON student_memory(user_id);")

        # 5. Google Workspace OAuth Tokens Table (Gmail, Calendar, Sheets)
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS google_oauth_tokens (
                email TEXT PRIMARY KEY,
                access_token TEXT NOT NULL,
                refresh_token TEXT DEFAULT '',
                expires_at REAL DEFAULT 0,
                scope TEXT DEFAULT '',
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        conn.commit()

    _migrate_legacy_google_workspace_tokens()

    # Pre-populate cohort_placements from CSV if empty
    populate_cohort_if_empty()
    migrate_legacy_profiles_if_present()
    _database_initialized = True


def populate_cohort_if_empty():
    """Seeds the SQL database from data/placement_records.csv on initial setup."""
    csv_path = DATA_DIR / "placement_records.csv"
    if not csv_path.exists():
        return

    with get_db_connection() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM cohort_placements;")
        count = cursor.fetchone()[0]
        if count >= 972:
            return  # Already populated

        from backend.data_service import get_placement_df
        df = get_placement_df()
        logger.info(f"[Database] Seeding {len(df)} cohort placement records into SQL database...")
        records = [
            (
                int(row["sourceId"]),
                int(row["year"]),
                str(row["branch"]).strip(),
                str(row["gender"]).strip(),
                str(row["skillCategory"]).strip(),
                int(row["placed"]),
                str(row.get("placed_label", "Placed" if int(row["placed"]) == 1 else "Not placed")).strip(),
                float(row.get("salary_lpa", 0.0)),
                float(row["cgpa"]),
                float(row["codingScore"]),
                float(row["communicationScore"]),
                int(row.get("internships", 0)),
                int(row.get("backlogs", 0))
            )
            for _, row in df.iterrows()
        ]
        cursor.executemany("""
            INSERT OR REPLACE INTO cohort_placements (
                source_id, year, branch, gender, skill_category, placed,
                placed_label, salary_lpa, cgpa, coding_score,
                communication_score, internships, backlogs
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, records)
        conn.commit()
        logger.info("[Database] Cohort placement records successfully indexed in SQL.")


def migrate_legacy_profiles_if_present():
    """Migrates any existing profiles from user_profiles.json into SQLite."""
    legacy_file = DATA_DIR / "user_profiles.json"
    if not legacy_file.exists():
        return

    try:
        with open(legacy_file, "r", encoding="utf-8") as f:
            data = json.load(f)
        for key, p_data in data.items():
            if isinstance(p_data, dict):
                user_id = p_data.get("user_id") or key
                save_user_profile(user_id, p_data)
        logger.info(f"[Database] Migrated {len(data)} profiles from legacy JSON to SQLite.")
    except Exception as exc:
        logger.warning(f"[Database] Legacy profile migration notice: {exc}")


def get_user_profile_by_id(user_id: str) -> Optional[Dict[str, Any]]:
    """Fetches a profile by user_id from SQLite cache or hydrates from Supabase cloud DB."""
    with get_db_connection() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT profile_data FROM user_profiles WHERE user_id = ? LIMIT 1;", (user_id,))
        row = cursor.fetchone()
        if row and row[0]:
            try:
                return json.loads(row[0])
            except Exception:
                return None

    cloud_prof = cloud_get_profile_by_id(user_id)
    if cloud_prof:
        save_user_profile(user_id, cloud_prof, sync_cloud=False)
        return cloud_prof
    return None


def get_user_profile_by_email_or_username(
    identifier: str,
    include_cloud: bool = True,
) -> Optional[Dict[str, Any]]:
    """Look up profile by email, username, or full_name (case-insensitive) with optional Supabase cloud fallback."""
    clean = (identifier or "").strip()
    low = clean.lower()
    with get_db_connection() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT profile_data FROM user_profiles 
            WHERE LOWER(email) = ? OR LOWER(username) = ? OR LOWER(full_name) = ? OR user_id = ?
            ORDER BY updated_at DESC LIMIT 1;
        """, (low, low, low, clean))
        row = cursor.fetchone()
        if row and row[0]:
            try:
                return json.loads(row[0])
            except Exception:
                return None

    if include_cloud:
        cloud_prof = cloud_get_profile_by_identifier(clean)
        if cloud_prof:
            target_uid = cloud_prof.get("user_id") or clean
            save_user_profile(target_uid, cloud_prof, sync_cloud=False)
            return cloud_prof
    return None


CREDENTIALS_USER_PREFIX = "usr_c_"


def get_user_profile_by_email(email: str, include_cloud: bool = True) -> Optional[Dict[str, Any]]:
    """
    Look up a profile by exact email only. Used for verified (OAuth) identities.
    Never matches username/full_name, and skips device-bound password-less ids
    so a guest login can't plant a profile that a verified user later inherits.
    """
    low = (email or "").strip().lower()
    if not low or "@" not in low:
        return None
    with get_db_connection() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT profile_data FROM user_profiles
            WHERE LOWER(email) = ? AND user_id NOT LIKE ?
            ORDER BY updated_at DESC LIMIT 1;
        """, (low, CREDENTIALS_USER_PREFIX + "%"))
        row = cursor.fetchone()
        if row and row[0]:
            try:
                return json.loads(row[0])
            except Exception:
                return None

    if include_cloud:
        try:
            from backend.supabase_store import cloud_get_profile_by_email
            cloud_prof = cloud_get_profile_by_email(low)
        except Exception:
            cloud_prof = None
        if cloud_prof and cloud_prof.get("user_id") and not str(cloud_prof["user_id"]).startswith(CREDENTIALS_USER_PREFIX):
            save_user_profile(str(cloud_prof["user_id"]), cloud_prof, sync_cloud=False)
            return cloud_prof
    return None


def _execute_serialized_write(write_fn):
    """Run a SQLite write callable under _db_write_lock with busy/locked backoff."""
    last_err: Optional[Exception] = None
    for attempt in range(4):
        try:
            with _db_write_lock, get_db_connection() as conn:
                return write_fn(conn)
        except sqlite3.OperationalError as exc:
            last_err = exc
            if "locked" in str(exc).lower() or "busy" in str(exc).lower():
                time.sleep(0.05 * (attempt + 1))
                continue
            raise
    if last_err:
        raise last_err
    return None


def save_user_profile(user_id: str, profile_dict: Dict[str, Any], sync_cloud: bool = True) -> bool:
    """Inserts or updates a student profile in SQLite WAL and syncs to Supabase Postgres."""
    now = datetime.now(timezone.utc).isoformat()
    profile_dict["user_id"] = user_id
    profile_dict["updated_at"] = now
    payload_json = json.dumps(profile_dict)

    def _op(conn):
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO user_profiles (
                user_id, username, email, full_name, branch, cgpa,
                percentage, active_backlogs, onboarding_completed,
                profile_data, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                username = excluded.username,
                email = excluded.email,
                full_name = excluded.full_name,
                branch = excluded.branch,
                cgpa = excluded.cgpa,
                percentage = excluded.percentage,
                active_backlogs = excluded.active_backlogs,
                onboarding_completed = excluded.onboarding_completed,
                profile_data = excluded.profile_data,
                updated_at = excluded.updated_at;
        """, (
            user_id,
            profile_dict.get("username") or profile_dict.get("full_name"),
            profile_dict.get("email"),
            profile_dict.get("full_name"),
            profile_dict.get("branch", "CSE"),
            float(profile_dict.get("cgpa", 0.0)),
            float(profile_dict.get("percentage", 0.0)),
            int(profile_dict.get("active_backlogs", 0)),
            1 if profile_dict.get("onboarding_completed") else 0,
            payload_json,
            now
        ))
        conn.commit()
        return True

    saved_local = bool(_execute_serialized_write(_op))
    if saved_local and sync_cloud:
        cloud_upsert_profile(user_id, profile_dict)
    return saved_local


def delete_user_profile(user_id: str) -> bool:
    """Deletes a student profile by user_id."""
    def _op(conn):
        cursor = conn.cursor()
        cursor.execute("DELETE FROM user_profiles WHERE user_id = ?;", (user_id,))
        conn.commit()
        return cursor.rowcount > 0

    deleted_local = bool(_execute_serialized_write(_op))
    deleted_cloud = cloud_delete_profile(user_id)
    return deleted_local or deleted_cloud


def _fernet():
    """Returns a Fernet instance keyed by TOKEN_ENCRYPTION_KEY."""
    from cryptography.fernet import Fernet
    key = os.getenv("TOKEN_ENCRYPTION_KEY", "").strip()
    if not key:
        raise RuntimeError("TOKEN_ENCRYPTION_KEY is not configured")
    return Fernet(key.encode("utf-8"))


def _migrate_legacy_google_workspace_tokens() -> int:
    """Encrypts legacy plaintext SQLite OAuth tokens when a valid key is available."""
    try:
        fernet = _fernet()
    except (RuntimeError, ValueError) as exc:
        logger.warning(
            "[Database] Skipping legacy workspace token migration: %s",
            type(exc).__name__,
        )
        return 0

    def encrypt_if_plaintext(value: str) -> str:
        if not value or value.startswith("fx1:"):
            return value
        encrypted = fernet.encrypt(value.encode("utf-8")).decode("ascii")
        return f"fx1:{encrypted}"

    def _op(conn):
        conn.execute("BEGIN IMMEDIATE")
        rows = conn.execute(
            "SELECT email, access_token, refresh_token FROM google_oauth_tokens"
        ).fetchall()
        migrated = 0
        for row in rows:
            access_token = row["access_token"] or ""
            refresh_token = row["refresh_token"] or ""
            encrypted_access = encrypt_if_plaintext(access_token)
            encrypted_refresh = encrypt_if_plaintext(refresh_token)
            if encrypted_access == access_token and encrypted_refresh == refresh_token:
                continue
            conn.execute(
                """
                UPDATE google_oauth_tokens
                SET access_token = ?, refresh_token = ?, updated_at = CURRENT_TIMESTAMP
                WHERE email = ? AND access_token = ? AND refresh_token IS ?
                """,
                (
                    encrypted_access,
                    encrypted_refresh,
                    row["email"],
                    row["access_token"],
                    row["refresh_token"],
                ),
            )
            migrated += 1
        conn.commit()
        return migrated

    return int(_execute_serialized_write(_op) or 0)


def _enc_token(plaintext: str) -> str:
    """Encrypts a secret string with Fernet (`fx1:` prefix)."""
    if not plaintext:
        return ""
    return "fx1:" + _fernet().encrypt(plaintext.encode("utf-8")).decode("ascii")


def _dec_token(stored: str) -> str:
    """Decrypts a `fx1:` Fernet token, or passes through legacy plaintext rows for seamless migration."""
    if not stored:
        return ""
    if stored.startswith("fx1:"):
        return _fernet().decrypt(stored[4:].encode("ascii")).decode("utf-8")
    return stored


def _legacy_xor_decode(raw_bytes: bytes) -> bytes:
    """Read-only decoder for legacy ws1: cloud backups during one-time migration to ws2: Fernet."""
    import hashlib
    from backend.config.settings import get_settings
    settings = get_settings()
    secret = (settings.jwt_secret + ":ws_tok").encode("utf-8")
    out = bytearray(len(raw_bytes))
    counter = 0
    pos = 0
    while pos < len(raw_bytes):
        block = hashlib.sha256(secret + counter.to_bytes(4, "big")).digest()
        take = min(len(block), len(raw_bytes) - pos)
        for i in range(take):
            out[pos + i] = raw_bytes[pos + i] ^ block[i]
        pos += take
        counter += 1
    return bytes(out)


def save_google_workspace_tokens(
    email: str,
    access_token: str,
    refresh_token: str = "",
    expires_at: float = 0.0,
    scope: str = "",
) -> Dict[str, Any]:
    """Persists Fernet-encrypted Google Workspace OAuth tokens in SQLite WAL + Supabase cloud backup."""
    global _warned_missing_token_key

    clean_email = (email or "").strip().lower()
    if not clean_email or not access_token:
        return {}

    if not os.getenv("TOKEN_ENCRYPTION_KEY", "").strip():
        if not _warned_missing_token_key:
            _warned_missing_token_key = True
            logger.warning("[Database] TOKEN_ENCRYPTION_KEY is not configured; refusing to store Google Workspace OAuth tokens.")
        return {}

    existing = get_google_workspace_tokens(clean_email) or {}
    final_refresh = (refresh_token or "").strip() or existing.get("refresh_token", "")
    final_scope = (scope or "").strip() or existing.get("scope", "")

    return _persist_google_workspace_tokens(
        clean_email,
        access_token=access_token,
        refresh_token=final_refresh,
        expires_at=float(expires_at or 0.0),
        scope=final_scope,
    )


def _persist_google_workspace_tokens(
    clean_email: str,
    access_token: str,
    refresh_token: str = "",
    expires_at: float = 0.0,
    scope: str = "",
) -> Dict[str, Any]:
    """Encrypts and persists Google Workspace OAuth tokens without calling get_google_workspace_tokens."""
    enc_access = _enc_token(access_token)
    enc_refresh = _enc_token(refresh_token) if refresh_token else ""

    def _op(conn):
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO google_oauth_tokens (email, access_token, refresh_token, expires_at, scope, updated_at)
            VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(email) DO UPDATE SET
                access_token = excluded.access_token,
                refresh_token = CASE WHEN excluded.refresh_token != '' THEN excluded.refresh_token ELSE google_oauth_tokens.refresh_token END,
                expires_at = excluded.expires_at,
                scope = CASE WHEN excluded.scope != '' THEN excluded.scope ELSE google_oauth_tokens.scope END,
                updated_at = CURRENT_TIMESTAMP;
            """,
            (clean_email, enc_access, enc_refresh, float(expires_at or 0.0), scope),
        )
        conn.commit()

    _execute_serialized_write(_op)

    try:
        payload_json = json.dumps(
            {
                "access_token": access_token,
                "refresh_token": refresh_token,
                "expires_at": float(expires_at or 0.0),
                "scope": scope,
            },
            separators=(",", ":"),
        )
        cloud_save_student_memory(
            f"oauth_google:{clean_email}",
            goals=[],
            weak_areas=[],
            topics=scope.split() if scope else [],
            last_summary=f"ws2:{_enc_token(payload_json)}",
        )
    except Exception as exc:
        logger.debug(f"[Database] Workspace cloud backup skipped: {exc}")

    return {
        "email": clean_email,
        "access_token": access_token,
        "refresh_token": refresh_token,
        "expires_at": float(expires_at or 0.0),
        "scope": scope,
    }


def get_google_workspace_tokens(email: str) -> Optional[Dict[str, Any]]:
    """Loads and decrypts Google Workspace OAuth tokens from local SQLite WAL or Supabase cloud backup."""
    import base64

    clean_email = (email or "").strip().lower()
    if not clean_email:
        return None

    with get_db_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT * FROM google_oauth_tokens WHERE email = ?", (clean_email,))
        row = cur.fetchone()
        if row and row["access_token"]:
            try:
                access_plain = _dec_token(row["access_token"])
                refresh_plain = _dec_token(row["refresh_token"] or "")
                return {
                    "email": row["email"],
                    "access_token": access_plain,
                    "refresh_token": refresh_plain,
                    "expires_at": float(row["expires_at"] or 0.0),
                    "scope": row["scope"] or "",
                }
            except Exception as exc:
                logger.warning(f"[Database] Failed to decrypt stored workspace token: {type(exc).__name__}")
                return None

    try:
        cloud_mem = cloud_get_student_memory(f"oauth_google:{clean_email}")
        raw_summary = (cloud_mem or {}).get("last_summary") or ""
        decoded = None
        migrated_from_ws1 = False

        if raw_summary.startswith("ws2:"):
            decoded = json.loads(_dec_token(raw_summary[4:]))
        elif raw_summary.startswith("ws1:"):
            enc_b64 = raw_summary[4:]
            decoded = json.loads(_legacy_xor_decode(base64.urlsafe_b64decode(enc_b64)).decode("utf-8"))
            migrated_from_ws1 = True

        if isinstance(decoded, dict) and decoded.get("access_token"):
            if os.getenv("TOKEN_ENCRYPTION_KEY", "").strip():
                _persist_google_workspace_tokens(
                    clean_email,
                    access_token=decoded["access_token"],
                    refresh_token=decoded.get("refresh_token", ""),
                    expires_at=float(decoded.get("expires_at") or 0.0),
                    scope=decoded.get("scope", ""),
                )
                if migrated_from_ws1:
                    logger.info("[Database] Migrated legacy ws1: workspace backup to Fernet ws2:")
            return {
                "email": clean_email,
                "access_token": decoded["access_token"],
                "refresh_token": decoded.get("refresh_token", ""),
                "expires_at": float(decoded.get("expires_at") or 0.0),
                "scope": decoded.get("scope", ""),
            }
    except Exception as exc:
        logger.debug(f"[Database] Workspace cloud restore skipped: {exc}")

    return None


# Database schema initialization is triggered explicitly in FastAPI's lifespan handler (backend/api.py).
