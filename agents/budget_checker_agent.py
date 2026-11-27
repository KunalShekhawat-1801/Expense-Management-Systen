"""2. Budget Checker Agent — compares monthly expenses against user-defined budgets."""

from __future__ import annotations

from typing import Any

from spendwise_core.db import SpendWiseDB
from spendwise_core.tools import check_budgets_tool


def run_budget_checker_agent(db: SpendWiseDB, user_id: int, month: str) -> dict[str, Any]:
    """Compare actual monthly expenses in SQLite against configured category budgets."""
    summary = check_budgets_tool(db, user_id, month)
    return {
        "agent": "BudgetCheckerAgent",
        **summary,
    }
