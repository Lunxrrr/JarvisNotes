import { markStructuralSegments } from '../utils/documentChunker';
import { extractFullDocumentForSummary } from '../utils/fileContent';
import type {
  DocumentSummaryRecord,
  FlashcardItem,
  QuizQuestion,
  StudyArtifactRecord,
  StudyToolMode,
  SummarySection,
} from '../utils/summaryTypes';
import type { WorkspaceItem } from '../utils/workspace';
import { downloadWorkspaceBlob, supabase } from './storage';
import { fetchDocumentSummary } from './summaries';

const LOCAL_ARTIFACTS_PREFIX = 'jarvisnotes-study-artifacts:';
const LOCAL_EXPLAIN_PREFIX = 'jarvisnotes-study-explains:';

export type ExplainQaItem = {
  id: string;
  question: string;
  answer: string;
  scopeKey: string;
  sectionTitle?: string;
  sourceMode: 'summary_cache' | 'document_excerpt';
  providerUsed: string;
  modelUsed: string;
  updatedAt: string;
};

export type StudySourceContext = {
  sourceText: string;
  sourceMode: 'summary_cache' | 'document_excerpt';
  sectionTitle?: string;
  availableSections: SummarySection[];
};

function readJsonRecord<T>(key: string): Record<string, T> {
  const raw = localStorage.getItem(key);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, T>) : {};
  } catch {
    return {};
  }
}

export function buildStudySourceFromSummary(
  summary: DocumentSummaryRecord | null,
  scopeKey = 'all',
): Omit<StudySourceContext, 'availableSections'> | null {
  if (!summary || !summary.sections || summary.sections.length === 0) {
    return null;
  }

  if (scopeKey !== 'all') {
    const matched = summary.sections.find(
      (s) => (s.blockId || s.topicId || s.id) === scopeKey,
    );
    if (matched) {
      return {
        sourceText: `### ${matched.title}\n${matched.content}`.slice(0, 12_000),
        sourceMode: 'summary_cache',
        sectionTitle: matched.title,
      };
    }
  }

  const maxChars = 11_000;
  const perSection = Math.max(700, Math.floor(maxChars / summary.sections.length));
  const combined = summary.sections
    .map((s) => `### ${s.title}\n${s.content.slice(0, perSection)}`)
    .join('\n\n')
    .slice(0, maxChars);

  return {
    sourceText: combined,
    sourceMode: 'summary_cache',
  };
}

export async function resolveStudySource(
  userId: string,
  item: WorkspaceItem,
  scopeKey = 'all',
): Promise<StudySourceContext> {
  const summary = await fetchDocumentSummary(userId, item.id);
  const availableSections = summary?.sections ?? [];
  const fromSummary = buildStudySourceFromSummary(summary, scopeKey);

  if (fromSummary && fromSummary.sourceText.trim().length > 40) {
    return {
      ...fromSummary,
      availableSections,
    };
  }

  const blob = await downloadWorkspaceBlob(item);
  if (!blob) {
    throw new Error('Impossibile recuperare il file originale dallo spazio di archiviazione.');
  }
  const extracted = await extractFullDocumentForSummary(blob, item.name, item.mime || '');
  const filteredSegments = markStructuralSegments(extracted.segments).segments.filter(
    (seg) => !seg.skippedStructural && seg.text.trim().length > 0,
  );
  const pool = filteredSegments.length > 0 ? filteredSegments : extracted.segments;

  let text = '';
  for (const seg of pool) {
    const line = `[${seg.label}${seg.title ? ` · ${seg.title}` : ''}]\n${seg.text.trim()}\n\n`;
    if (text.length + line.length > 11_500) break;
    text += line;
  }

  return {
    sourceText: text.trim(),
    sourceMode: 'document_excerpt',
    availableSections,
  };
}

function artifactCacheKey(documentId: string, mode: 'quiz' | 'flashcards', scopeKey: string): string {
  return `${documentId}::${mode}::${scopeKey}`;
}

export async function fetchCachedStudyArtifact(
  userId: string,
  documentId: string,
  mode: 'quiz' | 'flashcards',
  scopeKey = 'all',
): Promise<StudyArtifactRecord | null> {
  const map = readJsonRecord<StudyArtifactRecord>(`${LOCAL_ARTIFACTS_PREFIX}${userId}`);
  const localHit = map[artifactCacheKey(documentId, mode, scopeKey)] ?? null;

  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('document_study_artifacts')
        .select('*')
        .eq('user_id', userId)
        .eq('document_id', documentId)
        .eq('mode', mode)
        .eq('scope_key', scopeKey)
        .maybeSingle();

      if (!error && data) {
        return {
          id: String(data.id),
          documentId: String(data.document_id),
          userId: String(data.user_id),
          mode: data.mode as 'quiz' | 'flashcards',
          scopeKey: String(data.scope_key || 'all'),
          title: String(data.title || ''),
          questions: Array.isArray(data.questions) ? (data.questions as QuizQuestion[]) : undefined,
          flashcards: Array.isArray(data.flashcards) ? (data.flashcards as FlashcardItem[]) : undefined,
          sourceMode: (data.source_mode as StudyArtifactRecord['sourceMode']) || 'summary_cache',
          providerUsed: String(data.provider_used || ''),
          modelUsed: String(data.model_used || ''),
          updatedAt: String(data.updated_at || new Date().toISOString()),
        };
      }
    } catch {
      // Optional cloud table; fallback to local cache seamlessly
    }
  }

  return localHit;
}

export async function saveCachedStudyArtifact(artifact: StudyArtifactRecord): Promise<void> {
  const storageKey = `${LOCAL_ARTIFACTS_PREFIX}${artifact.userId}`;
  const map = readJsonRecord<StudyArtifactRecord>(storageKey);
  map[artifactCacheKey(artifact.documentId, artifact.mode, artifact.scopeKey)] = artifact;
  localStorage.setItem(storageKey, JSON.stringify(map));

  if (supabase) {
    try {
      await supabase.from('document_study_artifacts').upsert(
        {
          id: artifact.id,
          user_id: artifact.userId,
          document_id: artifact.documentId,
          mode: artifact.mode,
          scope_key: artifact.scopeKey,
          title: artifact.title,
          questions: artifact.questions ?? null,
          flashcards: artifact.flashcards ?? null,
          source_mode: artifact.sourceMode,
          provider_used: artifact.providerUsed,
          model_used: artifact.modelUsed,
          updated_at: artifact.updatedAt,
        },
        { onConflict: 'user_id,document_id,mode,scope_key' },
      );
    } catch {
      // Local cache already persisted cleanly
    }
  }
}

export function fetchExplainHistory(userId: string, documentId: string): ExplainQaItem[] {
  const raw = localStorage.getItem(`${LOCAL_EXPLAIN_PREFIX}${userId}:${documentId}`);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ExplainQaItem[]) : [];
  } catch {
    return [];
  }
}

export function saveExplainHistory(
  userId: string,
  documentId: string,
  items: ExplainQaItem[],
): void {
  localStorage.setItem(
    `${LOCAL_EXPLAIN_PREFIX}${userId}:${documentId}`,
    JSON.stringify(items.slice(0, 12)),
  );
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch {
      // Ignore auth header errors
    }
  }
  return headers;
}

export async function requestStudyGeneration(params: {
  userId: string;
  item: WorkspaceItem;
  mode: StudyToolMode;
  scopeKey?: string;
  question?: string;
  count?: number;
}): Promise<{
  sourceMode: 'summary_cache' | 'document_excerpt';
  sectionTitle?: string;
  questions?: QuizQuestion[];
  flashcards?: FlashcardItem[];
  answer?: string;
  providerUsed: string;
  modelUsed: string;
}> {
  const scopeKey = params.scopeKey || 'all';
  const source = await resolveStudySource(params.userId, params.item, scopeKey);

  if (!source.sourceText.trim()) {
    throw new Error('Nessun testo disponibile per questo documento.');
  }

  const headers = await getAuthHeaders();
  const res = await fetch('/api/study/generate', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      userId: params.userId,
      mode: params.mode,
      documentName: params.item.name,
      sectionTitle: source.sectionTitle,
      sourceText: source.sourceText,
      question: params.question,
      count: params.count,
    }),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    result?: {
      questions?: QuizQuestion[];
      flashcards?: FlashcardItem[];
      answer?: string;
    };
    providerUsed?: string;
    modelUsed?: string;
  };

  if (!res.ok) {
    throw new Error(payload.error || 'Impossibile completare la richiesta di studio.');
  }

  return {
    sourceMode: source.sourceMode,
    sectionTitle: source.sectionTitle,
    questions: payload.result?.questions,
    flashcards: payload.result?.flashcards,
    answer: payload.result?.answer,
    providerUsed: payload.providerUsed || 'JarvisNotes IA',
    modelUsed: payload.modelUsed || '',
  };
}
