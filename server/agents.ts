import { CATEGORIES, CATEGORY_KEYWORDS, type CategoryName } from './constants.ts';
import {
  AppError,
  currentMonthStr,
  SpendWiseNodeDB,
  validateAmount,
  validateDate,
  validateMonth,
  type ExpenseRecord,
} from './db.ts';
import { checkOllamaStatus, ollamaChat } from './ollamaClient.ts';

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function fmtCurrency(n: number): string {
  return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ── 1. Expense Categorizer Agent ─────────────────────────────────────────────

export async function categorizeExpenseAgent(params: {
  description: string;
  merchant?: string;
  amount?: number | null;
  useOllama?: boolean;
}) {
  const combined = `${params.description || ''} ${params.merchant || ''}`.toLowerCase().trim();
  const scores: Record<CategoryName, number> = {
    Food: 0,
    Travel: 0,
    Shopping: 0,
    Education: 0,
    Entertainment: 0,
    Others: 0,
  };
  const matchedTerms: Record<string, string[]> = {};

  for (const cat of CATEGORIES) {
    if (cat === 'Others') continue;
    const keywords = CATEGORY_KEYWORDS[cat];
    for (const kw of keywords) {
      const wordRe = new RegExp(`\\b${escapeRegExp(kw)}\\b`, 'i');
      if (wordRe.test(combined) || (kw.length >= 5 && combined.includes(kw))) {
        scores[cat] += kw.includes(' ') ? 2 : 1;
        if (!matchedTerms[cat]) matchedTerms[cat] = [];
        matchedTerms[cat].push(kw);
      }
    }
  }

  let bestCat: CategoryName = 'Others';
  let bestScore = 0;
  for (const cat of CATEGORIES) {
    if (scores[cat] > bestScore) {
      bestScore = scores[cat];
      bestCat = cat;
    }
  }

  if (bestScore > 0) {
    return {
      agent: 'ExpenseCategorizerAgent',
      description: params.description,
      merchant: params.merchant || '',
      category: bestCat,
      confidence: round2(Math.min(0.98, 0.72 + 0.08 * bestScore)),
      method: 'keyword-rule',
      matched_keywords: matchedTerms[bestCat] || [],
    };
  }

  if (params.useOllama && combined) {
    const prompt =
      `Classify the following expense into EXACTLY ONE of these categories: ${CATEGORIES.join(', ')}.\n` +
      `Description: ${params.description}\n` +
      `Merchant: ${params.merchant || ''}\n` +
      `Amount: ${params.amount ?? 'N/A'}\n` +
      'Reply with only the single category word.';

    const llmReply = await ollamaChat(
      [
        { role: 'system', content: 'You are an accurate expense classifier. Output one category name only.' },
        { role: 'user', content: prompt },
      ],
      0.0,
      6000,
    );

    if (llmReply) {
      for (const cat of CATEGORIES) {
        if (llmReply.toLowerCase().includes(cat.toLowerCase())) {
          return {
            agent: 'ExpenseCategorizerAgent',
            description: params.description,
            merchant: params.merchant || '',
            category: cat,
            confidence: 0.85,
            method: 'ollama-local',
            matched_keywords: [],
          };
        }
      }
    }
  }

  return {
    agent: 'ExpenseCategorizerAgent',
    description: params.description,
    merchant: params.merchant || '',
    category: 'Others' as CategoryName,
    confidence: 0.6,
    method: 'default-fallback',
    matched_keywords: [],
  };
}

// ── 2. Budget Checker Agent ──────────────────────────────────────────────────

export function checkBudgetsAgent(db: SpendWiseNodeDB, userId: number, month: string) {
  const validMonth = validateMonth(month);
  const budgets = db.getBudgets(userId, validMonth);
  const expenses = db.listExpenses(userId, { month: validMonth });

  const spentByCat: Record<CategoryName, number> = {
    Food: 0,
    Travel: 0,
    Shopping: 0,
    Education: 0,
    Entertainment: 0,
    Others: 0,
  };
  const txCountByCat: Record<CategoryName, number> = {
    Food: 0,
    Travel: 0,
    Shopping: 0,
    Education: 0,
    Entertainment: 0,
    Others: 0,
  };

  for (const exp of expenses) {
    const cat: CategoryName = (CATEGORIES as readonly string[]).includes(exp.category)
      ? exp.category
      : 'Others';
    spentByCat[cat] += Number(exp.amount);
    txCountByCat[cat] += 1;
  }

  let totalBudget = 0;
  let totalSpent = 0;

  const categories = CATEGORIES.map((cat) => {
    const budgetAmt = round2(Number(budgets[cat] || 0));
    const spentAmt = round2(spentByCat[cat]);
    const remaining = round2(budgetAmt - spentAmt);
    const utilization =
      budgetAmt > 0 ? round1((spentAmt / budgetAmt) * 100) : spentAmt > 0 ? 100.0 : 0.0;

    let status: 'Nominal' | 'At Risk' | 'Exceeded' = 'Nominal';
    if (spentAmt > budgetAmt && budgetAmt > 0) {
      status = 'Exceeded';
    } else if (utilization >= 80.0 && budgetAmt > 0) {
      status = 'At Risk';
    }

    totalBudget += budgetAmt;
    totalSpent += spentAmt;

    return {
      category: cat,
      budget: budgetAmt,
      spent: spentAmt,
      remaining,
      utilization_pct: utilization,
      transactions: txCountByCat[cat],
      status,
    };
  });

  totalBudget = round2(totalBudget);
  totalSpent = round2(totalSpent);
  const overallUtil = totalBudget > 0 ? round1((totalSpent / totalBudget) * 100) : 0.0;

  return {
    agent: 'BudgetCheckerAgent',
    month: validMonth,
    total_budget: totalBudget,
    total_spent: totalSpent,
    total_remaining: round2(totalBudget - totalSpent),
    overall_utilization_pct: overallUtil,
    categories,
  };
}

// ── 3. Overspending Alert Agent ──────────────────────────────────────────────

export function detectOverspendingAgent(db: SpendWiseNodeDB, userId: number, month: string) {
  const validMonth = validateMonth(month);
  const budgetSummary = checkBudgetsAgent(db, userId, validMonth);
  const expenses = db.listExpenses(userId, { month: validMonth });

  const [yearI, monthI] = validMonth.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(yearI, monthI, 0)).getUTCDate();
  const now = new Date();
  let elapsedDays: number;
  if (now.getUTCFullYear() === yearI && now.getUTCMonth() + 1 === monthI) {
    elapsedDays = Math.max(1, now.getUTCDate());
  } else {
    const maxDay = expenses.reduce((acc, e) => Math.max(acc, Number(e.date.slice(8, 10)) || 0), 0);
    elapsedDays = Math.max(1, Math.min(daysInMonth, maxDay || daysInMonth));
  }

  const alerts: Array<{
    category: CategoryName;
    severity: 'critical' | 'warning';
    status: 'Exceeded' | 'At Risk';
    spent: number;
    budget: number;
    utilization_pct: number;
    overage: number;
    projected_spend: number;
    projected_overage: number;
    message: string;
  }> = [];

  for (const row of budgetSummary.categories) {
    const budgetAmt = row.budget;
    const spentAmt = row.spent;
    const util = row.utilization_pct;
    const dailyRate = spentAmt / elapsedDays;
    const projectedSpend = round2(dailyRate * daysInMonth);

    const isExceeded = budgetAmt > 0 && spentAmt > budgetAmt;
    const isAtRisk = budgetAmt > 0 && (util >= 80.0 || projectedSpend > budgetAmt * 1.05);

    if (isExceeded || isAtRisk) {
      const severity: 'critical' | 'warning' = isExceeded ? 'critical' : 'warning';
      const overage = round2(Math.max(0, spentAmt - budgetAmt));
      const projectedOverage = round2(Math.max(0, projectedSpend - budgetAmt));

      const message = isExceeded
        ? `${row.category} exceeded its ₹${fmtCurrency(budgetAmt)} budget by ₹${fmtCurrency(overage)} (${util.toFixed(1)}% utilized).`
        : `${row.category} is at ${util.toFixed(1)}% of its ₹${fmtCurrency(budgetAmt)} budget (projected month-end: ₹${fmtCurrency(projectedSpend)}).`;

      alerts.push({
        category: row.category,
        severity,
        status: isExceeded ? 'Exceeded' : 'At Risk',
        spent: spentAmt,
        budget: budgetAmt,
        utilization_pct: util,
        overage,
        projected_spend: projectedSpend,
        projected_overage: projectedOverage,
        message,
      });
    }
  }

  alerts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'critical' ? -1 : 1;
    return b.utilization_pct - a.utilization_pct;
  });

  return {
    agent: 'OverspendingAlertAgent',
    month: validMonth,
    elapsed_days: elapsedDays,
    days_in_month: daysInMonth,
    alert_count: alerts.length,
    critical_count: alerts.filter((a) => a.severity === 'critical').length,
    warning_count: alerts.filter((a) => a.severity === 'warning').length,
    alerts,
  };
}

// ── 4. Saving Tip Generator Agent ────────────────────────────────────────────

export function generateSavingTipsAgent(db: SpendWiseNodeDB, userId: number, month: string) {
  const validMonth = validateMonth(month);
  const expenses = db.listExpenses(userId, { month: validMonth });
  const income = db.getMonthlyIncome(userId, validMonth);
  const alertData = detectOverspendingAgent(db, userId, validMonth);

  if (expenses.length === 0) {
    return {
      agent: 'SavingTipGeneratorAgent',
      month: validMonth,
      potential_monthly_savings: 0.0,
      current_savings_rate_pct: 0.0,
      tips: [
        {
          title: 'Start logging monthly transactions',
          category: 'General',
          estimated_savings: 0.0,
          rationale: `No expenses recorded for ${validMonth} yet. Log expenses or import a CSV to unlock tailored savings analysis.`,
        },
      ],
    };
  }

  const tips: Array<{
    title: string;
    category: string;
    estimated_savings: number;
    rationale: string;
  }> = [];

  const totalSpent = expenses.reduce((sum, e) => sum + Number(e.amount), 0);

  for (const alert of alertData.alerts.slice(0, 2)) {
    const cat = alert.category;
    if (alert.overage > 0) {
      const targetCut = round2(Math.max(alert.overage, alert.spent * 0.15));
      tips.push({
        title: `Bring ${cat} back within monthly budget`,
        category: cat,
        estimated_savings: targetCut,
        rationale: `You spent ₹${fmtCurrency(alert.spent)} in ${cat} against a ₹${fmtCurrency(alert.budget)} budget (${alert.utilization_pct.toFixed(1)}% used). Trimming discretionary ${cat.toLowerCase()} purchases by ₹${fmtCurrency(targetCut)} eliminates the overage.`,
      });
    } else {
      const targetCut = round2(alert.spent * 0.12);
      tips.push({
        title: `Slow down ${cat} run-rate before month end`,
        category: cat,
        estimated_savings: targetCut,
        rationale: `${cat} is at ${alert.utilization_pct.toFixed(1)}% (₹${fmtCurrency(alert.spent)} of ₹${fmtCurrency(alert.budget)}) and tracking toward ₹${fmtCurrency(alert.projected_spend)}. Pausing non-essential ${cat.toLowerCase()} spend saves roughly ₹${fmtCurrency(targetCut)}.`,
      });
    }
  }

  const smallDiscretionary = expenses.filter(
    (e) =>
      (e.category === 'Food' || e.category === 'Entertainment' || e.category === 'Shopping') &&
      Number(e.amount) <= 500.0,
  );
  if (smallDiscretionary.length >= 2) {
    const smallTotal = round2(smallDiscretionary.reduce((s, e) => s + Number(e.amount), 0));
    const estSave = round2(smallTotal * 0.35);
    tips.push({
      title: 'Consolidate frequent small discretionary purchases',
      category: 'Food',
      estimated_savings: estSave,
      rationale: `You made ${smallDiscretionary.length} small discretionary transactions (<= ₹500) totaling ₹${fmtCurrency(smallTotal)}. Cutting roughly one-third of these saves ₹${fmtCurrency(estSave)}/month.`,
    });
  }

  const byMerchant = new Map<string, number>();
  for (const e of expenses) {
    const label = (e.merchant || e.description).trim();
    byMerchant.set(label, (byMerchant.get(label) || 0) + Number(e.amount));
  }
  if (byMerchant.size > 0 && totalSpent > 0) {
    let topMerchant = '';
    let topAmt = 0;
    for (const [merchant, amt] of byMerchant.entries()) {
      if (amt > topAmt) {
        topMerchant = merchant;
        topAmt = amt;
      }
    }
    if (topAmt >= 80.0) {
      const estSave = round2(topAmt * 0.15);
      tips.push({
        title: `Review spend concentration at ${topMerchant}`,
        category: 'Shopping',
        estimated_savings: estSave,
        rationale: `${topMerchant} is your highest single merchant at ₹${fmtCurrency(topAmt)} (${((topAmt / totalSpent) * 100).toFixed(1)}% of total monthly spend). A 15% reduction here yields ₹${fmtCurrency(estSave)}.`,
      });
    }
  }

  const netSavings = round2(income - totalSpent);
  const savingsRate = income > 0 ? round1((netSavings / income) * 100) : 0.0;
  if (income > 0 && savingsRate < 20.0) {
    const gap = round2(income * 0.2 - netSavings);
    if (gap > 0) {
      tips.push({
        title: 'Close gap to 20% monthly savings benchmark',
        category: 'Savings',
        estimated_savings: gap,
        rationale: `Your current savings rate is ${savingsRate.toFixed(1)}% (₹${fmtCurrency(netSavings)} saved on ₹${fmtCurrency(income)} income). Reallocating ₹${fmtCurrency(gap)} from top variable categories reaches 20%.`,
      });
    }
  }

  const seen = new Set<string>();
  const uniqueTips = tips.filter((t) => {
    if (seen.has(t.title)) return false;
    seen.add(t.title);
    return true;
  }).slice(0, 5);

  const totalPotential = round2(uniqueTips.reduce((s, t) => s + Number(t.estimated_savings), 0));

  return {
    agent: 'SavingTipGeneratorAgent',
    month: validMonth,
    potential_monthly_savings: totalPotential,
    current_savings_rate_pct: savingsRate,
    tips: uniqueTips,
  };
}

// ── 5. Report Generator Agent ────────────────────────────────────────────────

export function generateMonthlyReportAgent(db: SpendWiseNodeDB, userId: number, month: string) {
  const validMonth = validateMonth(month);
  const income = db.getMonthlyIncome(userId, validMonth);
  const expenses = db.listExpenses(userId, { month: validMonth });
  const budgetSummary = checkBudgetsAgent(db, userId, validMonth);
  const overspending = detectOverspendingAgent(db, userId, validMonth);
  const savingTips = generateSavingTipsAgent(db, userId, validMonth);

  const totalSpent = round2(expenses.reduce((s, e) => s + Number(e.amount), 0));
  const netSavings = round2(income - totalSpent);
  const savingsRate = income > 0 ? round1((netSavings / income) * 100) : 0.0;

  const [yearI, monthI] = validMonth.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(yearI, monthI, 0)).getUTCDate();
  const dailyMap = new Map<string, number>();
  for (let d = 1; d <= daysInMonth; d++) {
    dailyMap.set(`${validMonth}-${String(d).padStart(2, '0')}`, 0);
  }
  for (const exp of expenses) {
    if (dailyMap.has(exp.date)) {
      dailyMap.set(exp.date, (dailyMap.get(exp.date) || 0) + Number(exp.amount));
    }
  }

  const dailyTrend = Array.from(dailyMap.entries()).map(([dateStr, amt]) => ({
    date: dateStr,
    day: Number(dateStr.slice(8, 10)),
    amount: round2(amt),
  }));

  const topExpenses = [...expenses].sort((a, b) => Number(b.amount) - Number(a.amount)).slice(0, 5);

  const categoryBreakdown = budgetSummary.categories.map((row) => ({
    ...row,
    share_pct: totalSpent > 0 ? round1((row.spent / totalSpent) * 100) : 0.0,
  }));

  const highestCat = categoryBreakdown.reduce(
    (best, cur) => (cur.spent > best.spent ? cur : best),
    categoryBreakdown[0],
  );

  const insights: string[] = [
    `Total expenditure for ${validMonth} is ₹${fmtCurrency(totalSpent)} across ${expenses.length} transactions.`,
    `Net savings stand at ₹${fmtCurrency(netSavings)} (${savingsRate.toFixed(1)}% of ₹${fmtCurrency(income)} monthly income).`,
  ];

  if (highestCat && highestCat.spent > 0) {
    insights.push(
      `Largest spending category is ${highestCat.category} at ₹${fmtCurrency(highestCat.spent)} (${highestCat.share_pct.toFixed(1)}% of total spend).`,
    );
  }
  if (overspending.alert_count > 0) {
    insights.push(`Budget attention required in: ${overspending.alerts.map((a) => a.category).join(', ')}.`);
  } else {
    insights.push('All spending categories are currently within their monthly budget thresholds.');
  }

  const mdLines = [
    `# SpendWise Monthly Financial Report — ${validMonth}`,
    '',
    '## Summary',
    `- **Monthly Income:** ₹${fmtCurrency(income)}`,
    `- **Total Expenditure:** ₹${fmtCurrency(totalSpent)}`,
    `- **Net Savings:** ₹${fmtCurrency(netSavings)} (${savingsRate.toFixed(1)}%)`,
    `- **Total Budget:** ₹${fmtCurrency(budgetSummary.total_budget)} (${budgetSummary.overall_utilization_pct.toFixed(1)}% used)`,
    '',
    '## Category Breakdown',
    '| Category | Spent | Budget | Remaining | Utilization | Status |',
    '|---|---:|---:|---:|---:|---|',
  ];

  for (const row of categoryBreakdown) {
    mdLines.push(
      `| ${row.category} | ₹${fmtCurrency(row.spent)} | ₹${fmtCurrency(row.budget)} | ₹${fmtCurrency(row.remaining)} | ${row.utilization_pct.toFixed(1)}% | ${row.status} |`,
    );
  }

  mdLines.push('', '## Key Insights');
  for (const ins of insights) {
    mdLines.push(`- ${ins}`);
  }

  mdLines.push('', '## Personalized Saving Tips');
  for (const tip of savingTips.tips) {
    mdLines.push(`- **${tip.title}** (~₹${fmtCurrency(tip.estimated_savings)}/mo): ${tip.rationale}`);
  }

  return {
    agent: 'ReportGeneratorAgent',
    month: validMonth,
    income,
    total_spent: totalSpent,
    net_savings: netSavings,
    savings_rate_pct: savingsRate,
    transaction_count: expenses.length,
    total_budget: budgetSummary.total_budget,
    overall_utilization_pct: budgetSummary.overall_utilization_pct,
    category_breakdown: categoryBreakdown,
    daily_trend: dailyTrend,
    top_expenses: topExpenses,
    alerts: overspending.alerts,
    saving_tips: savingTips.tips,
    potential_monthly_savings: savingTips.potential_monthly_savings,
    insights,
    markdown_report: mdLines.join('\n'),
  };
}

// ── CSV Parser & Bulk Importer ───────────────────────────────────────────────

function parseCsvMatrix(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const clean = csvText.replace(/^\uFEFF/, '');
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  return rows;
}

export async function processCsvRecords(db: SpendWiseNodeDB, userId: number, csvText: string) {
  if (!csvText || !csvText.trim()) {
    throw new AppError('Uploaded CSV file is empty.', 400);
  }
  if (csvText.length > 2_000_000) {
    throw new AppError('CSV file exceeds maximum allowed size (2 MB).', 400);
  }

  const matrix = parseCsvMatrix(csvText);
  if (matrix.length < 2) {
    throw new AppError('CSV must contain a header row and at least one expense row.', 400);
  }

  const headers = matrix[0].map((h) => h.trim().toLowerCase());
  const dataRows = matrix.slice(1);
  if (dataRows.length > 1000) {
    throw new AppError('CSV exceeds maximum 1,000 rows per upload.', 400);
  }

  const headerSet = new Set(headers);
  const requiredCols = ['date', 'description', 'amount'];
  const missing = requiredCols.filter((c) => !headerSet.has(c));
  if (missing.length > 0) {
    throw new AppError(
      `CSV is missing required columns: ${missing.join(', ')}. Expected at least: date, description, amount.`,
      400,
    );
  }

  const inserted: ExpenseRecord[] = [];
  const errors: Array<{ row: number; error: string }> = [];
  let autoCategorizedCount = 0;

  for (let i = 0; i < dataRows.length; i++) {
    const rawCells = dataRows[i];
    const rowNum = i + 2;
    const record: Record<string, string> = {};
    headers.forEach((h, idx) => {
      record[h] = (rawCells[idx] ?? '').trim();
    });

    try {
      const dateVal = validateDate(record.date || '');
      const descVal = (record.description || '').trim();
      const merchantVal = (record.merchant || '').trim();
      const rawAmt = (record.amount || '').replace(/[₹$,]/g, '').trim();
      const amtVal = validateAmount(rawAmt);

      const rawCat = (record.category || '').trim();
      const normalizedCat = rawCat ? rawCat.charAt(0).toUpperCase() + rawCat.slice(1).toLowerCase() : '';

      let finalCat: CategoryName;
      if ((CATEGORIES as readonly string[]).includes(normalizedCat)) {
        finalCat = normalizedCat as CategoryName;
      } else {
        const catRes = await categorizeExpenseAgent({
          description: descVal,
          merchant: merchantVal,
          amount: amtVal,
          useOllama: false,
        });
        finalCat = catRes.category;
        autoCategorizedCount += 1;
      }

      const saved = db.addExpense({
        userId,
        dateStr: dateVal,
        description: descVal,
        amount: amtVal,
        category: finalCat,
        merchant: merchantVal,
        source: 'csv',
      });
      inserted.push(saved);
    } catch (err) {
      errors.push({
        row: rowNum,
        error: err instanceof Error ? err.message : 'Invalid row.',
      });
    }
  }

  return {
    inserted_count: inserted.length,
    auto_categorized_count: autoCategorizedCount,
    error_count: errors.length,
    errors: errors.slice(0, 20),
    inserted: inserted.slice(0, 25),
  };
}

// ── Central Orchestrator ─────────────────────────────────────────────────────

function extractMonthFromQuery(query: string, defaultMonth: string): string {
  const match = query.match(/\b(20\d{2}-(?:0[1-9]|1[0-2]))\b/);
  return validateMonth(match ? match[1] : defaultMonth);
}

function selectToolsForQuery(query: string): string[] {
  const q = query.toLowerCase();
  const selected: string[] = [];

  if (['categorize', 'classify', 'which category', 'what category'].some((k) => q.includes(k))) {
    selected.push('categorize_expense');
  }
  if (['budget', 'limit', 'remaining', 'how much left', 'on track', 'spending'].some((k) => q.includes(k))) {
    selected.push('check_budgets');
  }
  if (['overspend', 'over budget', 'alert', 'risk', 'exceed', 'warning', 'danger'].some((k) => q.includes(k))) {
    selected.push('detect_overspending');
  }
  if (['save', 'saving', 'tip', 'recommend', 'reduce', 'cut', 'advice'].some((k) => q.includes(k))) {
    selected.push('generate_saving_tips');
  }
  if (['report', 'summary', 'overview', 'breakdown', 'income', 'total', 'month'].some((k) => q.includes(k))) {
    selected.push('generate_monthly_report');
  }
  if (['transaction', 'expense', 'merchant', 'highest', 'largest', 'biggest', 'recent', 'list'].some((k) => q.includes(k))) {
    selected.push('query_expenses');
  }

  if (selected.length === 0) {
    return ['check_budgets', 'detect_overspending', 'generate_saving_tips'];
  }
  return Array.from(new Set(selected));
}

function extractExpenseCandidate(query: string): { description: string; amount: number | null } {
  const amtMatch = query.match(/[₹$]?\s*(\d+(?:\.\d{1,2})?)/);
  const amount = amtMatch ? Number(amtMatch[1]) : null;
  const quoted = query.match(/['"]([^'"]+)['"]/);
  if (quoted) {
    return { description: quoted[1], amount };
  }
  const cleaned = query.replace(/^(please\s+)?(categorize|classify)\s+/i, '').trim();
  return { description: cleaned || query, amount };
}

export class SpendWiseNodeOrchestrator {
  private db: SpendWiseNodeDB;

  constructor(db: SpendWiseNodeDB) {
    this.db = db;
  }

  async invoke(userId: number, query: string, month?: string) {
    if (!query || !query.trim()) {
      throw new AppError('Please enter a question for the SpendWise assistant.', 400);
    }

    const cleanQuery = query.trim();
    const targetMonth = extractMonthFromQuery(cleanQuery, month || currentMonthStr());
    const selectedTools = selectToolsForQuery(cleanQuery);
    const toolOutputs: Record<string, unknown> = {};

    const qLower = cleanQuery.toLowerCase();
    const catFilter = CATEGORIES.find((c) => qLower.includes(c.toLowerCase()));

    for (const toolName of selectedTools) {
      if (toolName === 'categorize_expense') {
        const { description, amount } = extractExpenseCandidate(cleanQuery);
        toolOutputs.categorize_expense = await categorizeExpenseAgent({
          description,
          amount,
          useOllama: true,
        });
      } else if (toolName === 'check_budgets') {
        toolOutputs.check_budgets = checkBudgetsAgent(this.db, userId, targetMonth);
      } else if (toolName === 'detect_overspending') {
        toolOutputs.detect_overspending = detectOverspendingAgent(this.db, userId, targetMonth);
      } else if (toolName === 'generate_saving_tips') {
        toolOutputs.generate_saving_tips = generateSavingTipsAgent(this.db, userId, targetMonth);
      } else if (toolName === 'generate_monthly_report') {
        toolOutputs.generate_monthly_report = generateMonthlyReportAgent(this.db, userId, targetMonth);
      } else if (toolName === 'query_expenses') {
        const rows = this.db.listExpenses(this.db ? userId : userId, {
          month: targetMonth,
          category: catFilter,
        });
        const total = round2(rows.reduce((s, r) => s + Number(r.amount), 0));
        const topExpenses = [...rows].sort((a, b) => Number(b.amount) - Number(a.amount)).slice(0, 5);
        toolOutputs.query_expenses = {
          month: targetMonth,
          category_filter: catFilter || 'All',
          count: rows.length,
          total_amount: total,
          top_expenses: topExpenses,
        };
      }
    }

    const groundedFallback = this.formatGroundedResponse(targetMonth, toolOutputs);
    const ollamaStatus = await checkOllamaStatus(600);
    let response = groundedFallback;
    let ollamaUsed = false;

    if (ollamaStatus.available) {
      const compactOutputs: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(toolOutputs)) {
        if (v && typeof v === 'object') {
          const clone: Record<string, unknown> = {};
          for (const [ik, iv] of Object.entries(v as Record<string, unknown>)) {
            if (ik !== 'markdown_report' && ik !== 'daily_trend') {
              clone[ik] = iv;
            }
          }
          compactOutputs[k] = clone;
        } else {
          compactOutputs[k] = v;
        }
      }

      const llmAnswer = await ollamaChat(
        [
          {
            role: 'system',
            content:
              'You are SpendWise, a precise personal finance AI assistant. Answer the user question using ONLY the verified SQLite calculation JSON provided below (all amounts are in Indian Rupees INR / ₹). Do NOT invent or alter any rupee amounts or percentages.',
          },
          {
            role: 'user',
            content:
              `User question: ${cleanQuery}\nTarget month: ${targetMonth}\n` +
              `Verified SQLite Tool Outputs:\n${JSON.stringify(compactOutputs, null, 2)}`,
          },
        ],
        0.1,
        14000,
      );

      if (llmAnswer) {
        response = llmAnswer;
        ollamaUsed = true;
      }
    }

    return {
      month: targetMonth,
      query: cleanQuery,
      selected_tools: selectedTools,
      tool_outputs: toolOutputs,
      response,
      engine: 'node-state-graph',
      ollama_used: ollamaUsed,
    };
  }

  private formatGroundedResponse(month: string, outputs: Record<string, unknown>): string {
    const sections: string[] = [];

    if (outputs.categorize_expense) {
      const cat = outputs.categorize_expense as Awaited<ReturnType<typeof categorizeExpenseAgent>>;
      sections.push(
        `**Expense Categorizer Agent:** Classified "${cat.description}" as **${cat.category}** (confidence ${Math.round(cat.confidence * 100)}%, method: ${cat.method}).`,
      );
    }

    if (outputs.generate_monthly_report) {
      const rep = outputs.generate_monthly_report as ReturnType<typeof generateMonthlyReportAgent>;
      sections.push(
        `**Monthly Overview (${month}):**\n` +
          `- Income: **₹${fmtCurrency(rep.income)}**\n` +
          `- Total Expenditure: **₹${fmtCurrency(rep.total_spent)}** across ${rep.transaction_count} transactions\n` +
          `- Net Savings: **₹${fmtCurrency(rep.net_savings)}** (${rep.savings_rate_pct.toFixed(1)}% savings rate)\n` +
          `- Overall Budget Used: **${rep.overall_utilization_pct.toFixed(1)}%** of ₹${fmtCurrency(rep.total_budget)}`,
      );
    } else if (outputs.check_budgets) {
      const bud = outputs.check_budgets as ReturnType<typeof checkBudgetsAgent>;
      const lines = [
        `**Budget Status (${month}):** Spent **₹${fmtCurrency(bud.total_spent)}** of **₹${fmtCurrency(bud.total_budget)}** (${bud.overall_utilization_pct.toFixed(1)}% used, **₹${fmtCurrency(bud.total_remaining)}** remaining):`,
      ];
      for (const row of bud.categories) {
        lines.push(
          `- **${row.category}**: ₹${fmtCurrency(row.spent)} / ₹${fmtCurrency(row.budget)} (${row.utilization_pct.toFixed(1)}% — ${row.status})`,
        );
      }
      sections.push(lines.join('\n'));
    }

    if (outputs.detect_overspending) {
      const ov = outputs.detect_overspending as ReturnType<typeof detectOverspendingAgent>;
      if (ov.alert_count === 0) {
        sections.push(
          `**Overspending Alerts (${month}):** No categories are currently over or at risk (>= 80%) of their budget.`,
        );
      } else {
        const lines = [`**Overspending Alerts (${month} — ${ov.alert_count} flagged):**`];
        for (const alert of ov.alerts) {
          lines.push(`- **${alert.status} — ${alert.category}**: ${alert.message}`);
        }
        sections.push(lines.join('\n'));
      }
    }

    if (outputs.query_expenses) {
      const qe = outputs.query_expenses as {
        category_filter: string;
        count: number;
        total_amount: number;
        top_expenses: ExpenseRecord[];
      };
      const lines = [
        `**Expense Records (${month}, Category: ${qe.category_filter}):** ${qe.count} transactions totaling **₹${fmtCurrency(qe.total_amount)}**.`,
      ];
      for (const item of qe.top_expenses) {
        lines.push(`- ${item.date} · ${item.description} (${item.category}): **₹${fmtCurrency(Number(item.amount))}**`);
      }
      sections.push(lines.join('\n'));
    }

    if (outputs.generate_saving_tips) {
      const st = outputs.generate_saving_tips as ReturnType<typeof generateSavingTipsAgent>;
      const lines = [
        `**Saving Recommendations (Potential: ~₹${fmtCurrency(st.potential_monthly_savings)}/mo):**`,
      ];
      for (const tip of st.tips) {
        lines.push(`- **${tip.title}** (~₹${fmtCurrency(tip.estimated_savings)}): ${tip.rationale}`);
      }
      sections.push(lines.join('\n'));
    }

    return sections.join('\n\n');
  }
}
