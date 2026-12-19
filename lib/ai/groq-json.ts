import { z } from 'zod';
import { getAiProvider, resolveModel, chatCompletionsUrl } from '@/lib/ai-provider';

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };
type JsonResult<T> = { data: T; model: string; preparedAt: string; repaired: boolean };

export class GroqRequestError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterSeconds?: number) {
    super(message);
    this.name = 'GroqRequestError';
  }
}

// Per-process guardrail. A distributed limiter can replace this map without
// changing assistant call sites; the server returns an explicit 429 on exhaustion.
const buckets = new Map<string, { startedAt: number; count: number }>();
function consumeRateLimit(key: string) {
  const now = Date.now();
  const windowMs = 60_000;
  const limit = Math.max(1, Number(process.env.AI_REQUESTS_PER_MINUTE ?? 30));
  const current = buckets.get(key);
  if (!current || now - current.startedAt >= windowMs) {
    buckets.set(key, { startedAt: now, count: 1 });
    return { allowed: true as const };
  }
  if (current.count >= limit) return { allowed: false as const, retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - current.startedAt)) / 1000)) };
  current.count += 1;
  return { allowed: true as const };
}

function parseJson(raw: string): unknown {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(trimmed); } catch { return null; }
}

async function requestJson(messages: ChatMessage[], model: string, maxTokens: number, timeoutMs: number) {
  const provider = getAiProvider();
  if (!provider) throw new GroqRequestError('The server AI provider is not configured.', 503);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(chatCompletionsUrl(provider.baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey}` },
      signal: controller.signal,
      cache: 'no-store',
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.15,
        max_completion_tokens: maxTokens,
        response_format: { type: 'json_object' },
      }),
    });
    if (!response.ok) {
      const retryAfter = Number(response.headers.get('retry-after') ?? '');
      const detail = await response.text().catch(() => '');
      const message = response.status === 429
        ? 'The AI provider is rate-limiting requests. Please wait and retry.'
        : `The AI provider returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 240)}` : ''}`;
      throw new GroqRequestError(message, response.status, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined);
    }
    const payload = await response.json() as { choices?: Array<{ message?: { content?: string | null } }> };
    const text = payload.choices?.[0]?.message?.content;
    if (!text) throw new GroqRequestError('The AI provider returned an empty response.', 502);
    return text;
  } catch (error) {
    if (error instanceof GroqRequestError) throw error;
    if (controller.signal.aborted) throw new GroqRequestError('The AI request timed out. Please retry.', 504);
    throw new GroqRequestError(error instanceof Error ? error.message : 'The AI provider could not be reached.', 502);
  } finally {
    clearTimeout(timeout);
  }
}

/** Call Groq in JSON mode, validate before returning, and make one schema repair attempt. */
export async function generateValidatedJson<T>(input: {
  assistant: 'work' | 'mail' | 'register';
  schema: z.ZodType<T>;
  systemPrompt: string;
  userPrompt: string;
  actorId?: string;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<JsonResult<T>> {
  const rate = consumeRateLimit(`${input.assistant}:${input.actorId ?? 'anonymous'}`);
  if (!rate.allowed) throw new GroqRequestError('Too many assistant requests. Please wait before trying again.', 429, rate.retryAfterSeconds);
  const provider = getAiProvider();
  if (!provider) throw new GroqRequestError('The server AI provider is not configured.', 503);
  const model = await resolveModel(provider);
  const maxTokens = input.maxTokens ?? 3000;
  const timeoutMs = input.timeoutMs ?? 45_000;
  const original: ChatMessage[] = [
    { role: 'system', content: input.systemPrompt },
    { role: 'user', content: input.userPrompt },
  ];
  let raw = await requestJson(original, model, maxTokens, timeoutMs);
  let parsed = input.schema.safeParse(parseJson(raw));
  let repaired = false;
  if (!parsed.success) {
    repaired = true;
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('\n');
    raw = await requestJson([
      ...original,
      { role: 'assistant', content: raw.slice(0, 24_000) },
      { role: 'user', content: `Repair the previous response. Return one JSON object that exactly matches the required schema. Validation errors:\n${issues}\nDo not add prose or markdown.` },
    ], model, maxTokens, timeoutMs);
    parsed = input.schema.safeParse(parseJson(raw));
  }
  if (!parsed.success) {
    throw new GroqRequestError(`The AI response did not pass validation after one repair attempt: ${parsed.error.issues.slice(0, 4).map((issue) => issue.message).join('; ')}`, 502);
  }
  return { data: parsed.data, model, preparedAt: new Date().toISOString(), repaired };
}
