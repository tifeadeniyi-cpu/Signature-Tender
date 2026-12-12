import { ProviderError } from './adobe';

/**
 * OpenAI Responses API client (server-side only). The key comes from OPENAI_API_KEY and the model
 * from OPENAI_MODEL (default gpt-5.4-mini), configurable in Founder Admin. Requests are sent with
 * store=false, and only the minimum text needed for the task is sent.
 */
type Fetch = typeof fetch;

export interface AiCompletion {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export class OpenAiClient {
  constructor(
    private apiKey: string,
    private model: string,
    private f: Fetch = fetch,
  ) {}

  async complete(system: string, user: string, maxOutputTokens: number): Promise<AiCompletion> {
    const res = await this.f('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        store: false,
        max_output_tokens: maxOutputTokens,
        input: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    if (!res.ok)
      throw new ProviderError(res.status === 429 ? 'rate_limited' : 'request_failed', res.status);
    const j = (await res.json()) as {
      output?: { type: string; content?: { type: string; text?: string }[] }[];
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = (j.output ?? [])
      .filter((o) => o.type === 'message')
      .flatMap((o) => o.content ?? [])
      .filter((c) => c.type === 'output_text')
      .map((c) => c.text ?? '')
      .join('');
    return {
      text,
      inputTokens: j.usage?.input_tokens ?? 0,
      outputTokens: j.usage?.output_tokens ?? 0,
    };
  }

  async testConnection() {
    const res = await this.f('https://api.openai.com/v1/models', {
      headers: { authorization: `Bearer ${this.apiKey}` },
    });
    if (!res.ok) throw new ProviderError('auth_failed', res.status);
  }
}

/** Cost of a completion from configured per-million prices (micro-USD). */
export function tokenCostMicros(
  inputTokens: number,
  outputTokens: number,
  prices: { inputPerMillionMicros: number; outputPerMillionMicros: number },
) {
  return Math.round(
    (inputTokens * prices.inputPerMillionMicros + outputTokens * prices.outputPerMillionMicros) /
      1_000_000,
  );
}
