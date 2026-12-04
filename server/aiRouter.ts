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
  hedgedAfterMs?: number;
  preferredProvider?: string;
  excludeProviders?: string[];
  requireVision?: boolean;
  taskRole?: AiTaskRole;
};

export type DegradedProviderInfo = {
  family: string;
  kind: ProviderErrorKind;
  cooldownMs: number;
};

export type AiCallResult = {
  text: string;
  providerId: string;
  providerFamily: string;
  providerLabel: string;
  model: string;
  fallbackUsed: boolean;
  fallbackNotice?: string;
  degradedProviders?: DegradedProviderInfo[];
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
  readonly degradedProviders?: DegradedProviderInfo[];

  constructor(
    message: string,
    kind: ProviderErrorKind,
    status?: number,
    retryAfterMs?: number,
    degradedProviders?: DegradedProviderInfo[],
  ) {
    super(message);
    this.name = 'ProviderFailureError';
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.degradedProviders = degradedProviders;
  }
}

type ProviderCooldownState = {
  failures: number;
  cooldownUntil: number;
  disabledReason?: string;
};

export type ProviderHealthState = {
  avgLatencyMs: number;
  successCount: number;
  failureCount: number;
  lastUsedAt: number;
};

export type TargetTokenLimits = {
  maxContextTokens: number;
  safeTpmTokens: number;
};

export function estimatePromptTokens(request: Pick<AiCallRequest, 'systemInstruction' | 'prompt' | 'images'>): number {
  const textChars = (request.systemInstruction?.length ?? 0) + (request.prompt?.length ?? 0);
  const imageTokens = (request.images?.length ?? 0) * 260;
  return Math.max(1, Math.ceil(textChars / 3.5) + imageTokens);
}

export function getTargetTokenLimits(target: Pick<ProviderTarget, 'id' | 'model' | 'kind'>): TargetTokenLimits {
  const m = target.model.toLowerCase();
  if (target.kind === 'gemini' || m.startsWith('gemini')) {
    return { maxContextTokens: 900_000, safeTpmTokens: 180_000 };
  }
  if (target.id.startsWith('groq') || target.id === 'groq') {
    if (m.includes('llama-3.3-70b')) {
      return { maxContextTokens: 120_000, safeTpmTokens: 5_200 };
    }
    return { maxContextTokens: 120_000, safeTpmTokens: 8_500 };
  }
  if (target.id.startsWith('cerebras')) {
    return { maxContextTokens: 65_000, safeTpmTokens: 28_000 };
  }
  if (target.id.startsWith('openrouter')) {
    return { maxContextTokens: 120_000, safeTpmTokens: 45_000 };
  }
  if (target.id.startsWith('mistral')) {
    return { maxContextTokens: 32_000, safeTpmTokens: 20_000 };
  }
  return { maxContextTokens: 120_000, safeTpmTokens: 40_000 };
}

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
    status === 402 ||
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

export function getProviderFamily(id: string): string {
  for (const family of ['gemini', 'groq', 'openrouter', 'cerebras', 'mistral', 'custom']) {
    if (id === family || id.startsWith(`${family}-`)) return family;
  }
  return id;
}

export function getActiveProviderFamiliesFromEnv(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const chain = buildProviderChainFromEnv(env, 'long_context');
  const seen = new Set<string>();
  const families: string[] = [];
  for (const t of chain) {
    const fam = getProviderFamily(t.id);
    if (!seen.has(fam)) {
      seen.add(fam);
      families.push(fam);
    }
  }
  return families;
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

  const primaryTargets: ProviderTarget[] = [];
  const backupTargets: ProviderTarget[] = [];

  for (const slot of order) {
    if (slot === 'gemini' && isValidKey(env.GEMINI_API_KEY)) {
      const apiKey = env.GEMINI_API_KEY.trim();
      const hydrogenModel = (env.GEMINI_SUMMARY_MODEL || 'gemini-4-hydrogen').trim();
      const liteModel = (env.GEMINI_SUMMARY_FALLBACK_MODEL || 'gemini-3.1-flash-lite').trim();
      const fastModel = (env.GEMINI_FAST_MODEL || liteModel).trim();
      const capableModel = (env.GEMINI_CAPABLE_MODEL || hydrogenModel).trim();
      const seenGemini = new Set<string>();

      const pushGemini = (
        list: ProviderTarget[],
        id: string,
        label: string,
        model: string,
        thinkingLevel?: ThinkingLevel,
      ) => {
        if (!model || seenGemini.has(model)) return;
        seenGemini.add(model);
        list.push({
          id,
          label,
          kind: 'gemini',
          apiKey,
          model,
          supportsVision: true,
          ...(thinkingLevel ? { thinkingLevel } : {}),
        });
      };

      if (taskRole === 'fast') {
        pushGemini(primaryTargets, 'gemini-lite', 'Google Gemini Lite', fastModel);
        pushGemini(primaryTargets, 'gemini-primary', 'Google Gemini', hydrogenModel, ThinkingLevel.LOW);
      } else if (taskRole === 'capable') {
        pushGemini(
          primaryTargets,
          'gemini-capable',
          'Google Gemini',
          capableModel,
          capableModel === 'gemini-4-hydrogen' ? ThinkingLevel.MEDIUM : undefined,
        );
        pushGemini(primaryTargets, 'gemini-lite', 'Google Gemini Lite', liteModel);
      } else {
        pushGemini(
          primaryTargets,
          'gemini-primary',
          'Google Gemini',
          hydrogenModel,
          hydrogenModel === 'gemini-4-hydrogen' ? ThinkingLevel.LOW : undefined,
        );
        pushGemini(primaryTargets, 'gemini-lite', 'Google Gemini Lite', liteModel);
      }

      pushGemini(backupTargets, 'gemini-38-flash', 'Google Gemini 3.8 Flash', 'gemini-3.8-flash');
      pushGemini(backupTargets, 'gemini-35-lite', 'Google Gemini 3.5 Lite', 'gemini-3.5-flash-lite');
      pushGemini(backupTargets, 'gemini-flash-std', 'Google Gemini 2.5 Flash', 'gemini-2.5-flash');
      continue;
    }

    if (slot === 'groq' && isValidKey(env.GROQ_API_KEY)) {
      const groqKey = env.GROQ_API_KEY.trim();
      const groqPrimary =
        taskRole === 'fast'
          ? (env.GROQ_FAST_MODEL || env.GROQ_MODEL || 'openai/gpt-oss-20b').trim()
          : (env.GROQ_MODEL || 'openai/gpt-oss-120b').trim();
      const seenGroq = new Set<string>();
      const pushGroq = (list: ProviderTarget[], id: string, label: string, model: string) => {
        if (!model || seenGroq.has(model)) return;
        seenGroq.add(model);
        list.push({
          id,
          label,
          kind: 'openai-compat',
          apiKey: groqKey,
          baseUrl: 'https://api.groq.com/openai/v1',
          model,
          supportsVision: false,
        });
      };
      pushGroq(primaryTargets, 'groq', 'Groq', groqPrimary);
      pushGroq(backupTargets, 'groq-oss-20b', 'Groq OSS 20B', 'openai/gpt-oss-20b');
      pushGroq(backupTargets, 'groq-oss-120b', 'Groq OSS 120B', 'openai/gpt-oss-120b');
      pushGroq(backupTargets, 'groq-llama', 'Groq Llama', 'llama-3.3-70b-versatile');
      continue;
    }

    if (slot === 'openrouter' && isValidKey(env.OPENROUTER_API_KEY)) {
      const orKey = env.OPENROUTER_API_KEY.trim();
      const orPrimary = (env.OPENROUTER_MODEL || 'openrouter/free').trim();
      const seenOr = new Set<string>();
      const pushOr = (list: ProviderTarget[], id: string, label: string, model: string) => {
        if (!model || seenOr.has(model)) return;
        seenOr.add(model);
        list.push({
          id,
          label,
          kind: 'openai-compat',
          apiKey: orKey,
          baseUrl: 'https://openrouter.ai/api/v1',
          model,
          supportsVision: false,
        });
      };
      pushOr(primaryTargets, 'openrouter', 'OpenRouter', orPrimary);
      pushOr(backupTargets, 'openrouter-free', 'OpenRouter Free', 'openrouter/free');
      pushOr(backupTargets, 'openrouter-gemma', 'OpenRouter Gemma', 'google/gemma-4-31b-it:free');
      pushOr(
        backupTargets,
        'openrouter-llama',
        'OpenRouter Llama',
        'meta-llama/llama-3.3-70b-instruct:free',
      );
      continue;
    }

    if (slot === 'cerebras' && isValidKey(env.CEREBRAS_API_KEY)) {
      const cbKey = env.CEREBRAS_API_KEY.trim();
      const cbPrimary = (env.CEREBRAS_MODEL || 'gpt-oss-120b').trim();
      const seenCb = new Set<string>();
      const pushCb = (list: ProviderTarget[], id: string, label: string, model: string) => {
        if (!model || seenCb.has(model)) return;
        seenCb.add(model);
        list.push({
          id,
          label,
          kind: 'openai-compat',
          apiKey: cbKey,
          baseUrl: 'https://api.cerebras.ai/v1',
          model,
          supportsVision: false,
        });
      };
      pushCb(primaryTargets, 'cerebras', 'Cerebras', cbPrimary);
      pushCb(backupTargets, 'cerebras-qwen', 'Cerebras Qwen', 'qwen-3-32b');
      pushCb(backupTargets, 'cerebras-llama8b', 'Cerebras Llama 8B', 'llama3.1-8b');
      continue;
    }

    if (slot === 'mistral' && isValidKey(env.MISTRAL_API_KEY)) {
      primaryTargets.push({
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
      primaryTargets.push({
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

  return [...primaryTargets, ...backupTargets];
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
  if (target.id.startsWith('openrouter')) {
    headers['X-Title'] = 'JarvisNotes';
  }

  const timeoutMs = request.timeoutMs ?? 45_000;
  const sendRequest = async (withJsonFormat: boolean): Promise<Response> => {
    const body: Record<string, unknown> = {
      model: target.model,
      messages: [
        { role: 'system', content: request.systemInstruction },
        { role: 'user', content: request.prompt },
      ],
    };
    if (withJsonFormat) {
      body.response_format = { type: 'json_object' };
    }
    try {
      return await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Errore di rete/timeout';
      throw new ProviderFailureError(msg, 'transient', 504);
    }
  };

  let res = await sendRequest(Boolean(request.jsonMode));
  if (res.status === 400 && request.jsonMode) {
    res = await sendRequest(false);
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
  private readonly health = new Map<string, ProviderHealthState>();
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

  private getHealth(id: string): ProviderHealthState {
    const existing = this.health.get(id);
    if (existing) return existing;
    const fresh: ProviderHealthState = {
      avgLatencyMs: 0,
      successCount: 0,
      failureCount: 0,
      lastUsedAt: 0,
    };
    this.health.set(id, fresh);
    return fresh;
  }

  private recordFailure(id: string, err: ProviderFailureError): void {
    const h = this.getHealth(id);
    h.failureCount += 1;
    h.lastUsedAt = Date.now();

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
    const baseMs = err.kind === 'quota' ? 60_000 : err.kind === 'rate_limit' ? 6_000 : 20_000;
    const backoff = Math.min(baseMs * 2 ** Math.min(state.failures - 1, 3), 600_000);
    state.cooldownUntil = Date.now() + backoff;
  }

  private recordSuccess(id: string, latencyMs: number): void {
    this.cooldowns.set(id, { failures: 0, cooldownUntil: 0 });
    const h = this.getHealth(id);
    const boundedLatency = Math.max(10, latencyMs);
    h.avgLatencyMs =
      h.avgLatencyMs === 0 ? boundedLatency : Math.round(h.avgLatencyMs * 0.65 + boundedLatency * 0.35);
    h.successCount += 1;
    h.lastUsedAt = Date.now();
  }

  getHealthSnapshot(): Record<string, ProviderHealthState> {
    return Object.fromEntries(this.health.entries());
  }

  private orderCandidates(
    candidates: ProviderTarget[],
    estimatedTokens: number,
    preferredProvider?: string,
  ): ProviderTarget[] {
    // 1. Prioritize targets whose free-tier TPM budget comfortably covers this payload
    const tpmFitting = candidates.filter(
      (t) => getTargetTokenLimits(t).safeTpmTokens >= estimatedTokens,
    );
    const tpmTight = candidates.filter(
      (t) => getTargetTokenLimits(t).safeTpmTokens < estimatedTokens,
    );
    const pool = tpmFitting.length > 0 ? [...tpmFitting, ...tpmTight] : [...candidates];

    // 2. Factor health/latency penalty + optional worker lane affinity (preferredProvider)
    return pool
      .map((target, idx) => {
        const h = this.getHealth(target.id);
        const total = h.successCount + h.failureCount;
        const failureRatio = total > 0 ? h.failureCount / total : 0;
        const latencyPenalty = h.avgLatencyMs > 12_000 ? 2 : h.avgLatencyMs > 6_000 ? 0.5 : 0;
        const matchesPreferred =
          preferredProvider && getProviderFamily(target.id) === preferredProvider;
        const affinityBoost = matchesPreferred && failureRatio === 0 ? -0.25 : 0;
        const penalty = failureRatio * 5 + latencyPenalty + affinityBoost;
        return { target, idx, penalty };
      })
      .sort((a, b) => a.penalty - b.penalty || a.idx - b.idx)
      .map((entry) => entry.target);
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
    const excludeSet = new Set(request.excludeProviders ?? []);
    const visionFilteredChain =
      request.requireVision && request.images && request.images.length > 0
        ? chain.filter((t) => t.supportsVision)
        : chain;

    if (visionFilteredChain.length === 0) {
      throw new ProviderFailureError(
        'Nessun provider vision disponibile per leggere questa slide grafica.',
        'config',
      );
    }

    const nonExcluded =
      excludeSet.size > 0
        ? visionFilteredChain.filter((t) => !excludeSet.has(getProviderFamily(t.id)))
        : visionFilteredChain;
    const eligibleChain = nonExcluded.length > 0 ? nonExcluded : visionFilteredChain;

    const readyTargets = eligibleChain.filter((t) => this.getCooldown(t.id).cooldownUntil <= now);
    const activeCandidates =
      readyTargets.length > 0
        ? readyTargets
        : eligibleChain.filter((t) => !this.getCooldown(t.id).disabledReason);

    if (activeCandidates.length === 0) {
      throw new ProviderFailureError(
        'Configurazione API non valida: verifica le chiavi dei provider nelle impostazioni del server.',
        'config',
      );
    }

    const estimatedTokens = estimatePromptTokens(request);
    const contextCapable = activeCandidates.filter(
      (t) => getTargetTokenLimits(t).maxContextTokens >= estimatedTokens,
    );
    if (contextCapable.length === 0) {
      throw new ProviderFailureError(
        `Il blocco supera la finestra di contesto massima (${estimatedTokens} token stimati) e verrà suddiviso automaticamente.`,
        'context_limit',
        413,
      );
    }

    const candidates = this.orderCandidates(
      contextCapable,
      estimatedTokens,
      request.preferredProvider,
    );

    const primaryId = chain[0].id;
    const deadline = Date.now() + (request.totalBudgetMs ?? 48_000);
    let sawConfigError = false;
    let sawQuotaOrRate = false;
    let sawNonQuotaFailure = false;
    let sawContextLimit = false;
    let lastError: ProviderFailureError | null = null;
    const diagnostics: string[] = [];
    const degradedMap = new Map<string, DegradedProviderInfo>();
    const noteDegraded = (target: ProviderTarget, failure: ProviderFailureError) => {
      if (failure.kind === 'context_limit') return;
      const family = getProviderFamily(target.id);
      const cooldownMs =
        failure.kind === 'config'
          ? 600_000
          : failure.retryAfterMs && failure.retryAfterMs > 0
            ? failure.retryAfterMs
            : failure.kind === 'quota'
              ? 60_000
              : failure.kind === 'rate_limit'
                ? 8_000
                : 15_000;
      degradedMap.set(family, { family, kind: failure.kind, cooldownMs });
    };
    let retries = 0;
    let fallbacks = 0;

    // Optional hedged request on Phase 1 ('analyze'): if candidate[0] stalls beyond hedgedAfterMs, race candidate[1]
    if (
      request.hedgedAfterMs &&
      request.hedgedAfterMs > 0 &&
      candidates.length >= 2 &&
      deadline - Date.now() > request.hedgedAfterMs + 4000
    ) {
      const first = candidates[0];
      const firstFamily = getProviderFamily(first.id);
      const second = candidates.find(
        (c, idx) => idx > 0 && getProviderFamily(c.id) !== firstFamily,
      );
      if (second) {
        const hedgeOutcome = await this.tryHedgedPair(
          first,
          second,
          request,
          deadline,
          request.hedgedAfterMs,
        );
        if (hedgeOutcome.winner) {
          const { target: winTarget, out, latencyMs, hedgedFallback } = hedgeOutcome.winner;
          this.recordSuccess(winTarget.id, latencyMs);
          for (const hf of hedgeOutcome.failures) {
            noteDegraded(hf.target, hf.err);
            this.recordFailure(hf.target.id, hf.err);
          }
          const fallbackUsed = winTarget.id !== primaryId || hedgedFallback;
          return {
            text: out.text,
            providerId: winTarget.id,
            providerFamily: getProviderFamily(winTarget.id),
            providerLabel: winTarget.label,
            model: winTarget.model,
            fallbackUsed,
            fallbackNotice: fallbackUsed
              ? `Elaborazione proseguita automaticamente con un modello alternativo (${winTarget.label} · ${winTarget.model}).`
              : undefined,
            degradedProviders: Array.from(degradedMap.values()),
            tokensInput: out.tokensInput,
            tokensOutput: out.tokensOutput,
            totalTokens: out.totalTokens,
            retries,
            fallbacks: hedgedFallback ? 1 : 0,
          };
        }
        // Record failures from hedged pair and continue with remaining candidates if any
        for (const hf of hedgeOutcome.failures) {
          lastError = hf.err;
          diagnostics.push(`${hf.target.model}: ${hf.err.status ?? hf.err.kind}`);
          noteDegraded(hf.target, hf.err);
          if (hf.err.kind === 'quota' || hf.err.kind === 'rate_limit') sawQuotaOrRate = true;
          else if (hf.err.kind === 'config') {
            sawConfigError = true;
            sawNonQuotaFailure = true;
          } else if (hf.err.kind === 'context_limit') {
            sawContextLimit = true;
            sawNonQuotaFailure = true;
          } else {
            sawNonQuotaFailure = true;
          }
          this.recordFailure(hf.target.id, hf.err);
        }
        const attemptedIds = new Set([first.id, second.id]);
        candidates.splice(0, candidates.length, ...candidates.filter((c) => !attemptedIds.has(c.id)));
        fallbacks += hedgeOutcome.failures.length;
      }
    }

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

        const callStartedAt = Date.now();
        try {
          const rawOut = await this.invoker(target, {
            ...request,
            timeoutMs: effectiveTimeoutMs,
          });
          const normalized: RawInvokeOutput =
            typeof rawOut === 'string'
              ? { text: rawOut, tokensInput: 0, tokensOutput: 0, totalTokens: 0 }
              : rawOut;

          this.recordSuccess(target.id, Date.now() - callStartedAt);
          const fallbackUsed = target.id !== primaryId || fallbacks > 0;
          return {
            text: normalized.text,
            providerId: target.id,
            providerFamily: getProviderFamily(target.id),
            providerLabel: target.label,
            model: target.model,
            fallbackUsed,
            fallbackNotice: fallbackUsed
              ? `Elaborazione proseguita automaticamente con un modello alternativo (${target.label} · ${target.model}).`
              : undefined,
            degradedProviders: Array.from(degradedMap.values()),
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
          noteDegraded(target, failure);
          const cleanDetail = sanitizeLogMessage(failure.message);
          console.warn(
            `[AiRouter] role=${role} provider=${target.id} model=${target.model} attempt=${attempts} kind=${failure.kind} status=${failure.status ?? 'n/a'} msg=${cleanDetail}`,
          );
          if (diagnostics.length < 6) {
            diagnostics.push(`${target.model}: ${failure.status ?? failure.kind}`);
          }

          if (failure.kind === 'context_limit') {
            sawContextLimit = true;
            sawNonQuotaFailure = true;
            break;
          }

          if (failure.kind === 'config') {
            sawConfigError = true;
            sawNonQuotaFailure = true;
            this.recordFailure(target.id, failure);
            break;
          }

          const hasMoreCandidates = targetIdx < candidates.length - 1;

          if (failure.kind === 'quota' || failure.kind === 'rate_limit') {
            sawQuotaOrRate = true;
            if (
              !hasMoreCandidates &&
              attempts < maxAttempts &&
              failure.kind === 'rate_limit' &&
              (!failure.retryAfterMs || failure.retryAfterMs <= 2500) &&
              deadline - Date.now() > 5000
            ) {
              await new Promise((r) => setTimeout(r, Math.min(failure.retryAfterMs ?? 1100, 2500)));
              continue;
            }
            this.recordFailure(target.id, failure);
            break;
          }

          sawNonQuotaFailure = true;
          if (failure.status === 404 || failure.status === 400 || (failure.status === 504 && hasMoreCandidates)) {
            this.recordFailure(target.id, failure);
            break;
          }

          if (attempts < maxAttempts && deadline - Date.now() > 4500) {
            await new Promise((r) => setTimeout(r, 450));
            continue;
          }
          this.recordFailure(target.id, failure);
          break;
        }
      }
    }

    const detailSuffix = diagnostics.length > 0 ? ` [${diagnostics.join(' | ')}]` : '';
    const degradedList = Array.from(degradedMap.values());

    if (sawContextLimit && (!sawQuotaOrRate || lastError?.kind === 'context_limit')) {
      throw new ProviderFailureError(
        `Il blocco supera la finestra di contesto del modello e verrà suddiviso automaticamente.${detailSuffix}`,
        'context_limit',
        413,
        undefined,
        degradedList,
      );
    }
    if (sawConfigError && !sawQuotaOrRate && lastError?.kind === 'config') {
      throw new ProviderFailureError(
        `Configurazione API non valida o chiave mancante. Controlla le chiavi server dei provider.${detailSuffix}`,
        'config',
        undefined,
        undefined,
        degradedList,
      );
    }
    if (sawQuotaOrRate && !sawNonQuotaFailure) {
      throw new ProviderFailureError(
        `Tutti i provider AI disponibili hanno temporaneamente esaurito la quota o il limite di richieste. I progressi salvati sono al sicuro: riprova tra poco.${detailSuffix}`,
        'quota',
        429,
        undefined,
        degradedList,
      );
    }
    if (sawQuotaOrRate) {
      throw new ProviderFailureError(
        `Nessun provider AI ha completato la richiesta (alcuni hanno raggiunto il limite temporaneo e altri hanno restituito errore di modello/rete). I progressi salvati sono al sicuro: riprova tra poco.${detailSuffix}`,
        'quota',
        429,
        undefined,
        degradedList,
      );
    }
    throw new ProviderFailureError(
      `I servizi AI sono temporaneamente non disponibili. I progressi salvati sono stati conservati: riprova tra qualche istante.${detailSuffix}`,
      'transient',
      502,
      undefined,
      degradedList,
    );
  }

  private async tryHedgedPair(
    first: ProviderTarget,
    second: ProviderTarget,
    request: AiCallRequest,
    deadline: number,
    hedgedAfterMs: number,
  ): Promise<{
    winner?: {
      target: ProviderTarget;
      out: RawInvokeOutput;
      latencyMs: number;
      hedgedFallback: boolean;
    };
    failures: Array<{ target: ProviderTarget; err: ProviderFailureError }>;
  }> {
    const failures: Array<{ target: ProviderTarget; err: ProviderFailureError }> = [];
    const invokeOne = async (
      target: ProviderTarget,
      hedgedFallback: boolean,
    ): Promise<{
      target: ProviderTarget;
      out: RawInvokeOutput;
      latencyMs: number;
      hedgedFallback: boolean;
    }> => {
      const started = Date.now();
      const remainingMs = deadline - started;
      const timeoutMs = Math.max(3000, Math.min(request.timeoutMs ?? 45_000, remainingMs - 1000));
      const rawOut = await this.invoker(target, { ...request, timeoutMs });
      const out: RawInvokeOutput =
        typeof rawOut === 'string'
          ? { text: rawOut, tokensInput: 0, tokensOutput: 0, totalTokens: 0 }
          : rawOut;
      return { target, out, latencyMs: Date.now() - started, hedgedFallback };
    };

    const toFailure = (err: unknown): ProviderFailureError =>
      err instanceof ProviderFailureError
        ? err
        : new ProviderFailureError(err instanceof Error ? err.message : String(err), 'transient');

    return new Promise((resolve) => {
      let settled = false;
      let secondStarted = false;
      let pending = 1;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finishIfExhausted = () => {
        if (!settled && pending === 0) {
          settled = true;
          if (timer) clearTimeout(timer);
          resolve({ failures });
        }
      };

      const launch = (target: ProviderTarget, hedgedFallback: boolean) => {
        invokeOne(target, hedgedFallback)
          .then((win) => {
            if (!settled) {
              settled = true;
              if (timer) clearTimeout(timer);
              resolve({ winner: win, failures });
            }
          })
          .catch((err: unknown) => {
            failures.push({ target, err: toFailure(err) });
            pending -= 1;
            if (!settled && !secondStarted && deadline - Date.now() > 4000) {
              secondStarted = true;
              pending += 1;
              if (timer) clearTimeout(timer);
              launch(second, true);
              return;
            }
            finishIfExhausted();
          });
      };

      timer = setTimeout(() => {
        if (!settled && !secondStarted && deadline - Date.now() > 4000) {
          secondStarted = true;
          pending += 1;
          launch(second, true);
        }
      }, hedgedAfterMs);

      launch(first, false);
    });
  }
}

export const defaultAiRouter = new AiRouter();
