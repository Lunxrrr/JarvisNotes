import { Fragment, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import {
  fetchDocumentSummary,
  formatSummaryAsPlainText,
  generateOrResumeSummary,
} from '../services/summaries';
import type { DocumentSummaryRecord, SummarySection } from '../utils/summaryTypes';
import type { WorkspaceItem } from '../utils/workspace';

type SummaryPanelProps = {
  userId: string;
  item: WorkspaceItem;
};

function getSectionKey(section: SummarySection): string {
  return section.blockId || section.topicId || section.id;
}

function renderInlineFormatting(text: string) {
  // Split safely on **bold** and `code` tokens without raw HTML injection
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className="summary-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function FormattedStudyContent({ content }: { content: string }) {
  const blocks: Array<
    | { type: 'heading'; level: 3 | 4; text: string }
    | { type: 'list'; ordered: boolean; items: string[] }
    | { type: 'code'; text: string }
    | { type: 'paragraph'; text: string }
  > = [];

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', text: codeLines.join('\n') });
      continue;
    }

    if (trimmed.startsWith('### ')) {
      blocks.push({ type: 'heading', level: 4, text: trimmed.slice(4).trim() });
      i++;
      continue;
    }

    if (trimmed.startsWith('## ')) {
      blocks.push({ type: 'heading', level: 3, text: trimmed.slice(3).trim() });
      i++;
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i++;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i++;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    const paraLines: string[] = [trimmed];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('```') &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+[.)]\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
  }

  return (
    <div className="summary-prose">
      {blocks.map((block, idx) => {
        if (block.type === 'heading') {
          return block.level === 3 ? (
            <h3 key={idx}>{renderInlineFormatting(block.text)}</h3>
          ) : (
            <h4 key={idx}>{renderInlineFormatting(block.text)}</h4>
          );
        }
        if (block.type === 'code') {
          return (
            <pre key={idx} className="summary-code-block">
              <code>{block.text}</code>
            </pre>
          );
        }
        if (block.type === 'list') {
          return block.ordered ? (
            <ol key={idx}>
              {block.items.map((it, itemIdx) => (
                <li key={itemIdx}>{renderInlineFormatting(it)}</li>
              ))}
            </ol>
          ) : (
            <ul key={idx}>
              {block.items.map((it, itemIdx) => (
                <li key={itemIdx}>{renderInlineFormatting(it)}</li>
              ))}
            </ul>
          );
        }
        return <p key={idx}>{renderInlineFormatting(block.text)}</p>;
      })}
    </div>
  );
}

function getRealProgress(record: DocumentSummaryRecord | null): {
  percent: number;
  completed: number;
  pending: number;
  failed: number;
  total: number;
} {
  if (!record) {
    return { percent: 0, completed: 0, pending: 0, failed: 0, total: 0 };
  }
  const blocks = record.blocks ?? [];
  const total = blocks.length;
  const completed = blocks.filter((b) => b.status === 'completed').length;
  const failed = blocks.filter((b) => b.status === 'fatal_error' || b.status === 'temp_error').length;
  const pending = Math.max(0, total - completed - failed);

  if (record.status === 'completed') {
    return { percent: 100, completed: total || record.sections.length, pending: 0, failed: 0, total: total || record.sections.length };
  }
  if (total === 0) {
    if (record.currentPhase === 'analyzing') {
      return { percent: 10, completed: 0, pending: 0, failed: 0, total: 0 };
    }
    return { percent: 0, completed: 0, pending: 0, failed: 0, total: 0 };
  }

  // Real step ratio: 1 step (Index) + total steps (Map blocks) + 2 steps (Reduce + Verify)
  const totalSteps = total + 3;
  let doneSteps = 1 + completed;
  if (record.currentPhase === 'consolidating') doneSteps = 1 + total;
  else if (record.currentPhase === 'verifying') doneSteps = 2 + total;
  else if (record.currentPhase === 'done') doneSteps = totalSteps - failed;

  const percent = Math.max(5, Math.min(100, Math.round((doneSteps / totalSteps) * 100)));
  return { percent, completed, pending, failed, total };
}

export default function SummaryPanel({ userId, item }: SummaryPanelProps) {
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [record, setRecord] = useState<DocumentSummaryRecord | null>(null);
  const [generating, setGenerating] = useState(false);
  const [retryingBlockId, setRetryingBlockId] = useState<string | null>(null);
  const [statusLabel, setStatusLabel] = useState('');
  const [errorText, setErrorText] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);

  useEffect(() => {
    let active = true;
    setLoadingInitial(true);
    setErrorText('');
    setConfirmRegen(false);

    void fetchDocumentSummary(userId, item.id)
      .then((saved) => {
        if (!active) return;
        setRecord(saved);
        if (saved?.sections.length) {
          const initialOpen: Record<string, boolean> = {};
          saved.sections.forEach((sec, idx) => {
            initialOpen[getSectionKey(sec)] = idx < 2;
          });
          setExpandedIds(initialOpen);
        } else {
          setExpandedIds({});
        }
      })
      .finally(() => {
        if (active) setLoadingInitial(false);
      });

    return () => {
      active = false;
    };
  }, [userId, item.id]);

  async function startGeneration(forceRestart = false, retryOnlyBlockId?: string) {
    if (generating) return;
    setGenerating(true);
    setRetryingBlockId(retryOnlyBlockId ?? null);
    setErrorText('');
    setConfirmRegen(false);
    setStatusLabel(
      retryOnlyBlockId
        ? 'Nuovo tentativo mirato sulla sezione selezionata…'
        : 'Estrazione del documento in corso…',
    );

    try {
      const completed = await generateOrResumeSummary({
        userId,
        item,
        existingRecord: record,
        forceRestart,
        retryOnlyBlockId,
        onUpdate: ({ record: nextRecord, statusLabel: nextLabel }) => {
          setRecord(nextRecord);
          setStatusLabel(nextLabel);
          if (nextRecord.sections.length > 0) {
            setExpandedIds((prev) => {
              const merged = { ...prev };
              for (const sec of nextRecord.sections) {
                const k = getSectionKey(sec);
                if (merged[k] === undefined) {
                  merged[k] = true;
                }
              }
              return merged;
            });
          }
        },
      });
      setRecord(completed);
      setStatusLabel('');
    } catch (err: unknown) {
      setErrorText(
        err instanceof Error
          ? err.message
          : 'Impossibile completare la generazione in questo momento.',
      );
    } finally {
      setGenerating(false);
      setRetryingBlockId(null);
    }
  }

  function toggleSection(secKey: string) {
    setExpandedIds((prev) => ({ ...prev, [secKey]: !prev[secKey] }));
  }

  function setAllExpanded(open: boolean) {
    if (!record) return;
    const next: Record<string, boolean> = {};
    for (const sec of record.sections) {
      next[getSectionKey(sec)] = open;
    }
    setExpandedIds(next);
  }

  async function handleCopy() {
    if (!record) return;
    try {
      await navigator.clipboard.writeText(formatSummaryAsPlainText(record));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setErrorText('Impossibile copiare automaticamente negli appunti.');
    }
  }

  if (loadingInitial) {
    return (
      <div className="summary-panel" data-testid="summary-panel">
        <div className="summary-card">
          <p className="muted">Caricamento del riassunto salvato…</p>
        </div>
      </div>
    );
  }

  // Empty state: never generated yet
  if (!record && !generating) {
    return (
      <div className="summary-panel" data-testid="summary-panel">
        <div className="empty summary-empty">
          <Sparkles size={28} aria-hidden="true" />
          <h2>Riassunto universitario</h2>
          <p>
            Genera un riassunto completo organizzato per macroargomenti, con definizioni, formule,
            spiegazioni passo passo del codice ed esempi con i riferimenti alle slide o pagine originali.
          </p>
          <p className="summary-privacy-note">
            I blocchi del documento vengono elaborati in parallelo dai provider IA configurati sul
            server con salvataggio progressivo e fallback automatico.
          </p>
          {errorText && (
            <p className="error" role="alert">
              {errorText}
            </p>
          )}
          <button
            type="button"
            className="summary-primary-btn"
            data-testid="generate-summary-btn"
            onClick={() => void startGeneration(false)}
          >
            <Sparkles size={16} aria-hidden="true" />
            Genera riassunto
          </button>
        </div>
      </div>
    );
  }

  const progress = getRealProgress(record);
  const failedBlocks = (record?.blocks ?? []).filter(
    (b) => b.status === 'fatal_error' || b.status === 'temp_error',
  );
  const allOpen = Boolean(
    record?.sections.length && record.sections.every((s) => expandedIds[getSectionKey(s)]),
  );

  return (
    <div className="summary-panel" data-testid="summary-panel">
      <div className="summary-header-card">
        <div className="summary-header-top">
          <div className="summary-header-info">
            <span className="summary-eyebrow">
              {record?.status === 'completed'
                ? 'RIASSUNTO SALVATO IN MEMORIA'
                : generating
                  ? 'ELABORAZIONE MAP-REDUCE IN CORSO'
                  : record?.status === 'error' && record.sections.length === 0
                    ? 'ERRORE DI ELABORAZIONE'
                    : 'ELABORAZIONE PARZIALE'}
            </span>
            <h2>{record?.title || item.name}</h2>
            <div className="summary-meta-row">
              {record?.providerUsed && (
                <span className="summary-meta-pill">
                  Modello: {record.providerUsed}
                  {record.modelUsed ? ` · ${record.modelUsed}` : ''}
                </span>
              )}
              {record?.updatedAt && (
                <span className="summary-meta-date">
                  Aggiornato: {new Date(record.updatedAt).toLocaleString('it-IT')}
                </span>
              )}
              {progress.total > 0 && (
                <span className="summary-meta-date" data-testid="summary-block-counts">
                  Blocchi completati: {progress.completed}/{progress.total}
                  {progress.pending > 0 ? ` · Da elaborare: ${progress.pending}` : ''}
                </span>
              )}
            </div>
          </div>

          {!generating && record && (
            <div className="summary-toolbar-actions">
              {record.sections.length > 0 && (
                <>
                  <button
                    type="button"
                    className="summary-action-btn"
                    data-testid="copy-summary-btn"
                    onClick={() => void handleCopy()}
                  >
                    {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                    {copied ? 'Copiato' : 'Copia testo'}
                  </button>
                  <button
                    type="button"
                    className="summary-action-btn"
                    onClick={() => setAllExpanded(!allOpen)}
                  >
                    {allOpen ? 'Comprimi tutto' : 'Espandi tutto'}
                  </button>
                </>
              )}

              {(record.status === 'partial' || record.status === 'error') && (
                <button
                  type="button"
                  className="summary-primary-btn"
                  data-testid="resume-summary-btn"
                  onClick={() => void startGeneration(false)}
                >
                  <Play size={15} aria-hidden="true" />
                  Riprendi generazione
                </button>
              )}

              {!confirmRegen ? (
                <button
                  type="button"
                  className="summary-action-btn"
                  data-testid="regenerate-summary-btn"
                  onClick={() => setConfirmRegen(true)}
                >
                  <RefreshCw size={15} aria-hidden="true" />
                  Rigenera
                </button>
              ) : (
                <div className="summary-confirm-regen">
                  <span>Rigenerare da zero?</span>
                  <button
                    type="button"
                    className="summary-primary-btn"
                    data-testid="confirm-regenerate-btn"
                    onClick={() => void startGeneration(true)}
                  >
                    Conferma
                  </button>
                  <button
                    type="button"
                    className="summary-action-btn"
                    onClick={() => setConfirmRegen(false)}
                  >
                    Annulla
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {generating && (
          <div className="summary-progress-box" data-testid="summary-progress">
            <div className="summary-progress-labels">
              <span>{statusLabel || 'Generazione in corso…'}</span>
              <span>
                {progress.total > 0
                  ? `${progress.completed}/${progress.total} blocchi (${progress.percent}%)`
                  : `${progress.percent}%`}
              </span>
            </div>
            <div
              className="summary-progress-track"
              role="progressbar"
              aria-valuenow={progress.percent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div className="summary-progress-fill" style={{ width: `${progress.percent}%` }} />
            </div>
          </div>
        )}

        {record?.fallbackNotice && (
          <div className="summary-notice-banner" role="status">
            <Sparkles size={15} aria-hidden="true" />
            <span>{record.fallbackNotice}</span>
          </div>
        )}

        {record?.retryNotice && (
          <div className="summary-notice-banner" role="status">
            <RotateCcw size={15} aria-hidden="true" />
            <span>{record.retryNotice}</span>
          </div>
        )}

        {(errorText || (record?.status !== 'completed' && record?.errorMessage)) && !generating && (
          <div className="summary-error-banner" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>{errorText || record?.errorMessage}</span>
          </div>
        )}
      </div>

      {failedBlocks.length > 0 && !generating && (
        <div className="summary-failed-blocks" data-testid="summary-failed-blocks">
          {failedBlocks.map((blk) => (
            <div key={blk.id} className="summary-failed-card">
              <div className="summary-failed-info">
                <strong>
                  {blk.title} ({blk.rangeLabel})
                </strong>
                <small>{blk.lastError || 'Errore durante l’elaborazione di questo blocco.'}</small>
              </div>
              <button
                type="button"
                className="summary-action-btn"
                disabled={retryingBlockId === blk.id}
                onClick={() => void startGeneration(false, blk.id)}
              >
                <RotateCcw size={14} aria-hidden="true" />
                Riprova questa sezione
              </button>
            </div>
          ))}
        </div>
      )}

      {record && record.sections.length > 0 && (
        <div className="summary-sections-list" data-testid="summary-sections">
          {record.sections.map((section, idx) => {
            const secKey = getSectionKey(section);
            const isOpen = !!expandedIds[secKey];
            return (
              <section key={secKey} className="summary-section-card">
                <button
                  type="button"
                  className="summary-section-toggle"
                  aria-expanded={isOpen}
                  onClick={() => toggleSection(secKey)}
                >
                  <span className="summary-section-heading">
                    <span className="summary-section-index">{idx + 1}</span>
                    <span className="summary-section-title-wrap">
                      <strong>{section.title}</strong>
                      {section.sourceRefs.length > 0 && (
                        <small>{section.sourceRefs.join(' · ')}</small>
                      )}
                    </span>
                  </span>
                  {isOpen ? (
                    <ChevronDown size={18} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={18} aria-hidden="true" />
                  )}
                </button>
                {isOpen && (
                  <div className="summary-section-body">
                    <FormattedStudyContent content={section.content} />
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {record?.consolidationNotes && (
        <div className="summary-extra-card">
          <h3>Collegamenti tra gli argomenti</h3>
          <FormattedStudyContent content={record.consolidationNotes} />
        </div>
      )}

      {record && record.illegibleNotes.length > 0 && (
        <div className="summary-extra-card summary-warning-card">
          <h3>Passaggi non chiari o incompleti nel documento originale</h3>
          <ul>
            {record.illegibleNotes.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      {record?.verificationReport.checked && (
        <div className="summary-verification-footer">
          <Check size={15} aria-hidden="true" />
          <span>{record.verificationReport.notes}</span>
        </div>
      )}
    </div>
  );
}
