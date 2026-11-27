"""SpendWise core engine: SQLite persistence, deterministic financial tools, and local Ollama bridge."""

from .constants import CATEGORIES, DEFAULT_BUDGETS, DEFAULT_MONTHLY_INCOME
from .db import SpendWiseDB

__all__ = [
    "CATEGORIES",
    "DEFAULT_BUDGETS",
    "DEFAULT_MONTHLY_INCOME",
    "SpendWiseDB",
]
