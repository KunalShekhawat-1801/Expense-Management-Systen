"""SpendWise — Streamlit Frontend for the Agentic AI Expense Management System."""

from __future__ import annotations

import datetime as dt
import json

import pandas as pd
import streamlit as st

from agents import (
    SpendWiseOrchestrator,
    run_budget_checker_agent,
    run_categorizer_agent,
    run_overspending_alert_agent,
    run_report_generator_agent,
    run_saving_tip_agent,
)
from spendwise_core.constants import CATEGORIES
from spendwise_core.db import SpendWiseDB, current_month_str
from spendwise_core.ollama_client import check_ollama_status
from utils.charts import (
    build_category_breakdown_chart,
    build_category_donut_chart,
    build_daily_trend_chart,
)
from utils.csv_processor import generate_sample_csv_string, import_csv_bytes, load_csv_preview

st.set_page_config(
    page_title="SpendWise — Agentic AI Expense Manager",
    page_icon="💳",
    layout="wide",
    initial_sidebar_state="expanded",
)

db = SpendWiseDB()
orchestrator = SpendWiseOrchestrator(db)


def _init_session_state() -> None:
    if "auth_token" not in st.session_state:
        st.session_state.auth_token = ""
    if "selected_month" not in st.session_state:
        st.session_state.selected_month = current_month_str()


def _render_auth_gate() -> dict | None:
    if st.session_state.auth_token:
        user = db.verify_session(st.session_state.auth_token)
        if user:
            return user
        st.session_state.auth_token = ""

    st.title("SpendWise")
    st.caption("Local-first Agentic AI Expense Management powered by LangGraph, Ollama, SQLite & Pandas")

    col1, col2 = st.columns([1.2, 1], gap="large")
    with col1:
        tab_login, tab_register = st.tabs(["Sign In", "Create Account"])
        with tab_login:
            with st.form("login_form"):
                email = st.text_input("Email")
                password = st.text_input("Password", type="password")
                submitted = st.form_submit_button("Sign In", type="primary", use_container_width=True)
                if submitted:
                    try:
                        res = db.login_user(email, password)
                        st.session_state.auth_token = res["token"]
                        st.rerun()
                    except Exception as exc:
                        st.error(str(exc))

        with tab_register:
            with st.form("register_form"):
                name = st.text_input("Full Name")
                reg_email = st.text_input("Email Address")
                reg_password = st.text_input("Password (min 6 chars)", type="password")
                seed_sample = st.checkbox("Load sample monthly expenses for demonstration", value=True)
                reg_submit = st.form_submit_button("Create Account", type="primary", use_container_width=True)
                if reg_submit:
                    try:
                        res = db.register_user(name, reg_email, reg_password, seed_sample=seed_sample)
                        st.session_state.auth_token = res["token"]
                        st.rerun()
                    except Exception as exc:
                        st.error(str(exc))

    with col2:
        st.subheader("Quick Demonstration")
        st.write(
            "Explore SpendWise immediately with pre-populated monthly transactions, budgets, "
            "overspending alerts, saving tips, and the LangGraph AI assistant."
        )
        if st.button("Launch Demo Account", use_container_width=True):
            res = db.get_or_create_demo_session()
            st.session_state.auth_token = res["token"]
            st.rerun()

        ollama = check_ollama_status()
        if ollama["available"]:
            st.success(f"Local Ollama connected ({ollama['configured_model']})")
        else:
            st.info(
                "Local Ollama not detected at http://localhost:11434. "
                "Deterministic Python agents remain fully operational; start Ollama (`ollama serve`) for LLM narrative synthesis."
            )
    return None


def main() -> None:
    _init_session_state()
    user = _render_auth_gate()
    if not user:
        return

    user_id = int(user["id"])

    with st.sidebar:
        st.header("SpendWise")
        st.write(f"Signed in as **{user['name']}**")
        st.caption(user["email"])

        today = dt.date.today()
        month_options = [
            (today.replace(day=1) - dt.timedelta(days=30 * i)).strftime("%Y-%m")
            for i in range(6)
        ]
        if st.session_state.selected_month not in month_options:
            month_options.insert(0, st.session_state.selected_month)
        st.session_state.selected_month = st.selectbox("Active Month", options=month_options, index=0)

        page = st.radio(
            "Navigation",
            ["Dashboard", "Add & Import Expenses", "Budgets & Alerts", "Monthly Report", "AI Assistant"],
        )

        ollama = check_ollama_status()
        st.divider()
        st.caption(
            f"Ollama: {'Connected' if ollama['available'] else 'Standby'} ({ollama['configured_model']})"
        )
        if st.button("Sign Out", use_container_width=True):
            db.delete_session(st.session_state.auth_token)
            st.session_state.auth_token = ""
            st.rerun()

    month = st.session_state.selected_month

    if page == "Dashboard":
        report = run_report_generator_agent(db, user_id, month)
        st.title(f"Financial Overview — {month}")

        k1, k2, k3, k4 = st.columns(4)
        k1.metric("Monthly Income", f"₹{report['income']:,.2f}")
        k2.metric("Total Expenditure", f"₹{report['total_spent']:,.2f}")
        k3.metric("Net Savings", f"₹{report['net_savings']:,.2f}", f"{report['savings_rate_pct']:.1f}%")
        k4.metric("Budget Utilization", f"{report['overall_utilization_pct']:.1f}%")

        if report["alerts"]:
            st.subheader("Active Overspending Alerts")
            for alert in report["alerts"]:
                if alert["severity"] == "critical":
                    st.error(alert["message"])
                else:
                    st.warning(alert["message"])

        c1, c2 = st.columns([1.4, 1])
        with c1:
            st.plotly_chart(build_category_breakdown_chart(report["category_breakdown"]), use_container_width=True)
        with c2:
            donut = build_category_donut_chart(report["category_breakdown"])
            if donut is not None:
                st.plotly_chart(donut, use_container_width=True)
            else:
                st.info("Add expenses for this month to view category share distribution.")

        st.plotly_chart(build_daily_trend_chart(report["daily_trend"]), use_container_width=True)

        st.subheader("Saving Tip Generator Insights")
        for tip in report["saving_tips"]:
            st.info(f"**{tip['title']}** (~₹{tip['estimated_savings']:,.2f}/mo) — {tip['rationale']}")

    elif page == "Add & Import Expenses":
        st.title("Log & Import Expenses")
        left, right = st.columns(2, gap="large")

        with left:
            st.subheader("Manual Expense Entry")
            with st.form("manual_expense_form", clear_on_submit=True):
                exp_date = st.date_input("Date", value=dt.date.today())
                desc = st.text_input("Description", placeholder="e.g., Whole Foods groceries")
                merchant = st.text_input("Merchant (optional)", placeholder="e.g., Whole Foods")
                amount = st.number_input("Amount (₹)", min_value=0.01, step=1.0, format="%.2f")
                cat_choice = st.selectbox("Category", options=["Auto (Categorizer Agent)"] + list(CATEGORIES))
                submit_exp = st.form_submit_button("Save Expense", type="primary", use_container_width=True)
                if submit_exp:
                    try:
                        chosen_cat = cat_choice
                        if cat_choice.startswith("Auto"):
                            cat_res = run_categorizer_agent(desc, merchant=merchant, amount=amount)
                            chosen_cat = cat_res["category"]
                            st.toast(f"Categorized as {chosen_cat} ({cat_res['method']})")
                        db.add_expense(
                            user_id=user_id,
                            date_str=exp_date.isoformat(),
                            description=desc,
                            amount=amount,
                            category=chosen_cat,
                            merchant=merchant,
                            source="manual",
                        )
                        st.success(f"Saved ₹{amount:,.2f} under {chosen_cat}.")
                    except Exception as exc:
                        st.error(str(exc))

        with right:
            st.subheader("CSV Expense Upload (Pandas)")
            st.download_button(
                "Download Sample CSV Template",
                data=generate_sample_csv_string(month),
                file_name=f"spendwise_sample_{month}.csv",
                mime="text/csv",
            )
            uploaded = st.file_uploader("Upload CSV (columns: date, description, amount, optional merchant & category)", type=["csv"])
            if uploaded is not None:
                raw_bytes = uploaded.getvalue()
                try:
                    preview_df = load_csv_preview(raw_bytes)
                    st.dataframe(preview_df.head(10), use_container_width=True)
                    if st.button("Process & Import CSV", type="primary"):
                        res = import_csv_bytes(db, user_id, raw_bytes)
                        st.success(
                            f"Imported {res['inserted_count']} expenses "
                            f"({res['auto_categorized_count']} auto-categorized)."
                        )
                        if res["errors"]:
                            st.warning(f"{res['error_count']} rows skipped due to validation errors.")
                except Exception as exc:
                    st.error(f"CSV processing error: {exc}")

        st.subheader(f"Expense Ledger — {month}")
        expenses = db.list_expenses(user_id, month=month)
        if expenses:
            df = pd.DataFrame(expenses)[["id", "date", "description", "merchant", "category", "amount", "source"]]
            st.dataframe(df, use_container_width=True, hide_index=True)
        else:
            st.info("No expenses recorded for this month yet.")

    elif page == "Budgets & Alerts":
        st.title(f"Budgets & Overspending Alerts — {month}")
        col_inc, col_bud = st.columns([1, 2], gap="large")

        with col_inc:
            st.subheader("Monthly Income")
            curr_inc = db.get_monthly_income(user_id, month)
            with st.form("income_form"):
                new_inc = st.number_input("Monthly Income (₹)", min_value=0.0, value=float(curr_inc), step=100.0)
                if st.form_submit_button("Update Income", type="primary", use_container_width=True):
                    db.set_monthly_income(user_id, month, new_inc)
                    st.success("Monthly income updated.")

        with col_bud:
            st.subheader("Category-wise Monthly Budgets")
            curr_budgets = db.get_budgets(user_id, month)
            with st.form("budgets_form"):
                updated_map = {}
                b_cols = st.columns(3)
                for idx, cat in enumerate(CATEGORIES):
                    with b_cols[idx % 3]:
                        updated_map[cat] = st.number_input(
                            f"{cat} (₹)", min_value=0.0, value=float(curr_budgets[cat]), step=25.0
                        )
                if st.form_submit_button("Save Category Budgets", type="primary"):
                    db.set_budgets(user_id, month, updated_map)
                    st.success("Category budgets saved.")

        budget_res = run_budget_checker_agent(db, user_id, month)
        alert_res = run_overspending_alert_agent(db, user_id, month)
        st.subheader("Budget Utilization Summary")
        st.dataframe(pd.DataFrame(budget_res["categories"]), use_container_width=True, hide_index=True)
        if alert_res["alerts"]:
            st.subheader("Overspending Alert Agent Findings")
            for a in alert_res["alerts"]:
                st.warning(a["message"])

    elif page == "Monthly Report":
        st.title(f"Monthly Report — {month}")
        report = run_report_generator_agent(db, user_id, month)
        tips_res = run_saving_tip_agent(db, user_id, month, enrich_with_ollama=True)

        st.download_button(
            "Download Markdown Report",
            data=report["markdown_report"],
            file_name=f"spendwise_report_{month}.md",
            mime="text/markdown",
            type="primary",
        )
        st.markdown(report["markdown_report"])
        if tips_res.get("narrative"):
            st.subheader("Local Ollama Saving Narrative")
            st.write(tips_res["narrative"])

    elif page == "AI Assistant":
        st.title("SpendWise AI Assistant (LangGraph + Ollama)")
        st.caption("Ask questions about your spending, budgets, overspending alerts, saving tips, or reports.")

        history = db.list_chat_messages(user_id, limit=40)
        for msg in history:
            with st.chat_message(msg["role"]):
                st.markdown(msg["content"])
                if msg["role"] == "assistant":
                    try:
                        tools = json.loads(msg.get("tools_used") or "[]")
                        if tools:
                            st.caption(f"Executed tools: {', '.join(tools)}")
                    except Exception:
                        pass

        if prompt := st.chat_input("Ask e.g. 'Am I overspending in any category this month?'"):
            with st.chat_message("user"):
                st.markdown(prompt)
            db.add_chat_message(user_id, "user", prompt)

            result = orchestrator.invoke(user_id=user_id, query=prompt, month=month)
            db.add_chat_message(
                user_id,
                "assistant",
                result["response"],
                tools_used_json=json.dumps(result["selected_tools"]),
            )
            with st.chat_message("assistant"):
                st.markdown(result["response"])
                st.caption(
                    f"Engine: {result['engine']} · Tools: {', '.join(result['selected_tools'])}"
                )


if __name__ == "__main__":
    main()
