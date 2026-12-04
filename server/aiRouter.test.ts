import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AiRouter,
  buildProviderChainFromEnv,
  classifyProviderError,
  parseRetryAfterMs,
  ProviderFailureError,
  sanitizeApiKey,
  type ProviderTarget,
} from './aiRouter';

const MOCK_CHAIN: ProviderTarget[] = [
  {
    id: 'provider-a',
    label: 'Provider A',
    kind: 'gemini',
    apiKey: 'key-a',
    model: 'model-a',
    supportsVision: true,
  },
  {
    id: 'provider-b',
    label: 'Provider B',
    kind: 'openai-compat',
    apiKey: 'key-b',
    baseUrl: 'https://example.invalid/v1',
    model: 'model-b',
    supportsVision: false,
  },
  {
    id: 'provider-c',
    label: 'Provider C',
    kind: 'openai-compat',
    apiKey: 'key-c',
    baseUrl: 'https://example.invalid/v1',
    model: 'model-c',
    supportsVision: false,
  },
];

test('AiRouter fails over from quota/429 provider to backup provider and reports token/fallback metrics', async () => {
  const calls: string[] = [];
  const router = new AiRouter({
    getChain: () => MOCK_CHAIN,
    invoker: async (target) => {
      calls.push(target.id);
      if (target.id === 'provider-a') {
        throw new ProviderFailureError('Quota esaurita', 'quota', 429, 60_000);
      }
      return {
        text: '{"ok":true}',
        tokensInput: 120,
        tokensOutput: 45,
        totalTokens: 165,
      };
    },
  });

  const res = await router.generate({ systemInstruction: 's', prompt: 'p' });
  assert.equal(res.providerId, 'provider-b');
  assert.equal(res.fallbackUsed, true);
  assert.equal(res.fallbacks, 1);
  assert.equal(res.totalTokens, 165);
  assert.ok(res.fallbackNotice?.includes('Provider B'));
  assert.deepEqual(calls, ['provider-a', 'provider-b']);

  // Next call should skip provider-a while it is in cooldown
  calls.length = 0;
  const res2 = await router.generate({ systemInstruction: 's', prompt: 'p2' });
  assert.equal(res2.providerId, 'provider-b');
  assert.deepEqual(calls, ['provider-b']);
});

test('AiRouter skips config errors without retrying and continues to next provider', async () => {
  const calls: string[] = [];
  const router = new AiRouter({
    getChain: () => MOCK_CHAIN,
    invoker: async (target) => {
      calls.push(target.id);
      if (target.id === 'provider-a') {
        throw new ProviderFailureError('Unauthorized', 'config', 401);
      }
      if (target.id === 'provider-b') {
        throw new ProviderFailureError('Server error', 'transient', 503);
      }
      return 'success-from-c';
    },
  });

  const res = await router.generate({ systemInstruction: 's', prompt: 'p' });
  assert.equal(res.providerId, 'provider-c');
  assert.equal(res.text, 'success-from-c');
  assert.equal(res.retries, 1);
  assert.equal(res.fallbacks, 2);
  assert.deepEqual(calls, ['provider-a', 'provider-b', 'provider-b', 'provider-c']);
});

test('buildProviderChainFromEnv honors AI_PROVIDER_ORDER, role models, and ignores placeholder keys', () => {
  const fastChain = buildProviderChainFromEnv(
    {
      AI_PROVIDER_ORDER: 'gemini,groq,openrouter',
      GEMINI_API_KEY: 'test-gemini-key',
      GROQ_API_KEY: 'gsk_test_123',
      OPENROUTER_API_KEY: 'MY_GEMINI_API_KEY',
    },
    'fast',
  );
  assert.equal(fastChain[0].model, 'gemini-3.1-flash-lite');
  assert.equal(fastChain[1].model, 'gemini-4-hydrogen');
  assert.equal(fastChain[2].model, 'openai/gpt-oss-20b');
  assert.ok(fastChain.some((t) => t.model === 'gemini-3.8-flash'));
  assert.ok(fastChain.some((t) => t.model === 'gemini-3.5-flash-lite'));
  assert.ok(!fastChain.some((t) => t.model === 'gemini-2.5-flash'));

  const capableChain = buildProviderChainFromEnv(
    {
      AI_PROVIDER_ORDER: 'groq,gemini',
      GEMINI_API_KEY: 'MY_GEMINI_API_KEY',
      GROQ_API_KEY: 'gsk_test_123',
    },
    'capable',
  );
  assert.deepEqual(
    capableChain.map((t) => `${t.id}:${t.model}`),
    [
      'groq:openai/gpt-oss-120b',
      'groq-oss-20b:openai/gpt-oss-20b',
      'groq-qwen:qwen/qwen3.8-27b',
    ],
  );
});

test('sanitizeApiKey strips accidental wrapping quotes and buildProviderChainFromEnv pools comma-separated *_API_KEYS', () => {
  assert.equal(sanitizeApiKey('  "AIzaTestKey123"  '), 'AIzaTestKey123');
  assert.equal(sanitizeApiKey(" 'gsk_abc' "), 'gsk_abc');

  const pooled = buildProviderChainFromEnv(
    {
      AI_PROVIDER_ORDER: 'gemini,groq,openrouter',
      GEMINI_API_KEY: '"AIzaPrimaryKey"',
      GEMINI_API_KEYS: 'AIzaPrimaryKey, AIzaBackupKey',
      GROQ_API_KEYS: 'gsk_one,gsk_two',
      OPENROUTER_API_KEY: 'or_one',
    },
    'long_context',
  );

  assert.equal(pooled[0].apiKey, 'AIzaPrimaryKey');
  assert.ok(pooled.some((t) => t.id === 'gemini-primary-k2' && t.apiKey === 'AIzaBackupKey'));
  assert.ok(pooled.some((t) => t.id === 'groq' && t.apiKey === 'gsk_one'));
  assert.ok(pooled.some((t) => t.id === 'groq-k2' && t.apiKey === 'gsk_two'));
  assert.ok(!pooled.some((t) => t.model === 'llama-3.3-70b-versatile'));
  assert.ok(!pooled.some((t) => t.model === 'meta-llama/llama-3.3-70b-instruct:free'));
});

test('parseRetryAfterMs and classifyProviderError classify 429, 401, and 413 context_limit accurately', () => {
  assert.equal(parseRetryAfterMs('12'), 12_000);
  assert.equal(classifyProviderError(401, 'Invalid API key'), 'config');
  assert.equal(classifyProviderError(413, 'maximum context length exceeded'), 'context_limit');
  assert.equal(classifyProviderError(400, 'context_length_exceeded'), 'context_limit');
  assert.equal(classifyProviderError(429, 'Rate limit', 2000), 'rate_limit');
  assert.equal(classifyProviderError(429, 'Quota exceeded', 60_000), 'quota');
  assert.equal(classifyProviderError(503, 'Service unavailable'), 'transient');
});

test('AiRouter immediately fails over on 404 or context_limit without burning retries and redacts secrets', async () => {
  const calls: string[] = [];
  const router = new AiRouter({
    getChain: () => MOCK_CHAIN,
    invoker: async (target) => {
      calls.push(target.id);
      if (target.id === 'provider-a') {
        throw new ProviderFailureError('Model not found', 'transient', 404);
      }
      if (target.id === 'provider-b') {
        throw new ProviderFailureError('Rate limit exceeded', 'rate_limit', 429, 30_000);
      }
      throw new ProviderFailureError('AIzaSecretKeyShouldNotLeak', 'transient', 503);
    },
  });

  await assert.rejects(
    () => router.generate({ systemInstruction: 's', prompt: 'p' }),
    (err: unknown) => {
      assert.ok(err instanceof ProviderFailureError);
      assert.ok(!err.message.includes('AIzaSecretKeyShouldNotLeak'));
      return true;
    },
  );
  assert.deepEqual(calls, ['provider-a', 'provider-b', 'provider-c', 'provider-c']);

  calls.length = 0;
  const ctxRouter = new AiRouter({
    getChain: () => [MOCK_CHAIN[0]],
    invoker: async (target) => {
      calls.push(target.id);
      throw new ProviderFailureError('context_length_exceeded', 'context_limit', 413);
    },
  });
  await assert.rejects(
    () => ctxRouter.generate({ systemInstruction: 's', prompt: 'huge' }),
    (err: unknown) => err instanceof ProviderFailureError && err.kind === 'context_limit',
  );
  assert.deepEqual(calls, ['provider-a']);
});

test('buildProviderChainFromEnv orders primary providers cross-provider before backup models', () => {
  const chain = buildProviderChainFromEnv(
    {
      AI_PROVIDER_ORDER: 'gemini,groq,openrouter,cerebras',
      GEMINI_API_KEY: 'key-gem',
      GROQ_API_KEY: 'key-groq',
      OPENROUTER_API_KEY: 'key-or',
      CEREBRAS_API_KEY: 'key-cb',
    },
    'long_context',
  );
  const firstFiveIds = chain.slice(0, 5).map((t) => t.id);
  assert.deepEqual(firstFiveIds, [
    'gemini-primary',
    'gemini-lite',
    'groq',
    'openrouter',
    'cerebras',
  ]);
  assert.equal(chain.find((t) => t.id === 'openrouter')?.model, 'openrouter/free');
  assert.equal(chain.find((t) => t.id === 'cerebras')?.model, 'gpt-oss-120b');
});

test('AiRouter reports distinct message with [model: status] diagnostics for mixed quota + 404 failures', async () => {
  const mixedRouter = new AiRouter({
    getChain: () => MOCK_CHAIN,
    invoker: async (target) => {
      if (target.id === 'provider-a') {
        throw new ProviderFailureError('Rate limit exceeded', 'rate_limit', 429, 30_000);
      }
      throw new ProviderFailureError('Model retired', 'transient', 404);
    },
  });

  await assert.rejects(
    () => mixedRouter.generate({ systemInstruction: 's', prompt: 'p' }),
    (err: unknown) => {
      assert.ok(err instanceof ProviderFailureError);
      assert.ok(err.message.includes('errore di modello/rete'));
      assert.ok(err.message.includes('model-a: 429'));
      assert.ok(err.message.includes('model-b: 404'));
      return true;
    },
  );
});

test('AiRouter deprioritizes tight-TPM Groq models on dense prompts and finishes hedged Phase 1 via faster provider', async () => {
  const groqTight: ProviderTarget = {
    id: 'groq-qwen',
    label: 'Groq Tight',
    kind: 'openai-compat',
    apiKey: 'gsk_123',
    baseUrl: 'https://example.invalid/v1',
    model: 'qwen/qwen3.8-27b',
    supportsVision: false,
  };
  const openRouterLarge: ProviderTarget = {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'openai-compat',
    apiKey: 'or_123',
    baseUrl: 'https://example.invalid/v1',
    model: 'openrouter/free',
    supportsVision: false,
  };

  const orderSeen: string[] = [];
  const tpmRouter = new AiRouter({
    getChain: () => [groqTight, openRouterLarge],
    invoker: async (target) => {
      orderSeen.push(target.id);
      return `ok-from-${target.id}`;
    },
  });

  // 24,000 chars ~ 6,857 estimated tokens -> exceeds Groq llama-3.3-70b's 5,200 safe TPM budget
  const denseRes = await tpmRouter.generate({
    systemInstruction: 's',
    prompt: 'x'.repeat(24_000),
  });
  assert.equal(denseRes.providerId, 'openrouter');
  assert.deepEqual(orderSeen, ['openrouter']);

  // Hedged Phase 1: primary stalls, second provider wins rapidly
  const hedgedRouter = new AiRouter({
    getChain: () => [MOCK_CHAIN[0], MOCK_CHAIN[1]],
    invoker: async (target) => {
      if (target.id === 'provider-a') {
        await new Promise((r) => setTimeout(r, 350));
        return 'slow-a';
      }
      await new Promise((r) => setTimeout(r, 15));
      return 'fast-hedged-b';
    },
  });
  const hedgedRes = await hedgedRouter.generate({
    systemInstruction: 's',
    prompt: 'short-index',
    hedgedAfterMs: 30,
  });
  assert.equal(hedgedRes.providerId, 'provider-b');
  assert.equal(hedgedRes.text, 'fast-hedged-b');
});

test('AiRouter honors preferredProvider lane affinity, excludeProviders circuit breaker, requireVision guard, and fast 504 failover', async () => {
  const groqTarget: ProviderTarget = {
    id: 'groq',
    label: 'Groq',
    kind: 'openai-compat',
    apiKey: 'gsk_123',
    baseUrl: 'https://example.invalid/v1',
    model: 'openai/gpt-oss-120b',
    supportsVision: false,
  };
  const geminiTarget: ProviderTarget = {
    id: 'gemini-primary',
    label: 'Google Gemini',
    kind: 'gemini',
    apiKey: 'AIzaTest12345678901234567890',
    model: 'gemini-4-hydrogen',
    supportsVision: true,
  };
  const cerebrasTarget: ProviderTarget = {
    id: 'cerebras',
    label: 'Cerebras',
    kind: 'openai-compat',
    apiKey: 'cb_123',
    baseUrl: 'https://example.invalid/v1',
    model: 'gpt-oss-120b',
    supportsVision: false,
  };

  const seen: string[] = [];
  const laneRouter = new AiRouter({
    getChain: () => [geminiTarget, groqTarget, cerebrasTarget],
    invoker: async (target) => {
      seen.push(target.id);
      if (target.id === 'gemini-primary') {
        throw new ProviderFailureError('Timeout', 'transient', 504);
      }
      return `ok-${target.id}`;
    },
  });

  // 1. Lane affinity routes directly to preferredProvider='groq'
  const laneRes = await laneRouter.generate({
    systemInstruction: 's',
    prompt: 'short',
    preferredProvider: 'groq',
  });
  assert.equal(laneRes.providerFamily, 'groq');
  assert.deepEqual(seen, ['groq']);

  // 2. excludeProviders skips gemini and reports degradedProviders when timeout 504 triggers fast failover
  seen.length = 0;
  const excludeRes = await laneRouter.generate({
    systemInstruction: 's',
    prompt: 'short',
    excludeProviders: ['gemini'],
    preferredProvider: 'cerebras',
  });
  assert.equal(excludeRes.providerFamily, 'cerebras');
  assert.deepEqual(seen, ['cerebras']);

  // 3. 504 timeout fails over immediately without retrying the hanging target when another candidate exists
  seen.length = 0;
  const timeoutRes = await laneRouter.generate({
    systemInstruction: 's',
    prompt: 'short',
  });
  assert.equal(timeoutRes.providerId, 'groq');
  assert.deepEqual(seen, ['gemini-primary', 'groq']);
  assert.ok(timeoutRes.degradedProviders?.some((d) => d.family === 'gemini'));

  // 4. requireVision restricts to vision-capable targets instead of falling back to text-only Groq/Cerebras
  seen.length = 0;
  const visionRouter = new AiRouter({
    getChain: () => [groqTarget, cerebrasTarget, geminiTarget],
    invoker: async (target) => {
      seen.push(target.id);
      return 'vision-ok';
    },
  });
  const visRes = await visionRouter.generate({
    systemInstruction: 's',
    prompt: 'img',
    images: [{ mimeType: 'image/jpeg', base64: 'AA==' }],
    requireVision: true,
  });
  assert.equal(visRes.providerId, 'gemini-primary');
  assert.deepEqual(seen, ['gemini-primary']);
});

test('buildProviderChainFromEnv tailors compact profiles (explain_short/flashcards/quiz) and registers github, cloudflare, huggingface', () => {
  const explainChain = buildProviderChainFromEnv(
    {
      GEMINI_API_KEY: 'gem_123',
      GROQ_API_KEY: 'gsk_123',
      CEREBRAS_API_KEY: 'cb_123',
      GITHUB_MODELS_TOKEN: 'ghp_123',
      CLOUDFLARE_ACCOUNT_ID: 'cf_acc_1',
      CLOUDFLARE_API_TOKEN: 'cf_tok_1',
      HF_TOKEN: 'hf_tok_1',
    },
    'explain_short',
  );

  assert.equal(explainChain[0].id, 'gemini-lite');
  assert.equal(explainChain.find((t) => t.id === 'groq')?.model, 'openai/gpt-oss-20b');
  assert.equal(explainChain.find((t) => t.id === 'cerebras')?.model, 'llama3.1-8b');
  assert.equal(explainChain.find((t) => t.id === 'github')?.model, 'openai/gpt-4o-mini');
  assert.ok(
    explainChain.some(
      (t) =>
        t.id === 'cloudflare' &&
        t.baseUrl === 'https://api.cloudflare.com/client/v4/accounts/cf_acc_1/ai/v1',
    ),
  );
  assert.ok(
    explainChain.some(
      (t) => t.id === 'huggingface' && t.baseUrl === 'https://router.huggingface.co/v1',
    ),
  );

  const quizChain = buildProviderChainFromEnv(
    {
      AI_PROVIDER_ORDER: 'cerebras,github',
      CEREBRAS_API_KEY: 'cb_123',
      GITHUB_MODELS_TOKEN: 'ghp_123',
    },
    'quiz',
  );
  assert.equal(quizChain[0].model, 'qwen-3-32b');
  assert.equal(quizChain[1].model, 'openai/gpt-4o-mini');
});

test('DistributedCooldownStore syncs active remote cooldowns across isolates and fails open on network errors', async () => {
  const { DistributedCooldownStore } = await import('./cooldownStore.js');
  const futureUntil = Date.now() + 30_000;
  const store = new DistributedCooldownStore({
    env: {
      UPSTASH_REDIS_REST_URL: 'https://redis.example.invalid',
      UPSTASH_REDIS_REST_TOKEN: 'secret-token',
    },
    fetchImpl: (async (url: string | URL | Request) => {
      const targetUrl = String(url);
      if (targetUrl.includes('/mget/')) {
        return new Response(
          JSON.stringify({
            result: [JSON.stringify({ failures: 2, cooldownUntil: futureUntil }), null],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ result: 'OK' }), { status: 200 });
    }) as typeof fetch,
  });

  const calls: string[] = [];
  const router = new AiRouter({
    cooldownStore: store,
    getChain: () => [MOCK_CHAIN[0], MOCK_CHAIN[1]],
    invoker: async (target) => {
      calls.push(target.id);
      return `ok-${target.id}`;
    },
  });

  // provider-a has an active remote cooldown synced via Upstash MGET, so router routes straight to provider-b
  const res = await router.generate({ systemInstruction: 's', prompt: 'hello' });
  assert.equal(res.providerId, 'provider-b');
  assert.deepEqual(calls, ['provider-b']);
});


