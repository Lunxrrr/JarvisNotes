import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { AiTaskRole } from '../src/utils/summaryTypes.js';

export type ProviderKind = 'gemini' | 'openai-compat';

export type ProviderTarget = {
  id: string;
  label: string;
  kind: ProviderKind;
  apiKey: string;
  model: string;
  baseUrl?: string;
  supportsVision: boolean;
  thinkingLevel?: ThinkingLevel;
};

export type AiImagePart = {
  mimeType: string;
  base64: string;
  label?: string;
};

export type AiCallRequest = {
  systemInstruction: string;
  prompt: string;
  images?: AiImagePart[];
  jsonMode?: boolean;
  geminiSchema?: Record<string, unknown>;
  timeoutMs?: number;
  totalBudgetMs?: number;
  taskRole?: AiTaskRole;
};

export type AiCallResult = {
  text: string;
  providerId: string;
  providerLabel: string;
  model: string;
  fallbackUsed: boolean;
  fallbackNotice?: string;
  tokensInput: number;
  tokensOutput: number;
  totalTokens: number;
  retries: number;
  fallbacks: number;
};

export type ProviderErrorKind =
  | 'config'
  | 'quota'
  | 'rate_limit'
  | 'context_limit'
  | 'transient';

export class ProviderFailureError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    kind: ProviderErrorKind,
    status?: number,
    retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ProviderFailureError';
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

type ProviderCooldownState = {
  failures: number;
  cooldownUntil: number;
  disabledReason?: string;
};

type RawInvokeOutput = {
  text: string;
  tokensInput: number;
  tokensOutput: number;
  totalTokens: number;
};

const PLACEHOLDER_KEYS = new Set([
  '',
  'MY_GEMINI_API_KEY',
  'YOUR_API_KEY',
  'REPLACE_ME',
]);

export function parseRetryAfterMs(headerValue: string | null | undefined): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.round(seconds * 1000), 600_000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    return diff > 0 ? Math.min(diff, 600_000) : 0;
  }
  return undefined;
}

export function classifyProviderError(
  status: number | undefined,
  rawMessage: string,
  retryAfterMs?: number,
): ProviderErrorKind {
  const msg = rawMessage.toLowerCase();

  if (
    status === 401 ||
    status === 403 ||
    msg.includes('api_key_invalid') ||
    msg.includes('invalid api key') ||
    msg.includes('unauthorized') ||
    msg.includes('permission_denied')
  ) {
    return 'config';
  }

  if (
    status === 413 ||
    msg.includes('context_length_exceeded') ||
    msg.includes('maximum context length') ||
    msg.includes('too many tokens') ||
    msg.includes('token limit') ||
    msg.includes('exceeds the maximum number of tokens') ||
    msg.includes('request payload size exceeds')
  ) {
    return 'context_limit';
  }

  if (
    status === 429 ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit') ||
    msg.includes('rate_limit') ||
    msg.includes('too many requests')
  ) {
    return retryAfterMs && retryAfterMs > 10_000 ? 'quota' : 'rate_limit';
  }

  if (
    msg.includes('quota') ||
    msg.includes('insufficient_quota') ||
    msg.includes('credit') ||
    msg.includes('billing')
  ) {
    return 'quota';
  }

  return 'transient';
}

function isValidKey(value: string | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && !PLACEHOLDER_KEYS.has(trimmed);
}

function isValidHttpUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const u = new URL(value.trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function buildProviderChainFromEnv(
  env: Record<string, string | undefined> = process.env,
  taskRole: AiTaskRole = 'long_context',
): ProviderTarget[] {
  const orderRaw = env.AI_PROVIDER_ORDER || 'gemini,groq,openrouter,cerebras,mistral,custom';
  const order = orderRaw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const targets: ProviderTarget[] = [];

  for (const slot of order) {
    if (slot === 'gemini' && isValidKey(env.GEMINI_API_KEY)) {
      const hydrogenModel = (env.GEMINI_SUMMARY_MODEL || 'gemini-4-hydrogen').trim();
      const liteModel = (env.GEMINI_SUMMARY_FALLBACK_MODEL || 'gemini-3.1-flash-lite').trim();
      const fastModel = (env.GEMINI_FAST_MODEL || liteModel).trim();
      const capableModel = (env.GEMINI_CAPABLE_MODEL || hydrogenModel).trim();

      if (taskRole === 'fast') {
        targets.push({
          id: 'gemini-lite',
          label: 'Google Gemini Lite',
          kind: 'gemini',
          apiKey: env.GEMINI_API_KEY.trim(),
          model: fastModel,
          supportsVision: true,
        });
        if (hydrogenModel && hydrogenModel !== fastModel) {
          targets.push({
            id: 'gemini-primary',
            label: 'Google Gemini',
            kind: 'gemini',
            apiKey: env.GEMINI_API_KEY.trim(),
            model: hydrogenModel,
            supportsVision: true,
            thinkingLevel: ThinkingLevel.LOW,
          });
        }
      } else if (taskRole === 'capable') {
        targets.push({
          id: 'gemini-capable',
          label: 'Google Gemini',
          kind: 'gemini',
          apiKey: env.GEMINI_API_KEY.trim(),
          model: capableModel,
          supportsVision: true,
          thinkingLevel: capableModel === 'gemini-4-hydrogen' ? ThinkingLevel.MEDIUM : undefined,
        });
        if (liteModel && liteModel !== capableModel) {
          targets.push({
            id: 'gemini-lite',
            label: 'Google Gemini Lite',
            kind: 'gemini',
            apiKey: env.GEMINI_API_KEY.trim(),
            model: liteModel,
            supportsVision: true,
          });
        }
      } else {
        targets.push({
          id: 'gemini-primary',
          label: 'Google Gemini',
          kind: 'gemini',
          apiKey: env.GEMINI_API_KEY.trim(),
          model: hydrogenModel,
          supportsVision: true,
          thinkingLevel: hydrogenModel === 'gemini-4-hydrogen' ? ThinkingLevel.LOW : undefined,
        });
        if (liteModel && liteModel !== hydrogenModel) {
          targets.push({
            id: 'gemini-lite',
            label: 'Google Gemini Lite',
            kind: 'gemini',
            apiKey: env.GEMINI_API_KEY.trim(),
            model: liteModel,
            supportsVision: true,
          });
        }
      }
      const seenGeminiModels = new Set(targets.filter((t) => t.kind === 'gemini').map((t) => t.model));
      if (!seenGeminiModels.has('gemini-2.5-flash')) {
        targets.push({
          id: 'gemini-flash-std',
          label: 'Google Gemini Flash',
          kind: 'gemini',
          apiKey: env.GEMINI_API_KEY.trim(),
          model: 'gemini-2.5-flash',
          supportsVision: true,
        });
      }
      continue;
    }

    if (slot === 'groq' && isValidKey(env.GROQ_API_KEY)) {
      const groqModel =
        taskRole === 'fast'
          ? (env.GROQ_FAST_MODEL || env.GROQ_MODEL || 'llama-3.1-8b-instant').trim()
          : (env.GROQ_MODEL || 'llama-3.3-70b-versatile').trim();
      targets.push({
        id: 'groq',
        label: 'Groq',
        kind: 'openai-compat',
        apiKey: env.GROQ_API_KEY.trim(),
        baseUrl: 'https://api.groq.com/openai/v1',
        model: groqModel,
        supportsVision: false,
      });
      continue;
    }

    if (slot === 'openrouter' && isValidKey(env.OPENROUTER_API_KEY)) {
      targets.push({
        id: 'openrouter',
        label: 'OpenRouter',
        kind: 'openai-compat',
        apiKey: env.OPENROUTER_API_KEY.trim(),
        baseUrl: 'https://openrouter.ai/api/v1',
        model: (env.OPENROUTER_MODEL || 'meta-llama/llama-3.3-70b-instruct:free').trim(),
        supportsVision: false,
      });
      continue;
    }

    if (slot === 'cerebras' && isValidKey(env.CEREBRAS_API_KEY)) {
      targets.push({
        id: 'cerebras',
        label: 'Cerebras',
        kind: 'openai-compat',
        apiKey: env.CEREBRAS_API_KEY.trim(),
        baseUrl: 'https://api.cerebras.ai/v1',
        model: (env.CEREBRAS_MODEL || 'llama-3.3-70b').trim(),
        supportsVision: false,
      });
      continue;
    }

    if (slot === 'mistral' && isValidKey(env.MISTRAL_API_KEY)) {
      targets.push({
        id: 'mistral',
        label: 'Mistral',
        kind: 'openai-compat',
        apiKey: env.MISTRAL_API_KEY.trim(),
        baseUrl: 'https://api.mistral.ai/v1',
        model: (env.MISTRAL_MODEL || 'mistral-small-latest').trim(),
        supportsVision: false,
      });
      continue;
    }

    if (
      slot === 'custom' &&
      isValidKey(env.OPENAI_COMPAT_API_KEY) &&
      isValidHttpUrl(env.OPENAI_COMPAT_BASE_URL)
    ) {
      targets.push({
        id: 'custom',
        label: 'Custom OpenAI-Compatible',
        kind: 'openai-compat',
        apiKey: env.OPENAI_COMPAT_API_KEY.trim(),
        baseUrl: env.OPENAI_COMPAT_BASE_URL.trim().replace(/\/+$/, ''),
        model: (env.OPENAI_COMPAT_MODEL || 'gpt-4o-mini').trim(),
        supportsVision: false,
      });
    }
  }

  return targets;
}

function extractStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const obj = err as Record<string, unknown>;
  if (typeof obj.status === 'number') return obj.status;
  if (typeof obj.statusCode === 'number') return obj.statusCode;
  if (obj.cause && typeof obj.cause === 'object') {
    const c = obj.cause as Record<string, unknown>;
    if (typeof c.status === 'number') return c.status;
  }
  const msg = typeof obj.message === 'string' ? obj.message : '';
  const match = msg.match(/\b(400|401|403|404|413|429|500|502|503|504)\b/);
  return match ? Number.parseInt(match[1], 10) : undefined;
}

function sanitizeLogMessage(msg: string): string {
  return msg
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9\-_.]+/gi, 'Bearer [REDACTED]')
    .replace(/sk-[A-Za-z0-9\-_]{12,}/g, '[REDACTED_KEY]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new ProviderFailureError('Timeout della richiesta al modello AI.', 'transient', 504));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function invokeGeminiProvider(
  target: ProviderTarget,
  request: AiCallRequest,
): Promise<RawInvokeOutput> {
  const ai = new GoogleGenAI({
    apiKey: target.apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (request.images && target.supportsVision) {
    for (const img of request.images.slice(0, 6)) {
      if (img.label) parts.push({ text: `Immagine allegata (${img.label}):` });
      parts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.base64,
        },
      });
    }
  }
  parts.push({ text: request.prompt });

  const buildConfig = (includeSchema: boolean): Record<string, unknown> => {
    const cfg: Record<string, unknown> = {
      systemInstruction: request.systemInstruction,
    };
    if (target.model === 'gemini-4-hydrogen') {
      cfg.thinkingConfig = {
        thinkingLevel: target.thinkingLevel ?? ThinkingLevel.LOW,
      };
    }
    if (request.jsonMode) {
      cfg.responseMimeType = 'application/json';
      if (includeSchema && request.geminiSchema) {
        cfg.responseSchema = request.geminiSchema;
      }
    }
    return cfg;
  };

  const timeoutMs = request.timeoutMs ?? 45_000;

  try {
    let response;
    try {
      response = await withTimeout(
        ai.models.generateContent({
          model: target.model,
          contents: { parts },
          config: buildConfig(true),
        }),
        timeoutMs,
      );
    } catch (firstErr: unknown) {
      const firstStatus = extractStatusCode(firstErr);
      if (firstStatus === 400 && request.jsonMode && request.geminiSchema) {
        response = await withTimeout(
          ai.models.generateContent({
            model: target.model,
            contents: { parts },
            config: buildConfig(false),
          }),
          timeoutMs,
        );
      } else {
        throw firstErr;
      }
    }
    const text = (response.text ?? '').trim();
    if (!text) {
      throw new ProviderFailureError('Risposta vuota dal modello.', 'transient', 502);
    }
    const usage = response.usageMetadata;
    const tokensInput = usage?.promptTokenCount ?? 0;
    const tokensOutput = usage?.candidatesTokenCount ?? 0;
    const totalTokens = usage?.totalTokenCount ?? tokensInput + tokensOutput;
    return { text, tokensInput, tokensOutput, totalTokens };
  } catch (err: unknown) {
    if (err instanceof ProviderFailureError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    const status = extractStatusCode(err);
    const kind = classifyProviderError(status, msg);
    throw new ProviderFailureError(msg, kind, status);
  }
}

async function invokeOpenAiCompatProvider(
  target: ProviderTarget,
  request: AiCallRequest,
): Promise<RawInvokeOutput> {
  const url = `${target.baseUrl}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${target.apiKey}`,
  };
  if (target.id === 'openrouter') {
    headers['X-Title'] = 'JarvisNotes';
  }

  const body: Record<string, unknown> = {
    model: target.model,
    messages: [
      { role: 'system', content: request.systemInstruction },
      { role: 'user', content: request.prompt },
    ],
  };
  if (request.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const timeoutMs = request.timeoutMs ?? 45_000;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Errore di rete/timeout';
    throw new ProviderFailureError(msg, 'transient', 504);
  }

  const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
  if (!res.ok) {
    let errBody = '';
    try {
      errBody = await res.text();
    } catch {
      errBody = '';
    }
    const kind = classifyProviderError(res.status, errBody || res.statusText, retryAfterMs);
    throw new ProviderFailureError(
      errBody.slice(0, 300) || `HTTP ${res.status}`,
      kind,
      res.status,
      retryAfterMs,
    );
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const content = data?.choices?.[0]?.message?.content?.trim() || '';
  if (!content) {
    throw new ProviderFailureError('Risposta vuota dal provider.', 'transient', 502);
  }
  const tokensInput = data.usage?.prompt_tokens ?? 0;
  const tokensOutput = data.usage?.completion_tokens ?? 0;
  const totalTokens = data.usage?.total_tokens ?? tokensInput + tokensOutput;
  return { text: content, tokensInput, tokensOutput, totalTokens };
}

export class AiRouter {
  private readonly cooldowns = new Map<string, ProviderCooldownState>();
  private readonly invoker: (
    target: ProviderTarget,
    req: AiCallRequest,
  ) => Promise<RawInvokeOutput | string>;
  private readonly getChain: (taskRole: AiTaskRole) => ProviderTarget[];

  constructor(options?: {
    getChain?: (taskRole: AiTaskRole) => ProviderTarget[];
    invoker?: (target: ProviderTarget, req: AiCallRequest) => Promise<RawInvokeOutput | string>;
  }) {
    this.getChain =
      options?.getChain ?? ((role) => buildProviderChainFromEnv(process.env, role));
    this.invoker =
      options?.invoker ??
      ((target, req) =>
        target.kind === 'gemini'
          ? invokeGeminiProvider(target, req)
          : invokeOpenAiCompatProvider(target, req));
  }

  private getCooldown(id: string): ProviderCooldownState {
    const existing = this.cooldowns.get(id);
    if (existing) return existing;
    const fresh: ProviderCooldownState = { failures: 0, cooldownUntil: 0 };
    this.cooldowns.set(id, fresh);
    return fresh;
  }

  private recordFailure(id: string, err: ProviderFailureError): void {
    const state = this.getCooldown(id);
    state.failures += 1;
    if (err.kind === 'config') {
      state.disabledReason = 'Chiave API non valida o autorizzazione mancante.';
      state.cooldownUntil = Date.now() + 10 * 60_000;
      return;
    }
    if (err.kind === 'context_limit') {
      // Context limit belongs to the payload size, not provider health
      return;
    }
    if (err.retryAfterMs && err.retryAfterMs > 0) {
      state.cooldownUntil = Date.now() + err.retryAfterMs;
      return;
    }
    const baseMs = err.kind === 'quota' ? 120_000 : 25_000;
    const backoff = Math.min(baseMs * 2 ** Math.min(state.failures - 1, 3), 600_000);
    state.cooldownUntil = Date.now() + backoff;
  }

  private recordSuccess(id: string): void {
    this.cooldowns.set(id, { failures: 0, cooldownUntil: 0 });
  }

  async generate(request: AiCallRequest): Promise<AiCallResult> {
    const role: AiTaskRole = request.taskRole ?? 'long_context';
    const chain = this.getChain(role);
    if (chain.length === 0) {
      throw new ProviderFailureError(
        'Nessun provider AI configurato sul server. Imposta almeno GEMINI_API_KEY nelle variabili di ambiente.',
        'config',
      );
    }

    const now = Date.now();
    const readyTargets = chain.filter((t) => this.getCooldown(t.id).cooldownUntil <= now);
    const candidates =
      readyTargets.length > 0
        ? readyTargets
        : chain.filter((t) => !this.getCooldown(t.id).disabledReason);

    if (candidates.length === 0) {
      throw new ProviderFailureError(
        'Configurazione API non valida: verifica le chiavi dei provider nelle impostazioni del server.',
        'config',
      );
    }

    const primaryId = chain[0].id;
    const deadline = Date.now() + (request.totalBudgetMs ?? 48_000);
    let sawConfigError = false;
    let sawQuotaOrRate = false;
    let sawContextLimit = false;
    let lastError: ProviderFailureError | null = null;
    let retries = 0;
    let fallbacks = 0;

    for (let targetIdx = 0; targetIdx < candidates.length; targetIdx++) {
      if (Date.now() + 3500 > deadline) break;
      const target = candidates[targetIdx];
      if (targetIdx > 0) fallbacks++;

      let attempts = 0;
      const maxAttempts = 2;

      while (attempts < maxAttempts) {
        const remainingMs = deadline - Date.now();
        if (remainingMs < 3500) break;

        attempts++;
        if (attempts > 1) retries++;

        const effectiveTimeoutMs = Math.max(
          3000,
          Math.min(request.timeoutMs ?? 45_000, remainingMs - 1000),
        );

        try {
          const rawOut = await this.invoker(target, {
            ...request,
            timeoutMs: effectiveTimeoutMs,
          });
          const normalized: RawInvokeOutput =
            typeof rawOut === 'string'
              ? { text: rawOut, tokensInput: 0, tokensOutput: 0, totalTokens: 0 }
              : rawOut;

          this.recordSuccess(target.id);
          const fallbackUsed = target.id !== primaryId || fallbacks > 0;
          return {
            text: normalized.text,
            providerId: target.id,
            providerLabel: target.label,
            model: target.model,
            fallbackUsed,
            fallbackNotice: fallbackUsed
              ? `Elaborazione proseguita automaticamente con un modello alternativo (${target.label} · ${target.model}).`
              : undefined,
            tokensInput: normalized.tokensInput,
            tokensOutput: normalized.tokensOutput,
            totalTokens: normalized.totalTokens,
            retries,
            fallbacks,
          };
        } catch (err: unknown) {
          const failure =
            err instanceof ProviderFailureError
              ? err
              : new ProviderFailureError(
                  err instanceof Error ? err.message : String(err),
                  'transient',
                );
          lastError = failure;
          console.warn(
            `[AiRouter] role=${role} provider=${target.id} model=${target.model} attempt=${attempts} kind=${failure.kind} status=${failure.status ?? 'n/a'} msg=${sanitizeLogMessage(failure.message)}`,
          );

          if (failure.kind === 'context_limit') {
            sawContextLimit = true;
            // Don't burn retries on oversized prompt; caller will split block or fall back to larger-context model
            break;
          }

          if (failure.kind === 'config') {
            sawConfigError = true;
            this.recordFailure(target.id, failure);
            break;
          }

          if (failure.kind === 'quota' || failure.kind === 'rate_limit') {
            sawQuotaOrRate = true;
            if (attempts < maxAttempts && failure.retryAfterMs && failure.retryAfterMs <= 2500) {
              await new Promise((r) => setTimeout(r, failure.retryAfterMs));
              continue;
            }
            this.recordFailure(target.id, failure);
            break;
          }

          if (failure.status === 404 || failure.status === 400) {
            this.recordFailure(target.id, failure);
            break;
          }

          if (attempts < maxAttempts) {
            await new Promise((r) => setTimeout(r, 450));
            continue;
          }
          this.recordFailure(target.id, failure);
          break;
        }
      }
    }

    if (sawContextLimit) {
      throw new ProviderFailureError(
        'Il blocco supera la finestra di contesto del modello e verrà suddiviso automaticamente.',
        'context_limit',
        413,
      );
    }
    if (sawConfigError && !sawQuotaOrRate && lastError?.kind === 'config') {
      throw new ProviderFailureError(
        'Configurazione API non valida o chiave mancante. Controlla le chiavi server dei provider.',
        'config',
      );
    }
    if (sawQuotaOrRate) {
      throw new ProviderFailureError(
        'Tutti i provider AI disponibili hanno temporaneamente esaurito la quota o il limite di richieste. I progressi salvati sono al sicuro: riprova tra poco.',
        'quota',
      );
    }
    throw new ProviderFailureError(
      'I servizi AI sono temporaneamente non disponibili. I progressi salvati sono stati conservati: riprova tra qualche istante.',
      'transient',
    );
  }
}

export const defaultAiRouter = new AiRouter();
