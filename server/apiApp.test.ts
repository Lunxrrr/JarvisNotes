import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import {
  handleHealth,
  resolveAuthenticatedUserId,
  type ApiRequest,
  type ApiResponse,
} from './apiApp';
import healthHandler from '../api/health';
import classifyHandler from '../api/ai/classify-upload';
import phaseHandler from '../api/summaries/phase';
import studyHandler from '../api/study/generate';

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: '',
    setHeader(name: string, val: string) {
      this.headers[name.toLowerCase()] = val;
    },
    end(chunk?: string) {
      if (chunk) this.body = chunk;
    },
  };
  return res as unknown as ApiResponse & {
    statusCode: number;
    headers: Record<string, string>;
    body: string;
  };
}

function createMockReq(options: {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}): ApiRequest {
  const emitter = new EventEmitter() as ApiRequest;
  emitter.method = options.method || 'GET';
  emitter.headers = options.headers || {};
  emitter.body = options.body;
  emitter.destroy = () => emitter;
  return emitter;
}

test('resolveAuthenticatedUserId rejects missing Bearer token when Supabase env is configured', async () => {
  const req = createMockReq({ headers: {} });
  const uid = await resolveAuthenticatedUserId(
    req,
    { userId: 'local-riccardo' },
    {
      env: {
        VITE_SUPABASE_URL: 'https://demo.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo',
      },
    },
  );
  assert.equal(uid, null);
});

test('resolveAuthenticatedUserId verifies Bearer token via Supabase auth endpoint', async () => {
  const req = createMockReq({ headers: { authorization: 'Bearer valid-jwt' } });
  const uid = await resolveAuthenticatedUserId(
    req,
    {},
    {
      env: {
        VITE_SUPABASE_URL: 'https://demo.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo',
      },
      fetchImpl: (async () =>
        new Response(JSON.stringify({ id: 'user-uuid-123' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch,
    },
  );
  assert.equal(uid, 'user-uuid-123');
});

test('resolveAuthenticatedUserId supports local userId only when Supabase env is absent', async () => {
  const req = createMockReq({ headers: {} });
  const uid = await resolveAuthenticatedUserId(
    req,
    { userId: 'local-riccardo' },
    { env: {} },
  );
  assert.equal(uid, 'local-riccardo');
});

test('Vercel serverless handlers enforce HTTP methods and return valid JSON', async () => {
  const healthRes = createMockRes();
  handleHealth(createMockReq({ method: 'GET' }), healthRes);
  assert.equal(healthRes.statusCode, 200);
  assert.equal(JSON.parse(healthRes.body).ok, true);

  const wrongHealth = createMockRes();
  healthHandler(createMockReq({ method: 'POST' }), wrongHealth);
  assert.equal(wrongHealth.statusCode, 405);

  const wrongClassify = createMockRes();
  await classifyHandler(createMockReq({ method: 'GET' }), wrongClassify);
  assert.equal(wrongClassify.statusCode, 405);

  const wrongPhase = createMockRes();
  await phaseHandler(createMockReq({ method: 'GET' }), wrongPhase);
  assert.equal(wrongPhase.statusCode, 405);

  const wrongStudy = createMockRes();
  await studyHandler(createMockReq({ method: 'GET' }), wrongStudy);
  assert.equal(wrongStudy.statusCode, 405);
});

test('Vercel phase and study handlers reject unauthenticated calls in local mode without userId', async () => {
  const res = createMockRes();
  await phaseHandler(
    createMockReq({
      method: 'POST',
      body: { phase: 'analyze', documentName: 'test.pdf', overviewText: 'test' },
    }),
    res,
  );
  assert.equal(res.statusCode, 401);

  const studyRes = createMockRes();
  await studyHandler(
    createMockReq({
      method: 'POST',
      body: { mode: 'quiz', sourceText: 'Stack LIFO' },
    }),
    studyRes,
  );
  assert.equal(studyRes.statusCode, 401);
});

test('Vercel classify handler validates missing files after auth check', async () => {
  const res = createMockRes();
  await classifyHandler(
    createMockReq({
      method: 'POST',
      body: { userId: 'local-riccardo', files: [] },
    }),
    res,
  );
  // 401 if Supabase configured in test env, 400 if local mode
  assert.ok(res.statusCode === 400 || res.statusCode === 401);
});

test('readJsonBody handles Buffer body and readableEnded streams safely', async () => {
  const { readJsonBody } = await import('./handlers.js');
  const bufReq = createMockReq({
    method: 'POST',
    body: Buffer.from(JSON.stringify({ phase: 'analyze', ok: true }), 'utf-8'),
  });
  const parsed = await readJsonBody(bufReq);
  assert.equal(parsed.phase, 'analyze');
  assert.equal(parsed.ok, true);

  const endedReq = createMockReq({ method: 'POST' });
  endedReq.readableEnded = true;
  const empty = await readJsonBody(endedReq);
  assert.deepEqual(empty, {});
});

test('applySecurityHeaders sets all required OWASP HTTP security headers', async () => {
  const { applySecurityHeaders } = await import('./apiApp.js');
  const res = createMockRes();
  applySecurityHeaders(res);
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.match(res.headers['permissions-policy'], /camera=\(\)/);
  assert.match(res.headers['strict-transport-security'], /max-age=63072000/);
  assert.match(res.headers['content-security-policy'], /default-src 'self'/);
  assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
});

test('enforceApiBurstRateLimit blocks burst above 20 requests in 10s with HTTP 429 and Retry-After: 10', async () => {
  const { enforceApiBurstRateLimit, resetApiBurstRateLimit } = await import('./apiApp.js');
  resetApiBurstRateLimit();

  const statuses: number[] = [];
  let retryAfterHeader = '';
  let bodyJson: { error?: string } = {};

  for (let i = 0; i < 25; i++) {
    const req = createMockReq({
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.99' },
    });
    const res = createMockRes();
    const allowed = enforceApiBurstRateLimit(req, res);
    if (!allowed) {
      statuses.push(res.statusCode);
      retryAfterHeader = res.headers['retry-after'] || '';
      bodyJson = JSON.parse(res.body || '{}');
    } else {
      statuses.push(200);
    }
  }

  assert.equal(statuses.filter((s) => s === 200).length, 20);
  assert.equal(statuses.filter((s) => s === 429).length, 5);
  assert.equal(retryAfterHeader, '10');
  assert.equal(bodyJson.error, 'Troppe richieste. Riprova tra qualche secondo.');

  resetApiBurstRateLimit();
});

test('Zod schemas reject unexpected extra fields (mass assignment) and readJsonBody rejects > 2MB', async () => {
  const { ZodSummaryPhaseRequest, ZodStudyGenerateRequest } = await import('./securitySchemas.js');
  const phaseRes = ZodSummaryPhaseRequest.safeParse({
    phase: 'analyze',
    overviewText: 'hello',
    isAdmin: true,
    role: 'superuser',
  });
  assert.equal(phaseRes.success, false);

  const studyRes = ZodStudyGenerateRequest.safeParse({
    mode: 'quiz',
    sourceText: 'Stack LIFO',
    extraRole: 'admin',
  });
  assert.equal(studyRes.success, false);

  const { readJsonBody } = await import('./handlers.js');
  const largeReq = createMockReq({ method: 'POST', headers: {} });
  const promise = readJsonBody(largeReq);
  largeReq.emit('data', Buffer.alloc(2 * 1024 * 1024 + 100, 'a'));
  await assert.rejects(promise, /PAYLOAD_TOO_LARGE/);
});

test('handleSummaryPhase rejects mass assignment (role, isPro, __proto__) with HTTP 400 after auth', async () => {
  const { handleSummaryPhase } = await import('./handlers.js');
  const prevUrl = process.env.VITE_SUPABASE_URL;
  const prevKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  delete process.env.VITE_SUPABASE_URL;
  delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  try {
    const bodyWithProto = JSON.parse(
      '{"userId":"local-riccardo","phase":"analyze","overviewText":"test","role":"admin","isPro":true,"__proto__":{"admin":true}}',
    );
    const req = createMockReq({ method: 'POST', body: bodyWithProto });
    const res = createMockRes();
    await handleSummaryPhase(req, res);
    assert.equal(res.statusCode, 400);

    const roleOnlyReq = createMockReq({
      method: 'POST',
      body: { userId: 'local-riccardo', phase: 'analyze', overviewText: 'test', role: 'admin', isPro: true },
    });
    const roleOnlyRes = createMockRes();
    await handleSummaryPhase(roleOnlyReq, roleOnlyRes);
    assert.equal(roleOnlyRes.statusCode, 400);
  } finally {
    if (prevUrl !== undefined) process.env.VITE_SUPABASE_URL = prevUrl;
    if (prevKey !== undefined) process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevKey;
  }
});


