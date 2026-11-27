export interface OllamaStatus {
  available: boolean;
  base_url: string;
  configured_model: string;
  models: string[];
}

export function getOllamaConfig() {
  const rawUrl = (process.env.OLLAMA_BASE_URL || 'http://localhost:11434').trim().replace(/\/+$/, '');
  const model = (process.env.OLLAMA_MODEL || 'llama3.2').trim() || 'llama3.2';
  return { base_url: rawUrl, model };
}

export async function checkOllamaStatus(timeoutMs = 800): Promise<OllamaStatus> {
  const cfg = getOllamaConfig();
  try {
    const resp = await fetch(`${cfg.base_url}/api/tags`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (resp.ok) {
      const payload = (await resp.json()) as { models?: Array<{ name?: string }> };
      const models = (payload.models || [])
        .map((m) => m.name || '')
        .filter((name) => Boolean(name));
      return {
        available: true,
        base_url: cfg.base_url,
        configured_model: cfg.model,
        models,
      };
    }
  } catch {
    // Local Ollama daemon is not running — deterministic mode remains active.
  }
  return {
    available: false,
    base_url: cfg.base_url,
    configured_model: cfg.model,
    models: [],
  };
}

export async function ollamaChat(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  temperature = 0.2,
  timeoutMs = 12000,
): Promise<string | null> {
  const cfg = getOllamaConfig();
  try {
    const resp = await fetch(`${cfg.base_url}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model,
        messages,
        stream: false,
        options: { temperature },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { message?: { content?: string } };
    const content = data.message?.content;
    return typeof content === 'string' && content.trim() ? content.trim() : null;
  } catch {
    return null;
  }
}
