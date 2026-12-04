import { isValidElement, useEffect, useState, type ReactNode } from 'react';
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
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { PrismLight as SyntaxHighlighter } from 'react-syntax-highlighter';
import vscDarkPlus from 'react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus';
import java from 'react-syntax-highlighter/dist/esm/languages/prism/java';
import c from 'react-syntax-highlighter/dist/esm/languages/prism/c';
import cpp from 'react-syntax-highlighter/dist/esm/languages/prism/cpp';
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python';
import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript';
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript';
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql';
import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash';
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json';
import {
  fetchDocumentSummary,
  formatSummaryAsPlainText,
  generateOrResumeSummary,
} from '../services/summaries';
import type { DocumentSummaryRecord, SummarySection } from '../utils/summaryTypes';
import type { WorkspaceItem } from '../utils/workspace';

SyntaxHighlighter.registerLanguage('java', java);
SyntaxHighlighter.registerLanguage('c', c);
SyntaxHighlighter.registerLanguage('cpp', cpp);
SyntaxHighlighter.registerLanguage('python', python);
SyntaxHighlighter.registerLanguage('javascript', javascript);
SyntaxHighlighter.registerLanguage('typescript', typescript);
SyntaxHighlighter.registerLanguage('sql', sql);
SyntaxHighlighter.registerLanguage('bash', bash);
SyntaxHighlighter.registerLanguage('json', json);

const LANGUAGE_ALIASES: Record<string, string> = {
  java: 'java',
  c: 'c',
  cpp: 'cpp',
  'c++': 'cpp',
  python: 'python',
  py: 'python',
  javascript: 'javascript',
  js: 'javascript',
  typescript: 'typescript',
  ts: 'typescript',
  sql: 'sql',
  bash: 'bash',
  sh: 'bash',
  shell: 'bash',
  json: 'json',
};

type SummaryPanelProps = {
  userId: string;
  item: WorkspaceItem;
};

function getSectionKey(section: SummarySection): string {
  return section.blockId || section.topicId || section.id;
}

function normalizeMathDelimiters(markdown: string): string {
  // Convert \[...\] and \(...\) delimiters outside fenced/inline code into $$...$$ and $...$ for remark-math
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      return seg
        .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `\n$$\n${inner.trim()}\n$$\n`)
        .replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`);
    })
    .join('');
}

function extractNodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return '';
}

function CodeBlockCard({ language, code }: { language?: string; code: string }) {
  const [copiedCode, setCopiedCode] = useState(false);
  const rawLang = (language || '').trim().toLowerCase();
  const prismLang = LANGUAGE_ALIASES[rawLang];
  const badgeLabel = (rawLang || 'code').toUpperCase();

  async function handleCopyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Clipboard blocked silently
    }
  }

  return (
    <div
      className="my-4 overflow-hidden rounded-xl border border-white/10 bg-[#1e1e1e] shadow-sm"
      data-testid="summary-code-card"
    >
      <div className="flex items-center justify-between border-b border-white/10 bg-[#252526] px-4 py-2">
        <span className="font-mono text-[11px] font-semibold tracking-wider text-zinc-300">
          {badgeLabel}
        </span>
        <button
          type="button"
          onClick={() => void handleCopyCode()}
          className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/5 px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:bg-white/10"
        >
          {copiedCode ? (
            <>
              <Check size={13} aria-hidden="true" />
              Copiato
            </>
          ) : (
            <>
              <Copy size={13} aria-hidden="true" />
              Copia codice
            </>
          )}
        </button>
      </div>
      {prismLang ? (
        <SyntaxHighlighter
          language={prismLang}
          style={vscDarkPlus}
          PreTag="div"
          customStyle={{
            margin: 0,
            padding: '1rem',
            background: 'transparent',
            fontSize: '0.84rem',
            lineHeight: '1.6',
          }}
          codeTagProps={{
            style: {
              fontFamily:
                'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
            },
          }}
        >
          {code}
        </SyntaxHighlighter>
      ) : (
        <pre className="m-0 overflow-x-auto p-4 font-mono text-[13.5px] leading-relaxed text-zinc-100">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
}

function FormattedStudyContent({ content }: { content: string }) {
  const prepared = normalizeMathDelimiters(content.replace(/\r\n/g, '\n'));

  return (
    <div className="summary-prose space-y-3.5 text-[15px] leading-relaxed text-[var(--text)]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          h3: ({ children }) => (
            <h3 className="mt-6 mb-2 text-[17px] font-bold tracking-tight text-[var(--accent)] first:mt-0">
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4 className="mt-5 mb-2 text-[15.5px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
              {children}
            </h4>
          ),
          p: ({ children }) => (
            <p className="my-0 leading-[1.75] text-[var(--text)]">{children}</p>
          ),
          strong: ({ children }) => (
            <strong className="font-semibold text-zinc-950 dark:text-white">{children}</strong>
          ),
          em: ({ children }) => (
            <em className="italic text-zinc-700 dark:text-zinc-300">{children}</em>
          ),
          ul: ({ children }) => (
            <ul className="my-2 list-disc space-y-1.5 pl-5">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="my-2 list-decimal space-y-1.5 pl-5">{children}</ol>
          ),
          li: ({ children }) => <li className="pl-1 leading-[1.7]">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="my-4 rounded-r-xl border-l-4 border-[var(--accent)] bg-[var(--side)] px-4 py-3 text-[14.5px] leading-relaxed">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-5 border-t border-[var(--line)]" />,
          table: ({ children }) => (
            <div className="my-5 overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--side)]/40">
              <table className="w-full border-collapse text-left text-[14px]">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="border-b border-[var(--line)] bg-[var(--side)] text-xs font-semibold tracking-wide text-zinc-700 uppercase dark:text-zinc-200">
              {children}
            </thead>
          ),
          th: ({ children }) => (
            <th className="px-4 py-2.5 font-semibold whitespace-nowrap">{children}</th>
          ),
          td: ({ children }) => (
            <td className="border-t border-[var(--line)] px-4 py-2.5 align-top leading-relaxed">
              {children}
            </td>
          ),
          tr: ({ children }) => (
            <tr className="transition-colors hover:bg-[var(--hover)]">{children}</tr>
          ),
          pre: ({ children }) => {
            if (isValidElement(children) && children.type === CodeBlockCard) {
              return <>{children}</>;
            }
            const fallbackCode = extractNodeText(children).replace(/\n$/, '');
            if (
              isValidElement<{ className?: string }>(children) &&
              typeof children.props.className === 'string' &&
              children.props.className.includes('summary-inline-code')
            ) {
              return <CodeBlockCard code={fallbackCode} />;
            }
            return <>{children}</>;
          },
          code: ({ className, children }) => {
            const langMatch = /language-([^\s]+)/.exec(className || '');
            const text = String(children).replace(/\n$/, '');
            if (langMatch || text.includes('\n')) {
              return <CodeBlockCard language={langMatch?.[1]} code={text} />;
            }
            return (
              <code className="summary-inline-code rounded-md border border-[var(--line)] bg-[var(--side)] px-1.5 py-0.5 font-mono text-[0.86em] font-medium text-[#6d28d9] dark:border-white/15 dark:bg-white/10 dark:text-[#c4b5fd]">
                {children}
              </code>
            );
          },
        }}
      >
        {prepared}
      </ReactMarkdown>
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
