"""SQLite persistence layer and user authentication for SpendWise."""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import os
import re
import secrets
import sqlite3
from pathlib import Path
from typing import Any

from .constants import CATEGORIES, DEFAULT_BUDGETS, DEFAULT_MONTHLY_INCOME, get_sample_expenses

DEFAULT_DB_PATH = Path(os.environ.get("SPENDWISE_DB_PATH", "spendwise.db"))

MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
DATE_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


def current_month_str() -> str:
    return dt.date.today().strftime("%Y-%m")


def validate_month(month: str) -> str:
    cleaned = (month or "").strip()
    if not MONTH_RE.match(cleaned):
        raise ValueError("Month must be in YYYY-MM format.")
    return cleaned


def validate_date(date_str: str) -> str:
    cleaned = (date_str or "").strip()
    if not DATE_RE.match(cleaned):
        raise ValueError("Date must be in YYYY-MM-DD format.")
    try:
        dt.date.fromisoformat(cleaned)
    except ValueError as exc:
        raise ValueError("Date is not a valid calendar date.") from exc
    return cleaned


def validate_amount(amount: Any) -> float:
    try:
        val = float(amount)
    except (TypeError, ValueError) as exc:
        raise ValueError("Amount must be a valid number.") from exc
    if not (val > 0 and val < 1_000_000_000):
        raise ValueError("Amount must be greater than 0 and less than 1,000,000,000.")
    return round(val, 2)


def validate_non_negative_amount(amount: Any) -> float:
    try:
        val = float(amount)
    except (TypeError, ValueError) as exc:
        raise ValueError("Amount must be a valid number.") from exc
    if not (val >= 0 and val < 1_000_000_000):
        raise ValueError("Amount must be 0 or greater.")
    return round(val, 2)


def hash_password(password: str, salt: str | None = None) -> str:
    if not password or len(password) < 6:
        raise ValueError("Password must be at least 6 characters long.")
    actual_salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), actual_salt.encode("utf-8"), 120_000)
    return f"pbkdf2_sha256${actual_salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, salt, hex_digest = stored_hash.split("$", 2)
        if scheme != "pbkdf2_sha256":
            return False
        candidate = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000).hex()
        return hmac.compare_digest(candidate, hex_digest)
    except Exception:
        return False


class SpendWiseDB:
    """Thread-safe parameterized SQLite wrapper for SpendWise."""

    def __init__(self, db_path: str | Path | None = None) -> None:
        self.db_path = Path(db_path) if db_path else DEFAULT_DB_PATH
        if str(self.db_path) != ":memory:":
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    def init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    email TEXT NOT NULL UNIQUE,
                    password_hash TEXT NOT NULL,
                    is_demo INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS monthly_incomes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    month TEXT NOT NULL,
                    amount REAL NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(user_id, month),
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS budgets (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    month TEXT NOT NULL,
                    category TEXT NOT NULL,
                    limit_amount REAL NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(user_id, month, category),
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS expenses (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    date TEXT NOT NULL,
                    month TEXT NOT NULL,
                    description TEXT NOT NULL,
                    merchant TEXT NOT NULL DEFAULT '',
                    category TEXT NOT NULL,
                    amount REAL NOT NULL,
                    source TEXT NOT NULL DEFAULT 'manual',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_expenses_user_month
                ON expenses(user_id, month);

                CREATE TABLE IF NOT EXISTS chat_messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    tools_used TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                """
            )

    # ── Authentication & Sessions ──────────────────────────────────────────

    def register_user(self, name: str, email: str, password: str, seed_sample: bool = False) -> dict[str, Any]:
        clean_name = (name or "").strip()
        clean_email = (email or "").strip().lower()
        if len(clean_name) < 2:
            raise ValueError("Full name must be at least 2 characters.")
        if not EMAIL_RE.match(clean_email):
            raise ValueError("Please provide a valid email address.")
        pw_hash = hash_password(password)
        now = _utc_now_iso()

        with self._connect() as conn:
            existing = conn.execute("SELECT id FROM users WHERE email = ?", (clean_email,)).fetchone()
            if existing:
                raise ValueError("An account with this email already exists.")
            cur = conn.execute(
                "INSERT INTO users (name, email, password_hash, is_demo, created_at) VALUES (?, ?, ?, 0, ?)",
                (clean_name, clean_email, pw_hash, now),
            )
            user_id = int(cur.lastrowid)

        month = current_month_str()
        self.ensure_month_defaults(user_id, month)
        if seed_sample:
            self.seed_sample_data_for_user(user_id, month)

        token = self.create_session(user_id)
        user = self.get_user_by_id(user_id)
        return {"user": user, "token": token}

    def login_user(self, email: str, password: str) -> dict[str, Any]:
        clean_email = (email or "").strip().lower()
        if not clean_email or not password:
            raise ValueError("Email and password are required.")
        with self._connect() as conn:
            row = conn.execute(
                "SELECT id, name, email, password_hash, is_demo, created_at FROM users WHERE email = ?",
                (clean_email,),
            ).fetchone()
            if not row or not verify_password(password, row["password_hash"]):
                raise ValueError("Invalid email or password.")
            user_id = int(row["id"])

        token = self.create_session(user_id)
        return {
            "user": {
                "id": user_id,
                "name": row["name"],
                "email": row["email"],
                "is_demo": bool(row["is_demo"]),
                "created_at": row["created_at"],
            },
            "token": token,
        }

    def get_or_create_demo_session(self) -> dict[str, Any]:
        demo_email = "demo@spendwise.local"
        now = _utc_now_iso()
        month = current_month_str()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT id, name, email, is_demo, created_at FROM users WHERE email = ?",
                (demo_email,),
            ).fetchone()
            if not row:
                # Demo account uses random strong credential; demo access is granted explicitly via demo endpoint
                pw_hash = hash_password(secrets.token_urlsafe(24))
                cur = conn.execute(
                    "INSERT INTO users (name, email, password_hash, is_demo, created_at) VALUES (?, ?, ?, 1, ?)",
                    ("Alex Morgan (Demo)", demo_email, pw_hash, now),
                )
                user_id = int(cur.lastrowid)
                needs_seed = True
            else:
                user_id = int(row["id"])
                exp_count = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM expenses WHERE user_id = ? AND month = ?",
                    (user_id, month),
                ).fetchone()["cnt"]
                needs_seed = exp_count == 0

        self.ensure_month_defaults(user_id, month)
        if needs_seed:
            self.seed_sample_data_for_user(user_id, month)

        token = self.create_session(user_id)
        return {"user": self.get_user_by_id(user_id), "token": token}

    def create_session(self, user_id: int) -> str:
        token = secrets.token_urlsafe(32)
        now = dt.datetime.now(dt.timezone.utc)
        expires = now + dt.timedelta(days=7)
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (token, user_id, now.replace(microsecond=0).isoformat(), expires.replace(microsecond=0).isoformat()),
            )
        return token

    def verify_session(self, token: str) -> dict[str, Any] | None:
        if not token:
            return None
        now_iso = _utc_now_iso()
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT u.id, u.name, u.email, u.is_demo, u.created_at, s.expires_at
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token = ?
                """,
                (token,),
            ).fetchone()
            if not row:
                return None
            if row["expires_at"] < now_iso:
                conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
                return None
            return {
                "id": int(row["id"]),
                "name": row["name"],
                "email": row["email"],
                "is_demo": bool(row["is_demo"]),
                "created_at": row["created_at"],
            }

    def delete_session(self, token: str) -> None:
        if not token:
            return
        with self._connect() as conn:
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))

    def get_user_by_id(self, user_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT id, name, email, is_demo, created_at FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if not row:
                return None
            return {
                "id": int(row["id"]),
                "name": row["name"],
                "email": row["email"],
                "is_demo": bool(row["is_demo"]),
                "created_at": row["created_at"],
            }

    # ── Defaults & Sample Seeding ──────────────────────────────────────────

    def ensure_month_defaults(self, user_id: int, month: str) -> None:
        valid_month = validate_month(month)
        now = _utc_now_iso()
        with self._connect() as conn:
            inc = conn.execute(
                "SELECT amount FROM monthly_incomes WHERE user_id = ? AND month = ?",
                (user_id, valid_month),
            ).fetchone()
            if not inc:
                conn.execute(
                    "INSERT INTO monthly_incomes (user_id, month, amount, updated_at) VALUES (?, ?, ?, ?)",
                    (user_id, valid_month, DEFAULT_MONTHLY_INCOME, now),
                )
            for cat in CATEGORIES:
                existing = conn.execute(
                    "SELECT id FROM budgets WHERE user_id = ? AND month = ? AND category = ?",
                    (user_id, valid_month, cat),
                ).fetchone()
                if not existing:
                    conn.execute(
                        "INSERT INTO budgets (user_id, month, category, limit_amount, updated_at) VALUES (?, ?, ?, ?, ?)",
                        (user_id, valid_month, cat, DEFAULT_BUDGETS[cat], now),
                    )

    def seed_sample_data_for_user(self, user_id: int, month: str) -> int:
        valid_month = validate_month(month)
        self.ensure_month_defaults(user_id, valid_month)
        now = _utc_now_iso()
        records = get_sample_expenses(valid_month)
        with self._connect() as conn:
            for item in records:
                conn.execute(
                    """
                    INSERT INTO expenses (user_id, date, month, description, merchant, category, amount, source, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'sample', ?)
                    """,
                    (
                        user_id,
                        str(item["date"]),
                        valid_month,
                        str(item["description"]),
                        str(item["merchant"]),
                        str(item["category"]),
                        float(item["amount"]),
                        now,
                    ),
                )
        return len(records)

    # ── Income & Budgets ───────────────────────────────────────────────────

    def get_monthly_income(self, user_id: int, month: str) -> float:
        valid_month = validate_month(month)
        self.ensure_month_defaults(user_id, valid_month)
        with self._connect() as conn:
            row = conn.execute(
                "SELECT amount FROM monthly_incomes WHERE user_id = ? AND month = ?",
                (user_id, valid_month),
            ).fetchone()
            return round(float(row["amount"]), 2) if row else 0.0

    def set_monthly_income(self, user_id: int, month: str, amount: Any) -> float:
        valid_month = validate_month(month)
        valid_amount = validate_non_negative_amount(amount)
        now = _utc_now_iso()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO monthly_incomes (user_id, month, amount, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(user_id, month) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at
                """,
                (user_id, valid_month, valid_amount, now),
            )
        return valid_amount

    def get_budgets(self, user_id: int, month: str) -> dict[str, float]:
        valid_month = validate_month(month)
        self.ensure_month_defaults(user_id, valid_month)
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT category, limit_amount FROM budgets WHERE user_id = ? AND month = ?",
                (user_id, valid_month),
            ).fetchall()
        result = {cat: DEFAULT_BUDGETS[cat] for cat in CATEGORIES}
        for r in rows:
            if r["category"] in result:
                result[r["category"]] = round(float(r["limit_amount"]), 2)
        return result

    def set_budgets(self, user_id: int, month: str, budgets_map: dict[str, Any]) -> dict[str, float]:
        valid_month = validate_month(month)
        self.ensure_month_defaults(user_id, valid_month)
        now = _utc_now_iso()
        with self._connect() as conn:
            for cat in CATEGORIES:
                if cat in budgets_map:
                    val = validate_non_negative_amount(budgets_map[cat])
                    conn.execute(
                        """
                        INSERT INTO budgets (user_id, month, category, limit_amount, updated_at)
                        VALUES (?, ?, ?, ?, ?)
                        ON CONFLICT(user_id, month, category) DO UPDATE SET limit_amount = excluded.limit_amount, updated_at = excluded.updated_at
                        """,
                        (user_id, valid_month, cat, val, now),
                    )
        return self.get_budgets(user_id, valid_month)

    # ── Expenses ───────────────────────────────────────────────────────────

    def add_expense(
        self,
        user_id: int,
        date_str: str,
        description: str,
        amount: Any,
        category: str,
        merchant: str = "",
        source: str = "manual",
    ) -> dict[str, Any]:
        valid_date = validate_date(date_str)
        valid_month = valid_date[:7]
        clean_desc = (description or "").strip()
        if not clean_desc:
            raise ValueError("Expense description cannot be empty.")
        if len(clean_desc) > 240:
            clean_desc = clean_desc[:240]
        clean_merchant = (merchant or "").strip()[:120]
        valid_amount = validate_amount(amount)
        if category not in CATEGORIES:
            raise ValueError(f"Category must be one of: {', '.join(CATEGORIES)}")
        now = _utc_now_iso()
        self.ensure_month_defaults(user_id, valid_month)

        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO expenses (user_id, date, month, description, merchant, category, amount, source, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (user_id, valid_date, valid_month, clean_desc, clean_merchant, category, valid_amount, source, now),
            )
            expense_id = int(cur.lastrowid)
            row = conn.execute(
                "SELECT id, date, month, description, merchant, category, amount, source, created_at FROM expenses WHERE id = ?",
                (expense_id,),
            ).fetchone()
        return dict(row)

    def list_expenses(
        self,
        user_id: int,
        month: str | None = None,
        category: str | None = None,
        search: str | None = None,
    ) -> list[dict[str, Any]]:
        query = "SELECT id, date, month, description, merchant, category, amount, source, created_at FROM expenses WHERE user_id = ?"
        params: list[Any] = [user_id]
        if month:
            query += " AND month = ?"
            params.append(validate_month(month))
        if category and category != "All":
            if category not in CATEGORIES:
                raise ValueError(f"Invalid category filter: {category}")
            query += " AND category = ?"
            params.append(category)
        if search:
            term = f"%{search.strip()}%"
            query += " AND (description LIKE ? OR merchant LIKE ?)"
            params.extend([term, term])
        query += " ORDER BY date DESC, id DESC"

        with self._connect() as conn:
            rows = conn.execute(query, tuple(params)).fetchall()
        return [dict(r) for r in rows]

    def delete_expense(self, user_id: int, expense_id: int) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM expenses WHERE id = ? AND user_id = ?", (int(expense_id), user_id))
            return cur.rowcount > 0

    # ── Chat History ───────────────────────────────────────────────────────

    def add_chat_message(self, user_id: int, role: str, content: str, tools_used_json: str = "[]") -> dict[str, Any]:
        if role not in ("user", "assistant"):
            raise ValueError("Role must be user or assistant.")
        now = _utc_now_iso()
        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO chat_messages (user_id, role, content, tools_used, created_at) VALUES (?, ?, ?, ?, ?)",
                (user_id, role, content, tools_used_json, now),
            )
            msg_id = int(cur.lastrowid)
        return {"id": msg_id, "role": role, "content": content, "tools_used": tools_used_json, "created_at": now}

    def list_chat_messages(self, user_id: int, limit: int = 50) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT id, role, content, tools_used, created_at FROM chat_messages WHERE user_id = ? ORDER BY id ASC LIMIT ?",
                (user_id, int(limit)),
            ).fetchall()
        return [dict(r) for r in rows]
