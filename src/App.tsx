import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bot,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  LogOut,
  Menu,
  Plus,
  Search,
  SlidersHorizontal,
  Terminal,
  Trash2,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import {
  addExpense,
  deleteExpense,
  fetchDashboard,
  logoutUser,
  previewCategory,
  seedSampleExpenses,
  updateBudgets,
  updateIncome,
  uploadCsv,
} from './api';
import { AssistantPanel } from './components/AssistantPanel';
import { AuthScreen } from './components/AuthScreen';
import { CategoryBudgetChart, CategoryShareDonut, DailySpendAreaChart } from './components/Charts';
import type { CategoryName, DashboardPayload, User } from './types';

type NavTab = 'overview' | 'expenses' | 'budgets' | 'report' | 'assistant' | 'python';

const CATEGORIES: CategoryName[] = [
  'Food',
  'Travel',
  'Shopping',
  'Education',
  'Entertainment',
  'Others',
];

function getRecentMonths(count = 6): string[] {
  const now = new Date();
  const months: string[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    months.push(`${y}-${m}`);
  }
  return months;
}

function fmtMoney(val: number): string {
  return val.toLocaleString('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const monthOptions = useMemo(() => getRecentMonths(6), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(monthOptions[0]);
  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  const [loadingDash, setLoadingDash] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Manual expense form state
  const [expDate, setExpDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [expDesc, setExpDesc] = useState('');
  const [expMerchant, setExpMerchant] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expCategory, setExpCategory] = useState<string>('Auto');
  const [catPreview, setCatPreview] = useState<{ category: CategoryName; confidence: number; method: string } | null>(
    null,
  );
  const [submittingExpense, setSubmittingExpense] = useState(false);

  // Ledger filters
  const [searchTerm, setSearchTerm] = useState('');
  const [catFilter, setCatFilter] = useState<string>('All');

  // CSV upload state
  const [uploadingCsv, setUploadingCsv] = useState(false);

  // Budget & income edit state
  const [incomeDraft, setIncomeDraft] = useState('');
  const [budgetDrafts, setBudgetDrafts] = useState<Record<CategoryName, string>>({
    Food: '650',
    Travel: '400',
    Shopping: '450',
    Education: '300',
    Entertainment: '250',
    Others: '350',
  });
  const [savingSettings, setSavingSettings] = useState(false);

  const loadDashboard = useCallback(
    async (month: string) => {
      if (!user) return;
      setLoadingDash(true);
      try {
        const data = await fetchDashboard(month);
        setDashboard(data);
        setIncomeDraft(String(data.report.income));
        const nextBudgets = {} as Record<CategoryName, string>;
        for (const cat of CATEGORIES) {
          nextBudgets[cat] = String(data.budgets[cat] ?? 0);
        }
        setBudgetDrafts(nextBudgets);
      } catch (err) {
        setBannerMsg({
          type: 'error',
          text: err instanceof Error ? err.message : 'Failed to load financial data.',
        });
      } finally {
        setLoadingDash(false);
      }
    },
    [user],
  );

  useEffect(() => {
    if (user) {
      loadDashboard(selectedMonth);
    }
  }, [user, selectedMonth, loadDashboard]);

  // Live Expense Categorizer Agent preview while typing description
  useEffect(() => {
    if (!expDesc.trim()) {
      setCatPreview(null);
      return;
    }
    const timer = setTimeout(() => {
      previewCategory({
        description: expDesc,
        merchant: expMerchant,
        amount: expAmount ? Number(expAmount) : undefined,
      })
        .then((res) => setCatPreview(res))
        .catch(() => setCatPreview(null));
    }, 250);
    return () => clearTimeout(timer);
  }, [expDesc, expMerchant, expAmount]);

  async function handleLogout() {
    await logoutUser();
    setUser(null);
    setDashboard(null);
    setBannerMsg(null);
  }

  async function handleAddExpense(e: FormEvent) {
    e.preventDefault();
    setBannerMsg(null);
    const parsedAmt = Number(expAmount);
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      setBannerMsg({ type: 'error', text: 'Please enter a valid positive amount.' });
      return;
    }
    setSubmittingExpense(true);
    try {
      const res = await addExpense({
        date: expDate,
        description: expDesc,
        merchant: expMerchant,
        amount: parsedAmt,
        category: expCategory,
      });
      setExpDesc('');
      setExpMerchant('');
      setExpAmount('');
      setExpCategory('Auto');
      setCatPreview(null);
      const expenseMonth = res.expense.month;
      setBannerMsg({
        type: 'success',
        text: `Logged ${fmtMoney(res.expense.amount)} under ${res.expense.category}.`,
      });
      if (expenseMonth !== selectedMonth) {
        setSelectedMonth(expenseMonth);
      } else {
        await loadDashboard(selectedMonth);
      }
    } catch (err) {
      setBannerMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save expense.',
      });
    } finally {
      setSubmittingExpense(false);
    }
  }

  async function handleDeleteExpense(expenseId: number) {
    setBannerMsg(null);
    try {
      await deleteExpense(expenseId);
      setBannerMsg({ type: 'success', text: 'Expense removed from SQLite ledger.' });
      await loadDashboard(selectedMonth);
    } catch (err) {
      setBannerMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not delete expense.',
      });
    }
  }

  async function handleCsvFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBannerMsg(null);
    setUploadingCsv(true);
    try {
      const csvText = await file.text();
      const res = await uploadCsv(csvText);
      setBannerMsg({
        type: 'success',
        text: `Imported ${res.inserted_count} expenses (${res.auto_categorized_count} auto-categorized${
          res.error_count > 0 ? `, ${res.error_count} skipped` : ''
        }).`,
      });
      await loadDashboard(selectedMonth);
    } catch (err) {
      setBannerMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to process CSV.',
      });
    } finally {
      setUploadingCsv(false);
      e.target.value = '';
    }
  }

  async function handleLoadSampleData() {
    setBannerMsg(null);
    setLoadingDash(true);
    try {
      const res = await seedSampleExpenses(selectedMonth);
      setBannerMsg({
        type: 'success',
        text: `Loaded ${res.seeded_count} sample expenses for ${selectedMonth}.`,
      });
      await loadDashboard(selectedMonth);
    } catch (err) {
      setBannerMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to seed sample expenses.',
      });
      setLoadingDash(false);
    }
  }

  async function handleSaveIncome(e: FormEvent) {
    e.preventDefault();
    setBannerMsg(null);
    const val = Number(incomeDraft);
    if (!Number.isFinite(val) || val < 0) {
      setBannerMsg({ type: 'error', text: 'Monthly income must be 0 or greater.' });
      return;
    }
    setSavingSettings(true);
    try {
      await updateIncome(selectedMonth, val);
      setBannerMsg({ type: 'success', text: `Updated ${selectedMonth} monthly income to ${fmtMoney(val)}.` });
      await loadDashboard(selectedMonth);
    } catch (err) {
      setBannerMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update monthly income.',
      });
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleSaveBudgets(e: FormEvent) {
    e.preventDefault();
    setBannerMsg(null);
    const parsed = {} as Record<CategoryName, number>;
    for (const cat of CATEGORIES) {
      const val = Number(budgetDrafts[cat]);
      if (!Number.isFinite(val) || val < 0) {
        setBannerMsg({ type: 'error', text: `Invalid budget limit for ${cat}.` });
        return;
      }
      parsed[cat] = val;
    }
    setSavingSettings(true);
    try {
      await updateBudgets(selectedMonth, parsed);
      setBannerMsg({ type: 'success', text: `Saved category budgets for ${selectedMonth}.` });
      await loadDashboard(selectedMonth);
    } catch (err) {
      setBannerMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save category budgets.',
      });
    } finally {
      setSavingSettings(false);
    }
  }

  function handleDownloadReport() {
    if (!dashboard) return;
    const blob = new Blob([dashboard.report.markdown_report], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `spendwise_report_${dashboard.month}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  const filteredExpenses = useMemo(() => {
    if (!dashboard) return [];
    const q = searchTerm.trim().toLowerCase();
    return dashboard.expenses.filter((exp) => {
      if (catFilter !== 'All' && exp.category !== catFilter) return false;
      if (q && !exp.description.toLowerCase().includes(q) && !exp.merchant.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [dashboard, searchTerm, catFilter]);

  if (!user) {
    return <AuthScreen onAuthenticated={(u) => setUser(u)} />;
  }

  const navItems: Array<{ id: NavTab; label: string; icon: typeof BarChart3 }> = [
    { id: 'overview', label: 'Overview', icon: BarChart3 },
    { id: 'expenses', label: 'Expenses & CSV', icon: FileSpreadsheet },
    { id: 'budgets', label: 'Budgets & Alerts', icon: SlidersHorizontal },
    { id: 'report', label: 'Monthly Report', icon: FileText },
    { id: 'assistant', label: 'AI Assistant', icon: Bot },
    { id: 'python', label: 'Python & Streamlit', icon: Terminal },
  ];

  const report = dashboard?.report;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 lg:flex">
      {/* Sidebar (Desktop) */}
      <aside className="hidden w-64 shrink-0 flex-col justify-between border-r border-slate-200 bg-white lg:flex">
        <div>
          <div className="flex h-16 items-center gap-2.5 border-b border-slate-200 px-6">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-700 text-white">
              <Wallet className="h-4 w-4" />
            </div>
            <span className="text-lg font-semibold tracking-tight text-slate-900">SpendWise</span>
          </div>

          <nav className="space-y-1 p-4">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                    active ? 'bg-teal-50 text-teal-800' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="border-t border-slate-200 p-4">
          <div className="mb-3">
            <p className="truncate text-sm font-medium text-slate-900">{user.name}</p>
            <p className="truncate text-xs text-slate-500">{user.email}</p>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative z-50 flex w-64 flex-col justify-between bg-white p-4">
            <div>
              <div className="mb-4 flex items-center justify-between border-b border-slate-200 pb-3">
                <span className="text-lg font-semibold text-slate-900">SpendWise</span>
                <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-1 text-slate-500">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <nav className="space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium whitespace-nowrap ${
                        active ? 'bg-teal-50 text-teal-800' : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm">
              <span className="font-medium text-slate-500">SpendWise</span>
              <span className="text-slate-300">/</span>
              <span className="font-semibold text-slate-900">
                {navItems.find((n) => n.id === activeTab)?.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <select
              aria-label="Select month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="font-mono-num rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-teal-700"
            >
              {monthOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setActiveTab('expenses')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-teal-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Log Expense</span>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1240px] flex-1 space-y-6 p-6">
          {bannerMsg && (
            <div
              className={`flex items-center justify-between rounded-lg border px-4 py-3 text-sm ${
                bannerMsg.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              <span>{bannerMsg.text}</span>
              <button
                type="button"
                onClick={() => setBannerMsg(null)}
                className="text-xs font-medium underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {loadingDash && !dashboard ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((idx) => (
                <div key={idx} className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white" />
              ))}
            </div>
          ) : (
            <>
              {/* TAB 1: OVERVIEW */}
              {activeTab === 'overview' && report && dashboard && (
                <div className="space-y-6">
                  {/* KPI Strip */}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-xl border border-slate-200 bg-white p-5">
                      <p className="text-xs font-medium text-slate-500">Monthly Income</p>
                      <p className="font-mono-num mt-2 text-2xl font-semibold text-slate-900">
                        {fmtMoney(report.income)}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">{selectedMonth} baseline</p>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-white p-5">
                      <p className="text-xs font-medium text-slate-500">Total Expenditure</p>
                      <p className="font-mono-num mt-2 text-2xl font-semibold text-slate-900">
                        {fmtMoney(report.total_spent)}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {report.transaction_count} transactions logged
                      </p>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-white p-5">
                      <p className="text-xs font-medium text-slate-500">Net Savings</p>
                      <p
                        className={`font-mono-num mt-2 text-2xl font-semibold ${
                          report.net_savings >= 0 ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {fmtMoney(report.net_savings)}
                      </p>
                      <p className="font-mono-num mt-1 text-xs text-slate-500">
                        {report.savings_rate_pct.toFixed(1)}% savings rate
                      </p>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-white p-5">
                      <p className="text-xs font-medium text-slate-500">Budget Utilization</p>
                      <p className="font-mono-num mt-2 text-2xl font-semibold text-slate-900">
                        {report.overall_utilization_pct.toFixed(1)}%
                      </p>
                      <p className="font-mono-num mt-1 text-xs text-slate-500">
                        of {fmtMoney(report.total_budget)} budget
                      </p>
                    </div>
                  </div>

                  {/* Empty state CTA if user has 0 transactions for this month */}
                  {report.transaction_count === 0 && (
                    <div className="flex flex-col items-start justify-between gap-4 rounded-xl border border-slate-200 bg-white p-6 sm:flex-row sm:items-center">
                      <div>
                        <h2 className="text-base font-semibold text-slate-900">
                          No expenses recorded for {selectedMonth}
                        </h2>
                        <p className="mt-1 text-xs text-slate-500">
                          Log an expense manually, upload a CSV file, or load sample transactions to activate charts
                          and agent insights.
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          type="button"
                          onClick={handleLoadSampleData}
                          className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                        >
                          Load Sample Month
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab('expenses')}
                          className="rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap"
                        >
                          Log First Expense
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Charts Row */}
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                    <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7">
                      <h2 className="mb-4 text-base font-semibold text-slate-900">
                        Budget Checker — Category Spend vs. Limits
                      </h2>
                      <CategoryBudgetChart data={report.category_breakdown} />
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5">
                      <h2 className="mb-4 text-base font-semibold text-slate-900">Expenditure Share</h2>
                      <CategoryShareDonut data={report.category_breakdown} totalSpent={report.total_spent} />
                    </div>
                  </div>

                  {/* Daily Trend */}
                  <div className="rounded-xl border border-slate-200 bg-white p-6">
                    <h2 className="mb-3 text-base font-semibold text-slate-900">Daily Spending Velocity</h2>
                    <DailySpendAreaChart data={report.daily_trend} />
                  </div>

                  {/* Overspending Alerts & Saving Tips */}
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                    <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5">
                      <div className="mb-4 flex items-center justify-between">
                        <h2 className="text-base font-semibold text-slate-900">Overspending Alert Agent</h2>
                        <span className="font-mono-num text-xs text-slate-500">
                          {report.alerts.length} active
                        </span>
                      </div>

                      {report.alerts.length === 0 ? (
                        <div className="flex items-start gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50/70 p-4 text-xs text-emerald-800">
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                          <span>All categories are within nominal thresholds (&lt; 80% utilized).</span>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {report.alerts.map((alert) => (
                            <div
                              key={alert.category}
                              className={`rounded-lg border p-3.5 text-xs ${
                                alert.severity === 'critical'
                                  ? 'border-red-200 bg-red-50/70 text-red-900'
                                  : 'border-amber-200 bg-amber-50/70 text-amber-900'
                              }`}
                            >
                              <div className="mb-1 flex items-center justify-between font-medium">
                                <span className="flex items-center gap-1.5">
                                  <AlertTriangle className="h-3.5 w-3.5" />
                                  {alert.category} · {alert.status}
                                </span>
                                <span className="font-mono-num">{alert.utilization_pct.toFixed(1)}%</span>
                              </div>
                              <p className="leading-relaxed opacity-90">{alert.message}</p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7">
                      <div className="mb-4 flex items-center justify-between">
                        <h2 className="text-base font-semibold text-slate-900">Saving Tip Generator Agent</h2>
                        <span className="font-mono-num text-xs font-medium text-teal-800">
                          Potential {fmtMoney(report.potential_monthly_savings)}/mo
                        </span>
                      </div>

                      <div className="divide-y divide-slate-100">
                        {report.saving_tips.map((tip) => (
                          <div key={tip.title} className="py-3 first:pt-0 last:pb-0">
                            <div className="flex items-center justify-between gap-4">
                              <p className="text-sm font-medium text-slate-900">{tip.title}</p>
                              {tip.estimated_savings > 0 && (
                                <span className="font-mono-num shrink-0 text-xs font-semibold text-teal-700">
                                  Save {fmtMoney(tip.estimated_savings)}
                                </span>
                              )}
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-slate-600">{tip.rationale}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: EXPENSES & CSV */}
              {activeTab === 'expenses' && dashboard && (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                    {/* Manual Entry */}
                    <form
                      onSubmit={handleAddExpense}
                      className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7"
                    >
                      <div className="flex items-center justify-between">
                        <h2 className="text-base font-semibold text-slate-900">Manual Expense Entry</h2>
                        {catPreview && (
                          <span className="text-xs font-medium text-teal-700">
                            Agent predicts: {catPreview.category} ({Math.round(catPreview.confidence * 100)}%)
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="exp-date">
                            Date
                          </label>
                          <input
                            id="exp-date"
                            type="date"
                            required
                            value={expDate}
                            onChange={(e) => setExpDate(e.target.value)}
                            className="font-mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-teal-700"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="exp-amount">
                            Amount (INR)
                          </label>
                          <input
                            id="exp-amount"
                            type="number"
                            step="0.01"
                            min="0.01"
                            required
                            value={expAmount}
                            onChange={(e) => setExpAmount(e.target.value)}
                            placeholder="425.00"
                            className="font-mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-teal-700"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="exp-desc">
                            Description
                          </label>
                          <input
                            id="exp-desc"
                            type="text"
                            required
                            value={expDesc}
                            onChange={(e) => setExpDesc(e.target.value)}
                            placeholder="e.g., Uber ride to airport"
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-teal-700"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="exp-merchant">
                            Merchant (optional)
                          </label>
                          <input
                            id="exp-merchant"
                            type="text"
                            value={expMerchant}
                            onChange={(e) => setExpMerchant(e.target.value)}
                            placeholder="e.g., Uber"
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-teal-700"
                          />
                        </div>
                      </div>

                      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                        <div className="flex-1">
                          <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="exp-cat">
                            Category
                          </label>
                          <select
                            id="exp-cat"
                            value={expCategory}
                            onChange={(e) => setExpCategory(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-teal-700"
                          >
                            <option value="Auto">Auto (Expense Categorizer Agent)</option>
                            {CATEGORIES.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        </div>

                        <button
                          type="submit"
                          disabled={submittingExpense}
                          className="rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          {submittingExpense ? 'Saving...' : 'Save Expense'}
                        </button>
                      </div>
                    </form>

                    {/* CSV Upload */}
                    <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5">
                      <div>
                        <h2 className="text-base font-semibold text-slate-900">CSV Expense Upload</h2>
                        <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                          Import bank or spreadsheet exports with columns{' '}
                          <span className="font-mono-num text-slate-800">date, description, amount</span> (and
                          optional <span className="font-mono-num text-slate-800">merchant, category</span>). Blank
                          categories are auto-classified by the Categorizer Agent.
                        </p>

                        <label className="mt-4 flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center transition-colors hover:border-teal-700 hover:bg-teal-50/30">
                          <Upload className="h-5 w-5 text-slate-500" />
                          <span className="mt-2 text-xs font-medium text-slate-800">
                            {uploadingCsv ? 'Processing CSV via Python...' : 'Choose CSV file to upload'}
                          </span>
                          <span className="mt-1 text-[11px] text-slate-500">Max 1,000 rows · UTF-8 .csv</span>
                          <input
                            type="file"
                            accept=".csv,text/csv"
                            disabled={uploadingCsv}
                            onChange={handleCsvFileChange}
                            className="hidden"
                          />
                        </label>
                      </div>

                      <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-4 text-xs">
                        <a
                          href="/api/expenses/sample-csv"
                          download="spendwise_sample_expenses.csv"
                          className="inline-flex items-center gap-1.5 font-medium text-teal-700 hover:underline whitespace-nowrap"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>Download Sample CSV</span>
                        </a>

                        <button
                          type="button"
                          onClick={handleLoadSampleData}
                          className="font-medium text-slate-700 hover:text-slate-900 hover:underline whitespace-nowrap"
                        >
                          Seed {selectedMonth} Demo Rows
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Expense Ledger Table */}
                  <div className="rounded-xl border border-slate-200 bg-white">
                    <div className="flex flex-col justify-between gap-3 border-b border-slate-200 p-5 sm:flex-row sm:items-center">
                      <div>
                        <h2 className="text-base font-semibold text-slate-900">
                          SQLite Expense Ledger — {selectedMonth}
                        </h2>
                        <p className="font-mono-num text-xs text-slate-500">
                          Showing {filteredExpenses.length} of {dashboard.expenses.length} transactions
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                          <input
                            type="text"
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            placeholder="Search description or merchant"
                            className="rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 outline-none focus:border-teal-700"
                          />
                        </div>

                        <select
                          aria-label="Filter by category"
                          value={catFilter}
                          onChange={(e) => setCatFilter(e.target.value)}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-teal-700"
                        >
                          <option value="All">All Categories</option>
                          {CATEGORIES.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {filteredExpenses.length === 0 ? (
                      <div className="p-8 text-center text-sm text-slate-500">
                        No transactions match the current filter for {selectedMonth}.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                          <thead>
                            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                              <th className="px-5 py-3">Date</th>
                              <th className="px-5 py-3">Description</th>
                              <th className="px-5 py-3">Merchant</th>
                              <th className="px-5 py-3">Category</th>
                              <th className="px-5 py-3">Source</th>
                              <th className="px-5 py-3 text-right">Amount</th>
                              <th className="px-5 py-3 text-right">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {filteredExpenses.map((exp) => (
                              <tr key={exp.id} className="hover:bg-slate-50/80">
                                <td className="font-mono-num px-5 py-3 text-xs text-slate-600">{exp.date}</td>
                                <td className="px-5 py-3 font-medium text-slate-900">{exp.description}</td>
                                <td className="px-5 py-3 text-xs text-slate-600">{exp.merchant || '—'}</td>
                                <td className="px-5 py-3 text-xs font-medium text-slate-700">{exp.category}</td>
                                <td className="px-5 py-3 text-xs text-slate-500">{exp.source}</td>
                                <td className="font-mono-num px-5 py-3 text-right font-medium text-slate-900">
                                  {fmtMoney(exp.amount)}
                                </td>
                                <td className="px-5 py-3 text-right">
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteExpense(exp.id)}
                                    className="inline-flex items-center gap-1 rounded p-1 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                                    aria-label={`Delete ${exp.description}`}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: BUDGETS & ALERTS */}
              {activeTab === 'budgets' && report && dashboard && (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                    <form
                      onSubmit={handleSaveIncome}
                      className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-4"
                    >
                      <h2 className="text-base font-semibold text-slate-900">Monthly Income</h2>
                      <p className="text-xs text-slate-500">
                        Set your expected monthly net income for {selectedMonth} to compute net savings and savings rate.
                      </p>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="inc-input">
                          Income Amount (INR)
                        </label>
                        <input
                          id="inc-input"
                          type="number"
                          min="0"
                          step="50"
                          required
                          value={incomeDraft}
                          onChange={(e) => setIncomeDraft(e.target.value)}
                          className="font-mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-teal-700"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={savingSettings}
                        className="w-full rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        Update Income
                      </button>
                    </form>

                    <form
                      onSubmit={handleSaveBudgets}
                      className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-8"
                    >
                      <div className="flex items-center justify-between">
                        <h2 className="text-base font-semibold text-slate-900">
                          Category Budget Settings — {selectedMonth}
                        </h2>
                        <span className="font-mono-num text-xs text-slate-500">
                          Total:{' '}
                          {fmtMoney(
                            CATEGORIES.reduce((acc, c) => acc + (Number(budgetDrafts[c]) || 0), 0),
                          )}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                        {CATEGORIES.map((cat) => (
                          <div key={cat}>
                            <label
                              className="mb-1 block text-xs font-medium text-slate-700"
                              htmlFor={`budget-${cat}`}
                            >
                              {cat} Limit (₹)
                            </label>
                            <input
                              id={`budget-${cat}`}
                              type="number"
                              min="0"
                              step="25"
                              required
                              value={budgetDrafts[cat]}
                              onChange={(e) =>
                                setBudgetDrafts((prev) => ({ ...prev, [cat]: e.target.value }))
                              }
                              className="font-mono-num w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-teal-700"
                            />
                          </div>
                        ))}
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={savingSettings}
                          className="rounded-lg bg-teal-700 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
                        >
                          Save Category Budgets
                        </button>
                      </div>
                    </form>
                  </div>

                  {/* Budget Checker Table */}
                  <div className="rounded-xl border border-slate-200 bg-white">
                    <div className="border-b border-slate-200 p-5">
                      <h2 className="text-base font-semibold text-slate-900">
                        Budget Checker &amp; Overspending Risk Matrix
                      </h2>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                            <th className="px-5 py-3">Category</th>
                            <th className="px-5 py-3 text-right">Spent</th>
                            <th className="px-5 py-3 text-right">Budget</th>
                            <th className="px-5 py-3 text-right">Remaining</th>
                            <th className="px-5 py-3 text-right">Utilization</th>
                            <th className="px-5 py-3">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {report.category_breakdown.map((row) => (
                            <tr key={row.category}>
                              <td className="px-5 py-3 font-medium text-slate-900">{row.category}</td>
                              <td className="font-mono-num px-5 py-3 text-right text-slate-800">
                                {fmtMoney(row.spent)}
                              </td>
                              <td className="font-mono-num px-5 py-3 text-right text-slate-600">
                                {fmtMoney(row.budget)}
                              </td>
                              <td
                                className={`font-mono-num px-5 py-3 text-right font-medium ${
                                  row.remaining < 0 ? 'text-red-600' : 'text-emerald-700'
                                }`}
                              >
                                {fmtMoney(row.remaining)}
                              </td>
                              <td className="font-mono-num px-5 py-3 text-right text-slate-700">
                                {row.utilization_pct.toFixed(1)}%
                              </td>
                              <td className="px-5 py-3 text-xs font-semibold">
                                <span
                                  className={
                                    row.status === 'Exceeded'
                                      ? 'text-red-600'
                                      : row.status === 'At Risk'
                                      ? 'text-amber-600'
                                      : 'text-emerald-700'
                                  }
                                >
                                  {row.status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 4: MONTHLY REPORT */}
              {activeTab === 'report' && report && (
                <div className="space-y-6">
                  <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-6 sm:flex-row sm:items-center">
                    <div>
                      <h2 className="text-lg font-semibold text-slate-900">
                        Monthly Financial Report — {report.month}
                      </h2>
                      <p className="mt-1 text-xs text-slate-500">
                        Generated deterministically by ReportGeneratorAgent from SQLite records.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleDownloadReport}
                      className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Export Markdown Report</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                    <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-6">
                      <h3 className="mb-3 text-sm font-semibold text-slate-900">Executive Insights</h3>
                      <ul className="space-y-2.5 text-sm text-slate-700">
                        {report.insights.map((ins, i) => (
                          <li key={i} className="leading-relaxed">
                            · {ins}
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-6">
                      <h3 className="mb-3 text-sm font-semibold text-slate-900">Top 5 Transactions</h3>
                      {report.top_expenses.length === 0 ? (
                        <p className="text-xs text-slate-500">No transactions logged this month.</p>
                      ) : (
                        <div className="divide-y divide-slate-100 text-sm">
                          {report.top_expenses.map((exp) => (
                            <div key={exp.id} className="flex items-center justify-between py-2.5 first:pt-0 last:pb-0">
                              <div>
                                <p className="font-medium text-slate-900">{exp.description}</p>
                                <p className="font-mono-num text-xs text-slate-500">
                                  {exp.date} · {exp.category}
                                </p>
                              </div>
                              <span className="font-mono-num font-semibold text-slate-900">
                                {fmtMoney(exp.amount)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 5: AI ASSISTANT */}
              {activeTab === 'assistant' && dashboard && (
                <AssistantPanel month={selectedMonth} ollama={dashboard.ollama} />
              )}

              {/* TAB 6: PYTHON & STREAMLIT DOCS */}
              {activeTab === 'python' && (
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                  <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7">
                    <h2 className="text-base font-semibold text-slate-900">
                      Run SpendWise Locally with Streamlit, LangGraph &amp; Ollama
                    </h2>
                    <p className="text-sm leading-relaxed text-slate-600">
                      This workspace includes the complete Python codebase sharing the exact same SQLite engine
                      (<span className="font-mono-num text-slate-800">spendwise.db</span>). Follow these steps on
                      your local machine to launch the Streamlit UI with local Ollama inference:
                    </p>
                    <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-900 p-4 font-mono-num text-xs leading-relaxed text-slate-100">
{`# 1. Create virtual environment and install dependencies
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# 2. Pull and start local Ollama model (100% free & offline)
ollama pull llama3.2
ollama serve

# 3. Launch Streamlit dashboard
streamlit run app.py

# 4. Run Python unit & integration tests
python3 -m unittest discover -s tests -v`}
                    </pre>
                  </div>

                  <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5">
                    <h3 className="text-sm font-semibold text-slate-900">Project Module Architecture</h3>
                    <ul className="space-y-2 text-xs text-slate-600">
                      <li>
                        <span className="font-mono-num font-semibold text-slate-900">app.py</span> — Full Streamlit
                        frontend with auth, charts, CSV upload &amp; chat
                      </li>
                      <li>
                        <span className="font-mono-num font-semibold text-slate-900">agents/orchestrator.py</span> —
                        LangGraph StateGraph router &amp; tool orchestrator
                      </li>
                      <li>
                        <span className="font-mono-num font-semibold text-slate-900">
                          agents/categorizer_agent.py
                        </span>{' '}
                        — Expense Categorizer Agent
                      </li>
                      <li>
                        <span className="font-mono-num font-semibold text-slate-900">
                          agents/budget_checker_agent.py
                        </span>{' '}
                        — Budget Checker Agent
                      </li>
                      <li>
                        <span className="font-mono-num font-semibold text-slate-900">
                          agents/overspending_alert_agent.py
                        </span>{' '}
                        — Overspending Alert Agent
                      </li>
                      <li>
                        <span className="font-mono-num font-semibold text-slate-900">agents/saving_tip_agent.py</span>{' '}
                        — Saving Tip Generator Agent
                      </li>
                      <li>
                        <span className="font-mono-num font-semibold text-slate-900">agents/report_agent.py</span> —
                        Report Generator Agent
                      </li>
                      <li>
                        <span className="font-mono-num font-semibold text-slate-900">spendwise_core/db.py</span> —
                        SQLite persistence &amp; PBKDF2 authentication
                      </li>
                      <li>
                        <span className="font-mono-num font-semibold text-slate-900">utils/csv_processor.py</span> —
                        Pandas CSV parser &amp; auto-categorizer
                      </li>
                    </ul>
                  </div>
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
