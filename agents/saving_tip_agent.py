"""4. Saving Tip Generator Agent — creates personalized recommendations from real SQLite records."""

from __future__ import annotations

from typing import Any

from spendwise_core.db import SpendWiseDB
from spendwise_core.ollama_client import ollama_chat
from spendwise_core.tools import generate_saving_tips_tool


def run_saving_tip_agent(
    db: SpendWiseDB,
    user_id: int,
    month: str,
    enrich_with_ollama: bool = False,
) -> dict[str, Any]:
    """Compute quantified saving tips from actual SQLite records, optionally adding local LLM narrative."""
    result = generate_saving_tips_tool(db, user_id, month)
    narrative = None
    if enrich_with_ollama and result["tips"]:
        tips_summary = "\n".join(
            f"- {t['title']} (₹{t['estimated_savings']:,.2f}): {t['rationale']}"
            for t in result["tips"]
        )
        narrative = ollama_chat(
            [
                {
                    "role": "system",
                    "content": (
                        "You are SpendWise's Saving Tip Generator Agent. Summarize the verified Python calculations "
                        "concisely without changing or inventing any numbers."
                    ),
                },
                {
                    "role": "user",
                    "content": f"Month: {month}\nVerified tips:\n{tips_summary}",
                },
            ],
            timeout=8.0,
        )
    return {
        "agent": "SavingTipGeneratorAgent",
        "narrative": narrative,
        **result,
    }
