import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  categorizeExpenseAgent,
  generateMonthlyReportAgent,
  processCsvRecords,
  SpendWiseNodeOrchestrator,
} from './server/agents.ts';
import { CATEGORIES } from './server/constants.ts';
import { AppError, currentMonthStr, SpendWiseNodeDB, validateMonth } from './server/db.ts';
import { checkOllamaStatus } from './server/ollamaClient.ts';

const PORT = Number(process.env.PORT || 3000);
const WORKSPACE_ROOT = process.cwd();

const db = new SpendWiseNodeDB();
const orchestrator = new SpendWiseNodeOrchestrator(db);

function extractBearerToken(req: Request): string {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return '';
}

function requireUser(req: Request) {
  const token = extractBearerToken(req);
  const user = db.verifySession(token);
  if (!user) {
    throw new AppError('Authentication required. Please sign in again.', 401);
  }
  return { user, token };
}

function handleError(res: Response, err: unknown) {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  const message = err instanceof Error ? err.message : 'Internal server error.';
  res.status(500).json({ error: message });
}

export async function createSpendWiseApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // ── Health Check ───────────────────────────────────────────────────────────
  app.get('/api/health', (_req, res) => {
    try {
      const dbOk = db.ping();
      res.json({ ok: dbOk, runtime: 'node', sqlite: dbOk });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ── Auth Routes ────────────────────────────────────────────────────────────
  app.post('/api/auth/register', (req, res) => {
    try {
      const { name, email, password, seedSample } = req.body ?? {};
      const data = db.registerUser(
        String(name ?? ''),
        String(email ?? ''),
        String(password ?? ''),
        Boolean(seedSample),
      );
      res.status(201).json(data);
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const { email, password } = req.body ?? {};
      const data = db.loginUser(String(email ?? ''), String(password ?? ''));
      res.json(data);
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/auth/demo', (_req, res) => {
    try {
      const data = db.getOrCreateDemoSession();
      res.json(data);
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    try {
      const token = extractBearerToken(req);
      db.deleteSession(token);
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.get('/api/auth/me', (req, res) => {
    try {
      const { user } = requireUser(req);
      res.json({ user });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ── Dashboard & Analytics Routes ───────────────────────────────────────────
  app.get('/api/dashboard', async (req, res) => {
    try {
      const { user } = requireUser(req);
      const rawMonth = typeof req.query.month === 'string' && req.query.month ? req.query.month : currentMonthStr();
      const month = validateMonth(rawMonth);

      const report = generateMonthlyReportAgent(db, user.id, month);
      const expenses = db.listExpenses(user.id, { month });
      const budgets = db.getBudgets(user.id, month);
      const ollama = await checkOllamaStatus(500);

      res.json({
        user,
        month,
        categories: [...CATEGORIES],
        budgets,
        report,
        expenses,
        ollama,
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.get('/api/report', (req, res) => {
    try {
      const { user } = requireUser(req);
      const rawMonth = typeof req.query.month === 'string' && req.query.month ? req.query.month : currentMonthStr();
      const month = validateMonth(rawMonth);
      const report = generateMonthlyReportAgent(db, user.id, month);
      res.json(report);
    } catch (err) {
      handleError(res, err);
    }
  });

  // ── Expense & CSV Routes ───────────────────────────────────────────────────
  app.post('/api/expenses/categorize-preview', async (req, res) => {
    try {
      const { description, merchant, amount } = req.body ?? {};
      const data = await categorizeExpenseAgent({
        description: String(description ?? ''),
        merchant: String(merchant ?? ''),
        amount: typeof amount === 'number' ? amount : null,
        useOllama: false,
      });
      res.json(data);
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/expenses', async (req, res) => {
    try {
      const { user } = requireUser(req);
      const { date, description, merchant, amount, category } = req.body ?? {};
      const descStr = String(description ?? '');
      const merchStr = String(merchant ?? '');
      let chosenCat = String(category ?? '').trim();
      let catMeta = null;

      if (!chosenCat || chosenCat === 'Auto') {
        catMeta = await categorizeExpenseAgent({
          description: descStr,
          merchant: merchStr,
          amount: Number(amount),
          useOllama: true,
        });
        chosenCat = catMeta.category;
      }

      const expense = db.addExpense({
        userId: user.id,
        dateStr: String(date ?? ''),
        description: descStr,
        amount,
        category: chosenCat,
        merchant: merchStr,
        source: 'manual',
      });

      res.status(201).json({ expense, categorization: catMeta });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.delete('/api/expenses/:id', (req, res) => {
    try {
      const { user } = requireUser(req);
      const expenseId = Number(req.params.id);
      if (!Number.isInteger(expenseId) || expenseId <= 0) {
        throw new AppError('Invalid expense ID.', 400);
      }
      const deleted = db.deleteExpense(user.id, expenseId);
      if (!deleted) {
        throw new AppError('Expense not found.', 404);
      }
      res.json({ deleted: true });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/expenses/upload-csv', async (req, res) => {
    try {
      const { user } = requireUser(req);
      const { csvText } = req.body ?? {};
      const data = await processCsvRecords(db, user.id, String(csvText ?? ''));
      res.status(201).json(data);
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/expenses/seed-sample', (req, res) => {
    try {
      const { user } = requireUser(req);
      const rawMonth = req.body?.month ? String(req.body.month) : currentMonthStr();
      const month = validateMonth(rawMonth);
      const seededCount = db.seedSampleDataForUser(user.id, month);
      res.json({ seeded_count: seededCount, month });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.get('/api/expenses/sample-csv', (_req, res) => {
    const samplePath = path.resolve(WORKSPACE_ROOT, 'data', 'sample_expenses.csv');
    if (!fs.existsSync(samplePath)) {
      res.status(404).json({ error: 'Sample CSV not found.' });
      return;
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="spendwise_sample_expenses.csv"');
    res.sendFile(samplePath);
  });

  // ── Income & Budgets Routes ────────────────────────────────────────────────
  app.put('/api/income', (req, res) => {
    try {
      const { user } = requireUser(req);
      const rawMonth = req.body?.month ? String(req.body.month) : currentMonthStr();
      const month = validateMonth(rawMonth);
      const income = db.setMonthlyIncome(user.id, month, req.body?.amount);
      res.json({ month, income });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.put('/api/budgets', (req, res) => {
    try {
      const { user } = requireUser(req);
      const rawMonth = req.body?.month ? String(req.body.month) : currentMonthStr();
      const month = validateMonth(rawMonth);
      const budgetsMap = req.body?.budgets;
      if (!budgetsMap || typeof budgetsMap !== 'object' || Array.isArray(budgetsMap)) {
        throw new AppError('Invalid budgets payload.', 400);
      }
      const budgets = db.setBudgets(user.id, month, budgetsMap as Record<string, unknown>);
      res.json({ month, budgets });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ── Agentic AI Chatbot Routes ──────────────────────────────────────────────
  app.get('/api/chat/history', (req, res) => {
    try {
      const { user } = requireUser(req);
      const messages = db.listChatMessages(user.id, 60);
      res.json({ messages });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post('/api/chat', async (req, res) => {
    try {
      const { user } = requireUser(req);
      const rawMonth = req.body?.month ? String(req.body.month) : currentMonthStr();
      const month = validateMonth(rawMonth);
      const query = String(req.body?.query ?? '').trim();
      if (!query) {
        throw new AppError('Please enter a question for the SpendWise assistant.', 400);
      }

      db.addChatMessage(user.id, 'user', query);
      const result = await orchestrator.invoke(user.id, query, month);
      db.addChatMessage(user.id, 'assistant', result.response, result.selected_tools);
      res.json(result);
    } catch (err) {
      handleError(res, err);
    }
  });

  // ── Vite / Static Serving ──────────────────────────────────────────────────
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(WORKSPACE_ROOT, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  return app;
}

createSpendWiseApp()
  .then((app) => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`SpendWise server listening on http://0.0.0.0:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to start SpendWise server:', err);
    process.exit(1);
  });
