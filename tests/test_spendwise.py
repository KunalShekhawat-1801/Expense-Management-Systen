"""Unit and integration tests for SpendWise Python modules and agents."""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path

from agents import (
    SpendWiseOrchestrator,
    run_budget_checker_agent,
    run_categorizer_agent,
    run_overspending_alert_agent,
    run_report_generator_agent,
    run_saving_tip_agent,
)
from spendwise_core.db import SpendWiseDB
from spendwise_core.tools import process_csv_records


class SpendWiseTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmp_dir.name) / "test_spendwise.db"
        self.db = SpendWiseDB(self.db_path)
        auth = self.db.register_user("Test User", "tester@example.com", "secret123", seed_sample=False)
        self.user_id = int(auth["user"]["id"])
        self.token = auth["token"]
        self.month = "2026-11"

    def tearDown(self) -> None:
        self._tmp_dir.cleanup()

    def test_auth_and_session(self) -> None:
        verified = self.db.verify_session(self.token)
        self.assertIsNotNone(verified)
        self.assertEqual(verified["email"], "tester@example.com")

        login = self.db.login_user("tester@example.com", "secret123")
        self.assertEqual(login["user"]["id"], self.user_id)

        with self.assertRaises(ValueError):
            self.db.login_user("tester@example.com", "wrong-password")

    def test_categorizer_agent(self) -> None:
        self.assertEqual(run_categorizer_agent("Starbucks coffee", use_ollama=False)["category"], "Food")
        self.assertEqual(run_categorizer_agent("Uber ride to airport", use_ollama=False)["category"], "Travel")
        self.assertEqual(run_categorizer_agent("Amazon wireless keyboard", use_ollama=False)["category"], "Shopping")
        self.assertEqual(run_categorizer_agent("Coursera ML course", use_ollama=False)["category"], "Education")
        self.assertEqual(run_categorizer_agent("AMC movie tickets", use_ollama=False)["category"], "Entertainment")
        self.assertEqual(run_categorizer_agent("Municipal water utility", use_ollama=False)["category"], "Others")

    def test_budget_checker_and_overspending_alert_agents(self) -> None:
        self.db.set_monthly_income(self.user_id, self.month, 5000.00)
        self.db.set_budgets(self.user_id, self.month, {"Food": 300.00, "Travel": 200.00})
        self.db.add_expense(self.user_id, f"{self.month}-03", "Whole Foods groceries", 250.00, "Food", "Whole Foods")
        self.db.add_expense(self.user_id, f"{self.month}-08", "Sushi dinner", 90.00, "Food", "Kobe Sushi")
        self.db.add_expense(self.user_id, f"{self.month}-10", "Amtrak rail", 170.00, "Travel", "Amtrak")

        budgets = run_budget_checker_agent(self.db, self.user_id, self.month)
        food_row = next(r for r in budgets["categories"] if r["category"] == "Food")
        self.assertEqual(food_row["spent"], 340.00)
        self.assertEqual(food_row["status"], "Exceeded")

        alerts = run_overspending_alert_agent(self.db, self.user_id, self.month)
        self.assertGreaterEqual(alerts["alert_count"], 2)
        categories_flagged = {a["category"] for a in alerts["alerts"]}
        self.assertIn("Food", categories_flagged)
        self.assertIn("Travel", categories_flagged)

    def test_saving_tips_and_report_agents(self) -> None:
        self.db.seed_sample_data_for_user(self.user_id, self.month)
        tips = run_saving_tip_agent(self.db, self.user_id, self.month)
        self.assertGreater(len(tips["tips"]), 0)
        self.assertGreater(tips["potential_monthly_savings"], 0)

        report = run_report_generator_agent(self.db, self.user_id, self.month)
        self.assertEqual(report["month"], self.month)
        self.assertGreater(report["total_spent"], 0)
        self.assertIn("SpendWise Monthly Financial Report", report["markdown_report"])

    def test_csv_processing_with_auto_categorization(self) -> None:
        csv_text = (
            "date,description,merchant,category,amount\n"
            f"{self.month}-01,Whole Foods groceries,Whole Foods,,85.50\n"
            f"{self.month}-02,Uber downtown ride,Uber,,24.00\n"
            f"{self.month}-05,Coursera Python course,Coursera,Education,49.00\n"
        )
        res = process_csv_records(self.db, self.user_id, csv_text, use_ollama=False)
        self.assertEqual(res["inserted_count"], 3)
        self.assertEqual(res["auto_categorized_count"], 2)
        self.assertEqual(res["error_count"], 0)

        rows = self.db.list_expenses(self.user_id, month=self.month)
        cats = {r["merchant"]: r["category"] for r in rows}
        self.assertEqual(cats["Whole Foods"], "Food")
        self.assertEqual(cats["Uber"], "Travel")
        self.assertEqual(cats["Coursera"], "Education")

    def test_orchestrator_end_to_end(self) -> None:
        self.db.seed_sample_data_for_user(self.user_id, self.month)
        orch = SpendWiseOrchestrator(self.db)
        res = orch.invoke(self.user_id, f"Am I overspending in {self.month} and how can I save?", month=self.month)
        self.assertIn("detect_overspending", res["selected_tools"])
        self.assertIn("generate_saving_tips", res["selected_tools"])
        self.assertTrue(len(res["response"]) > 40)


if __name__ == "__main__":
    unittest.main()
