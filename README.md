# SpendWise — Agentic AI Expense Management System

SpendWise is a local-first, privacy-preserving Agentic AI Expense Management System powered by **Python**, **Streamlit**, **LangGraph**, **Ollama**, **SQLite**, and **Pandas**.

## Core Agentic Architecture

1. **Expense Categorizer Agent** (`agents/categorizer_agent.py`): Classifies transactions into `Food`, `Travel`, `Shopping`, `Education`, `Entertainment`, or `Others` using deterministic rules + local Ollama inference.
2. **Budget Checker Agent** (`agents/budget_checker_agent.py`): Compares actual SQLite expenses against user-defined monthly category limits.
3. **Overspending Alert Agent** (`agents/overspending_alert_agent.py`): Identifies categories at risk (`>= 80%`) or exceeded (`> 100%`) with daily burn-rate month-end projections.
4. **Saving Tip Generator Agent** (`agents/saving_tip_agent.py`): Analyzes real transaction frequency, merchant concentration, and category overages to compute dollar-quantified saving tips.
5. **Report Generator Agent** (`agents/report_agent.py`): Compiles monthly income, expenditure, net savings, category breakdowns, and exportable Markdown reports.
6. **Central LangGraph Orchestrator** (`agents/orchestrator.py`): Routes natural-language questions through a `StateGraph` (`route_intent -> execute_tools -> synthesize_response`), executes Python tools against SQLite, and synthesizes grounded responses via local Ollama (`llama3.2`).

## Setup & Installation (Local Python + Streamlit + Ollama)

### 1. Create a Python Virtual Environment
```bash
python3 -m venv .venv
source .venv/bin/activate  # On Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

### 2. Install & Start Ollama (100% Local, Free Open-Source LLM)
1. Install Ollama from [ollama.com](https://ollama.com).
2. Pull a local model (default is `llama3.2`):
   ```bash
   ollama pull llama3.2
   ollama serve
   ```
   *(Optional: override `OLLAMA_MODEL` or `OLLAMA_BASE_URL` environment variables if using a different local model like `mistral` or `qwen2.5`.)*

### 3. Run the Streamlit Application
```bash
streamlit run app.py
```

### 4. Run Unit & Integration Tests
```bash
python3 -m unittest discover -s tests -v
```

## Web Preview Mode (Port 3000)
This workspace also includes an Express + React web interface (`server.ts` + `src/App.tsx`) backed directly by the same Python SQLite & Agent engine (`spendwise_core/cli.py`).
