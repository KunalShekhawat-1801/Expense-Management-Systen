"""Deterministic Python financial calculation & CSV processing tools for SpendWise agents."""

from __future__ import annotations

import calendar
import csv
import datetime as dt
import io
import re
from collections import defaultdict
from typing import Any

from .constants import CATEGORIES, CATEGORY_KEYWORDS
from .db import SpendWiseDB, validate_amount, validate_date, validate_month
from .ollama_client import ollama_chat


def categorize_expense_logic(
    description: str,
    merchant: str = "",
    amount: float | None = None,
    use_ollama: bool = True,
) -> dict[str, Any]:
    """
    Expense Categorizer logic.
    Uses local keyword scoring first for high-precision classification and optionally
    consults local Ollama when ambiguous. Never invents categories outside CATEGORIES.
    """
    combined = f"{description or ''} {merchant or ''}".lower().strip()
    scores: dict[str, int] = {cat: 0 for cat in CATEGORIES}
    matched_terms: dict[str, list[str]] = defaultdict(list)

    for cat, keywords in CATEGORY_KEYWORDS.items():
        for kw in keywords:
            if re.search(rf"\b{re.escape(kw)}\b", combined) or (len(kw) >= 5 and kw in combined):
                scores[cat] += 2 if " " in kw else 1
                matched_terms[cat].append(kw)

    best_cat = max(CATEGORIES, key=lambda c: scores[c])
    best_score = scores[best_cat]

    if best_score > 0:
        confidence = min(0.98, 0.72 + 0.08 * best_score)
        return {
            "category": best_cat,
            "confidence": round(confidence, 2),
            "method": "keyword-rule",
            "matched_keywords": matched_terms[best_cat],
        }

    # Consult local Ollama only if keyword score was 0 and Ollama is enabled
    if use_ollama and combined:
        prompt = (
            "Classify the following expense into EXACTLY ONE of these categories: "
            f"{', '.join(CATEGORIES)}.\n"
            f"Description: {description}\n"
            f"Merchant: {merchant}\n"
            f"Amount: {amount if amount is not None else 'N/A'}\n"
            "Reply with only the single category word."
        )
        llm_reply = ollama_chat(
            [
                {"role": "system", "content": "You are an accurate expense classifier. Output one category name only."},
                {"role": "user", "content": prompt},
            ],
            temperature=0.0,
            timeout=6.0,
        )
        if llm_reply:
            for cat in CATEGORIES:
                if cat.lower() in llm_reply.lower():
                    return {
                        "category": cat,
                        "confidence": 0.85,
                        "method": "ollama-local",
                        "matched_keywords": [],
                    }

    return {
        "category": "Others",
        "confidence": 0.60,
        "method": "default-fallback",
        "matched_keywords": [],
    }


def check_budgets_tool(db: SpendWiseDB, user_id: int, month: str) -> dict[str, Any]:
    """
    Budget Checker Agent tool: compares actual SQLite expenses against user-defined budgets.
    """
    valid_month = validate_month(month)
    budgets = db.get_budgets(user_id, valid_month)
    expenses = db.list_expenses(user_id, month=valid_month)

    spent_by_cat: dict[str, float] = {cat: 0.0 for cat in CATEGORIES}
    tx_count_by_cat: dict[str, int] = {cat: 0 for cat in CATEGORIES}
    for exp in expenses:
        cat = exp["category"] if exp["category"] in spent_by_cat else "Others"
        spent_by_cat[cat] += float(exp["amount"])
        tx_count_by_cat[cat] += 1

    rows: list[dict[str, Any]] = []
    total_budget = 0.0
    total_spent = 0.0

    for cat in CATEGORIES:
        budget_amt = round(float(budgets.get(cat, 0.0)), 2)
        spent_amt = round(spent_by_cat[cat], 2)
        remaining = round(budget_amt - spent_amt, 2)
        utilization = round((spent_amt / budget_amt * 100.0), 1) if budget_amt > 0 else (100.0 if spent_amt > 0 else 0.0)

        if spent_amt > budget_amt and budget_amt > 0:
            status = "Exceeded"
        elif utilization >= 80.0 and budget_amt > 0:
            status = "At Risk"
        else:
            status = "Nominal"

        total_budget += budget_amt
        total_spent += spent_amt
        rows.append(
            {
                "category": cat,
                "budget": budget_amt,
                "spent": spent_amt,
                "remaining": remaining,
                "utilization_pct": utilization,
                "transactions": tx_count_by_cat[cat],
                "status": status,
            }
        )

    total_budget = round(total_budget, 2)
    total_spent = round(total_spent, 2)
    overall_util = round((total_spent / total_budget * 100.0), 1) if total_budget > 0 else 0.0

    return {
        "month": valid_month,
        "total_budget": total_budget,
        "total_spent": total_spent,
        "total_remaining": round(total_budget - total_spent, 2),
        "overall_utilization_pct": overall_util,
        "categories": rows,
    }


def detect_overspending_tool(db: SpendWiseDB, user_id: int, month: str) -> dict[str, Any]:
    """
    Overspending Alert Agent tool: detects exceeded or at-risk (>= 80%) categories
    and calculates projected end-of-month spend based on observed daily burn rate.
    """
    valid_month = validate_month(month)
    budget_summary = check_budgets_tool(db, user_id, valid_month)
    expenses = db.list_expenses(user_id, month=valid_month)

    year_i, month_i = map(int, valid_month.split("-"))
    days_in_month = calendar.monthrange(year_i, month_i)[1]
    today = dt.date.today()
    if today.year == year_i and today.month == month_i:
        elapsed_days = max(1, today.day)
    else:
        max_day = max((int(e["date"][8:10]) for e in expenses), default=days_in_month)
        elapsed_days = max(1, min(days_in_month, max_day))

    alerts: list[dict[str, Any]] = []
    for row in budget_summary["categories"]:
        budget_amt = row["budget"]
        spent_amt = row["spent"]
        util = row["utilization_pct"]
        daily_rate = spent_amt / elapsed_days
        projected_spend = round(daily_rate * days_in_month, 2)

        is_exceeded = budget_amt > 0 and spent_amt > budget_amt
        is_at_risk = budget_amt > 0 and (util >= 80.0 or projected_spend > budget_amt * 1.05)

        if is_exceeded or is_at_risk:
            severity = "critical" if is_exceeded else "warning"
            overage = round(max(0.0, spent_amt - budget_amt), 2)
            projected_overage = round(max(0.0, projected_spend - budget_amt), 2)
            if is_exceeded:
                message = (
                    f"{row['category']} exceeded its ₹{budget_amt:,.2f} budget by ₹{overage:,.2f} "
                    f"({util:.1f}% utilized)."
                )
            else:
                message = (
                    f"{row['category']} is at {util:.1f}% of its ₹{budget_amt:,.2f} budget "
                    f"(projected month-end: ₹{projected_spend:,.2f})."
                )
            alerts.append(
                {
                    "category": row["category"],
                    "severity": severity,
                    "status": "Exceeded" if is_exceeded else "At Risk",
                    "spent": spent_amt,
                    "budget": budget_amt,
                    "utilization_pct": util,
                    "overage": overage,
                    "projected_spend": projected_spend,
                    "projected_overage": projected_overage,
                    "message": message,
                }
            )

    alerts.sort(key=lambda a: (0 if a["severity"] == "critical" else 1, -a["utilization_pct"]))

    return {
        "month": valid_month,
        "elapsed_days": elapsed_days,
        "days_in_month": days_in_month,
        "alert_count": len(alerts),
        "critical_count": sum(1 for a in alerts if a["severity"] == "critical"),
        "warning_count": sum(1 for a in alerts if a["severity"] == "warning"),
        "alerts": alerts,
    }


def generate_saving_tips_tool(db: SpendWiseDB, user_id: int, month: str) -> dict[str, Any]:
    """
    Saving Tip Generator Agent tool: inspects real SQLite expense records to compute
    quantified, personalized saving opportunities (no fabricated figures).
    """
    valid_month = validate_month(month)
    expenses = db.list_expenses(user_id, month=valid_month)
    income = db.get_monthly_income(user_id, valid_month)
    budget_data = check_budgets_tool(db, user_id, valid_month)
    alert_data = detect_overspending_tool(db, user_id, valid_month)

    if not expenses:
        return {
            "month": valid_month,
            "potential_monthly_savings": 0.0,
            "tips": [
                {
                    "title": "Start logging monthly transactions",
                    "category": "General",
                    "estimated_savings": 0.0,
                    "rationale": f"No expenses recorded for {valid_month} yet. Log expenses or import a CSV to unlock tailored savings analysis.",
                }
            ],
        }

    tips: list[dict[str, Any]] = []
    total_spent = sum(float(e["amount"]) for e in expenses)

    # 1. Overspending category reduction tips
    for alert in alert_data["alerts"][:2]:
        cat = alert["category"]
        if alert["overage"] > 0:
            target_cut = round(max(alert["overage"], alert["spent"] * 0.15), 2)
            tips.append(
                {
                    "title": f"Bring {cat} back within monthly budget",
                    "category": cat,
                    "estimated_savings": target_cut,
                    "rationale": (
                        f"You spent ₹{alert['spent']:,.2f} in {cat} against a ₹{alert['budget']:,.2f} budget "
                        f"({alert['utilization_pct']:.1f}% used). Trimming discretionary {cat.lower()} purchases by "
                        f"₹{target_cut:,.2f} eliminates the overage."
                    ),
                }
            )
        else:
            target_cut = round(alert["spent"] * 0.12, 2)
            tips.append(
                {
                    "title": f"Slow down {cat} run-rate before month end",
                    "category": cat,
                    "estimated_savings": target_cut,
                    "rationale": (
                        f"{cat} is at {alert['utilization_pct']:.1f}% (₹{alert['spent']:,.2f} of ₹{alert['budget']:,.2f}) "
                        f"and tracking toward ₹{alert['projected_spend']:,.2f}. Pausing non-essential {cat.lower()} spend "
                        f"saves roughly ₹{target_cut:,.2f}."
                    ),
                }
            )

    # 2. High-frequency small purchases (e.g., coffee / delivery / rideshare <= ₹500)
    small_discretionary = [
        e for e in expenses if e["category"] in ("Food", "Entertainment", "Shopping") and float(e["amount"]) <= 500.0
    ]
    if len(small_discretionary) >= 2:
        small_total = round(sum(float(e["amount"]) for e in small_discretionary), 2)
        est_save = round(small_total * 0.35, 2)
        tips.append(
            {
                "title": "Consolidate frequent small discretionary purchases",
                "category": "Food",
                "estimated_savings": est_save,
                "rationale": (
                    f"You made {len(small_discretionary)} small discretionary transactions (<= ₹500) totaling "
                    f"₹{small_total:,.2f}. Cutting roughly one-third of these saves ₹{est_save:,.2f}/month."
                ),
            }
        )

    # 3. Top merchant concentration
    by_merchant: dict[str, float] = defaultdict(float)
    for e in expenses:
        label = (e["merchant"] or e["description"]).strip()
        by_merchant[label] += float(e["amount"])
    if by_merchant:
        top_merchant, top_amt = max(by_merchant.items(), key=lambda kv: kv[1])
        if top_amt >= 80.0:
            est_save = round(top_amt * 0.15, 2)
            tips.append(
                {
                    "title": f"Review spend concentration at {top_merchant}",
                    "category": "Shopping",
                    "estimated_savings": est_save,
                    "rationale": (
                        f"{top_merchant} is your highest single merchant at ₹{top_amt:,.2f} "
                        f"({(top_amt / total_spent * 100.0):.1f}% of total monthly spend). "
                        f"A 15% reduction here yields ₹{est_save:,.2f}."
                    ),
                }
            )

    # 4. Savings rate benchmark tip (target 20% savings rate)
    net_savings = round(income - total_spent, 2)
    savings_rate = round((net_savings / income * 100.0), 1) if income > 0 else 0.0
    if income > 0 and savings_rate < 20.0:
        gap = round((income * 0.20) - net_savings, 2)
        if gap > 0:
            tips.append(
                {
                    "title": "Close gap to 20% monthly savings benchmark",
                    "category": "Savings",
                    "estimated_savings": gap,
                    "rationale": (
                        f"Your current savings rate is {savings_rate:.1f}% (₹{net_savings:,.2f} saved on "
                        f"₹{income:,.2f} income). Reallocating ₹{gap:,.2f} from top variable categories reaches 20%."
                    ),
                }
            )

    # Deduplicate titles and cap at 5 clear tips
    seen_titles: set[str] = set()
    unique_tips: list[dict[str, Any]] = []
    for t in tips:
        if t["title"] not in seen_titles:
            seen_titles.add(t["title"])
            unique_tips.append(t)
    unique_tips = unique_tips[:5]

    total_potential = round(sum(float(t["estimated_savings"]) for t in unique_tips), 2)

    return {
        "month": valid_month,
        "potential_monthly_savings": total_potential,
        "current_savings_rate_pct": savings_rate,
        "tips": unique_tips,
    }


def generate_monthly_report_tool(db: SpendWiseDB, user_id: int, month: str) -> dict[str, Any]:
    """
    Report Generator Agent tool: builds complete monthly financial report with income,
    expenditure, net savings, category breakdown, daily spend trend, top expenses, and insights.
    """
    valid_month = validate_month(month)
    income = db.get_monthly_income(user_id, valid_month)
    expenses = db.list_expenses(user_id, month=valid_month)
    budget_summary = check_budgets_tool(db, user_id, valid_month)
    overspending = detect_overspending_tool(db, user_id, valid_month)
    saving_tips = generate_saving_tips_tool(db, user_id, valid_month)

    total_spent = round(sum(float(e["amount"]) for e in expenses), 2)
    net_savings = round(income - total_spent, 2)
    savings_rate = round((net_savings / income * 100.0), 1) if income > 0 else 0.0

    # Daily spending series
    year_i, month_i = map(int, valid_month.split("-"))
    days_in_month = calendar.monthrange(year_i, month_i)[1]
    daily_map: dict[str, float] = {f"{valid_month}-{d:02d}": 0.0 for d in range(1, days_in_month + 1)}
    for exp in expenses:
        if exp["date"] in daily_map:
            daily_map[exp["date"]] += float(exp["amount"])

    daily_trend = [
        {"date": d_str, "day": int(d_str[8:10]), "amount": round(amt, 2)}
        for d_str, amt in sorted(daily_map.items())
    ]

    top_expenses = sorted(expenses, key=lambda x: float(x["amount"]), reverse=True)[:5]

    # Category shares
    category_breakdown = []
    for row in budget_summary["categories"]:
        share = round((row["spent"] / total_spent * 100.0), 1) if total_spent > 0 else 0.0
        category_breakdown.append({**row, "share_pct": share})

    highest_cat = max(category_breakdown, key=lambda c: c["spent"]) if category_breakdown else None

    insights: list[str] = [
        f"Total expenditure for {valid_month} is ₹{total_spent:,.2f} across {len(expenses)} transactions.",
        f"Net savings stand at ₹{net_savings:,.2f} ({savings_rate:.1f}% of ₹{income:,.2f} monthly income).",
    ]
    if highest_cat and highest_cat["spent"] > 0:
        insights.append(
            f"Largest spending category is {highest_cat['category']} at ₹{highest_cat['spent']:,.2f} "
            f"({highest_cat['share_pct']:.1f}% of total spend)."
        )
    if overspending["alert_count"] > 0:
        flagged = ", ".join(a["category"] for a in overspending["alerts"])
        insights.append(f"Budget attention required in: {flagged}.")
    else:
        insights.append("All spending categories are currently within their monthly budget thresholds.")

    md_lines = [
        f"# SpendWise Monthly Financial Report — {valid_month}",
        "",
        "## Summary",
        f"- **Monthly Income:** ₹{income:,.2f}",
        f"- **Total Expenditure:** ₹{total_spent:,.2f}",
        f"- **Net Savings:** ₹{net_savings:,.2f} ({savings_rate:.1f}%)",
        f"- **Total Budget:** ₹{budget_summary['total_budget']:,.2f} ({budget_summary['overall_utilization_pct']:.1f}% used)",
        "",
        "## Category Breakdown",
        "| Category | Spent | Budget | Remaining | Utilization | Status |",
        "|---|---:|---:|---:|---:|---|",
    ]
    for row in category_breakdown:
        md_lines.append(
            f"| {row['category']} | ₹{row['spent']:,.2f} | ₹{row['budget']:,.2f} | "
            f"₹{row['remaining']:,.2f} | {row['utilization_pct']:.1f}% | {row['status']} |"
        )

    md_lines.extend(["", "## Key Insights"])
    for ins in insights:
        md_lines.append(f"- {ins}")

    md_lines.extend(["", "## Personalized Saving Tips"])
    for tip in saving_tips["tips"]:
        md_lines.append(f"- **{tip['title']}** (~₹{tip['estimated_savings']:,.2f}/mo): {tip['rationale']}")

    return {
        "month": valid_month,
        "income": income,
        "total_spent": total_spent,
        "net_savings": net_savings,
        "savings_rate_pct": savings_rate,
        "transaction_count": len(expenses),
        "total_budget": budget_summary["total_budget"],
        "overall_utilization_pct": budget_summary["overall_utilization_pct"],
        "category_breakdown": category_breakdown,
        "daily_trend": daily_trend,
        "top_expenses": top_expenses,
        "alerts": overspending["alerts"],
        "saving_tips": saving_tips["tips"],
        "potential_monthly_savings": saving_tips["potential_monthly_savings"],
        "insights": insights,
        "markdown_report": "\n".join(md_lines),
    }


def process_csv_records(
    db: SpendWiseDB,
    user_id: int,
    csv_text: str,
    use_ollama: bool = False,
) -> dict[str, Any]:
    """
    Parse, validate, auto-categorize, and store CSV expense rows into SQLite.
    Uses pandas if installed, falling back seamlessly to stdlib csv.DictReader.
    """
    if not csv_text or not csv_text.strip():
        raise ValueError("Uploaded CSV file is empty.")
    if len(csv_text) > 2_000_000:
        raise ValueError("CSV file exceeds maximum allowed size (2 MB).")

    raw_rows: list[dict[str, Any]] = []
    try:
        import pandas as pd  # type: ignore

        df = pd.read_csv(io.StringIO(csv_text))
        df.columns = [str(c).strip().lower() for c in df.columns]
        raw_rows = df.fillna("").to_dict(orient="records")
    except ImportError:
        reader = csv.DictReader(io.StringIO(csv_text))
        if not reader.fieldnames:
            raise ValueError("CSV must contain a header row.")
        normalized_fields = [f.strip().lower() for f in reader.fieldnames]
        reader.fieldnames = normalized_fields
        for row in reader:
            raw_rows.append({k: (v or "").strip() for k, v in row.items() if k is not None})

    if not raw_rows:
        raise ValueError("CSV contains no expense rows.")
    if len(raw_rows) > 1000:
        raise ValueError("CSV exceeds maximum 1,000 rows per upload.")

    required_cols = {"date", "description", "amount"}
    first_keys = set(raw_rows[0].keys())
    if not required_cols.issubset(first_keys):
        missing = ", ".join(sorted(required_cols - first_keys))
        raise ValueError(f"CSV is missing required columns: {missing}. Expected at least: date, description, amount.")

    inserted: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    auto_categorized_count = 0

    for idx, row in enumerate(raw_rows, start=2):
        try:
            date_val = validate_date(str(row.get("date", "")).strip())
            desc_val = str(row.get("description", "")).strip()
            merchant_val = str(row.get("merchant", "")).strip()
            raw_amt = str(row.get("amount", "")).replace("₹", "").replace("$", "").replace(",", "").strip()
            amt_val = validate_amount(raw_amt)

            provided_cat = str(row.get("category", "")).strip().title()
            if provided_cat in CATEGORIES:
                final_cat = provided_cat
            else:
                cat_res = categorize_expense_logic(desc_val, merchant_val, amt_val, use_ollama=use_ollama)
                final_cat = cat_res["category"]
                auto_categorized_count += 1

            saved = db.add_expense(
                user_id=user_id,
                date_str=date_val,
                description=desc_val,
                amount=amt_val,
                category=final_cat,
                merchant=merchant_val,
                source="csv",
            )
            inserted.append(saved)
        except Exception as exc:
            errors.append({"row": idx, "error": str(exc)})

    return {
        "inserted_count": len(inserted),
        "auto_categorized_count": auto_categorized_count,
        "error_count": len(errors),
        "errors": errors[:20],
        "inserted": inserted[:25],
    }
