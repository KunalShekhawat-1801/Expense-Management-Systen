"""1. Expense Categorizer Agent — classifies expenses into the 6 SpendWise categories."""

from __future__ import annotations

from typing import Any

from spendwise_core.tools import categorize_expense_logic


def run_categorizer_agent(
    description: str,
    merchant: str = "",
    amount: float | None = None,
    use_ollama: bool = True,
) -> dict[str, Any]:
    """Classify an expense into Food, Travel, Shopping, Education, Entertainment, or Others."""
    result = categorize_expense_logic(
        description=description,
        merchant=merchant,
        amount=amount,
        use_ollama=use_ollama,
    )
    return {
        "agent": "ExpenseCategorizerAgent",
        "description": description,
        "merchant": merchant,
        **result,
    }
