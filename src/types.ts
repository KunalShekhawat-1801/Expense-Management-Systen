export type CategoryName =
  | 'Food'
  | 'Travel'
  | 'Shopping'
  | 'Education'
  | 'Entertainment'
  | 'Others';

export interface User {
  id: number;
  name: string;
  email: string;
  is_demo: boolean;
  created_at: string;
}

export interface Expense {
  id: number;
  date: string;
  month: string;
  description: string;
  merchant: string;
  category: CategoryName;
  amount: number;
  source: string;
  created_at: string;
}

export interface CategoryBreakdownRow {
  category: CategoryName;
  budget: number;
  spent: number;
  remaining: number;
  utilization_pct: number;
  transactions: number;
  status: 'Nominal' | 'At Risk' | 'Exceeded';
  share_pct: number;
}

export interface DailyTrendPoint {
  date: string;
  day: number;
  amount: number;
}

export interface OverspendingAlert {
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
}

export interface SavingTip {
  title: string;
  category: string;
  estimated_savings: number;
  rationale: string;
}

export interface MonthlyReport {
  month: string;
  income: number;
  total_spent: number;
  net_savings: number;
  savings_rate_pct: number;
  transaction_count: number;
  total_budget: number;
  overall_utilization_pct: number;
  category_breakdown: CategoryBreakdownRow[];
  daily_trend: DailyTrendPoint[];
  top_expenses: Expense[];
  alerts: OverspendingAlert[];
  saving_tips: SavingTip[];
  potential_monthly_savings: number;
  insights: string[];
  markdown_report: string;
}

export interface OllamaStatus {
  available: boolean;
  base_url: string;
  configured_model: string;
  models: string[];
}

export interface DashboardPayload {
  user: User;
  month: string;
  categories: CategoryName[];
  budgets: Record<CategoryName, number>;
  report: MonthlyReport;
  expenses: Expense[];
  ollama: OllamaStatus;
}

export interface ChatMessage {
  id?: number;
  role: 'user' | 'assistant';
  content: string;
  tools_used: string[];
  created_at?: string;
  engine?: string;
  ollama_used?: boolean;
}
