import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Send, Wrench } from 'lucide-react';
import { fetchChatHistory, sendChatMessage } from '../api';
import type { ChatMessage, OllamaStatus } from '../types';

interface AssistantPanelProps {
  month: string;
  ollama: OllamaStatus;
}

const SUGGESTED_PROMPTS = [
  'Am I overspending in any category this month?',
  'Check my monthly budget status and remaining balances',
  'Where can I save money based on my actual expenses?',
  'Generate a summary report of my income, spending, and savings',
  "Categorize 'Uber ride to airport terminal ₹425.00'",
];

function formatAssistantLine(line: string, idx: number) {
  // Simple safe inline bold formatting without raw HTML injection
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return (
    <p key={idx} className={line.startsWith('- ') ? 'pl-3 text-slate-700' : 'text-slate-800'}>
      {parts.map((part, pIdx) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return (
            <strong key={pIdx} className="font-semibold text-slate-900">
              {part.slice(2, -2)}
            </strong>
          );
        }
        return <span key={pIdx}>{part}</span>;
      })}
    </p>
  );
}

export function AssistantPanel({ month, ollama }: AssistantPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingHistory(true);
    fetchChatHistory()
      .then((res) => {
        if (active) setMessages(res.messages);
      })
      .catch(() => {
        // Ignore initial empty history errors
      })
      .finally(() => {
        if (active) setLoadingHistory(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  async function submitQuery(queryText: string) {
    const trimmed = queryText.trim();
    if (!trimmed || loading) return;
    setError('');
    setInput('');

    const userMsg: ChatMessage = {
      role: 'user',
      content: trimmed,
      tools_used: [],
    };
    setMessages((prev) => [...prev, userMsg]);
    setLoading(true);

    try {
      const res = await sendChatMessage(month, trimmed);
      const assistantMsg: ChatMessage = {
        role: 'assistant',
        content: res.response,
        tools_used: res.selected_tools,
        engine: res.engine,
        ollama_used: res.ollama_used,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to query SpendWise orchestrator.');
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    submitQuery(input);
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <div className="flex h-[640px] flex-col rounded-xl border border-slate-200 bg-white lg:col-span-8">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">SpendWise Agentic Assistant</h2>
            <p className="text-xs text-slate-500">
              LangGraph StateGraph Orchestrator · SQLite Python Tools · Target month {month}
            </p>
          </div>
          <span className="text-xs font-medium text-slate-600">
            {ollama.available ? `Ollama (${ollama.configured_model})` : 'Deterministic Python Mode'}
          </span>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {loadingHistory ? (
            <p className="text-xs text-slate-500">Loading conversation history...</p>
          ) : messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <p className="text-sm font-medium text-slate-900">Ask anything about your {month} finances</p>
              <p className="mt-1 max-w-md text-xs text-slate-500">
                The orchestrator routes your question to the Budget Checker, Overspending Alert, Saving Tip
                Generator, Categorizer, or Report Generator tools using verified SQLite data.
              </p>
            </div>
          ) : (
            messages.map((msg, idx) => (
              <div key={msg.id ?? idx} className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}>
                <div
                  className={`max-w-[88%] rounded-xl px-4 py-3 text-sm leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-teal-700 text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-800'
                  }`}
                >
                  {msg.role === 'user' ? (
                    <p>{msg.content}</p>
                  ) : (
                    <div className="space-y-1.5">
                      {msg.content.split('\n').map((line, lIdx) =>
                        line.trim() === '' ? <div key={lIdx} className="h-1" /> : formatAssistantLine(line, lIdx),
                      )}
                    </div>
                  )}
                </div>

                {msg.role === 'assistant' && msg.tools_used && msg.tools_used.length > 0 && (
                  <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                    <Wrench className="h-3 w-3" />
                    <span className="font-mono-num">Tools: {msg.tools_used.join(' · ')}</span>
                  </div>
                )}
              </div>
            ))
          )}

          {loading && (
            <div className="flex items-start">
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-500">
                Executing Python financial tools against SQLite...
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {error && (
          <div className="mx-5 mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex items-center gap-2 border-t border-slate-200 px-4 py-3">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about budgets, overspending alerts, saving tips, or reports..."
            className="flex-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-teal-700"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Send className="h-4 w-4" />
            <span>Ask Agent</span>
          </button>
        </form>
      </div>

      <div className="space-y-4 lg:col-span-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Quick Financial Prompts</h3>
          <p className="mt-1 text-xs text-slate-500">
            Click any prompt to test tool selection and deterministic Python computation.
          </p>
          <div className="mt-4 space-y-2">
            {SUGGESTED_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={loading}
                onClick={() => submitQuery(prompt)}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-left text-xs font-medium text-slate-700 transition-colors hover:border-teal-700/40 hover:bg-teal-50/40 hover:text-slate-900 disabled:opacity-50"
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Local Ollama Configuration</h3>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
            SpendWise queries <span className="font-mono-num text-slate-800">{ollama.base_url}</span> using{' '}
            <span className="font-mono-num text-slate-800">{ollama.configured_model}</span>. When Ollama is running
            locally, it enriches responses using verified SQLite numbers; when offline, the Python orchestrator still
            executes every tool accurately.
          </p>
        </div>
      </div>
    </div>
  );
}
