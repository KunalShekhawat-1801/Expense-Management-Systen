"""Central LangGraph Orchestrator for SpendWise multi-agent financial assistant."""

from __future__ import annotations

import json
import re
from typing import Any, TypedDict

from spendwise_core.constants import CATEGORIES
from spendwise_core.db import SpendWiseDB, current_month_str, validate_month
from spendwise_core.ollama_client import check_ollama_status, ollama_chat

from .budget_checker_agent import run_budget_checker_agent
from .categorizer_agent import run_categorizer_agent
from .overspending_alert_agent import run_overspending_alert_agent
from .report_agent import run_report_generator_agent
from .saving_tip_agent import run_saving_tip_agent


class OrchestratorState(TypedDict, total=False):
    user_id: int
    month: str
    query: str
    selected_tools: list[str]
    tool_outputs: dict[str, Any]
    response: str
    engine: str
    ollama_used: bool


def _extract_month_from_query(query: str, default_month: str) -> str:
    match = re.search(r"\b(20\d{2}-(?:0[1-9]|1[0-2]))\b", query)
    if match:
        return validate_month(match.group(1))
    return validate_month(default_month)


def _select_tools_for_query(query: str) -> list[str]:
    """Deterministic + semantic intent router selecting specialized SpendWise agent tools."""
    q = query.lower()
    selected: list[str] = []

    if any(k in q for k in ("categorize", "classify", "which category", "what category")):
        selected.append("categorize_expense")
    if any(k in q for k in ("budget", "limit", "remaining", "how much left", "on track", "spending")):
        selected.append("check_budgets")
    if any(k in q for k in ("overspend", "over budget", "alert", "risk", "exceed", "warning", "danger")):
        selected.append("detect_overspending")
    if any(k in q for k in ("save", "saving", "tip", "recommend", "reduce", "cut", "advice")):
        selected.append("generate_saving_tips")
    if any(k in q for k in ("report", "summary", "overview", "breakdown", "income", "total", "month")):
        selected.append("generate_monthly_report")
    if any(k in q for k in ("transaction", "expense", "merchant", "highest", "largest", "biggest", "recent", "list")):
        selected.append("query_expenses")

    # Default comprehensive financial snapshot if query is broad (e.g., "How am I doing?")
    if not selected:
        selected = ["check_budgets", "detect_overspending", "generate_saving_tips"]

    # Deduplicate preserving order
    seen: set[str] = set()
    ordered: list[str] = []
    for tool_name in selected:
        if tool_name not in seen:
            seen.add(tool_name)
            ordered.append(tool_name)
    return ordered


def _extract_expense_candidate(query: str) -> tuple[str, float | None]:
    amt_match = re.search(r"[₹$]?\s*(\d+(?:\.\d{1,2})?)", query)
    amount = float(amt_match.group(1)) if amt_match else None
    quoted = re.search(r"['\"]([^'\"]+)['\"]", query)
    if quoted:
        return quoted.group(1), amount
    cleaned = re.sub(r"^(please\s+)?(categorize|classify)\s+", "", query, flags=re.IGNORECASE).strip()
    return cleaned or query, amount


class SpendWiseOrchestrator:
    """
    Central LangGraph StateGraph orchestrator.
    Uses langgraph.graph.StateGraph when installed, and executes the identical
    node graph (route_intent -> execute_tools -> synthesize_response) natively
    in pure Python as a deterministic fallback.
    """

    def __init__(self, db: SpendWiseDB) -> None:
        self.db = db
        self._langgraph_app = self._try_build_langgraph()

    def _node_route_intent(self, state: OrchestratorState) -> OrchestratorState:
        query = state.get("query", "")
        month = _extract_month_from_query(query, state.get("month") or current_month_str())
        tools = _select_tools_for_query(query)
        return {
            **state,
            "month": month,
            "selected_tools": tools,
            "tool_outputs": {},
        }

    def _node_execute_tools(self, state: OrchestratorState) -> OrchestratorState:
        user_id = int(state["user_id"])
        month = state["month"]
        query = state["query"]
        selected = state.get("selected_tools", [])
        outputs: dict[str, Any] = {}

        # Optional category filter inside query
        q_lower = query.lower()
        cat_filter = next((c for c in CATEGORIES if c.lower() in q_lower), None)

        for tool_name in selected:
            if tool_name == "categorize_expense":
                desc, amt = _extract_expense_candidate(query)
                outputs["categorize_expense"] = run_categorizer_agent(desc, amount=amt, use_ollama=True)
            elif tool_name == "check_budgets":
                outputs["check_budgets"] = run_budget_checker_agent(self.db, user_id, month)
            elif tool_name == "detect_overspending":
                outputs["detect_overspending"] = run_overspending_alert_agent(self.db, user_id, month)
            elif tool_name == "generate_saving_tips":
                outputs["generate_saving_tips"] = run_saving_tip_agent(self.db, user_id, month, enrich_with_ollama=False)
            elif tool_name == "generate_monthly_report":
                outputs["generate_monthly_report"] = run_report_generator_agent(self.db, user_id, month)
            elif tool_name == "query_expenses":
                rows = self.db.list_expenses(user_id, month=month, category=cat_filter)
                total = round(sum(float(r["amount"]) for r in rows), 2)
                top_rows = sorted(rows, key=lambda r: float(r["amount"]), reverse=True)[:5]
                outputs["query_expenses"] = {
                    "month": month,
                    "category_filter": cat_filter or "All",
                    "count": len(rows),
                    "total_amount": total,
                    "top_expenses": top_rows,
                }

        return {**state, "tool_outputs": outputs}

    def _format_grounded_response(self, state: OrchestratorState) -> str:
        """Build a clear, exact financial response using only verified Python tool outputs."""
        month = state["month"]
        outputs = state.get("tool_outputs", {})
        sections: list[str] = []

        if "categorize_expense" in outputs:
            cat = outputs["categorize_expense"]
            sections.append(
                f"**Expense Categorizer Agent:** Classified \"{cat['description']}\" as **{cat['category']}** "
                f"(confidence {int(cat['confidence'] * 100)}%, method: `{cat['method']}`)."
            )

        if "generate_monthly_report" in outputs:
            rep = outputs["generate_monthly_report"]
            sections.append(
                f"**Monthly Overview ({month}):**\n"
                f"- Income: **₹{rep['income']:,.2f}**\n"
                f"- Total Expenditure: **₹{rep['total_spent']:,.2f}** across {rep['transaction_count']} transactions\n"
                f"- Net Savings: **₹{rep['net_savings']:,.2f}** ({rep['savings_rate_pct']:.1f}% savings rate)\n"
                f"- Overall Budget Used: **{rep['overall_utilization_pct']:.1f}%** of ₹{rep['total_budget']:,.2f}"
            )
        elif "check_budgets" in outputs:
            bud = outputs["check_budgets"]
            lines = [
                f"**Budget Status ({month}):** Spent **₹{bud['total_spent']:,.2f}** of **₹{bud['total_budget']:,.2f}** "
                f"({bud['overall_utilization_pct']:.1f}% used, **₹{bud['total_remaining']:,.2f}** remaining):"
            ]
            for row in bud["categories"]:
                lines.append(
                    f"- **{row['category']}**: ₹{row['spent']:,.2f} / ₹{row['budget']:,.2f} "
                    f"({row['utilization_pct']:.1f}% — {row['status']})"
                )
            sections.append("\n".join(lines))

        if "detect_overspending" in outputs:
            ov = outputs["detect_overspending"]
            if ov["alert_count"] == 0:
                sections.append(
                    f"**Overspending Alerts ({month}):** No categories are currently over or at risk (>= 80%) of their budget."
                )
            else:
                lines = [f"**Overspending Alerts ({month} — {ov['alert_count']} flagged):**"]
                for alert in ov["alerts"]:
                    lines.append(f"- **{alert['status']} — {alert['category']}**: {alert['message']}")
                sections.append("\n".join(lines))

        if "query_expenses" in outputs:
            qe = outputs["query_expenses"]
            lines = [
                f"**Expense Records ({month}, Category: {qe['category_filter']}):** "
                f"{qe['count']} transactions totaling **₹{qe['total_amount']:,.2f}**."
            ]
            for item in qe["top_expenses"]:
                lines.append(
                    f"- {item['date']} · {item['description']} ({item['category']}): **₹{float(item['amount']):,.2f}**"
                )
            sections.append("\n".join(lines))

        if "generate_saving_tips" in outputs:
            st_data = outputs["generate_saving_tips"]
            lines = [
                f"**Saving Recommendations (Potential: ~₹{st_data['potential_monthly_savings']:,.2f}/mo):**"
            ]
            for tip in st_data["tips"]:
                lines.append(f"- **{tip['title']}** (~₹{tip['estimated_savings']:,.2f}): {tip['rationale']}")
            sections.append("\n".join(lines))

        return "\n\n".join(sections)

    def _node_synthesize_response(self, state: OrchestratorState) -> OrchestratorState:
        ollama_status = check_ollama_status(timeout=0.8)
        grounded_fallback = self._format_grounded_response(state)

        if ollama_status["available"]:
            # Compact JSON context (excluding markdown_report blob to keep prompt focused)
            compact_outputs = {}
            for k, v in state.get("tool_outputs", {}).items():
                if isinstance(v, dict):
                    compact_outputs[k] = {
                        ik: iv for ik, iv in v.items() if ik not in ("markdown_report", "daily_trend")
                    }
                else:
                    compact_outputs[k] = v

            llm_answer = ollama_chat(
                [
                    {
                        "role": "system",
                        "content": (
                            "You are SpendWise, a precise personal finance AI assistant. "
                            "Answer the user's question using ONLY the verified Python calculation JSON provided below (all amounts are in INR / ₹). "
                            "Do NOT invent, round inaccurately, or change any rupee amounts or percentages. "
                            "Keep the response concise, structured with bullet points, and actionable."
                        ),
                    },
                    {
                        "role": "user",
                        "content": (
                            f"User question: {state['query']}\n"
                            f"Target month: {state['month']}\n"
                            f"Verified SQLite & Python Tool Outputs:\n{json.dumps(compact_outputs, indent=2)}"
                        ),
                    },
                ],
                temperature=0.1,
                timeout=15.0,
            )
            if llm_answer:
                return {**state, "response": llm_answer, "ollama_used": True}

        return {**state, "response": grounded_fallback, "ollama_used": False}

    def _try_build_langgraph(self) -> Any:
        """Compile an authentic LangGraph StateGraph when langgraph is installed."""
        try:
            from langgraph.graph import END, START, StateGraph  # type: ignore

            graph = StateGraph(OrchestratorState)
            graph.add_node("route_intent", self._node_route_intent)
            graph.add_node("execute_tools", self._node_execute_tools)
            graph.add_node("synthesize_response", self._node_synthesize_response)

            graph.add_edge(START, "route_intent")
            graph.add_edge("route_intent", "execute_tools")
            graph.add_edge("execute_tools", "synthesize_response")
            graph.add_edge("synthesize_response", END)
            return graph.compile()
        except ImportError:
            return None

    def invoke(self, user_id: int, query: str, month: str | None = None) -> dict[str, Any]:
        if not query or not query.strip():
            raise ValueError("Please enter a question for the SpendWise assistant.")
        initial_state: OrchestratorState = {
            "user_id": int(user_id),
            "month": validate_month(month or current_month_str()),
            "query": query.strip(),
            "engine": "langgraph" if self._langgraph_app is not None else "python-state-graph",
            "ollama_used": False,
        }

        if self._langgraph_app is not None:
            final_state = self._langgraph_app.invoke(initial_state)
        else:
            s1 = self._node_route_intent(initial_state)
            s2 = self._node_execute_tools(s1)
            final_state = self._node_synthesize_response(s2)

        return {
            "month": final_state["month"],
            "query": final_state["query"],
            "selected_tools": final_state.get("selected_tools", []),
            "tool_outputs": final_state.get("tool_outputs", {}),
            "response": final_state.get("response", ""),
            "engine": final_state.get("engine", "python-state-graph"),
            "ollama_used": bool(final_state.get("ollama_used", False)),
        }
