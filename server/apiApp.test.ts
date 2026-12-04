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
