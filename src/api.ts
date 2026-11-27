import type {
  CategoryName,
  ChatMessage,
  DashboardPayload,
  Expense,
  MonthlyReport,
  User,
} from './types';

// Session token kept strictly in JS memory (never persisted in localStorage/sessionStorage)
let inMemoryToken = '';

export function setAuthToken(token: string) {
  inMemoryToken = token;
}

export function getAuthToken(): string {
  return inMemoryToken;
}

async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const res = await fetch(path, { ...options, headers });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error('Unexpected response from server.');
  }

  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${res.status})`);
  }
  return data as T;
}

export async function registerUser(payload: {
  name: string;
  email: string;
  password: string;
  seedSample: boolean;
}): Promise<{ user: User; token: string }> {
  return apiRequest('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function loginUser(payload: {
  email: string;
  password: string;
}): Promise<{ user: User; token: string }> {
  return apiRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function demoLogin(): Promise<{ user: User; token: string }> {
  return apiRequest('/api/auth/demo', { method: 'POST' });
}

export async function logoutUser(): Promise<void> {
  if (!inMemoryToken) return;
  await apiRequest('/api/auth/logout', { method: 'POST' });
  inMemoryToken = '';
}

export async function fetchDashboard(month: string): Promise<DashboardPayload> {
  return apiRequest(`/api/dashboard?month=${encodeURIComponent(month)}`);
}

export async function previewCategory(payload: {
  description: string;
  merchant: string;
  amount?: number;
}): Promise<{ category: CategoryName; confidence: number; method: string }> {
  return apiRequest('/api/expenses/categorize-preview', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function addExpense(payload: {
  date: string;
  description: string;
  merchant: string;
  amount: number;
  category: string;
}): Promise<{ expense: Expense }> {
  return apiRequest('/api/expenses', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteExpense(expenseId: number): Promise<void> {
  await apiRequest(`/api/expenses/${expenseId}`, { method: 'DELETE' });
}

export async function uploadCsv(csvText: string): Promise<{
  inserted_count: number;
  auto_categorized_count: number;
  error_count: number;
  errors: Array<{ row: number; error: string }>;
}> {
  return apiRequest('/api/expenses/upload-csv', {
    method: 'POST',
    body: JSON.stringify({ csvText }),
  });
}

export async function seedSampleExpenses(month: string): Promise<{ seeded_count: number }> {
  return apiRequest('/api/expenses/seed-sample', {
    method: 'POST',
    body: JSON.stringify({ month }),
  });
}

export async function updateIncome(month: string, amount: number): Promise<{ income: number }> {
  return apiRequest('/api/income', {
    method: 'PUT',
    body: JSON.stringify({ month, amount }),
  });
}

export async function updateBudgets(
  month: string,
  budgets: Record<CategoryName, number>,
): Promise<{ budgets: Record<CategoryName, number> }> {
  return apiRequest('/api/budgets', {
    method: 'PUT',
    body: JSON.stringify({ month, budgets }),
  });
}

export async function fetchReport(month: string): Promise<MonthlyReport> {
  return apiRequest(`/api/report?month=${encodeURIComponent(month)}`);
}

export async function fetchChatHistory(): Promise<{ messages: ChatMessage[] }> {
  return apiRequest('/api/chat/history');
}

export async function sendChatMessage(
  month: string,
  query: string,
): Promise<{
  month: string;
  query: string;
  selected_tools: string[];
  response: string;
  engine: string;
  ollama_used: boolean;
}> {
  return apiRequest('/api/chat', {
    method: 'POST',
    body: JSON.stringify({ month, query }),
  });
}
