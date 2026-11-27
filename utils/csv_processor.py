"""Pandas-powered CSV expense processor for SpendWise."""

from __future__ import annotations

import io
from typing import Any

from spendwise_core.constants import get_sample_expenses
from spendwise_core.db import SpendWiseDB, current_month_str
from spendwise_core.tools import process_csv_records


def load_csv_preview(csv_bytes: bytes):
    """Return a Pandas DataFrame preview when pandas is installed."""
    import pandas as pd  # type: ignore

    return pd.read_csv(io.BytesIO(csv_bytes))


def import_csv_bytes(db: SpendWiseDB, user_id: int, csv_bytes: bytes, use_ollama: bool = True) -> dict[str, Any]:
    """Decode uploaded CSV bytes and import validated, auto-categorized rows into SQLite."""
    text = csv_bytes.decode("utf-8-sig", errors="replace")
    return process_csv_records(db, user_id, text, use_ollama=use_ollama)


def generate_sample_csv_string(month: str | None = None) -> str:
    """Generate a clean sample CSV string for download or testing."""
    target = month or current_month_str()
    rows = get_sample_expenses(target)
    lines = ["date,description,merchant,category,amount"]
    for r in rows[:10]:
        desc = str(r["description"]).replace('"', '""')
        merch = str(r["merchant"]).replace('"', '""')
        # Leave 3 categories blank to showcase Expense Categorizer Agent on import
        cat = "" if r["merchant"] in ("Blue Bottle", "Uber", "Coursera") else str(r["category"])
        lines.append(f'{r["date"]},"{desc}","{merch}",{cat},{r["amount"]:.2f}')
    return "\n".join(lines) + "\n"
