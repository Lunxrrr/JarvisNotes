import { runConcurrentQueue } from '../utils/concurrencyQueue';
import {
  buildCompactDocumentIndex,
  buildSemanticMapChunks,
  estimateTextOverlapRatio,
  markStructuralSegments,
  parseReferencedNumbers,
  splitChunkIntoSmallerBlocks,
  stripRepetitiveSlideBoilerplate,
} from '../utils/documentChunker';
import { extractFullDocumentForSummary } from '../utils/fileContent';
import type {
  DocumentChunk,
  DocumentOutline,
  DocumentSummaryRecord,
  ExtractedSegment,
  OutlineTopic,
  SummaryBlockState,
  SummaryGenerationPhase,
  SummarySection,
  SummaryTelemetry,
  VerificationReport,
} from '../utils/summaryTypes';
import { downloadWorkspaceBlob, supabase } from './storage';
import type { WorkspaceItem } from '../utils/workspace';

const LOCAL_SUMMARIES_PREFIX = 'jarvisnotes-summaries:';

export function getConfiguredSummaryConcurrency(): number {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? Number(import.meta.env.VITE_SUMMARY_CONCURRENCY)
      : NaN;
  if (Number.isFinite(raw) && raw >= 1 && raw <= 6) {
    return Math.floor(raw);
  }
  return 2;
}

export type DegradedProviderHint = {
  family: string;
  kind: string;
  cooldownMs: number;
};

export class SummaryApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly degradedProviders?: DegradedProviderHint[];

  constructor(
    message: string,
    status: number,
    code?: string,
    degradedProviders?: DegradedProviderHint[],
  ) {
    super(message);
    this.name = 'SummaryApiError';
    this.status = status;
    this.code = code;
    this.degradedProviders = degradedProviders;
  }
}

function getLocalSummariesKey(userId: string): string {
  return `${LOCAL_SUMMARIES_PREFIX}${userId}`;
}

function readLocalSummaries(userId: string): Record<string, DocumentSummaryRecord> {
  const raw = localStorage.getItem(getLocalSummariesKey(userId));
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, DocumentSummaryRecord>) : {};
  } catch {
    return {};
  }
}

function writeLocalSummaries(userId: string, map: Record<string, DocumentSummaryRecord>): void {
  localStorage.setItem(getLocalSummariesKey(userId), JSON.stringify(map));
}

export async function fetchDocumentSummary(
  userId: string,
  documentId: string,
): Promise<DocumentSummaryRecord | null> {
  const localMap = readLocalSummaries(userId);
  const localFound = localMap[documentId] ?? null;

  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('document_summaries')
        .select('*')
        .eq('user_id', userId)
        .eq('document_id', documentId)
        .maybeSingle();

      if (!error && data) {
        return {
          id: data.id as string,
          documentId: data.document_id as string,
          userId: data.user_id as string,
          documentName: (data.document_name as string) || '',
          title: (data.title as string) || '',
          outline: (data.outline as OutlineTopic[]) || [],
          illegibleNotes: (data.illegible_notes as string[]) || [],
          blocks: (data.blocks as SummaryBlockState[] | null) ?? localFound?.blocks,
          sections: (data.sections as SummarySection[]) || [],
          consolidationNotes: (data.consolidation_notes as string) || '',
          verificationReport: (data.verification_report as VerificationReport) || {
            checked: false,
            complete: false,
            missingTopics: [],
            warnings: [],
            notes: '',
          },
          telemetry: (data.telemetry as SummaryTelemetry | null) ?? localFound?.telemetry,
          status: (data.status as DocumentSummaryRecord['status']) || 'pending',
          currentPhase: (data.current_phase as SummaryGenerationPhase) || 'idle',
          errorMessage: (data.error_message as string | null) || undefined,
          fallbackNotice: (data.fallback_notice as string | null) || undefined,
          retryNotice: (data.retry_notice as string | null) ?? localFound?.retryNotice,
          providerUsed: (data.provider_used as string) || '',
          modelUsed: (data.model_used as string) || '',
          createdAt: (data.created_at as string) || new Date().toISOString(),
          updatedAt: (data.updated_at as string) || new Date().toISOString(),
        };
      }
    } catch {
      // Fallback transparently to local cache if cloud table is not yet provisioned
    }
  }

  if (localFound && localFound.userId !== userId) return null;
  return localFound;
}

export async function saveDocumentSummary(
  record: DocumentSummaryRecord,
  options?: { localOnly?: boolean },
): Promise<void> {
  const updated: DocumentSummaryRecord = {
    ...record,
    updatedAt: new Date().toISOString(),
  };

  const localMap = readLocalSummaries(record.userId);
  localMap[record.documentId] = updated;
  writeLocalSummaries(record.userId, localMap);

  if (options?.localOnly) return;

  if (supabase) {
    const baseRow = {
      id: updated.id,
      document_id: updated.documentId,
      user_id: updated.userId,
      document_name: updated.documentName,
      title: updated.title,
      outline: updated.outline,
      illegible_notes: updated.illegibleNotes,
      sections: updated.sections,
      consolidation_notes: updated.consolidationNotes,
      verification_report: updated.verificationReport,
      status: updated.status,
      current_phase: updated.currentPhase,
      error_message: updated.errorMessage || null,
      fallback_notice: updated.fallbackNotice || null,
      provider_used: updated.providerUsed,
      model_used: updated.modelUsed,
      created_at: updated.createdAt,
      updated_at: updated.updatedAt,
    };

    try {
      const { error } = await supabase.from('document_summaries').upsert(
        {
          ...baseRow,
          blocks: updated.blocks ?? [],
          telemetry: updated.telemetry ?? null,
          retry_notice: updated.retryNotice || null,
        },
        { onConflict: 'user_id,document_id' },
      );

      if (error && /column|schema cache|does not exist/i.test(error.message)) {
        await supabase
          .from('document_summaries')
          .upsert(baseRow, { onConflict: 'user_id,document_id' });
      }
    } catch {
      // Keep local persistence intact if Supabase table isn't provisioned
    }
  }
}

async function fetchActiveProvidersHint(): Promise<{ count: number; families: string[] }> {
  if (typeof fetch !== 'function') return { count: 2, families: [] };
  try {
    const res = await fetch('/api/health', { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return { count: 2, families: [] };
    const data = (await res.json()) as {
      activeProvidersCount?: number;
      activeProviderFamilies?: string[];
    };
    const families = Array.isArray(data.activeProviderFamilies)
      ? data.activeProviderFamilies.filter((f): f is string => typeof f === 'string' && f.length > 0)
      : [];
    const count =
      typeof data.activeProvidersCount === 'number' && data.activeProvidersCount >= 1
        ? Math.min(4, Math.max(1, Math.floor(data.activeProvidersCount)))
        : Math.min(4, Math.max(2, families.length || 2));
    return { count, families };
  } catch {
    // Ignore network probe failures and keep conservative default
  }
  return { count: 2, families: [] };
}

export function upsertSectionDeduplicated(
  existing: SummarySection[],
  next: SummarySection,
): SummarySection[] {
  const index = existing.findIndex((s) =>
    next.blockId && s.blockId ? s.blockId === next.blockId : s.topicId === next.topicId,
  );
  if (index >= 0) {
    const copy = [...existing];
    copy[index] = next;
    return copy;
  }
  return [...existing, next];
}

export function syncSectionsFromBlocks(
  blocks: SummaryBlockState[],
  existingSections: SummarySection[],
): SummarySection[] {
  const ordered: SummarySection[] = [];
  const seen = new Set<string>();
  const sorted = [...blocks].sort((a, b) => a.index - b.index);

  for (const blk of sorted) {
    if (blk.status === 'completed' && blk.section) {
      ordered.push(blk.section);
      seen.add(blk.section.blockId || blk.section.topicId);
    }
  }

  for (const sec of existingSections) {
    const key = sec.blockId || sec.topicId;
    if (!seen.has(key)) {
      ordered.push(sec);
      seen.add(key);
    }
  }

  return ordered;
}

export function formatSummaryAsPlainText(record: DocumentSummaryRecord): string {
  const lines: string[] = [];
  lines.push(record.title || record.documentName);
  lines.push('='.repeat(Math.min(60, (record.title || record.documentName).length)));
  lines.push('');

  for (const section of record.sections) {
    lines.push(`## ${section.title}`);
    if (section.sourceRefs.length > 0) {
      lines.push(`Riferimenti: ${section.sourceRefs.join(', ')}`);
    }
    lines.push('');
    lines.push(section.content);
    lines.push('');
  }

  if (record.consolidationNotes) {
    lines.push('## Collegamenti tra gli argomenti');
    lines.push('');
    lines.push(record.consolidationNotes);
    lines.push('');
  }

  if (record.illegibleNotes.length > 0) {
    lines.push('## Note su passaggi non chiari nel documento');
    for (const note of record.illegibleNotes) {
      lines.push(`- ${note}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}

export type PhaseApiResponse<T> = {
  result: T;
  providerUsed: string;
  providerFamily?: string;
  modelUsed: string;
  fallbackUsed: boolean;
  fallbackNotice?: string;
  degradedProviders?: DegradedProviderHint[];
  tokensInput?: number;
  tokensOutput?: number;
  totalTokens?: number;
  retries?: number;
  fallbacks?: number;
};

export type PhaseApiCaller = <T>(payload: Record<string, unknown>) => Promise<PhaseApiResponse<T>>;

async function defaultCallSummaryPhaseApi<T>(
  payload: Record<string, unknown>,
): Promise<PhaseApiResponse<T>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  let safePayload = payload;
  let serialized = JSON.stringify(safePayload);
  // Keep request well below Vercel's 4.5 MB serverless function body limit
  if (serialized.length > 3_400_000 && Array.isArray(safePayload.images)) {
    const firstImageOnly = safePayload.images.slice(0, 1);
    safePayload = { ...safePayload, images: firstImageOnly };
    serialized = JSON.stringify(safePayload);
    if (serialized.length > 3_400_000) {
      safePayload = { ...safePayload, images: [] };
      serialized = JSON.stringify(safePayload);
    }
  }

  let res: Response;
  try {
    res = await fetch('/api/summaries/phase', {
      method: 'POST',
      headers,
      body: serialized,
    });
  } catch (networkErr: unknown) {
    const detail =
      networkErr instanceof Error && networkErr.message
        ? ` (${networkErr.message})`
        : '';
    throw new SummaryApiError(
      `Connessione al servizio di riepilogo non riuscita${detail}. Verifica la rete e riprova.`,
      0,
      'NETWORK_ERROR',
    );
  }

  const rawText = await res.text().catch(() => '');
  let data: Partial<PhaseApiResponse<T>> & {
    error?: string;
    code?: string;
    degradedProviders?: DegradedProviderHint[];
  } = {};
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object') {
        data = parsed as Partial<PhaseApiResponse<T>> & {
          error?: string;
          code?: string;
          degradedProviders?: DegradedProviderHint[];
        };
      }
    } catch {
      // Non-JSON response (e.g., Vercel HTML/text 500/504/413)
    }
  }

  if (!res.ok) {
    const fallbackByStatus =
      res.status === 404
        ? 'Endpoint /api/summaries/phase non trovato sul server (HTTP 404).'
        : res.status === 413
          ? 'Il blocco inviato supera il limite consentito dal server (HTTP 413).'
          : res.status === 504
            ? 'Tempo limite del server scaduto durante l’elaborazione (HTTP 504). Riprova: i blocchi salvati restano intatti.'
            : rawText.trim()
              ? `Errore del server (HTTP ${res.status}): ${rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)}`
              : `Errore durante l’elaborazione del riassunto (HTTP ${res.status}).`;

    throw new SummaryApiError(
      data.error || fallbackByStatus,
      res.status,
      data.code,
      data.degradedProviders,
    );
  }

  if (!data || !('result' in data)) {
    throw new SummaryApiError(
      'Risposta non valida ricevuta dal servizio di riepilogo.',
      res.status,
      'INVALID_API_RESPONSE',
    );
  }
  return data as PhaseApiResponse<T>;
}

function pickImagesForSegments(segments: ExtractedSegment[], maxImages = 4) {
  return segments
    .filter((s) => s.imageBase64 && s.imageMimeType)
    .slice(0, maxImages)
    .map((s) => ({
      mimeType: s.imageMimeType!,
      base64: s.imageBase64!,
      label: s.label,
    }));
}

function computeTelemetrySnapshot(
  startedAt: number,
  blocks: SummaryBlockState[],
  totals: {
    aiCalls: number;
    tokensInput: number;
    tokensOutput: number;
    totalTokens: number;
    retries: number;
    fallbacks: number;
    concurrencyLimit: number;
  },
): SummaryTelemetry {
  const blocksCompleted = blocks.filter((b) => b.status === 'completed').length;
  const blocksFailed = blocks.filter((b) => b.status === 'fatal_error' || b.status === 'temp_error').length;
  const blocksPending = Math.max(0, blocks.length - blocksCompleted - blocksFailed);

  return {
    totalDurationMs: Math.max(0, Date.now() - startedAt),
    aiCalls: totals.aiCalls,
    tokensInput: totals.tokensInput,
    tokensOutput: totals.tokensOutput,
    totalTokens: totals.totalTokens,
    retries: totals.retries,
    fallbacks: totals.fallbacks,
    blocksTotal: blocks.length,
    blocksCompleted,
    blocksPending,
    blocksFailed,
    concurrencyLimit: totals.concurrencyLimit,
  };
}

function reconcileBlocksWithChunks(
  chunks: DocumentChunk[],
  existingBlocks: SummaryBlockState[] | undefined,
): SummaryBlockState[] {
  const existingById = new Map((existingBlocks ?? []).map((b) => [b.id, b]));
  const existingByRange = new Map((existingBlocks ?? []).map((b) => [b.rangeLabel, b]));

  return chunks.map((chunk, idx) => {
    const prev = existingById.get(chunk.id) ?? existingByRange.get(chunk.rangeLabel);
    if (prev && prev.status === 'completed' && prev.section) {
      return {
        ...prev,
        index: idx,
        id: chunk.id,
        rangeLabel: chunk.rangeLabel,
        slideNumbers: chunk.slideNumbers,
      };
    }
    return {
      id: chunk.id,
      index: idx,
      topicId: chunk.topicId || chunk.id,
      title: chunk.topicTitle || chunk.rangeLabel,
      rangeLabel: chunk.rangeLabel,
      slideNumbers: chunk.slideNumbers,
      status: 'pending',
      attemptCount: prev?.attemptCount ?? 0,
      escalated: false,
    };
  });
}

export type SummaryProgressUpdate = {
  record: DocumentSummaryRecord;
  statusLabel: string;
};

export type SummaryGenerationOptions = {
  userId: string;
  item: WorkspaceItem;
  existingRecord: DocumentSummaryRecord | null;
  forceRestart?: boolean;
  concurrency?: number;
  retryOnlyBlockId?: string;
  onUpdate: (update: SummaryProgressUpdate) => void;
  phaseCaller?: PhaseApiCaller;
  extractedOverride?: Awaited<ReturnType<typeof extractFullDocumentForSummary>>;
  skipPersistence?: boolean;
};

export async function generateOrResumeSummary(
  params: SummaryGenerationOptions,
): Promise<DocumentSummaryRecord> {
  const {
    userId,
    item,
    existingRecord,
    forceRestart = false,
    retryOnlyBlockId,
    onUpdate,
    phaseCaller = defaultCallSummaryPhaseApi,
    extractedOverride,
    skipPersistence = false,
  } = params;

  const concurrencyLimit = Math.max(
    1,
    Math.min(6, params.concurrency ?? getConfiguredSummaryConcurrency()),
  );
  const startedAt = Date.now();
  const nowIso = new Date().toISOString();

  const metrics = {
    aiCalls: existingRecord && !forceRestart ? (existingRecord.telemetry?.aiCalls ?? 0) : 0,
    tokensInput: existingRecord && !forceRestart ? (existingRecord.telemetry?.tokensInput ?? 0) : 0,
    tokensOutput: existingRecord && !forceRestart ? (existingRecord.telemetry?.tokensOutput ?? 0) : 0,
    totalTokens: existingRecord && !forceRestart ? (existingRecord.telemetry?.totalTokens ?? 0) : 0,
    retries: existingRecord && !forceRestart ? (existingRecord.telemetry?.retries ?? 0) : 0,
    fallbacks: existingRecord && !forceRestart ? (existingRecord.telemetry?.fallbacks ?? 0) : 0,
    concurrencyLimit,
  };

  let record: DocumentSummaryRecord =
    !forceRestart && existingRecord
      ? {
          ...existingRecord,
          status: 'processing',
          currentPhase: 'extracting',
          errorMessage: undefined,
          retryNotice: undefined,
        }
      : {
          id: existingRecord?.id || crypto.randomUUID(),
          documentId: item.id,
          userId,
          documentName: item.name,
          title: item.name.replace(/\.[^.]+$/, '') || item.name,
          outline: [],
          illegibleNotes: [],
          blocks: [],
          sections: [],
          consolidationNotes: '',
          verificationReport: {
            checked: false,
            complete: false,
            missingTopics: [],
            warnings: [],
            notes: '',
          },
          status: 'processing',
          currentPhase: 'extracting',
          providerUsed: '',
          modelUsed: '',
          createdAt: existingRecord?.createdAt || nowIso,
          updatedAt: nowIso,
        };

  const providerProbe =
    params.concurrency !== undefined
      ? { count: concurrencyLimit, families: [] as string[] }
      : await fetchActiveProvidersHint();
  const activeProvidersHint = providerProbe.count;
  const providerFamilies = providerProbe.families;
  const adaptiveMax = Math.max(concurrencyLimit, Math.min(4, activeProvidersHint));
  const adaptiveInitial =
    params.concurrency !== undefined
      ? concurrencyLimit
      : Math.min(adaptiveMax, activeProvidersHint >= 3 ? 3 : 2);
  metrics.concurrencyLimit = adaptiveMax;

  // Client-side circuit breaker shared across parallel lanes (mitigates stateless Vercel isolates)
  const clientDegradedUntil = new Map<string, number>();
  const recordDegradedHints = (hints?: DegradedProviderHint[]) => {
    if (!hints || hints.length === 0) return;
    const now = Date.now();
    for (const h of hints) {
      clientDegradedUntil.set(
        h.family,
        Math.max(clientDegradedUntil.get(h.family) ?? 0, now + Math.max(2000, h.cooldownMs)),
      );
    }
  };
  const getExcludedProviders = () => {
    const now = Date.now();
    const excluded: string[] = [];
    for (const [fam, until] of clientDegradedUntil.entries()) {
      if (until > now) excluded.push(fam);
    }
    return excluded;
  };
  const pickLaneProvider = (laneSlot: number): string | undefined => {
    if (providerFamilies.length === 0) return undefined;
    const now = Date.now();
    const healthy = providerFamilies.filter((f) => (clientDegradedUntil.get(f) ?? 0) <= now);
    const pool = healthy.length > 0 ? healthy : providerFamilies;
    return pool[laneSlot % pool.length];
  };

  // Instant localStorage checkpoints + coalesced/debounced Supabase DB flushes to reduce write traffic
  let persistChain = Promise.resolve();
  let lastSupabaseFlushAt = 0;
  let pendingSupabaseTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingSnapshot: DocumentSummaryRecord | null = null;

  const flushSupabaseSnapshot = (snapshot: DocumentSummaryRecord) => {
    if (skipPersistence) return Promise.resolve();
    lastSupabaseFlushAt = Date.now();
    pendingSnapshot = null;
    persistChain = persistChain.then(() => saveDocumentSummary(snapshot)).catch(() => {});
    return persistChain;
  };

  const enqueueSave = (snapshot: DocumentSummaryRecord, immediate = false) => {
    if (skipPersistence) return Promise.resolve();
    if (immediate) {
      if (pendingSupabaseTimer) {
        clearTimeout(pendingSupabaseTimer);
        pendingSupabaseTimer = undefined;
      }
      return flushSupabaseSnapshot(snapshot);
    }

    // Immediate local cache write, debounced remote Supabase flush (every 2.4s)
    pendingSnapshot = snapshot;
    persistChain = persistChain
      .then(() => saveDocumentSummary(snapshot, { localOnly: true }))
      .catch(() => {});

    const elapsed = Date.now() - lastSupabaseFlushAt;
    if (elapsed >= 2400) {
      if (pendingSupabaseTimer) {
        clearTimeout(pendingSupabaseTimer);
        pendingSupabaseTimer = undefined;
      }
      return flushSupabaseSnapshot(snapshot);
    }

    if (!pendingSupabaseTimer) {
      pendingSupabaseTimer = setTimeout(() => {
        pendingSupabaseTimer = undefined;
        if (pendingSnapshot) {
          void flushSupabaseSnapshot(pendingSnapshot);
        }
      }, 2400 - elapsed);
    }
    return persistChain;
  };

  const emit = async (statusLabel: string, persist = true, immediatePersist = false) => {
    const blocks = record.blocks ?? [];
    record = {
      ...record,
      telemetry: computeTelemetrySnapshot(startedAt, blocks, metrics),
      updatedAt: new Date().toISOString(),
    };
    if (persist) {
      await enqueueSave(record, immediatePersist);
    }
    onUpdate({ record, statusLabel });
  };

  const recordApiMetrics = (resp: PhaseApiResponse<unknown>) => {
    metrics.aiCalls += 1;
    metrics.tokensInput += resp.tokensInput ?? 0;
    metrics.tokensOutput += resp.tokensOutput ?? 0;
    metrics.totalTokens += resp.totalTokens ?? 0;
    metrics.retries += resp.retries ?? 0;
    metrics.fallbacks += resp.fallbacks ?? 0;
    record.providerUsed = resp.providerUsed;
    record.modelUsed = resp.modelUsed;
    if (resp.fallbackUsed && resp.fallbackNotice) {
      record.fallbackNotice = resp.fallbackNotice;
    }
  };

  try {
    await emit('Estrazione unica del testo e pulizia intestazioni ripetitive…', false);

    let extracted = extractedOverride;
    if (!extracted) {
      const blob = await downloadWorkspaceBlob(item);
      if (!blob) {
        throw new Error('Impossibile recuperare il file originale dallo spazio di archiviazione.');
      }
      extracted = await extractFullDocumentForSummary(blob, item.name, item.mime || '');
    }

    const cleanedExtraction = stripRepetitiveSlideBoilerplate(extracted.segments);
    if (cleanedExtraction.savedChars > 0) {
      extracted = { ...extracted, segments: cleanedExtraction.segments };
    }

    const structuralFiltered = markStructuralSegments(extracted.segments);
    if (structuralFiltered.skippedSlideNumbers.length > 0) {
      extracted = { ...extracted, segments: structuralFiltered.segments };
    }

    record.documentKind = extracted.kind;
    record.totalUnits = extracted.totalUnits;

    const hasAnyContent = extracted.segments.some(
      (s) => s.text.trim().length > 0 || Boolean(s.imageBase64),
    );
    if (!hasAnyContent) {
      throw new Error(
        'Non è stato possibile estrarre testo o pagine leggibili da questo documento.',
      );
    }

    // Stage 1 — Fast Index Mapping (full document index in 1 compact call, no truncated trailing slides)
    if (record.outline.length === 0) {
      record.currentPhase = 'analyzing';
      await emit('Fase 1/4 · Analisi rapida dell’indice completo e dei macroargomenti…');

      const didacticSegments = extracted.segments.filter((s) => !s.skippedStructural);
      const overviewSegments = didacticSegments.length > 0 ? didacticSegments : extracted.segments;
      const compactIndex = buildCompactDocumentIndex(overviewSegments, 11_000);
      const totalExtractedTextChars = overviewSegments.reduce(
        (acc, seg) => acc + seg.text.trim().length,
        0,
      );
      const overviewImages =
        totalExtractedTextChars < 1200 ? pickImagesForSegments(overviewSegments, 4) : [];

      const phaseAResp = await phaseCaller<DocumentOutline>({
        userId,
        phase: 'analyze',
        isStart: true,
        documentName: item.name,
        documentKind: extracted.kind,
        totalUnits: extracted.totalUnits,
        overviewText: compactIndex,
        images: overviewImages,
      });

      recordApiMetrics(phaseAResp);
      record.title = phaseAResp.result.lessonTitle || record.title;
      record.outline = phaseAResp.result.macroTopics;
      record.illegibleNotes = phaseAResp.result.illegibleNotes;
      await emit('Struttura dei macroargomenti identificata.', true, true);
    }

    // Build semantic code-safe Map blocks once and preserve any already-completed checkpoints
    const initialChunks = buildSemanticMapChunks(extracted.segments, record.outline);
    const chunkMap = new Map<string, DocumentChunk>(initialChunks.map((c) => [c.id, c]));
    let blockStates = reconcileBlocksWithChunks(initialChunks, record.blocks);

    // If retrying specifically failed/problematic sub-blocks that already split previously, preserve existing sub-blocks
    if (retryOnlyBlockId && record.blocks?.some((b) => b.id === retryOnlyBlockId)) {
      const existingSub = record.blocks.find((b) => b.id === retryOnlyBlockId);
      if (existingSub && !chunkMap.has(existingSub.id)) {
        const subSegs = extracted.segments.filter((s) =>
          existingSub.slideNumbers.includes(s.pageOrSlide),
        );
        if (subSegs.length > 0) {
          const rebuilt: DocumentChunk = {
            chunkIndex: existingSub.index,
            id: existingSub.id,
            rangeLabel: existingSub.rangeLabel,
            topicId: existingSub.topicId,
            topicTitle: existingSub.title,
            slideNumbers: existingSub.slideNumbers,
            text: subSegs.map((s) => `[${s.label}]\n${s.text}`).join('\n\n'),
            segments: subSegs,
          };
          chunkMap.set(rebuilt.id, rebuilt);
          blockStates = [...record.blocks];
        }
      }
    }

    record.blocks = blockStates;
    record.sections = syncSectionsFromBlocks(blockStates, record.sections);

    // Stage 2 — Parallel Map Processing with Bounded Concurrency Queue & Per-Block Resilience
    const targetBlocks = retryOnlyBlockId
      ? blockStates.filter((b) => b.id === retryOnlyBlockId)
      : blockStates.filter((b) => b.status !== 'completed');

    if (targetBlocks.length > 0) {
      record.currentPhase = 'elaborating';
      await emit(
        `Fase 2/4 · Elaborazione adattiva (${adaptiveInitial}–${adaptiveMax} worker AIMD) dei blocchi…`,
      );

      const outlineById = new Map(record.outline.map((t) => [t.id, t]));

      const queueResult = await runConcurrentQueue<SummaryBlockState, void>(
        targetBlocks,
        params.concurrency !== undefined
          ? concurrencyLimit
          : {
              minConcurrency: 1,
              initialConcurrency: adaptiveInitial,
              maxConcurrency: adaptiveMax,
              increaseAfterSuccesses: 2,
            },
        async (blk, control, workerSlot) => {
          const chunk = chunkMap.get(blk.id);
          if (!chunk) {
            blk.status = 'fatal_error';
            blk.lastError = 'Contenuto del blocco non trovato durante la ripresa.';
            await emit(`Errore su ${blk.rangeLabel}.`);
            return;
          }

          blk.status = 'processing';
          blk.attemptCount += 1;
          await emit(`Elaborazione blocco ${blk.rangeLabel} (${blk.title})…`, false);

          const topicMeta = outlineById.get(blk.topicId);
          const refNums = new Set(chunk.slideNumbers);
          const blockSegs = extracted.segments.filter((s) => refNums.has(s.pageOrSlide));
          const hasLowTextSeg = blockSegs.some((s) => s.hasLowText && s.imageBase64);
          // Attach images only when slides are genuinely graphic/low-text, allowing text-only providers on code/text blocks
          const blockImages = hasLowTextSeg ? pickImagesForSegments(blockSegs, 2) : [];

          const runBlockCall = async (targetChunk: DocumentChunk, escalate: boolean) => {
            const preferredProvider = pickLaneProvider(workerSlot);
            const excludeProviders = getExcludedProviders();
            return phaseCaller<{
              topicId: string;
              title: string;
              content: string;
              sourceRefs: string[];
            }>({
              userId,
              phase: 'elaborate',
              lessonTitle: record.title,
              blockId: targetChunk.id,
              topicTitle: targetChunk.topicTitle || targetChunk.rangeLabel,
              rangeLabel: targetChunk.rangeLabel,
              topic: topicMeta,
              blockText: targetChunk.text,
              prevContext: targetChunk.prevContext,
              nextContext: targetChunk.nextContext,
              images: blockImages,
              escalate,
              preferredProvider,
              excludeProviders,
            });
          };

          try {
            let resp: PhaseApiResponse<{
              topicId: string;
              title: string;
              content: string;
              sourceRefs: string[];
            }>;

            try {
              resp = await runBlockCall(chunk, Boolean(retryOnlyBlockId));
            } catch (firstErr: unknown) {
              if (firstErr instanceof SummaryApiError) {
                recordDegradedHints(firstErr.degradedProviders);
                if (firstErr.status === 429) {
                  control.reportRateLimit(1200);
                }
              }

              // Auto-split oversized or failing multi-slide blocks (CONTEXT_LIMIT, MALFORMED_OUTPUT, 502, 504)
              // instead of retrying the exact same giant block with escalate=true
              const shouldAutoSplit =
                !blk.id.includes('-sub') &&
                (firstErr instanceof SummaryApiError
                  ? firstErr.code === 'CONTEXT_LIMIT' ||
                    firstErr.code === 'MALFORMED_OUTPUT' ||
                    firstErr.status === 502 ||
                    firstErr.status === 504
                  : false);

              if (shouldAutoSplit) {
                const halves = splitChunkIntoSmallerBlocks(chunk);
                if (halves.length > 1) {
                  record.retryNotice = `Il blocco "${chunk.rangeLabel}" è stato suddiviso automaticamente in parti più piccole per completarlo rapidamente senza errori.`;
                  const replacementStates: SummaryBlockState[] = halves.map((sub, subIdx) => {
                    chunkMap.set(sub.id, sub);
                    return {
                      id: sub.id,
                      index: blk.index + subIdx * 0.01,
                      topicId: blk.topicId,
                      title: sub.topicTitle || sub.rangeLabel,
                      rangeLabel: sub.rangeLabel,
                      slideNumbers: sub.slideNumbers,
                      status: 'pending',
                      attemptCount: 0,
                      escalated: false,
                    };
                  });
                  record.blocks = (record.blocks ?? []).flatMap((b) =>
                    b.id === blk.id ? replacementStates : [b],
                  );
                  control.enqueue(...replacementStates);
                  await emit(`Suddivisione automatica blocco ${chunk.rangeLabel}…`);
                  return;
                }
              }

              // Escalate once on indivisible block failures
              blk.status = 'temp_error';
              blk.escalated = true;
              metrics.retries += 1;
              record.retryNotice = `La sezione "${blk.title}" (${blk.rangeLabel}) ha richiesto un nuovo tentativo con un modello più capace.`;
              await emit(`Nuovo tentativo mirato su ${blk.rangeLabel}…`, false);
              resp = await runBlockCall(chunk, true);
            }

            recordDegradedHints(resp.degradedProviders);
            control.reportSuccess();
            recordApiMetrics(resp);
            const section: SummarySection = {
              id: blk.section?.id || crypto.randomUUID(),
              topicId: blk.topicId,
              blockId: blk.id,
              title: blk.title,
              content: resp.result.content,
              sourceRefs:
                resp.result.sourceRefs && resp.result.sourceRefs.length > 0
                  ? resp.result.sourceRefs
                  : [blk.rangeLabel],
              providerUsed: resp.providerUsed,
              modelUsed: resp.modelUsed,
              updatedAt: new Date().toISOString(),
            };

            blk.status = 'completed';
            blk.lastError = undefined;
            blk.providerUsed = resp.providerUsed;
            blk.modelUsed = resp.modelUsed;
            blk.tokensUsed = resp.totalTokens ?? 0;
            blk.section = section;

            record.sections = syncSectionsFromBlocks(record.blocks ?? [], record.sections);
            const doneCount = (record.blocks ?? []).filter((b) => b.status === 'completed').length;
            const totalCount = (record.blocks ?? []).length;
            await emit(`Completati ${doneCount}/${totalCount} blocchi…`);
          } catch (blockErr: unknown) {
            if (blockErr instanceof SummaryApiError) {
              recordDegradedHints(blockErr.degradedProviders);
              if (blockErr.status === 429) {
                control.reportRateLimit(1800);
              }
            }
            // Isolate failure cleanly so other blocks finish uninterrupted!
            blk.status = 'fatal_error';
            blk.lastError =
              blockErr instanceof Error
                ? blockErr.message
                : 'Errore imprevisto durante l’elaborazione del blocco.';
            await emit(`Sezione "${blk.rangeLabel}" non completata; proseguo con il resto del documento.`);
          }
        },
      );
      metrics.concurrencyLimit = queueResult.peakConcurrency;
    }

    const finalBlocks = record.blocks ?? [];
    record.sections = syncSectionsFromBlocks(finalBlocks, record.sections);
    const completedCount = finalBlocks.filter((b) => b.status === 'completed').length;
    const failedBlocks = finalBlocks.filter(
      (b) => b.status === 'fatal_error' || b.status === 'temp_error',
    );

    if (completedCount === 0) {
      const firstErr =
        failedBlocks[0]?.lastError ||
        'Nessun blocco è stato completato. Riprova tra qualche istante.';
      throw new Error(firstErr);
    }

    // Stage 3 — Ultra-Light Conditional Reduce (deterministic progression by default; compact AI link only on high overlap)
    if (record.sections.length > 0 && (!record.consolidationNotes || retryOnlyBlockId)) {
      let maxAdjacentOverlap = 0;
      for (let i = 0; i < record.sections.length - 1; i++) {
        maxAdjacentOverlap = Math.max(
          maxAdjacentOverlap,
          estimateTextOverlapRatio(record.sections[i].content, record.sections[i + 1].content),
        );
      }

      const needsAiConsolidation =
        record.sections.length >= 4 && maxAdjacentOverlap >= 0.22;

      if (!needsAiConsolidation) {
        const progression = record.sections
          .map((s, idx) => `${idx + 1}. ${s.title}${s.sourceRefs.length > 0 ? ` (${s.sourceRefs[0]})` : ''}`)
          .join(' → ');
        record.consolidationNotes =
          record.sections.length <= 1
            ? 'Documento sintetizzato in un’unica sezione coerente senza sovrapposizioni.'
            : `Percorso logico tra le sezioni: ${progression}.`;
      } else {
        record.currentPhase = 'consolidating';
        await emit('Fase 3/4 · Consolidamento rapido dei collegamenti tra argomenti…', false);
        try {
          // Send compact 320-char digests per section (~4-5k chars max) so Reduce finishes in ~3s instead of ~15s
          const phaseCResp = await phaseCaller<{
            consolidationNotes: string;
            refinedSections: Array<{ topicId: string; content: string }>;
          }>({
            userId,
            phase: 'consolidate',
            lessonTitle: record.title,
            sections: record.sections.map((s) => ({
              topicId: s.blockId || s.topicId,
              title: s.title,
              content: s.content.slice(0, 320),
            })),
          });

          recordApiMetrics(phaseCResp);
          record.consolidationNotes =
            phaseCResp.result.consolidationNotes ||
            'I macroargomenti seguono la progressione logica del documento originale.';
          await emit('Consolidamento finale completato.', false);
        } catch {
          if (!record.consolidationNotes) {
            record.consolidationNotes =
              'Le sezioni mantengono l’ordine logico e tecnico del documento originale.';
          }
        }
      }
    }

    // Stage 4 — 100% Deterministic Coverage & Compression Audit (AI audit runs ONLY on anomalies)
    record.currentPhase = 'verifying';
    await emit('Fase 4/4 · Verifica deterministica della copertura…', false);

    const didacticUnits = extracted.segments.filter((s) => !s.skippedStructural);
    const skippedStructuralCount = extracted.segments.length - didacticUnits.length;
    const coveredUnits = new Set(
      finalBlocks
        .filter((b) => b.status === 'completed')
        .flatMap((b) => b.slideNumbers),
    );
    const missingUnits = didacticUnits
      .map((s) => s.pageOrSlide)
      .filter((n) => !coveredUnits.has(n));

    const anomalyWarnings: string[] = [];
    for (const blk of finalBlocks) {
      if (blk.status !== 'completed' || !blk.section) continue;
      const chunk = chunkMap.get(blk.id);
      const rawLen = chunk?.text.trim().length ?? 0;
      const outLen = blk.section.content.trim().length;
      if (rawLen >= 500 && outLen < Math.max(130, Math.round(rawLen * 0.12))) {
        anomalyWarnings.push(
          `Sezione "${blk.title}" (${blk.rangeLabel}) molto sintetica rispetto al contenuto sorgente (${outLen} vs ${rawLen} caratteri).`,
        );
      }
    }

    let verification: VerificationReport = {
      checked: true,
      complete: failedBlocks.length === 0 && missingUnits.length === 0 && anomalyWarnings.length === 0,
      missingTopics: failedBlocks.map((b) => `${b.title} (${b.rangeLabel})`),
      warnings: [
        ...(missingUnits.length > 0
          ? [`Unità non ancora coperte: ${missingUnits.slice(0, 12).join(', ')}`]
          : []),
        ...anomalyWarnings,
      ],
      notes:
        failedBlocks.length === 0 && missingUnits.length === 0 && anomalyWarnings.length === 0
          ? skippedStructuralCount > 0
            ? `Verifica deterministica superata: tutti i ${finalBlocks.length} blocchi (${coveredUnits.size}/${didacticUnits.length} unità didattiche, escluse ${skippedStructuralCount} slide strutturali) coperti.`
            : `Verifica deterministica superata: tutti i ${finalBlocks.length} blocchi (${coveredUnits.size}/${didacticUnits.length} unità) coperti.`
          : `Completati ${completedCount} blocchi su ${finalBlocks.length}. Rilevate ${failedBlocks.length + missingUnits.length + anomalyWarnings.length} anomalie da verificare.`,
    };

    const requiresAiVerify =
      failedBlocks.length === 0 && (missingUnits.length > 0 || anomalyWarnings.length > 0);
    if (requiresAiVerify) {
      try {
        const phaseDResp = await phaseCaller<VerificationReport>({
          userId,
          phase: 'verify',
          lessonTitle: record.title,
          outline: record.outline,
          sections: record.sections.map((s) => ({ title: s.title, content: s.content })),
        });
        recordApiMetrics(phaseDResp);
        verification = {
          ...phaseDResp.result,
          checked: true,
          warnings: [...verification.warnings, ...(phaseDResp.result.warnings || [])],
        };
      } catch {
        // Keep deterministic verification report if anomaly AI audit times out
      }
    }

    record.verificationReport = verification;
    record.status = failedBlocks.length > 0 ? 'partial' : 'completed';
    record.currentPhase = 'done';
    record.errorMessage =
      failedBlocks.length > 0
        ? `${failedBlocks.length} ${failedBlocks.length === 1 ? 'sezione non è stata completata' : 'sezioni non sono state completate'}: puoi riprovarla singolarmente qui sotto.`
        : undefined;

    await emit(
      failedBlocks.length > 0
        ? 'Riassunto salvato parzialmente: riprova la sezione in errore.'
        : 'Riassunto completato e salvato.',
      true,
      true,
    );
    return record;
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : 'Generazione interrotta temporaneamente. Puoi riprendere dal punto salvato.';
    record.status =
      record.sections.length > 0 || record.outline.length > 0 ? 'partial' : 'error';
    record.errorMessage = message;
    await emit(message, true, true);
    throw err;
  }
}

export function extractReferencedUnitsFromRecord(record: DocumentSummaryRecord): Set<number> {
  return parseReferencedNumbers(record.sections.flatMap((s) => s.sourceRefs));
}
