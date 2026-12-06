import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI, Type } from '@google/genai';
import {
  buildProviderChainFromEnv,
  defaultAiRouter,
  getActiveProviderFamiliesFromEnv,
  getProviderFamily,
  ProviderFailureError,
  sanitizeApiKey,
  type AiImagePart,
} from './aiRouter.js';
import {
  buildPhaseAPrompt,
  buildPhaseBPrompt,
  extractJsonObject,
  normalizeOutline,
  parsePhaseBOutput,
  PHASE_A_SCHEMA,
  PHASE_A_SYSTEM,
  PHASE_B_SYSTEM,
  PHASE_C_SCHEMA,
  PHASE_C_SYSTEM,
  PHASE_D_SCHEMA,
  PHASE_D_SYSTEM,
} from './summaryPrompts.js';
import {
  buildExplainShortPrompt,
  buildFlashcardsPrompt,
  buildQuizPrompt,
  EXPLAIN_SHORT_SYSTEM,
  FLASHCARDS_SCHEMA,
  FLASHCARDS_SYSTEM,
  normalizeFlashcards,
  normalizeQuizQuestions,
  QUIZ_SCHEMA,
  QUIZ_SYSTEM,
} from './studyPrompts.js';
import {
  ZodClassifyUploadRequest,
  ZodStudyGenerateRequest,
  ZodSummaryPhaseRequest,
} from './securitySchemas.js';
import type { OutlineTopic } from '../src/utils/summaryTypes.js';

export type ApiRequest = IncomingMessage & {
  body?: unknown;
  method?: string;
  readableEnded?: boolean;
};

export type ApiResponse = ServerResponse & {
  status?: (code: number) => ApiResponse;
  json?: (payload: unknown) => void;
};

type IncomingFileSummary = {
  name: string;
  mimeType: string;
  size: number;
  textExcerpt?: string;
  pdfBase64?: string;
};

type IncomingFolder = {
  id: string;
  name: string;
  path: string;
};

type ClassificationResponse = {
  action: 'existing' | 'create_folder';
  folderId: string;
  suggestedFolderName: string;
  reason: string;
};

type RateBucket = {
  starts: number[];
  phases: number[];
  classifies: number[];
};

const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
const userRateBuckets = new Map<string, RateBucket>();
const UNSAFE_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasUnsafePrototypeKeys(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafePrototypeKeys(item, depth + 1));
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (UNSAFE_PROTO_KEYS.has(key)) return true;
    if (hasUnsafePrototypeKeys((value as Record<string, unknown>)[key], depth + 1)) {
      return true;
    }
  }
  return false;
}

function sanitizeFolderName(value: string): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || 'Nuova cartella';
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = sanitizeApiKey(process.env.GEMINI_API_KEY);
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function sendJson(res: ApiResponse, statusCode: number, payload: unknown): void {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const statusRes = res.status(statusCode);
    if (typeof statusRes.json === 'function') {
      statusRes.json(payload);
      return;
    }
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export async function readJsonBody(
  req: ApiRequest,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<Record<string, unknown>> {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) {
      const raw = req.body.toString('utf-8').trim();
      if (!raw) return {};
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      } catch {
        throw new Error('INVALID_JSON');
      }
    }
    if (typeof req.body === 'string') {
      const trimmed = req.body.trim();
      if (!trimmed) return {};
      try {
        const parsed = JSON.parse(trimmed);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      } catch {
        throw new Error('INVALID_JSON');
      }
    }
    if (typeof req.body === 'object') {
      return req.body as Record<string, unknown>;
    }
  }

  if (req.readableEnded) {
    return {};
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });

    req.on('error', () => reject(new Error('READ_ERROR')));
  });
}

export function checkSummaryRateLimit(
  userId: string,
  kind: 'start' | 'phase' | 'classify',
): { allowed: boolean; message?: string } {
  const now = Date.now();
  const bucket = userRateBuckets.get(userId) || { starts: [], phases: [], classifies: [] };
  bucket.starts = bucket.starts.filter((t) => now - t < 10 * 60_000);
  bucket.phases = bucket.phases.filter((t) => now - t < 5 * 60_000);
  bucket.classifies = bucket.classifies.filter((t) => now - t < 10 * 60_000);

  if (kind === 'classify') {
    if (bucket.classifies.length >= 30) {
      userRateBuckets.set(userId, bucket);
      return {
        allowed: false,
        message: 'Hai effettuato diverse classificazioni negli ultimi minuti. Riprova tra poco.',
      };
    }
    bucket.classifies.push(now);
    userRateBuckets.set(userId, bucket);
    return { allowed: true };
  }

  if (kind === 'start' && bucket.starts.length >= 15) {
    userRateBuckets.set(userId, bucket);
    return {
      allowed: false,
      message: 'Hai avviato diverse generazioni negli ultimi minuti. Attendi qualche minuto prima di generarne altre.',
    };
  }
  if (bucket.phases.length >= 180) {
    userRateBuckets.set(userId, bucket);
    return {
      allowed: false,
      message: 'Troppe richieste ravvicinate al servizio di riepilogo. Riprova tra qualche istante.',
    };
  }

  if (kind === 'start') bucket.starts.push(now);
  bucket.phases.push(now);
  userRateBuckets.set(userId, bucket);
  return { allowed: true };
}

export function hasServerSupabaseConfig(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const supabaseUrl = env.VITE_SUPABASE_URL?.trim();
  const supabaseKey =
    env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() || env.VITE_SUPABASE_ANON_KEY?.trim();
  return Boolean(supabaseUrl && supabaseKey);
}

export async function resolveAuthenticatedUserId(
  req: ApiRequest,
  body: Record<string, unknown>,
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  },
): Promise<string | null> {
  const env = options?.env ?? process.env;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const supabaseUrl = env.VITE_SUPABASE_URL?.trim();
  const supabaseKey =
    env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() || env.VITE_SUPABASE_ANON_KEY?.trim();

  if (supabaseUrl && supabaseKey) {
    const rawHeader = req.headers?.authorization;
    const authHeader = typeof rawHeader === 'string' ? rawHeader : '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return null;
    try {
      const res = await fetchImpl(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/user`, {
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: supabaseKey,
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return null;
      const user = (await res.json()) as { id?: string };
      return typeof user?.id === 'string' && user.id ? user.id : null;
    } catch {
      return null;
    }
  }

  const localUid = typeof body?.userId === 'string' ? body.userId.trim() : '';
  if (!localUid || localUid.length > 160) return null;
  return localUid;
}

export function countActiveProviderFamilies(
  env: Record<string, string | undefined> = process.env,
): number {
  const chain = buildProviderChainFromEnv(env, 'long_context');
  return new Set(chain.map((t) => getProviderFamily(t.id))).size;
}

export function handleHealth(_req: ApiRequest, res: ApiResponse): void {
  const activeProviderFamilies = getActiveProviderFamiliesFromEnv();
  sendJson(res, 200, {
    ok: true,
    mode: hasServerSupabaseConfig() ? 'cloud' : 'local',
    activeProvidersCount: activeProviderFamilies.length,
    activeProviderFamilies,
  });
}

export async function handleClassifyUpload(req: ApiRequest, res: ApiResponse): Promise<void> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (err: unknown) {
    const code = err instanceof Error ? err.message : '';
    sendJson(res, code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
      error:
        code === 'PAYLOAD_TOO_LARGE'
          ? 'Il contenuto inviato supera la dimensione massima consentita.'
          : 'Richiesta JSON non valida.',
    });
    return;
  }

  const authUserId = await resolveAuthenticatedUserId(req, body);
  if (!authUserId) {
    sendJson(res, 401, { error: 'Sessione non valida: effettua nuovamente l’accesso.' });
    return;
  }

  const rateCheck = checkSummaryRateLimit(authUserId, 'classify');
  if (!rateCheck.allowed) {
    sendJson(res, 429, { error: rateCheck.message });
    return;
  }

  const parsedClassify = hasUnsafePrototypeKeys(body)
    ? { success: false as const }
    : ZodClassifyUploadRequest.safeParse(body);
  if (!parsedClassify.success) {
    sendJson(res, 400, { error: 'Payload della richiesta non valido o con campi non consentiti.' });
    return;
  }

  if (!Array.isArray(body?.files) || body.files.length === 0 || body.files.length > 20) {
    sendJson(res, 400, { error: 'Seleziona da 1 a 20 file da analizzare.' });
    return;
  }

  const validFiles: IncomingFileSummary[] = [];
  for (const raw of body.files) {
    if (!raw || typeof raw !== 'object') {
      sendJson(res, 400, { error: 'Dati file non validi.' });
      return;
    }
    const f = raw as Record<string, unknown>;
    const name = typeof f.name === 'string' ? f.name.trim().slice(0, 255) : '';
    if (!name) {
      sendJson(res, 400, { error: 'Nome file mancante.' });
      return;
    }
    const mimeType =
      typeof f.mimeType === 'string' ? f.mimeType.slice(0, 120) : 'application/octet-stream';
    const size = typeof f.size === 'number' && Number.isFinite(f.size) ? Math.max(0, f.size) : 0;
    const textExcerpt = typeof f.textExcerpt === 'string' ? f.textExcerpt.trim().slice(0, 6000) : '';
    const pdfBase64 =
      typeof f.pdfBase64 === 'string' &&
      mimeType === 'application/pdf' &&
      f.pdfBase64.length <= 4_000_000 &&
      /^[A-Za-z0-9+/=]+$/.test(f.pdfBase64)
        ? f.pdfBase64
        : undefined;

    validFiles.push({ name, mimeType, size, textExcerpt, pdfBase64 });
  }

  const validFolders: IncomingFolder[] = [];
  if (Array.isArray(body.folders)) {
    for (const raw of body.folders.slice(0, 200)) {
      if (!raw || typeof raw !== 'object') continue;
      const folder = raw as Record<string, unknown>;
      const id = typeof folder.id === 'string' ? folder.id.trim().slice(0, 120) : '';
      const name = typeof folder.name === 'string' ? folder.name.trim().slice(0, 200) : '';
      const folderPath = typeof folder.path === 'string' ? folder.path.trim().slice(0, 400) : name;
      if (id && name) {
        validFolders.push({ id, name, path: folderPath || name });
      }
    }
  }

  const folderCatalogText =
    validFolders.length > 0
      ? validFolders.map((f) => `- id="${f.id}" | percorso="${f.path}"`).join('\n')
      : '(Nessuna cartella esistente nel workspace)';

  const filesSummaryText = validFiles
    .map((f, idx) => {
      const header = `File ${idx + 1}: "${f.name}" (${f.mimeType}, ${Math.max(1, Math.ceil(f.size / 1024))} KB)`;
      const excerpt = f.textExcerpt
        ? `Estratto contenuto:\n${f.textExcerpt}`
        : 'Estratto testo non disponibile direttamente (valuta dal file allegato o dal titolo).';
      return `${header}\n${excerpt}`;
    })
    .join('\n\n---\n\n');

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  for (const f of validFiles) {
    if (f.pdfBase64 && !f.textExcerpt) {
      parts.push({
        inlineData: {
          mimeType: 'application/pdf',
          data: f.pdfBase64,
        },
      });
    }
  }

  const textPromptText = `Cartelle già presenti nel workspace:\n${folderCatalogText}\n\nDocumenti da classificare:\n${filesSummaryText}`;
  const textPromptPart = { text: textPromptText };

  const systemInstruction =
    "Sei l'assistente di JarvisNotes per studenti universitari. Analizza il contenuto dei documenti caricati e decidi la cartella migliore. " +
    "Se tra le cartelle già presenti nel workspace ne esiste una chiaramente coerente con l'argomento del file (incluse sottocartelle), scegli action='existing', restituisci il suo esatto folderId e metti il nome/percorso in suggestedFolderName. " +
    "Se invece nessuna cartella esistente è adatta o il workspace è vuoto, scegli action='create_folder', lascia folderId vuoto e proponi un nome di cartella breve e ordinato in italiano in suggestedFolderName (es. 'Analisi Matematica', 'Sistemi Operativi', 'Programmazione Java'). " +
    'Spiega la scelta in 1 breve frase chiara in italiano basata sul contenuto del file.';

  const classifySchema = {
    type: Type.OBJECT,
    properties: {
      action: {
        type: Type.STRING,
        description: "Valore 'existing' oppure 'create_folder'.",
      },
      folderId: {
        type: Type.STRING,
        description: "L'id esatto della cartella esistente scelta, oppure stringa vuota.",
      },
      suggestedFolderName: {
        type: Type.STRING,
        description: 'Nome della cartella esistente scelta o della nuova cartella da creare.',
      },
      reason: {
        type: Type.STRING,
        description: 'Breve motivazione in italiano basata sul contenuto del documento.',
      },
    },
    required: ['action', 'folderId', 'suggestedFolderName', 'reason'],
  };

  try {
    let rawJson = '';
    const ai = getGeminiClient();
    const hasInlinePdf = parts.some((p) => 'inlineData' in p);

    if (ai && hasInlinePdf) {
      try {
        const response = await ai.models.generateContent({
          model: (process.env.GEMINI_SUMMARY_MODEL || 'gemini-4-hydrogen').trim(),
          contents: { parts: [...parts, textPromptPart] },
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: classifySchema,
          },
        });
        rawJson = (response.text ?? '{}').trim();
      } catch {
        const fallbackRes = await defaultAiRouter.generate({
          taskRole: 'fast',
          systemInstruction,
          prompt: textPromptText,
          jsonMode: true,
          geminiSchema: classifySchema as unknown as Record<string, unknown>,
          timeoutMs: 24_000,
          totalBudgetMs: 42_000,
        });
        rawJson = fallbackRes.text;
      }
    } else {
      const routerRes = await defaultAiRouter.generate({
        taskRole: 'fast',
        systemInstruction,
        prompt: textPromptText,
        jsonMode: true,
        geminiSchema: classifySchema as unknown as Record<string, unknown>,
        timeoutMs: 24_000,
        totalBudgetMs: 42_000,
      });
      rawJson = routerRes.text;
    }

    const parsed = extractJsonObject(rawJson) as Partial<ClassificationResponse>;
    const matchedFolder =
      parsed.action === 'existing'
        ? validFolders.find(
            (f) =>
              f.id === parsed.folderId ||
              f.path.toLowerCase() === String(parsed.suggestedFolderName || '').toLowerCase() ||
              f.name.toLowerCase() === String(parsed.suggestedFolderName || '').toLowerCase(),
          )
        : undefined;

    const result: ClassificationResponse = matchedFolder
      ? {
          action: 'existing',
          folderId: matchedFolder.id,
          suggestedFolderName: matchedFolder.path,
          reason:
            typeof parsed.reason === 'string' && parsed.reason.trim()
              ? parsed.reason.trim()
              : `Il contenuto risulta coerente con la cartella "${matchedFolder.path}".`,
        }
      : {
          action: 'create_folder',
          folderId: '',
          suggestedFolderName: sanitizeFolderName(parsed.suggestedFolderName || 'Appunti'),
          reason:
            typeof parsed.reason === 'string' && parsed.reason.trim()
              ? parsed.reason.trim()
              : 'Nessuna cartella esistente corrisponde all’argomento del file: conviene crearne una nuova.',
        };

    sendJson(res, 200, result);
  } catch (err: unknown) {
    if (err instanceof ProviderFailureError) {
      const status =
        err.kind === 'config' ? 503 : err.kind === 'quota' || err.kind === 'rate_limit' ? 429 : 502;
      sendJson(res, status, { error: err.message });
      return;
    }
    sendJson(res, 502, {
      error: 'Impossibile completare l’analisi con JarvisNotes IA in questo momento. Riprova tra poco.',
    });
  }
}

export async function handleSummaryPhase(req: ApiRequest, res: ApiResponse): Promise<void> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (err: unknown) {
    const code = err instanceof Error ? err.message : '';
    sendJson(res, code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
      error:
        code === 'PAYLOAD_TOO_LARGE'
          ? 'Il blocco inviato supera la dimensione massima consentita.'
          : 'Richiesta JSON non valida.',
    });
    return;
  }

  const authUserId = await resolveAuthenticatedUserId(req, body);
  if (!authUserId) {
    sendJson(res, 401, { error: 'Sessione non valida: effettua nuovamente l’accesso.' });
    return;
  }

  const phase = typeof body.phase === 'string' ? body.phase : '';
  if (!['analyze', 'elaborate', 'consolidate', 'verify'].includes(phase)) {
    sendJson(res, 400, { error: 'Fase di generazione non valida.' });
    return;
  }

  const parsedPhase = hasUnsafePrototypeKeys(body)
    ? { success: false as const }
    : ZodSummaryPhaseRequest.safeParse(body);
  if (!parsedPhase.success) {
    sendJson(res, 400, { error: 'Payload della richiesta non valido o con campi non consentiti.' });
    return;
  }

  const rateCheck = checkSummaryRateLimit(
    authUserId,
    phase === 'analyze' && Boolean(body.isStart) ? 'start' : 'phase',
  );
  if (!rateCheck.allowed) {
    sendJson(res, 429, { error: rateCheck.message });
    return;
  }

  const rawImages = Array.isArray(body.images) ? body.images : [];
  const images: AiImagePart[] = [];
  for (const img of rawImages.slice(0, 6)) {
    if (!img || typeof img !== 'object') continue;
    const rec = img as Record<string, unknown>;
    const mimeType = typeof rec.mimeType === 'string' ? rec.mimeType : '';
    const base64 = typeof rec.base64 === 'string' ? rec.base64 : '';
    const label = typeof rec.label === 'string' ? rec.label.slice(0, 60) : undefined;
    if (
      (mimeType === 'image/jpeg' || mimeType === 'image/png') &&
      base64.length > 0 &&
      base64.length <= 2_000_000 &&
      /^[A-Za-z0-9+/=]+$/.test(base64)
    ) {
      images.push({ mimeType, base64, label });
    }
  }

  const preferredProvider =
    typeof body.preferredProvider === 'string' && body.preferredProvider.trim()
      ? body.preferredProvider.trim().slice(0, 40)
      : undefined;
  const excludeProviders = Array.isArray(body.excludeProviders)
    ? body.excludeProviders
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .map((p) => p.trim().slice(0, 40))
        .slice(0, 10)
    : undefined;

  try {
    if (phase === 'analyze') {
      const documentName =
        typeof body.documentName === 'string' ? body.documentName.trim().slice(0, 200) : 'Documento';
      const documentKind =
        typeof body.documentKind === 'string' ? body.documentKind.trim().slice(0, 20) : 'pdf';
      const totalUnits =
        typeof body.totalUnits === 'number' && Number.isFinite(body.totalUnits)
          ? Math.max(0, Math.min(500, body.totalUnits))
          : 0;
      const overviewText =
        typeof body.overviewText === 'string' ? body.overviewText.slice(0, 28_000) : '';

      if (!overviewText.trim() && images.length === 0) {
        sendJson(res, 400, {
          error: 'Il documento non contiene testo né pagine leggibili da analizzare.',
        });
        return;
      }

      const aiResult = await defaultAiRouter.generate({
        taskRole: 'fast',
        systemInstruction: PHASE_A_SYSTEM,
        prompt: buildPhaseAPrompt({
          documentName,
          documentKind,
          totalUnits,
          combinedOverviewText:
            overviewText.trim() ||
            'Il testo estraibile è assente: esamina attentamente le immagini delle pagine allegate.',
        }),
        images,
        jsonMode: true,
        geminiSchema: PHASE_A_SCHEMA,
        timeoutMs: 22_000,
        totalBudgetMs: 44_000,
        hedgedAfterMs: 4_000,
        preferredProvider,
        excludeProviders,
      });

      let parsed: Record<string, unknown>;
      try {
        parsed = extractJsonObject(aiResult.text);
      } catch {
        const repairRes = await defaultAiRouter.generate({
          taskRole: 'fast',
          systemInstruction:
            'Converti il seguente output in JSON valido con chiavi lessonTitle, macroTopics (array di {id,title,subtopics,sourceRefs,keyElements}) e illegibleNotes.',
          prompt: aiResult.text.slice(0, 14_000),
          jsonMode: true,
          geminiSchema: PHASE_A_SCHEMA,
          timeoutMs: 16_000,
          totalBudgetMs: 20_000,
        });
        parsed = extractJsonObject(repairRes.text);
      }

      const outline = normalizeOutline(parsed, documentName.replace(/\.[^.]+$/, '') || 'Riassunto');
      sendJson(res, 200, {
        result: outline,
        providerUsed: aiResult.providerLabel,
        providerFamily: aiResult.providerFamily,
        modelUsed: aiResult.model,
        fallbackUsed: aiResult.fallbackUsed,
        fallbackNotice: aiResult.fallbackNotice,
        degradedProviders: aiResult.degradedProviders,
        tokensInput: aiResult.tokensInput,
        tokensOutput: aiResult.tokensOutput,
        totalTokens: aiResult.totalTokens,
        retries: aiResult.retries,
        fallbacks: aiResult.fallbacks,
      });
      return;
    }

    if (phase === 'elaborate') {
      const lessonTitle =
        typeof body.lessonTitle === 'string' ? body.lessonTitle.trim().slice(0, 200) : 'Lezione';
      const topic = (body.topic || {}) as Partial<OutlineTopic>;
      const topicTitle =
        typeof body.topicTitle === 'string' && body.topicTitle.trim()
          ? body.topicTitle.trim().slice(0, 200)
          : typeof topic.title === 'string' && topic.title.trim()
            ? topic.title.trim().slice(0, 200)
            : '';
      const topicId =
        typeof body.blockId === 'string' && body.blockId.trim()
          ? body.blockId.trim().slice(0, 120)
          : typeof topic.id === 'string' && topic.id.trim()
            ? topic.id.trim().slice(0, 120)
            : 'block-1';
      const rangeLabel =
        typeof body.rangeLabel === 'string' && body.rangeLabel.trim()
          ? body.rangeLabel.trim().slice(0, 120)
          : Array.isArray(topic.sourceRefs) && topic.sourceRefs.length > 0
            ? topic.sourceRefs.join(', ')
            : 'Documento';

      const blockText =
        typeof body.blockText === 'string'
          ? body.blockText.slice(0, 28_000)
          : typeof body.chunksText === 'string'
            ? body.chunksText.slice(0, 28_000)
            : '';
      const prevContext =
        typeof body.prevContext === 'string' ? body.prevContext.slice(0, 600) : undefined;
      const nextContext =
        typeof body.nextContext === 'string' ? body.nextContext.slice(0, 600) : undefined;
      const escalate = Boolean(body.escalate);

      if (!topicTitle) {
        sendJson(res, 400, { error: 'Argomento o blocco da elaborare mancante.' });
        return;
      }

      const strippedTextLen = blockText
        .replace(/\[(?:Slide|Pagina|Sezione)\s+\d+[^\]]*\]/gi, '')
        .replace(/\[Pagina con testo scarso[^\]]*\]/gi, '')
        .trim().length;
      const requireVision = images.length > 0 && strippedTextLen < 80;

      const aiResult = await defaultAiRouter.generate({
        taskRole: escalate ? 'capable' : 'long_context',
        systemInstruction: PHASE_B_SYSTEM,
        prompt: buildPhaseBPrompt({
          lessonTitle,
          topicTitle,
          rangeLabel,
          subtopics: Array.isArray(topic.subtopics) ? topic.subtopics : [],
          keyElements: Array.isArray(topic.keyElements) ? topic.keyElements : [],
          blockText:
            blockText.trim() || 'Usa le immagini delle pagine allegate per ricavare i contenuti.',
          prevContext,
          nextContext,
        }),
        images,
        jsonMode: false,
        timeoutMs: escalate ? 26_000 : 19_000,
        totalBudgetMs: 44_000,
        preferredProvider,
        excludeProviders,
        requireVision,
      });

      const defaultRefs =
        Array.isArray(topic.sourceRefs) && topic.sourceRefs.length > 0
          ? topic.sourceRefs
          : [rangeLabel];
      const parsedOut = parsePhaseBOutput(aiResult.text, defaultRefs);
      const content = parsedOut.content;
      const sourceRefs = parsedOut.sourceRefs;

      if (!content || content.length < 25) {
        sendJson(res, 502, {
          error: 'Risposta del modello incompleta per questa sezione.',
          code: 'MALFORMED_OUTPUT',
          degradedProviders: aiResult.degradedProviders,
        });
        return;
      }

      sendJson(res, 200, {
        result: {
          topicId,
          title: topicTitle,
          content,
          sourceRefs,
        },
        providerUsed: aiResult.providerLabel,
        providerFamily: aiResult.providerFamily,
        modelUsed: aiResult.model,
        fallbackUsed: aiResult.fallbackUsed,
        fallbackNotice: aiResult.fallbackNotice,
        degradedProviders: aiResult.degradedProviders,
        tokensInput: aiResult.tokensInput,
        tokensOutput: aiResult.tokensOutput,
        totalTokens: aiResult.totalTokens,
        retries: aiResult.retries,
        fallbacks: aiResult.fallbacks,
      });
      return;
    }

    if (phase === 'consolidate') {
      const lessonTitle =
        typeof body.lessonTitle === 'string' ? body.lessonTitle.trim().slice(0, 200) : 'Lezione';
      const sections = Array.isArray(body.sections)
        ? body.sections
            .filter(
              (s): s is { topicId: string; title: string; content: string } =>
                Boolean(
                  s &&
                    typeof s === 'object' &&
                    typeof s.topicId === 'string' &&
                    typeof s.content === 'string',
                ),
            )
            .slice(0, 24)
        : [];

      if (sections.length === 0) {
        sendJson(res, 400, { error: 'Nessuna sezione da consolidare.' });
        return;
      }

      const perSectionLimit = sections.length > 10 ? 950 : 1800;
      const sectionsText = sections
        .map((s) => `ID=${s.topicId} | TITOLO="${s.title}"\n${s.content.slice(0, perSectionLimit)}`)
        .join('\n\n---\n\n');

      const aiResult = await defaultAiRouter.generate({
        taskRole: 'capable',
        systemInstruction: PHASE_C_SYSTEM,
        prompt:
          `Lezione: "${lessonTitle}"\n\nEstratti delle sezioni elaborate:\n${sectionsText}\n\n` +
          'Fase Reduce — Consolidamento finale (@Studia): produci consolidationNotes in prosa discorsiva mostrando il filo logico causa-effetto tra i concetti della lezione. Lascia refinedSections vuoto [] se non ci sono duplicazioni letterali evidenti.',
        jsonMode: true,
        geminiSchema: PHASE_C_SCHEMA,
        timeoutMs: 28_000,
        totalBudgetMs: 44_000,
      });

      const parsed = extractJsonObject(aiResult.text);
      const consolidationNotes =
        typeof parsed.consolidationNotes === 'string' ? parsed.consolidationNotes.trim() : '';
      const refinedSections = Array.isArray(parsed.refinedSections)
        ? parsed.refinedSections.filter(
            (r): r is { topicId: string; content: string } =>
              Boolean(
                r &&
                  typeof r === 'object' &&
                  typeof (r as Record<string, unknown>).topicId === 'string' &&
                  typeof (r as Record<string, unknown>).content === 'string',
              ),
          )
        : [];

      sendJson(res, 200, {
        result: { consolidationNotes, refinedSections },
        providerUsed: aiResult.providerLabel,
        providerFamily: aiResult.providerFamily,
        modelUsed: aiResult.model,
        fallbackUsed: aiResult.fallbackUsed,
        fallbackNotice: aiResult.fallbackNotice,
        degradedProviders: aiResult.degradedProviders,
        tokensInput: aiResult.tokensInput,
        tokensOutput: aiResult.tokensOutput,
        totalTokens: aiResult.totalTokens,
        retries: aiResult.retries,
        fallbacks: aiResult.fallbacks,
      });
      return;
    }

    const lessonTitle =
      typeof body.lessonTitle === 'string' ? body.lessonTitle.trim().slice(0, 200) : 'Lezione';
    const outline = Array.isArray(body.outline) ? body.outline.slice(0, 16) : [];
    const sections = Array.isArray(body.sections) ? body.sections.slice(0, 24) : [];

    const outlineSummary = outline
      .map((t: unknown) => {
        const obj = (t || {}) as Record<string, unknown>;
        return `- ${String(obj.title || '')} (sottoargomenti: ${Array.isArray(obj.subtopics) ? obj.subtopics.join(', ') : ''})`;
      })
      .join('\n');

    const sectionDigest = sections
      .map((s: unknown) => {
        const obj = (s || {}) as Record<string, unknown>;
        return `### ${String(obj.title || '')}\n${String(obj.content || '').slice(0, 1000)}`;
      })
      .join('\n\n');

    const aiResult = await defaultAiRouter.generate({
      taskRole: 'capable',
      systemInstruction: PHASE_D_SYSTEM,
      prompt:
        `Lezione: "${lessonTitle}"\n\nSTRUTTURA DIDATTICA INIZIALE (Fase 1):\n${outlineSummary}\n\n` +
        `SEZIONI PRODOTTE:\n${sectionDigest}\n\n` +
        'Fase 4 — Verifica completezza dei macroargomenti didattici (ignora copertine, obiettivi, sommari e bibliografia). Restituisci JSON valido.',
      jsonMode: true,
      geminiSchema: PHASE_D_SCHEMA,
      timeoutMs: 24_000,
      totalBudgetMs: 42_000,
    });

    const parsed = extractJsonObject(aiResult.text);
    const toStrList = (val: unknown) =>
      Array.isArray(val)
        ? val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, 12)
        : [];

    sendJson(res, 200, {
      result: {
        checked: true,
        complete: typeof parsed.complete === 'boolean' ? parsed.complete : true,
        missingTopics: toStrList(parsed.missingTopics),
        warnings: toStrList(parsed.warnings),
        notes:
          typeof parsed.notes === 'string' && parsed.notes.trim()
            ? parsed.notes.trim()
            : 'Verifica completata rispetto ai macroargomenti didattici del documento.',
      },
      providerUsed: aiResult.providerLabel,
      providerFamily: aiResult.providerFamily,
      modelUsed: aiResult.model,
      fallbackUsed: aiResult.fallbackUsed,
      fallbackNotice: aiResult.fallbackNotice,
      degradedProviders: aiResult.degradedProviders,
      tokensInput: aiResult.tokensInput,
      tokensOutput: aiResult.tokensOutput,
      totalTokens: aiResult.totalTokens,
      retries: aiResult.retries,
      fallbacks: aiResult.fallbacks,
    });
  } catch (err: unknown) {
    if (err instanceof ProviderFailureError) {
      const status =
        err.kind === 'config'
          ? 503
          : err.kind === 'context_limit'
            ? 413
            : err.kind === 'quota' || err.kind === 'rate_limit'
              ? 429
              : 502;
      sendJson(res, status, {
        error: err.message,
        code: err.kind === 'context_limit' ? 'CONTEXT_LIMIT' : err.kind.toUpperCase(),
        degradedProviders: err.degradedProviders,
      });
      return;
    }
    sendJson(res, 502, {
      error: 'Si è verificato un problema temporaneo durante la generazione del riassunto. Riprova tra poco.',
    });
  }
}

export async function handleStudyGenerate(req: ApiRequest, res: ApiResponse): Promise<void> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (err: unknown) {
    const code = err instanceof Error ? err.message : '';
    sendJson(res, code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
      error:
        code === 'PAYLOAD_TOO_LARGE'
          ? 'Il contenuto inviato supera la dimensione massima consentita.'
          : 'Richiesta JSON non valida.',
    });
    return;
  }

  const authUserId = await resolveAuthenticatedUserId(req, body);
  if (!authUserId) {
    sendJson(res, 401, { error: 'Sessione non valida: effettua nuovamente l’accesso.' });
    return;
  }

  const rateCheck = checkSummaryRateLimit(authUserId, 'phase');
  if (!rateCheck.allowed) {
    sendJson(res, 429, { error: rateCheck.message });
    return;
  }

  const parsedStudy = hasUnsafePrototypeKeys(body)
    ? { success: false as const }
    : ZodStudyGenerateRequest.safeParse(body);
  if (!parsedStudy.success) {
    sendJson(res, 400, { error: 'Payload della richiesta non valido o con campi non consentiti.' });
    return;
  }

  const mode = typeof body.mode === 'string' ? body.mode.trim() : '';
  if (mode !== 'quiz' && mode !== 'flashcards' && mode !== 'explain_short') {
    sendJson(res, 400, { error: 'Modalità di studio non valida.' });
    return;
  }

  const documentName =
    typeof body.documentName === 'string' && body.documentName.trim()
      ? body.documentName.trim().slice(0, 200)
      : 'Documento';
  const sectionTitle =
    typeof body.sectionTitle === 'string' && body.sectionTitle.trim()
      ? body.sectionTitle.trim().slice(0, 200)
      : undefined;
  const sourceText =
    typeof body.sourceText === 'string' ? body.sourceText.trim().slice(0, 14_000) : '';
  const question = typeof body.question === 'string' ? body.question.trim().slice(0, 600) : '';
  const count =
    typeof body.count === 'number' && Number.isFinite(body.count)
      ? Math.max(3, Math.min(10, Math.round(body.count)))
      : mode === 'quiz'
        ? 5
        : 6;

  if (!sourceText) {
    sendJson(res, 400, {
      error: 'Testo sorgente mancante: genera prima il riassunto o carica un documento con testo estraibile.',
    });
    return;
  }
  if (mode === 'explain_short' && !question) {
    sendJson(res, 400, { error: 'Inserisci una domanda o un concetto da chiarire.' });
    return;
  }

  try {
    if (mode === 'explain_short') {
      const aiResult = await defaultAiRouter.generate({
        taskRole: 'explain_short',
        systemInstruction: EXPLAIN_SHORT_SYSTEM,
        prompt: buildExplainShortPrompt({
          documentName,
          sectionTitle,
          sourceText,
          question,
        }),
        jsonMode: false,
        timeoutMs: 18_000,
        totalBudgetMs: 36_000,
      });

      sendJson(res, 200, {
        result: { answer: aiResult.text.trim() },
        providerUsed: aiResult.providerLabel,
        providerFamily: aiResult.providerFamily,
        modelUsed: aiResult.model,
        fallbackUsed: aiResult.fallbackUsed,
        totalTokens: aiResult.totalTokens,
      });
      return;
    }

    const isQuiz = mode === 'quiz';
    const aiResult = await defaultAiRouter.generate({
      taskRole: isQuiz ? 'quiz' : 'flashcards',
      systemInstruction: isQuiz ? QUIZ_SYSTEM : FLASHCARDS_SYSTEM,
      prompt: isQuiz
        ? buildQuizPrompt({ documentName, sectionTitle, sourceText, count })
        : buildFlashcardsPrompt({ documentName, sectionTitle, sourceText, count }),
      jsonMode: true,
      geminiSchema: isQuiz ? QUIZ_SCHEMA : FLASHCARDS_SCHEMA,
      timeoutMs: 22_000,
      totalBudgetMs: 40_000,
    });

    const parseItems = (raw: string) =>
      isQuiz
        ? normalizeQuizQuestions(raw, sectionTitle)
        : normalizeFlashcards(raw, sectionTitle);

    let items: unknown[] = [];
    try {
      items = parseItems(aiResult.text);
    } catch {
      items = [];
    }

    if (items.length === 0) {
      const repairRes = await defaultAiRouter.generate({
        taskRole: 'fast',
        systemInstruction: isQuiz
          ? 'Converti il seguente testo in JSON valido {"questions":[{"question":"...","options":["...","...","...","..."],"correctIndex":0,"explanation":"...","sourceRef":"..."}]}.'
          : 'Converti il seguente testo in JSON valido {"flashcards":[{"front":"...","back":"...","hint":"...","sourceRef":"..."}]}.',
        prompt: aiResult.text.slice(0, 10_000),
        jsonMode: true,
        geminiSchema: isQuiz ? QUIZ_SCHEMA : FLASHCARDS_SCHEMA,
        timeoutMs: 16_000,
        totalBudgetMs: 22_000,
      });
      items = parseItems(repairRes.text);
    }

    if (items.length === 0) {
      sendJson(res, 502, {
        error: 'Il modello non ha restituito elementi validi. Riprova tra qualche istante.',
      });
      return;
    }

    sendJson(res, 200, {
      result: isQuiz ? { questions: items } : { flashcards: items },
      providerUsed: aiResult.providerLabel,
      providerFamily: aiResult.providerFamily,
      modelUsed: aiResult.model,
      fallbackUsed: aiResult.fallbackUsed,
      totalTokens: aiResult.totalTokens,
    });
  } catch (err: unknown) {
    if (err instanceof ProviderFailureError) {
      const status =
        err.kind === 'config' ? 503 : err.kind === 'quota' || err.kind === 'rate_limit' ? 429 : 502;
      sendJson(res, status, {
        error: err.message,
        code: err.kind.toUpperCase(),
        degradedProviders: err.degradedProviders,
      });
      return;
    }
    sendJson(res, 502, {
      error: 'Errore temporaneo durante la generazione dello strumento di studio. Riprova tra poco.',
    });
  }
}
