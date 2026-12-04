export type AiTaskRole =
  | 'fast'
  | 'long_context'
  | 'capable'
  | 'explain_short'
  | 'flashcards'
  | 'quiz';

export type StudyToolMode = 'quiz' | 'flashcards' | 'explain_short';

export type QuizQuestion = {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  sourceRef?: string;
};

export type FlashcardItem = {
  id: string;
  front: string;
  back: string;
  hint?: string;
  sourceRef?: string;
};

export type StudyArtifactRecord = {
  id: string;
  documentId: string;
  userId: string;
  mode: 'quiz' | 'flashcards';
  scopeKey: string;
  title: string;
  questions?: QuizQuestion[];
  flashcards?: FlashcardItem[];
  sourceMode: 'summary_cache' | 'document_excerpt';
  providerUsed: string;
  modelUsed: string;
  updatedAt: string;
};

export type ExtractedSegment = {
  index: number;
  label: string;
  pageOrSlide: number;
  title?: string;
  text: string;
  hasLowText?: boolean;
  hasCode?: boolean;
  skippedStructural?: boolean;
  imageBase64?: string;
  imageMimeType?: string;
};

export type ExtractedDocumentContent = {
  kind: 'pdf' | 'pptx' | 'docx' | 'other';
  totalUnits: number;
  segments: ExtractedSegment[];
  hasVisualFallback: boolean;
};

export type DocumentChunk = {
  chunkIndex: number;
  id: string;
  rangeLabel: string;
  topicId?: string;
  topicTitle?: string;
  slideNumbers: number[];
  text: string;
  prevContext?: string;
  nextContext?: string;
  segments: ExtractedSegment[];
};

export type OutlineTopic = {
  id: string;
  title: string;
  subtopics: string[];
  sourceRefs: string[];
  keyElements: string[];
};

export type DocumentOutline = {
  lessonTitle: string;
  macroTopics: OutlineTopic[];
  illegibleNotes: string[];
};

export type SummarySection = {
  id: string;
  topicId: string;
  blockId?: string;
  title: string;
  content: string;
  sourceRefs: string[];
  providerUsed: string;
  modelUsed: string;
  updatedAt: string;
};

export type SummaryBlockStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'temp_error'
  | 'fatal_error';

export type SummaryBlockState = {
  id: string;
  index: number;
  topicId: string;
  title: string;
  rangeLabel: string;
  slideNumbers: number[];
  status: SummaryBlockStatus;
  attemptCount: number;
  escalated: boolean;
  lastError?: string;
  section?: SummarySection;
  providerUsed?: string;
  modelUsed?: string;
  tokensUsed?: number;
};

export type VerificationReport = {
  checked: boolean;
  complete: boolean;
  missingTopics: string[];
  warnings: string[];
  notes: string;
};

export type SummaryTelemetry = {
  totalDurationMs: number;
  aiCalls: number;
  tokensInput: number;
  tokensOutput: number;
  totalTokens: number;
  retries: number;
  fallbacks: number;
  blocksTotal: number;
  blocksCompleted: number;
  blocksPending: number;
  blocksFailed: number;
  concurrencyLimit: number;
};

export type SummaryGenerationStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'partial'
  | 'error';

export type SummaryGenerationPhase =
  | 'idle'
  | 'extracting'
  | 'analyzing'
  | 'elaborating'
  | 'consolidating'
  | 'verifying'
  | 'done';

export type DocumentSummaryRecord = {
  id: string;
  documentId: string;
  userId: string;
  documentName: string;
  documentKind?: string;
  totalUnits?: number;
  title: string;
  outline: OutlineTopic[];
  illegibleNotes: string[];
  blocks?: SummaryBlockState[];
  sections: SummarySection[];
  consolidationNotes: string;
  verificationReport: VerificationReport;
  telemetry?: SummaryTelemetry;
  status: SummaryGenerationStatus;
  currentPhase: SummaryGenerationPhase;
  errorMessage?: string;
  fallbackNotice?: string;
  retryNotice?: string;
  providerUsed: string;
  modelUsed: string;
  createdAt: string;
  updatedAt: string;
};
