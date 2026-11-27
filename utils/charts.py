"""Interactive Plotly chart builders for the SpendWise Streamlit dashboard."""

from __future__ import annotations

from typing import Any


def build_category_breakdown_chart(category_breakdown: list[dict[str, Any]]):
    import pandas as pd  # type: ignore
    import plotly.express as px  # type: ignore

    df = pd.DataFrame(category_breakdown)
    fig = px.bar(
        df,
        x="category",
        y=["spent", "budget"],
        barmode="group",
        title="Monthly Spend vs. Budget by Category",
        labels={"value": "Amount (₹)", "category": "Category", "variable": "Metric"},
        color_discrete_map={"spent": "#0F766E", "budget": "#CBD5E1"},
    )
    fig.update_layout(
        margin=dict(l=16, r=16, t=44, b=16),
        paper_bgcolor="rgba(0,0,0,0)",
        plot_bgcolor="rgba(0,0,0,0)",
        legend_title_text="",
    )
    return fig


def build_category_donut_chart(category_breakdown: list[dict[str, Any]]):
    import pandas as pd  # type: ignore
    import plotly.express as px  # type: ignore

    df = pd.DataFrame([c for c in category_breakdown if c["spent"] > 0])
    if df.empty:
        return None
    fig = px.pie(
        df,
        names="category",
        values="spent",
        hole=0.55,
        title="Expenditure Share by Category",
        color_discrete_sequence=["#0F766E", "#0284C7", "#D97706", "#4F46E5", "#DC2626", "#64748B"],
    )
    fig.update_layout(margin=dict(l=16, r=16, t=44, b=16), paper_bgcolor="rgba(0,0,0,0)")
    return fig


def build_daily_trend_chart(daily_trend: list[dict[str, Any]]):
    import pandas as pd  # type: ignore
    import plotly.express as px  # type: ignore

    df = pd.DataFrame(daily_trend)
    fig = px.area(
        df,
        x="date",
        y="amount",
        title="Daily Spending Velocity",
        labels={"date": "Date", "amount": "Spent (₹)"},
        color_discrete_sequence=["#0F766E"],
    )
    fig.update_layout(
        margin=dict(l=16, r=16, t=44, b=16),
        paper_bgcolor="rgba(0,0,0,0)",
        plot_bgcolor="rgba(0,0,0,0)",
    )
    return fig
