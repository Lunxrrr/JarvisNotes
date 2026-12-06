import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  Layers,
  MessageSquareText,
  RefreshCw,
  RotateCw,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { fetchDocumentSummary } from '../services/summaries';
import {
  fetchCachedStudyArtifact,
  fetchExplainHistory,
  requestStudyGeneration,
  saveCachedStudyArtifact,
  saveExplainHistory,
  type ExplainQaItem,
} from '../services/studyTools';
import type {
  StudyArtifactRecord,
  StudyToolMode,
  SummarySection,
} from '../utils/summaryTypes';
import type { WorkspaceItem } from '../utils/workspace';
import FormattedStudyContent from './FormattedStudyContent';

type StudyToolsPanelProps = {
  userId: string;
  item: WorkspaceItem;
  mode: StudyToolMode;
};

const QUICK_PROMPTS = [
  'Spiega il concetto chiave in modo semplice',
  'Quali errori o casi limite chiede il professore all’esame?',
  'Fai un micro-esempio commentato passo passo',
];

export default function StudyToolsPanel({ userId, item, mode }: StudyToolsPanelProps) {
  const [sections, setSections] = useState<SummarySection[]>([]);
  const [scopeKey, setScopeKey] = useState('all');
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState('');

  // Quiz & Flashcards state
  const [artifact, setArtifact] = useState<StudyArtifactRecord | null>(null);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>({});
  const [cardIndex, setCardIndex] = useState(0);
  const [cardFlipped, setCardFlipped] = useState(false);

  // Explain short state
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState<ExplainQaItem[]>([]);

  useEffect(() => {
    let active = true;
    setErrorText('');
    setArtifact(null);
    setSelectedAnswers({});
    setCardIndex(0);
    setCardFlipped(false);

    void fetchDocumentSummary(userId, item.id).then((summary) => {
      if (!active) return;
      setSections(summary?.sections ?? []);
    });

    if (mode === 'explain_short') {
      setHistory(fetchExplainHistory(userId, item.id));
    }

    return () => {
      active = false;
    };
  }, [userId, item.id, mode]);

  useEffect(() => {
    if (mode !== 'quiz' && mode !== 'flashcards') return;
    let active = true;
    setSelectedAnswers({});
    setCardIndex(0);
    setCardFlipped(false);
    void fetchCachedStudyArtifact(userId, item.id, mode, scopeKey).then((cached) => {
      if (active) setArtifact(cached);
    });
    return () => {
      active = false;
    };
  }, [userId, item.id, mode, scopeKey]);

  async function handleGenerateArtifact() {
    if (mode !== 'quiz' && mode !== 'flashcards') return;
    setLoading(true);
    setErrorText('');
    try {
      const res = await requestStudyGeneration({
        userId,
        item,
        mode,
        scopeKey,
        count: mode === 'quiz' ? 5 : 6,
      });

      const nextArtifact: StudyArtifactRecord = {
        id: `${item.id}-${mode}-${scopeKey}`,
        documentId: item.id,
        userId,
        mode,
        scopeKey,
        title: res.sectionTitle || item.name,
        questions: res.questions,
        flashcards: res.flashcards,
        sourceMode: res.sourceMode,
        providerUsed: res.providerUsed,
        modelUsed: res.modelUsed,
        updatedAt: new Date().toISOString(),
      };
      await saveCachedStudyArtifact(nextArtifact);
      setArtifact(nextArtifact);
      setSelectedAnswers({});
      setCardIndex(0);
      setCardFlipped(false);
    } catch (err: unknown) {
      setErrorText(err instanceof Error ? err.message : 'Errore durante la generazione.');
    } finally {
      setLoading(false);
    }
  }

  async function submitExplainQuestion(rawQuestion: string) {
    const trimmed = rawQuestion.trim();
    if (!trimmed) return;

    const normalized = trimmed.toLowerCase();
    const cachedHit = history.find(
      (h) => h.scopeKey === scopeKey && h.question.trim().toLowerCase() === normalized,
    );
    if (cachedHit) {
      setQuestion('');
      return;
    }

    setLoading(true);
    setErrorText('');
    try {
      const res = await requestStudyGeneration({
        userId,
        item,
        mode: 'explain_short',
        scopeKey,
        question: trimmed,
      });
      const nextEntry: ExplainQaItem = {
        id: `exp-${Date.now()}`,
        question: trimmed,
        answer: res.answer || '',
        scopeKey,
        sectionTitle: res.sectionTitle,
        sourceMode: res.sourceMode,
        providerUsed: res.providerUsed,
        modelUsed: res.modelUsed,
        updatedAt: new Date().toISOString(),
      };
      const updated = [nextEntry, ...history].slice(0, 12);
      setHistory(updated);
      saveExplainHistory(userId, item.id, updated);
      setQuestion('');
    } catch (err: unknown) {
      setErrorText(err instanceof Error ? err.message : 'Errore durante la spiegazione.');
    } finally {
      setLoading(false);
    }
  }

  function handleExplainFormSubmit(e: FormEvent) {
    e.preventDefault();
    void submitExplainQuestion(question);
  }

  const scopeSelector = sections.length > 0 && (
    <label className="study-scope-field">
      <span>Ambito dal riassunto</span>
      <select
        value={scopeKey}
        onChange={(e) => setScopeKey(e.target.value)}
        disabled={loading}
      >
        <option value="all">Tutto il riassunto ({sections.length} sezioni)</option>
        {sections.map((sec, idx) => {
          const key = sec.blockId || sec.topicId || sec.id;
          return (
            <option key={key} value={key}>
              {idx + 1}. {sec.title}
            </option>
          );
        })}
      </select>
    </label>
  );

  if (mode === 'explain_short') {
    return (
      <div className="summary-panel" data-testid="study-explain-panel">
        <div className="summary-header-card">
          <div className="summary-header-top">
            <div className="summary-header-info">
              <span className="summary-eyebrow">SPIEGAZIONI BREVI · ROUTING LEGGERO</span>
              <h2>Chiarisci un dubbio su {item.name}</h2>
            </div>
            {scopeSelector}
          </div>

          <form className="study-explain-form" onSubmit={handleExplainFormSubmit}>
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Es. Perché il blocco finally sovrascrive il return?"
              disabled={loading}
            />
            <button
              type="submit"
              className="summary-primary-btn"
              disabled={loading || !question.trim()}
            >
              <MessageSquareText size={15} aria-hidden="true" />
              {loading ? 'Elaboro…' : 'Spiega'}
            </button>
          </form>

          <div className="study-quick-prompts">
            {QUICK_PROMPTS.map((qp) => (
              <button
                key={qp}
                type="button"
                className="summary-action-btn"
                disabled={loading}
                onClick={() => void submitExplainQuestion(qp)}
              >
                {qp}
              </button>
            ))}
          </div>

          {errorText && (
            <div className="summary-error-banner" role="alert">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{errorText}</span>
            </div>
          )}
        </div>

        {history.length === 0 ? (
          <div className="empty">
            <MessageSquareText size={26} aria-hidden="true" />
            <h2>Spiegazioni mirate</h2>
            <p>
              Fai una domanda specifica: il sistema usa automaticamente le sezioni di riassunto già
              salvate per rispondere velocemente riducendo i token.
            </p>
          </div>
        ) : (
          <div className="summary-sections-list">
            {history.map((entry) => (
              <article key={entry.id} className="summary-section-card">
                <div className="study-qa-header">
                  <strong>
                    <FormattedStudyContent content={entry.question} inline />
                  </strong>
                  {entry.sectionTitle && <small>{entry.sectionTitle}</small>}
                </div>
                <div className="summary-section-body">
                  <FormattedStudyContent content={entry.answer} />
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (mode === 'quiz') {
    const questions = artifact?.questions ?? [];
    const answeredCount = questions.filter((q) => typeof selectedAnswers[q.id] === 'number').length;
    const correctCount = questions.filter((q) => selectedAnswers[q.id] === q.correctIndex).length;

    return (
      <div className="summary-panel" data-testid="study-quiz-panel">
        <div className="summary-header-card">
          <div className="summary-header-top">
            <div className="summary-header-info">
              <span className="summary-eyebrow">QUIZ DI VERIFICA · CACHE ATTIVA</span>
              <h2>{artifact?.title || item.name}</h2>
              {questions.length > 0 && (
                <div className="summary-meta-row">
                  <span>
                    Punteggio: {correctCount}/{questions.length} ({answeredCount} risposte date)
                  </span>
                </div>
              )}
            </div>
            <div className="summary-toolbar-actions">
              {scopeSelector}
              <button
                type="button"
                className={questions.length > 0 ? 'summary-action-btn' : 'summary-primary-btn'}
                disabled={loading}
                onClick={() => void handleGenerateArtifact()}
              >
                {questions.length > 0 ? (
                  <RefreshCw size={15} aria-hidden="true" />
                ) : (
                  <Sparkles size={15} aria-hidden="true" />
                )}
                {loading ? 'Generazione…' : questions.length > 0 ? 'Rigenera quiz' : 'Genera quiz'}
              </button>
            </div>
          </div>

          {errorText && (
            <div className="summary-error-banner" role="alert">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{errorText}</span>
            </div>
          )}
        </div>

        {questions.length === 0 ? (
          <div className="empty">
            <BookOpenCheck size={28} aria-hidden="true" />
            <h2>Quiz universitario</h2>
            <p>
              Metti alla prova la comprensione di formule, codice e concetti chiave con 5 domande a
              risposta multipla salvate in cache locale/cloud.
            </p>
          </div>
        ) : (
          <div className="summary-sections-list">
            {questions.map((q, idx) => {
              const chosen = selectedAnswers[q.id];
              const isAnswered = typeof chosen === 'number';
              return (
                <section key={q.id} className="summary-card">
                  <div className="study-question-head">
                    <strong>
                      {idx + 1}. <FormattedStudyContent content={q.question} inline />
                    </strong>
                    {q.sourceRef && <small>{q.sourceRef}</small>}
                  </div>
                  <div className="study-quiz-options">
                    {q.options.map((opt, optIdx) => {
                      const isPicked = chosen === optIdx;
                      const isRight = q.correctIndex === optIdx;
                      let stateClass = '';
                      if (isAnswered) {
                        if (isRight) stateClass = 'correct';
                        else if (isPicked) stateClass = 'wrong';
                      }
                      return (
                        <button
                          key={optIdx}
                          type="button"
                          className={`study-quiz-option ${stateClass}`}
                          onClick={() =>
                            setSelectedAnswers((prev) => ({ ...prev, [q.id]: optIdx }))
                          }
                        >
                          <span>{String.fromCharCode(65 + optIdx)}.</span>
                          <span className="study-quiz-option-text">
                            <FormattedStudyContent content={opt} inline />
                          </span>
                          {isAnswered && isRight && <CheckCircle2 size={16} aria-hidden="true" />}
                          {isAnswered && isPicked && !isRight && (
                            <XCircle size={16} aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {isAnswered && (
                    <div className="study-quiz-explanation">
                      <FormattedStudyContent content={q.explanation} />
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // Flashcards mode
  const cards = artifact?.flashcards ?? [];
  const safeIdx = cards.length > 0 ? Math.min(cardIndex, cards.length - 1) : 0;
  const activeCard = cards[safeIdx];

  return (
    <div className="summary-panel" data-testid="study-flashcards-panel">
      <div className="summary-header-card">
        <div className="summary-header-top">
          <div className="summary-header-info">
            <span className="summary-eyebrow">FLASHCARD ACTIVE RECALL · CACHE ATTIVA</span>
            <h2>{artifact?.title || item.name}</h2>
          </div>
          <div className="summary-toolbar-actions">
            {scopeSelector}
            <button
              type="button"
              className={cards.length > 0 ? 'summary-action-btn' : 'summary-primary-btn'}
              disabled={loading}
              onClick={() => void handleGenerateArtifact()}
            >
              {cards.length > 0 ? (
                <RefreshCw size={15} aria-hidden="true" />
              ) : (
                <Sparkles size={15} aria-hidden="true" />
              )}
              {loading
                ? 'Generazione…'
                : cards.length > 0
                  ? 'Rigenera flashcard'
                  : 'Genera flashcard'}
            </button>
          </div>
        </div>

        {errorText && (
          <div className="summary-error-banner" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>{errorText}</span>
          </div>
        )}
      </div>

      {cards.length === 0 ? (
        <div className="empty">
          <Layers size={28} aria-hidden="true" />
          <h2>Flashcard di ripasso</h2>
          <p>
            Genera carte sintetiche domanda/risposta basate sul riassunto salvato o sul documento
            per consolidare i concetti rapidamente.
          </p>
        </div>
      ) : (
        <div className="study-flashcard-stage">
          <button
            type="button"
            className="study-flashcard-card"
            onClick={() => setCardFlipped((prev) => !prev)}
          >
            <div className="study-flashcard-top">
              <span>
                Carta {safeIdx + 1} di {cards.length} · {cardFlipped ? 'Risposta' : 'Domanda'}
              </span>
              <span className="study-flashcard-flip-hint">
                <RotateCw size={14} aria-hidden="true" />
                Clicca per girare
              </span>
            </div>
            <div className="study-flashcard-body">
              <FormattedStudyContent
                content={cardFlipped ? activeCard.back : activeCard.front}
              />
            </div>
            {!cardFlipped && activeCard.hint && (
              <small className="study-flashcard-hint">
                Suggerimento: <FormattedStudyContent content={activeCard.hint} inline />
              </small>
            )}
            {activeCard.sourceRef && (
              <small className="study-flashcard-ref">{activeCard.sourceRef}</small>
            )}
          </button>

          <div className="study-flashcard-nav">
            <button
              type="button"
              className="summary-action-btn"
              disabled={safeIdx === 0}
              onClick={() => {
                setCardIndex((i) => Math.max(0, i - 1));
                setCardFlipped(false);
              }}
            >
              <ArrowLeft size={15} aria-hidden="true" />
              Precedente
            </button>
            <button
              type="button"
              className="summary-action-btn"
              disabled={safeIdx >= cards.length - 1}
              onClick={() => {
                setCardIndex((i) => Math.min(cards.length - 1, i + 1));
                setCardFlipped(false);
              }}
            >
              Successiva
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
