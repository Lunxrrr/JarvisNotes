import express, { type NextFunction, type Request, type Response } from 'express';
import { createHash } from 'node:crypto';
import {
  checkSummaryRateLimit,
  handleClassifyUpload,
  handleHealth,
  handleStudyGenerate,
  handleSummaryPhase,
  hasServerSupabaseConfig,
  readJsonBody,
  resolveAuthenticatedUserId,
  sendJson,
  type ApiRequest,
  type ApiResponse,
} from './handlers.js';

export {
  checkSummaryRateLimit,
  handleClassifyUpload,
  handleHealth,
  handleStudyGenerate,
  handleSummaryPhase,
  hasServerSupabaseConfig,
  readJsonBody,
  resolveAuthenticatedUserId,
  sendJson,
  type ApiRequest,
  type ApiResponse,
};

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
};

export function applySecurityHeaders(res: Pick<ApiResponse, 'setHeader'>): void {
  for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(header, value);
  }
}

export const BURST_WINDOW_MS = 10_000;
export const BURST_MAX_REQUESTS = 20;
const BURST_IP_CEILING = 40;
const MAX_BURST_BUCKETS = 5_000;

const burstBuckets = new Map<string, number[]>();

function pruneExpiredBurstBuckets(now = Date.now()): void {
  for (const [key, timestamps] of burstBuckets.entries()) {
    const active = timestamps.filter((ts) => now - ts < BURST_WINDOW_MS);
    if (active.length === 0) {
      burstBuckets.delete(key);
    } else if (active.length !== timestamps.length) {
      burstBuckets.set(key, active);
    }
  }
  if (burstBuckets.size > MAX_BURST_BUCKETS) {
    const excess = burstBuckets.size - MAX_BURST_BUCKETS;
    let removed = 0;
    for (const key of burstBuckets.keys()) {
      burstBuckets.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

const cleanupTimer = setInterval(() => {
  pruneExpiredBurstBuckets();
}, 30_000);
cleanupTimer.unref?.();

export function resetApiBurstRateLimit(): void {
  burstBuckets.clear();
}

function getClientIp(req: ApiRequest): string {
  const fwd = req.headers?.['x-forwarded-for'];
  const rawFwd = Array.isArray(fwd) ? fwd[0] : fwd;
  if (typeof rawFwd === 'string' && rawFwd.trim()) {
    return rawFwd.split(',')[0].trim().slice(0, 80);
  }
  const realIp = req.headers?.['x-real-ip'];
  const rawRealIp = Array.isArray(realIp) ? realIp[0] : realIp;
  if (typeof rawRealIp === 'string' && rawRealIp.trim()) {
    return rawRealIp.trim().slice(0, 80);
  }
  const sockAddr = (req as { ip?: string; socket?: { remoteAddress?: string } }).ip ||
    req.socket?.remoteAddress;
  return typeof sockAddr === 'string' && sockAddr.trim() ? sockAddr.trim().slice(0, 80) : 'unknown';
}

function extractTokenBucketKey(req: ApiRequest): string | null {
  const rawAuth = req.headers?.authorization;
  const auth = typeof rawAuth === 'string' ? rawAuth.trim() : '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;

  const parts = token.split('.');
  if (parts.length === 3 && parts[1]) {
    try {
      const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf-8');
      const parsed = JSON.parse(payloadJson) as { sub?: unknown };
      if (typeof parsed.sub === 'string' && parsed.sub.trim().length > 0) {
        return `user:${parsed.sub.trim().slice(0, 128)}`;
      }
    } catch {
      // Fall back to hashed token digest below
    }
  }
  const digest = createHash('sha256').update(token).digest('hex').slice(0, 24);
  return `token:${digest}`;
}

function consumeBurstBucket(key: string, limit: number, now: number): boolean {
  const existing = burstBuckets.get(key) ?? [];
  const active = existing.filter((ts) => now - ts < BURST_WINDOW_MS);
  if (active.length >= limit) {
    burstBuckets.set(key, active);
    return false;
  }
  active.push(now);
  burstBuckets.set(key, active);
  return true;
}

export function checkApiBurstRateLimit(req: ApiRequest): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  if (burstBuckets.size > 500) {
    pruneExpiredBurstBuckets(now);
  }

  const clientIp = getClientIp(req);
  const tokenKey = extractTokenBucketKey(req);

  if (tokenKey) {
    const userAllowed = consumeBurstBucket(tokenKey, BURST_MAX_REQUESTS, now);
    const ipAllowed = consumeBurstBucket(`ip-cap:${clientIp}`, BURST_IP_CEILING, now);
    if (!userAllowed || !ipAllowed) {
      return { allowed: false, retryAfterSeconds: 10 };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  const ipAllowed = consumeBurstBucket(`ip:${clientIp}`, BURST_MAX_REQUESTS, now);
  if (!ipAllowed) {
    return { allowed: false, retryAfterSeconds: 10 };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function enforceApiBurstRateLimit(req: ApiRequest, res: ApiResponse): boolean {
  const check = checkApiBurstRateLimit(req);
  if (!check.allowed) {
    res.setHeader('Retry-After', String(check.retryAfterSeconds));
    sendJson(res, 429, {
      error: 'Troppe richieste. Riprova tra qualche secondo.',
    });
    return false;
  }
  return true;
}

export function createApiApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // HTTP Security Headers on all routes (API + Vite/static pages)
  app.use((_req: Request, res: Response, next: NextFunction) => {
    applySecurityHeaders(res as unknown as ApiResponse);
    next();
  });

  // Anti-burst rate limiter across all /api/* endpoints (20 req / 10s per userId or IP)
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (!enforceApiBurstRateLimit(req as unknown as ApiRequest, res as unknown as ApiResponse)) {
      return;
    }
    next();
  });

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (req, res) => handleHealth(req, res));
  app.post('/api/ai/classify-upload', (req, res) => {
    void handleClassifyUpload(req, res);
  });
  app.post('/api/summaries/phase', (req, res) => {
    void handleSummaryPhase(req, res);
  });
  app.post('/api/study/generate', (req, res) => {
    void handleStudyGenerate(req, res);
  });

  // Centralized error handler: zero stack trace or key leaks on malformed/oversize payloads
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const e = err as { status?: number; statusCode?: number; type?: string };
    const status = e?.status ?? e?.statusCode;
    if (e?.type === 'entity.too.large' || status === 413) {
      sendJson(res as unknown as ApiResponse, 413, {
        error: 'Il contenuto inviato supera la dimensione massima consentita (2 MB).',
      });
      return;
    }
    if (e?.type === 'entity.parse.failed' || (err instanceof SyntaxError && status === 400)) {
      sendJson(res as unknown as ApiResponse, 400, {
        error: 'Richiesta JSON non valida.',
      });
      return;
    }
    sendJson(res as unknown as ApiResponse, 500, {
      error: 'Errore interno del server.',
    });
  });

  return app;
}
