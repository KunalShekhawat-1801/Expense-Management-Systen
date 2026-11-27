"""JSON stdin/stdout CLI bridge enabling Node/Express to run the Python SpendWise engine."""

from __future__ import annotations

import json
import sys
from typing import Any

from agents.budget_checker_agent import run_budget_checker_agent
from agents.categorizer_agent import run_categorizer_agent
from agents.orchestrator import SpendWiseOrchestrator
from agents.overspending_alert_agent import run_overspending_alert_agent
from agents.report_agent import run_report_generator_agent
from agents.saving_tip_agent import run_saving_tip_agent
from spendwise_core.constants import CATEGORIES
from spendwise_core.db import SpendWiseDB, current_month_str, validate_month
from spendwise_core.ollama_client import check_ollama_status
from spendwise_core.tools import process_csv_records


def _dispatch(payload: dict[str, Any]) -> dict[str, Any]:
    action = payload.get("action", "")
    db = SpendWiseDB()

    if action == "register":
        return db.register_user(
            name=str(payload.get("name", "")),
            email=str(payload.get("email", "")),
            password=str(payload.get("password", "")),
            seed_sample=bool(payload.get("seed_sample", False)),
        )

    if action == "login":
        return db.login_user(
            email=str(payload.get("email", "")),
            password=str(payload.get("password", "")),
        )

    if action == "demo_login":
        return db.get_or_create_demo_session()

    if action == "verify_session":
        user = db.verify_session(str(payload.get("token", "")))
        if not user:
            raise PermissionError("Invalid or expired session.")
        return {"user": user}

    if action == "logout":
        db.delete_session(str(payload.get("token", "")))
        return {"ok": True}

    if action == "categorize_preview":
        return run_categorizer_agent(
            description=str(payload.get("description", "")),
            merchant=str(payload.get("merchant", "")),
            amount=payload.get("amount"),
            use_ollama=bool(payload.get("use_ollama", False)),
        )

    # All subsequent actions require an authenticated user
    token = str(payload.get("token", ""))
    user = db.verify_session(token)
    if not user:
        raise PermissionError("Authentication required.")
    user_id = int(user["id"])

    if action == "get_dashboard":
        month = validate_month(str(payload.get("month") or current_month_str()))
        report = run_report_generator_agent(db, user_id, month)
        expenses = db.list_expenses(user_id, month=month)
        budgets = db.get_budgets(user_id, month)
        ollama = check_ollama_status(timeout=0.5)
        return {
            "user": user,
            "month": month,
            "categories": list(CATEGORIES),
            "budgets": budgets,
            "report": report,
            "expenses": expenses,
            "ollama": ollama,
        }

    if action == "add_expense":
        desc = str(payload.get("description", ""))
        merchant = str(payload.get("merchant", ""))
        amt = payload.get("amount")
        date_str = str(payload.get("date", ""))
        cat = str(payload.get("category", "")).strip()
        cat_meta = None
        if not cat or cat == "Auto":
            cat_meta = run_categorizer_agent(desc, merchant=merchant, amount=amt, use_ollama=True)
            cat = cat_meta["category"]
        expense = db.add_expense(
            user_id=user_id,
            date_str=date_str,
            description=desc,
            amount=amt,
            category=cat,
            merchant=merchant,
            source="manual",
        )
        return {"expense": expense, "categorization": cat_meta}

    if action == "delete_expense":
        deleted = db.delete_expense(user_id, int(payload.get("expense_id", 0)))
        if not deleted:
            raise ValueError("Expense not found.")
        return {"deleted": True}

    if action == "upload_csv":
        csv_text = str(payload.get("csv_text", ""))
        return process_csv_records(db, user_id, csv_text, use_ollama=False)

    if action == "seed_sample":
        month = validate_month(str(payload.get("month") or current_month_str()))
        count = db.seed_sample_data_for_user(user_id, month)
        return {"seeded_count": count, "month": month}

    if action == "set_income":
        month = validate_month(str(payload.get("month") or current_month_str()))
        amount = db.set_monthly_income(user_id, month, payload.get("amount"))
        return {"month": month, "income": amount}

    if action == "set_budgets":
        month = validate_month(str(payload.get("month") or current_month_str()))
        budgets_map = payload.get("budgets") or {}
        if not isinstance(budgets_map, dict):
            raise ValueError("Invalid budgets payload.")
        updated = db.set_budgets(user_id, month, budgets_map)
        return {"month": month, "budgets": updated}

    if action == "get_budgets_analysis":
        month = validate_month(str(payload.get("month") or current_month_str()))
        return {
            "budgets": run_budget_checker_agent(db, user_id, month),
            "alerts": run_overspending_alert_agent(db, user_id, month),
            "saving_tips": run_saving_tip_agent(db, user_id, month),
        }

    if action == "get_report":
        month = validate_month(str(payload.get("month") or current_month_str()))
        return run_report_generator_agent(db, user_id, month)

    if action == "chat":
        month = validate_month(str(payload.get("month") or current_month_str()))
        query = str(payload.get("query", "")).strip()
        orchestrator = SpendWiseOrchestrator(db)
        db.add_chat_message(user_id, "user", query)
        result = orchestrator.invoke(user_id=user_id, query=query, month=month)
        db.add_chat_message(
            user_id,
            "assistant",
            result["response"],
            tools_used_json=json.dumps(result["selected_tools"]),
        )
        return result

    if action == "chat_history":
        messages = db.list_chat_messages(user_id, limit=60)
        for m in messages:
            try:
                m["tools_used"] = json.loads(m.get("tools_used") or "[]")
            except Exception:
                m["tools_used"] = []
        return {"messages": messages}

    raise ValueError(f"Unknown action: {action}")


def main() -> None:
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
        data = _dispatch(payload)
        sys.stdout.write(json.dumps({"ok": True, "data": data}))
    except PermissionError as exc:
        sys.stdout.write(json.dumps({"ok": False, "code": 401, "error": str(exc)}))
    except ValueError as exc:
        sys.stdout.write(json.dumps({"ok": False, "code": 400, "error": str(exc)}))
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "code": 500, "error": str(exc)}))


if __name__ == "__main__":
    main()
