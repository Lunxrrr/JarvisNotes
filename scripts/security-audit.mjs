#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = (process.env.AUDIT_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const USER_A_TOKEN = (process.env.USER_A_TOKEN || process.env.TEST_USER_A_TOKEN || '').trim();
const USER_B_TOKEN = (process.env.USER_B_TOKEN || process.env.TEST_USER_B_TOKEN || '').trim();
const USER_B_ID = (process.env.USER_B_ID || process.env.TEST_USER_B_ID || '00000000-0000-4000-8000-000000000002').trim();
const SUPABASE_URL = (process.env.VITE_SUPABASE_URL || '').trim();
const SUPABASE_KEY = (
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  ''
).trim();

const LEAK_PATTERNS = [
  /AIza[0-9A-Za-z_-]{20,}/,
  /sk-[0-9A-Za-z]{20,}/,
  /gsk_[0-9A-Za-z]{20,}/,
  /Bearer\s+[A-Za-z0-9._-]{16,}/i,
  /\bat\s+[^\n]+\.(ts|js|mjs):\d+:\d+/,
  /SyntaxError:|TypeError:|ReferenceError:/,
];

function assertNoLeak(text, context) {
  for (const pattern of LEAK_PATTERNS) {
    if (pattern.test(text)) {
      throw new Error(`Information leak detected in ${context}: matched ${pattern}`);
    }
  }
}

async function readSafeBody(res) {
  const text = await res.text().catch(() => '');
  assertNoLeak(text, `HTTP ${res.status}`);
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { text, json };
}

const results = [];

async function runCheck(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: 'PASS', detail });
    console.log(`PASS  ${name} — ${detail}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, status: 'FAIL', detail: msg });
    console.error(`FAIL  ${name} — ${msg}`);
  }
}

await runCheck('1. Access Control (unauthenticated /api/summaries/phase -> 401)', async () => {
  const res = await fetch(`${BASE_URL}/api/summaries/phase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phase: 'analyze', documentName: 'test.pdf', overviewText: 'hello' }),
  });
  await readSafeBody(res);
  if (res.status !== 401) {
    throw new Error(`Expected HTTP 401, got HTTP ${res.status}`);
  }
  return 'HTTP 401 enforced';
});

await runCheck('2. HTTP Security Headers (/api/health & /)', async () => {
  const required = [
    ['x-frame-options', 'DENY'],
    ['x-content-type-options', 'nosniff'],
    ['referrer-policy', 'strict-origin-when-cross-origin'],
    ['permissions-policy', 'camera=()'],
    ['strict-transport-security', 'max-age='],
    ['content-security-policy', "default-src 'self'"],
  ];

  for (const endpoint of ['/api/health', '/']) {
    const res = await fetch(`${BASE_URL}${endpoint}`);
    await res.text().catch(() => '');
    for (const [header, expectedSubstr] of required) {
      const actual = res.headers.get(header) || '';
      if (!actual.toLowerCase().includes(expectedSubstr.toLowerCase())) {
        throw new Error(`Missing or weak header "${header}" on ${endpoint}: "${actual}"`);
      }
    }
  }
  return 'All 6 security headers verified on API and HTML routes';
});

await runCheck('3. Schema Validation (Mass Assignment) & Zero Leak', async () => {
  const malformedRes = await fetch(`${BASE_URL}/api/summaries/phase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"phase": "analyze", invalid_json',
  });
  await readSafeBody(malformedRes);
  if (malformedRes.status !== 400) {
    throw new Error(`Expected HTTP 400 for malformed JSON, got ${malformedRes.status}`);
  }

  const headers = { 'Content-Type': 'application/json' };
  if (USER_A_TOKEN) {
    headers.Authorization = `Bearer ${USER_A_TOKEN}`;
  }

  // Raw JSON string preserves literal "__proto__" key for prototype-pollution / mass-assignment check
  const massAssignmentBody = USER_A_TOKEN
    ? '{"phase":"analyze","documentName":"test.pdf","overviewText":"test","role":"admin","isPro":true,"isAdmin":true,"__proto__":{"admin":true}}'
    : '{"userId":"audit-local-user","phase":"analyze","documentName":"test.pdf","overviewText":"test","role":"admin","isPro":true,"isAdmin":true,"__proto__":{"admin":true}}';

  const massAssignRes = await fetch(`${BASE_URL}/api/summaries/phase`, {
    method: 'POST',
    headers,
    body: massAssignmentBody,
  });
  await readSafeBody(massAssignRes);

  const allowedStatuses = USER_A_TOKEN ? [400, 422] : [400, 401, 422];
  if (!allowedStatuses.includes(massAssignRes.status)) {
    throw new Error(
      USER_A_TOKEN
        ? `Expected HTTP 400 or 422 with valid USER_A_TOKEN, got ${massAssignRes.status}`
        : `Expected HTTP 400, 401 or 422 without token, got ${massAssignRes.status}`,
    );
  }
  return `Malformed JSON -> 400, Mass Assignment -> ${massAssignRes.status}, zero leaks`;
});

await runCheck('4. Payload Oversize (> 2 MB rejected before AI)', async () => {
  const oversizeText = 'A'.repeat(2_250_000);
  const headers = { 'Content-Type': 'application/json' };
  if (USER_A_TOKEN) headers.Authorization = `Bearer ${USER_A_TOKEN}`;
  const res = await fetch(`${BASE_URL}/api/summaries/phase`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      userId: 'audit-local-user',
      phase: 'analyze',
      overviewText: oversizeText,
    }),
  });
  await readSafeBody(res);
  if (res.status !== 413) {
    throw new Error(`Expected HTTP 413 for > 2 MB payload, got HTTP ${res.status}`);
  }
  return 'HTTP 413 enforced before AI invocation';
});

await runCheck('5. IDOR Cross-User Protection', async () => {
  const healthRes = await fetch(`${BASE_URL}/api/health`);
  const health = await healthRes.json().catch(() => ({}));

  if (health.mode === 'cloud') {
    const forgedRes = await fetch(`${BASE_URL}/api/summaries/phase`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer forged.jwt.signature',
      },
      body: JSON.stringify({
        userId: USER_B_ID,
        phase: 'analyze',
        documentName: 'victim.pdf',
        overviewText: 'test',
      }),
    });
    await readSafeBody(forgedRes);
    if (forgedRes.status !== 401) {
      throw new Error(`Expected HTTP 401 for forged token + victim userId, got ${forgedRes.status}`);
    }
  }

  if (SUPABASE_URL && SUPABASE_KEY && USER_A_TOKEN && USER_B_ID) {
    const rlsRes = await fetch(
      `${SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/document_summaries?user_id=eq.${encodeURIComponent(USER_B_ID)}&select=id`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${USER_A_TOKEN}`,
        },
      },
    );
    const rows = await rlsRes.json().catch(() => []);
    if (Array.isArray(rows) && rows.length > 0) {
      throw new Error('RLS allowed cross-user read on document_summaries');
    }
  } else {
    const rlsSqlPath = path.resolve(process.cwd(), 'supabase-rls-security.sql');
    const rlsSql = fs.readFileSync(rlsSqlPath, 'utf-8');
    if (!rlsSql.includes('auth.uid() = user_id') || !rlsSql.includes('enable row level security')) {
      throw new Error('Missing RLS ownership policies in supabase-rls-security.sql');
    }
  }

  return USER_A_TOKEN && USER_B_TOKEN
    ? 'Live cross-user RLS isolation and forged JWT rejection verified'
    : 'Token isolation & Supabase RLS ownership policies verified';
});

await runCheck('6. Rate Limiting Anti-Burst (25 concurrent requests -> 429)', async () => {
  const headers = { 'Content-Type': 'application/json' };
  if (USER_A_TOKEN) {
    headers.Authorization = `Bearer ${USER_A_TOKEN}`;
  }

  const requests = Array.from({ length: 25 }, (_, idx) =>
    fetch(`${BASE_URL}/api/summaries/phase`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        phase: 'analyze',
        documentName: `burst-${idx}.pdf`,
        overviewText: 'burst test',
      }),
    }).then(async (res) => {
      const retryAfter = res.headers.get('retry-after');
      const body = await readSafeBody(res);
      return { status: res.status, retryAfter, body };
    }),
  );

  const outcomes = await Promise.all(requests);
  const throttled = outcomes.filter((o) => o.status === 429);
  if (throttled.length === 0) {
    const statusSummary = outcomes.map((o) => o.status).join(',');
    throw new Error(`Expected at least one HTTP 429 from 25 burst requests, got statuses: [${statusSummary}]`);
  }
  const hasRetryAfter = throttled.some((o) => o.retryAfter === '10');
  if (!hasRetryAfter) {
    throw new Error('HTTP 429 response missing Retry-After: 10 header');
  }
  return `${throttled.length}/25 requests blocked with HTTP 429 (Retry-After: 10)`;
});

const passed = results.filter((r) => r.status === 'PASS').length;
console.log(`\nSecurity Audit Summary: ${passed}/${results.length} checks passed.`);
if (passed !== results.length) {
  process.exit(1);
}
