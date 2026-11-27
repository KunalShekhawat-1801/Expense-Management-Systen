import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CATEGORIES,
  DEFAULT_BUDGETS,
  DEFAULT_MONTHLY_INCOME,
  getSampleExpenses,
  type CategoryName,
} from './constants.ts';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export class AppError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
  }
}

export interface UserRecord {
  id: number;
  name: string;
  email: string;
  is_demo: boolean;
  created_at: string;
}

export interface ExpenseRecord {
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

export interface ChatMessageRecord {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  tools_used: string[];
  created_at: string;
}

function utcNowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
}

export function currentMonthStr(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function validateMonth(month: string): string {
  const cleaned = (month || '').trim();
  if (!MONTH_RE.test(cleaned)) {
    throw new AppError('Month must be in YYYY-MM format.', 400);
  }
  return cleaned;
}

export function validateDate(dateStr: string): string {
  const cleaned = (dateStr || '').trim();
  if (!DATE_RE.test(cleaned)) {
    throw new AppError('Date must be in YYYY-MM-DD format.', 400);
  }
  const [y, m, d] = cleaned.split('-').map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  if (
    parsed.getUTCFullYear() !== y ||
    parsed.getUTCMonth() !== m - 1 ||
    parsed.getUTCDate() !== d
  ) {
    throw new AppError('Date is not a valid calendar date.', 400);
  }
  return cleaned;
}

export function validateAmount(amount: unknown): number {
  const val = typeof amount === 'number' ? amount : Number(amount);
  if (!Number.isFinite(val) || val <= 0 || val >= 1_000_000_000) {
    throw new AppError('Amount must be greater than 0 and less than 1,000,000,000.', 400);
  }
  return Math.round(val * 100) / 100;
}

export function validateNonNegativeAmount(amount: unknown): number {
  const val = typeof amount === 'number' ? amount : Number(amount);
  if (!Number.isFinite(val) || val < 0 || val >= 1_000_000_000) {
    throw new AppError('Amount must be 0 or greater.', 400);
  }
  return Math.round(val * 100) / 100;
}

export function hashPassword(password: string): string {
  if (!password || password.length < 6) {
    throw new AppError('Password must be at least 6 characters long.', 400);
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const [scheme, salt, hexDigest] = parts;

    if (scheme === 'scrypt') {
      const candidate = crypto.scryptSync(password, salt, 64);
      const expected = Buffer.from(hexDigest, 'hex');
      if (candidate.length !== expected.length) return false;
      return crypto.timingSafeEqual(candidate, expected);
    }

    // Backwards-compatible verification for existing Python pbkdf2_sha256 records in spendwise.db
    if (scheme === 'pbkdf2_sha256') {
      const candidate = crypto.pbkdf2Sync(password, salt, 120_000, 32, 'sha256');
      const expected = Buffer.from(hexDigest, 'hex');
      if (candidate.length !== expected.length) return false;
      return crypto.timingSafeEqual(candidate, expected);
    }

    return false;
  } catch {
    return false;
  }
}

export class SpendWiseNodeDB {
  private db: DatabaseSync;

  constructor(dbPath?: string) {
    const resolved = dbPath || process.env.SPENDWISE_DB_PATH || path.resolve(process.cwd(), 'spendwise.db');
    if (resolved !== ':memory:') {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
    }
    this.db = new DatabaseSync(resolved);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  close(): void {
    this.db.close();
  }

  ping(): boolean {
    const row = this.db.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
    return row?.ok === 1;
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS monthly_incomes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        month TEXT NOT NULL,
        amount REAL NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, month),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS budgets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        month TEXT NOT NULL,
        category TEXT NOT NULL,
        limit_amount REAL NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, month, category),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        month TEXT NOT NULL,
        description TEXT NOT NULL,
        merchant TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL,
        amount REAL NOT NULL,
        source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_expenses_user_month
      ON expenses(user_id, month);

      CREATE TABLE IF NOT EXISTS chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        tools_used TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
    `);
  }

  // ── Authentication & Sessions ──────────────────────────────────────────────

  registerUser(name: string, email: string, password: string, seedSample = false): { user: UserRecord; token: string } {
    const cleanName = (name || '').trim();
    const cleanEmail = (email || '').trim().toLowerCase();

    if (cleanName.length < 2) {
      throw new AppError('Full name must be at least 2 characters.', 400);
    }
    if (cleanName.length > 120) {
      throw new AppError('Full name must be 120 characters or fewer.', 400);
    }
    if (!EMAIL_RE.test(cleanEmail)) {
      throw new AppError('Please provide a valid email address.', 400);
    }

    const pwHash = hashPassword(password);
    const now = utcNowIso();

    const existing = this.db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail) as
      | { id: number }
      | undefined;
    if (existing) {
      throw new AppError('An account with this email already exists.', 409);
    }

    const insertRes = this.db
      .prepare('INSERT INTO users (name, email, password_hash, is_demo, created_at) VALUES (?, ?, ?, 0, ?)')
      .run(cleanName, cleanEmail, pwHash, now);

    const userId = Number(insertRes.lastInsertRowid);
    const month = currentMonthStr();
    this.ensureMonthDefaults(userId, month);
    if (seedSample) {
      this.seedSampleDataForUser(userId, month);
    }

    const token = this.createSession(userId);
    const user = this.getUserById(userId);
    if (!user) {
      throw new AppError('Failed to load newly registered account.', 500);
    }
    return { user, token };
  }

  loginUser(email: string, password: string): { user: UserRecord; token: string } {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !password) {
      throw new AppError('Email and password are required.', 400);
    }

    const row = this.db
      .prepare('SELECT id, name, email, password_hash, is_demo, created_at FROM users WHERE email = ?')
      .get(cleanEmail) as
      | {
          id: number;
          name: string;
          email: string;
          password_hash: string;
          is_demo: number;
          created_at: string;
        }
      | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      throw new AppError('Invalid email or password.', 401);
    }

    const userId = Number(row.id);
    const token = this.createSession(userId);
    return {
      user: {
        id: userId,
        name: row.name,
        email: row.email,
        is_demo: Boolean(row.is_demo),
        created_at: row.created_at,
      },
      token,
    };
  }

  getOrCreateDemoSession(): { user: UserRecord; token: string } {
    const demoEmail = 'demo@spendwise.local';
    const now = utcNowIso();
    const month = currentMonthStr();

    const row = this.db
      .prepare('SELECT id, name, email, is_demo, created_at FROM users WHERE email = ?')
      .get(demoEmail) as { id: number } | undefined;

    let userId: number;
    let needsSeed = false;

    if (!row) {
      const pwHash = hashPassword(crypto.randomBytes(24).toString('base64url'));
      const res = this.db
        .prepare('INSERT INTO users (name, email, password_hash, is_demo, created_at) VALUES (?, ?, ?, 1, ?)')
        .run('Alex Morgan (Demo)', demoEmail, pwHash, now);
      userId = Number(res.lastInsertRowid);
      needsSeed = true;
    } else {
      userId = Number(row.id);
      const countRow = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM expenses WHERE user_id = ? AND month = ?')
        .get(userId, month) as { cnt: number };
      needsSeed = countRow.cnt === 0;
    }

    this.ensureMonthDefaults(userId, month);
    if (needsSeed) {
      this.seedSampleDataForUser(userId, month);
    }

    const token = this.createSession(userId);
    const user = this.getUserById(userId);
    if (!user) {
      throw new AppError('Failed to initialize demo session.', 500);
    }
    return { user, token };
  }

  createSession(userId: number): string {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date();
    const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    this.db
      .prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(
        token,
        userId,
        now.toISOString().replace(/\.\d{3}Z$/, '+00:00'),
        expires.toISOString().replace(/\.\d{3}Z$/, '+00:00'),
      );
    return token;
  }

  verifySession(token: string): UserRecord | null {
    if (!token) return null;
    const nowIso = utcNowIso();
    const row = this.db
      .prepare(
        `
        SELECT u.id, u.name, u.email, u.is_demo, u.created_at, s.expires_at
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token = ?
        `,
      )
      .get(token) as
      | {
          id: number;
          name: string;
          email: string;
          is_demo: number;
          created_at: string;
          expires_at: string;
        }
      | undefined;

    if (!row) return null;
    if (row.expires_at < nowIso) {
      this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }

    return {
      id: Number(row.id),
      name: row.name,
      email: row.email,
      is_demo: Boolean(row.is_demo),
      created_at: row.created_at,
    };
  }

  deleteSession(token: string): void {
    if (!token) return;
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  getUserById(userId: number): UserRecord | null {
    const row = this.db
      .prepare('SELECT id, name, email, is_demo, created_at FROM users WHERE id = ?')
      .get(userId) as
      | {
          id: number;
          name: string;
          email: string;
          is_demo: number;
          created_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      id: Number(row.id),
      name: row.name,
      email: row.email,
      is_demo: Boolean(row.is_demo),
      created_at: row.created_at,
    };
  }

  // ── Defaults & Sample Seeding ──────────────────────────────────────────────

  ensureMonthDefaults(userId: number, month: string): void {
    const validMonth = validateMonth(month);
    const now = utcNowIso();

    const inc = this.db
      .prepare('SELECT amount FROM monthly_incomes WHERE user_id = ? AND month = ?')
      .get(userId, validMonth);
    if (!inc) {
      this.db
        .prepare('INSERT INTO monthly_incomes (user_id, month, amount, updated_at) VALUES (?, ?, ?, ?)')
        .run(userId, validMonth, DEFAULT_MONTHLY_INCOME, now);
    }

    const checkBudgetStmt = this.db.prepare(
      'SELECT id FROM budgets WHERE user_id = ? AND month = ? AND category = ?',
    );
    const insertBudgetStmt = this.db.prepare(
      'INSERT INTO budgets (user_id, month, category, limit_amount, updated_at) VALUES (?, ?, ?, ?, ?)',
    );

    for (const cat of CATEGORIES) {
      const existing = checkBudgetStmt.get(userId, validMonth, cat);
      if (!existing) {
        insertBudgetStmt.run(userId, validMonth, cat, DEFAULT_BUDGETS[cat], now);
      }
    }
  }

  seedSampleDataForUser(userId: number, month: string): number {
    const validMonth = validateMonth(month);
    this.ensureMonthDefaults(userId, validMonth);
    const now = utcNowIso();
    const records = getSampleExpenses(validMonth);

    const insertStmt = this.db.prepare(`
      INSERT INTO expenses (user_id, date, month, description, merchant, category, amount, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'sample', ?)
    `);

    for (const item of records) {
      insertStmt.run(
        userId,
        item.date,
        validMonth,
        item.description,
        item.merchant,
        item.category,
        item.amount,
        now,
      );
    }
    return records.length;
  }

  // ── Income & Budgets ───────────────────────────────────────────────────────

  getMonthlyIncome(userId: number, month: string): number {
    const validMonth = validateMonth(month);
    this.ensureMonthDefaults(userId, validMonth);
    const row = this.db
      .prepare('SELECT amount FROM monthly_incomes WHERE user_id = ? AND month = ?')
      .get(userId, validMonth) as { amount: number } | undefined;
    return row ? Math.round(Number(row.amount) * 100) / 100 : 0;
  }

  setMonthlyIncome(userId: number, month: string, amount: unknown): number {
    const validMonth = validateMonth(month);
    const validAmount = validateNonNegativeAmount(amount);
    const now = utcNowIso();
    this.db
      .prepare(
        `
        INSERT INTO monthly_incomes (user_id, month, amount, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, month) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at
        `,
      )
      .run(userId, validMonth, validAmount, now);
    return validAmount;
  }

  getBudgets(userId: number, month: string): Record<CategoryName, number> {
    const validMonth = validateMonth(month);
    this.ensureMonthDefaults(userId, validMonth);
    const rows = this.db
      .prepare('SELECT category, limit_amount FROM budgets WHERE user_id = ? AND month = ?')
      .all(userId, validMonth) as Array<{ category: string; limit_amount: number }>;

    const result: Record<CategoryName, number> = { ...DEFAULT_BUDGETS };
    for (const r of rows) {
      if ((CATEGORIES as readonly string[]).includes(r.category)) {
        result[r.category as CategoryName] = Math.round(Number(r.limit_amount) * 100) / 100;
      }
    }
    return result;
  }

  setBudgets(userId: number, month: string, budgetsMap: Record<string, unknown>): Record<CategoryName, number> {
    const validMonth = validateMonth(month);
    this.ensureMonthDefaults(userId, validMonth);
    const now = utcNowIso();
    const upsertStmt = this.db.prepare(`
      INSERT INTO budgets (user_id, month, category, limit_amount, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, month, category) DO UPDATE SET limit_amount = excluded.limit_amount, updated_at = excluded.updated_at
    `);

    for (const cat of CATEGORIES) {
      if (Object.prototype.hasOwnProperty.call(budgetsMap, cat)) {
        const val = validateNonNegativeAmount(budgetsMap[cat]);
        upsertStmt.run(userId, validMonth, cat, val, now);
      }
    }
    return this.getBudgets(userId, validMonth);
  }

  // ── Expenses ───────────────────────────────────────────────────────────────

  addExpense(params: {
    userId: number;
    dateStr: string;
    description: string;
    amount: unknown;
    category: string;
    merchant?: string;
    source?: string;
  }): ExpenseRecord {
    const validDate = validateDate(params.dateStr);
    const validMonth = validDate.slice(0, 7);
    let cleanDesc = (params.description || '').trim();
    if (!cleanDesc) {
      throw new AppError('Expense description cannot be empty.', 400);
    }
    if (cleanDesc.length > 240) {
      cleanDesc = cleanDesc.slice(0, 240);
    }
    const cleanMerchant = (params.merchant || '').trim().slice(0, 120);
    const validAmount = validateAmount(params.amount);

    if (!(CATEGORIES as readonly string[]).includes(params.category)) {
      throw new AppError(`Category must be one of: ${CATEGORIES.join(', ')}`, 400);
    }

    const now = utcNowIso();
    this.ensureMonthDefaults(params.userId, validMonth);

    const res = this.db
      .prepare(
        `
        INSERT INTO expenses (user_id, date, month, description, merchant, category, amount, source, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        params.userId,
        validDate,
        validMonth,
        cleanDesc,
        cleanMerchant,
        params.category,
        validAmount,
        params.source || 'manual',
        now,
      );

    const row = this.db
      .prepare(
        'SELECT id, date, month, description, merchant, category, amount, source, created_at FROM expenses WHERE id = ?',
      )
      .get(Number(res.lastInsertRowid)) as unknown as ExpenseRecord;

    return {
      ...row,
      id: Number(row.id),
      amount: Number(row.amount),
    };
  }

  listExpenses(
    userId: number,
    options?: { month?: string; category?: string; search?: string },
  ): ExpenseRecord[] {
    let query =
      'SELECT id, date, month, description, merchant, category, amount, source, created_at FROM expenses WHERE user_id = ?';
    const params: Array<string | number> = [userId];

    if (options?.month) {
      query += ' AND month = ?';
      params.push(validateMonth(options.month));
    }
    if (options?.category && options.category !== 'All') {
      if (!(CATEGORIES as readonly string[]).includes(options.category)) {
        throw new AppError(`Invalid category filter: ${options.category}`, 400);
      }
      query += ' AND category = ?';
      params.push(options.category);
    }
    if (options?.search && options.search.trim()) {
      const term = `%${options.search.trim()}%`;
      query += ' AND (description LIKE ? OR merchant LIKE ?)';
      params.push(term, term);
    }

    query += ' ORDER BY date DESC, id DESC';
    const rows = this.db.prepare(query).all(...params) as unknown as ExpenseRecord[];
    return rows.map((r) => ({
      ...r,
      id: Number(r.id),
      amount: Number(r.amount),
    }));
  }

  deleteExpense(userId: number, expenseId: number): boolean {
    const res = this.db.prepare('DELETE FROM expenses WHERE id = ? AND user_id = ?').run(expenseId, userId);
    return Number(res.changes) > 0;
  }

  // ── Chat History ───────────────────────────────────────────────────────────

  addChatMessage(
    userId: number,
    role: 'user' | 'assistant',
    content: string,
    toolsUsed: string[] = [],
  ): ChatMessageRecord {
    const now = utcNowIso();
    const toolsJson = JSON.stringify(toolsUsed);
    const res = this.db
      .prepare('INSERT INTO chat_messages (user_id, role, content, tools_used, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(userId, role, content, toolsJson, now);
    return {
      id: Number(res.lastInsertRowid),
      role,
      content,
      tools_used: toolsUsed,
      created_at: now,
    };
  }

  listChatMessages(userId: number, limit = 60): ChatMessageRecord[] {
    const rows = this.db
      .prepare('SELECT id, role, content, tools_used, created_at FROM chat_messages WHERE user_id = ? ORDER BY id ASC LIMIT ?')
      .all(userId, limit) as Array<{
      id: number;
      role: 'user' | 'assistant';
      content: string;
      tools_used: string;
      created_at: string;
    }>;

    return rows.map((r) => {
      let parsedTools: string[] = [];
      try {
        parsedTools = JSON.parse(r.tools_used || '[]');
      } catch {
        parsedTools = [];
      }
      return {
        id: Number(r.id),
        role: r.role,
        content: r.content,
        tools_used: Array.isArray(parsedTools) ? parsedTools : [],
        created_at: r.created_at,
      };
    });
  }
}
