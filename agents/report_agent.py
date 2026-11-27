"""5. Report Generator Agent — builds monthly reports with breakdowns, trends, and insights."""

from __future__ import annotations

from typing import Any

from spendwise_core.db import SpendWiseDB
from spendwise_core.tools import generate_monthly_report_tool


def run_report_generator_agent(db: SpendWiseDB, user_id: int, month: str) -> dict[str, Any]:
    """Generate a full monthly financial report from SQLite data."""
    report = generate_monthly_report_tool(db, user_id, month)
    return {
        "agent": "ReportGeneratorAgent",
        **report,
    }
