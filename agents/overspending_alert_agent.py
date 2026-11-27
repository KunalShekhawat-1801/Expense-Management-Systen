"""3. Overspending Alert Agent — identifies categories exceeding or at risk of exceeding budgets."""

from __future__ import annotations

from typing import Any

from spendwise_core.db import SpendWiseDB
from spendwise_core.tools import detect_overspending_tool


def run_overspending_alert_agent(db: SpendWiseDB, user_id: int, month: str) -> dict[str, Any]:
    """Detect categories >= 80% budget utilization or exceeded, with daily burn-rate projections."""
    result = detect_overspending_tool(db, user_id, month)
    return {
        "agent": "OverspendingAlertAgent",
        **result,
    }
