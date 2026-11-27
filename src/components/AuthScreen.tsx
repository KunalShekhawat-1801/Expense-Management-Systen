import { useState, type FormEvent } from 'react';
import { ArrowRight, Lock, ShieldCheck, Wallet } from 'lucide-react';
import { demoLogin, loginUser, registerUser, setAuthToken } from '../api';
import type { User } from '../types';

interface AuthScreenProps {
  onAuthenticated: (user: User) => void;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [seedSample, setSeedSample] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res =
        mode === 'login'
          ? await loginUser({ email, password })
          : await registerUser({ name, email, password, seedSample });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleDemo() {
    setError('');
    setLoading(true);
    try {
      const res = await demoLogin();
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to launch demo workspace.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 px-6 py-12 lg:flex lg:items-center lg:justify-center">
      <div className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-10 lg:grid-cols-12 lg:items-stretch">
        <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-8 lg:col-span-6">
          <div>
            <div className="mb-8 flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-700 text-white">
                <Wallet className="h-5 w-5" />
              </div>
              <span className="text-xl font-semibold tracking-tight text-slate-900">SpendWise</span>
            </div>

            <h1 className="text-3xl font-semibold tracking-tight text-slate-900 text-balance">
              Local-first Agentic AI Expense Management
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">
              Track monthly income, categorize expenses automatically, monitor category budgets, catch overspending
              before month-end, and query your SQLite ledger through specialized Python &amp; LangGraph agents.
            </p>

            <div className="mt-8 space-y-4 border-t border-slate-100 pt-6 text-sm text-slate-700">
              <div className="flex items-start gap-3">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
                <div>
                  <p className="font-medium text-slate-900">100% Local Data &amp; Open-Source Inference</p>
                  <p className="text-xs text-slate-500">
                    Stored in SQLite with deterministic Python calculations and local Ollama compatibility.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
                <div>
                  <p className="font-medium text-slate-900">Five Specialized Financial Agents</p>
                  <p className="text-xs text-slate-500">
                    Expense Categorizer · Budget Checker · Overspending Alert · Saving Tip Generator · Monthly Reporter
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-8 border-t border-slate-100 pt-6">
            <p className="text-xs text-slate-500">
              Want to explore immediately with sample transactions, budgets, and agent insights?
            </p>
            <button
              type="button"
              onClick={handleDemo}
              disabled={loading}
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <span>Launch Demo Workspace</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex flex-col justify-center rounded-xl border border-slate-200 bg-white p-8 lg:col-span-6">
          <div className="mb-6 flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError('');
              }}
              className={`flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                mode === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError('');
              }}
              className={`flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                mode === 'register' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700" htmlFor="auth-name">
                  Full Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Morgan"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-teal-700"
                />
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700" htmlFor="auth-email">
                Email Address
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="alex@example.com"
                className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-teal-700"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700" htmlFor="auth-password">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-teal-700"
              />
            </div>

            {mode === 'register' && (
              <label className="flex cursor-pointer items-center gap-2.5 pt-1 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={seedSample}
                  onChange={(e) => setSeedSample(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                />
                <span>Populate sample monthly expenses so charts and agents work immediately</span>
              </label>
            )}

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="mt-2 w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
            >
              {loading ? 'Authenticating...' : mode === 'login' ? 'Sign In to SpendWise' : 'Create SpendWise Account'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
