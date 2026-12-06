import { isValidElement, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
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

const BARE_LATEX_TOKEN_REGEX =
  /\\(?:(?:overline|bar|sqrt)\{[^{}]+\}|frac\{[^{}]+\}\{[^{}]+\}|(?:land|lor|neg|oplus|cdot|rightarrow|leftrightarrow|Rightarrow|Leftrightarrow|forall|exists|neq|leq?|geq?|times|approx|equiv|subseteq?|in|notin|cup|cap|emptyset|infty|alpha|beta|gamma|delta|lambda|theta|sigma|sum|prod)\b)/g;

function repairCorruptedLatexForDisplay(text: string): string {
  let fixed = text
    .replace(/\x08(ar|eta|mod|ig|inom|ot)\b/g, '\\b$1')
    .replace(/\x0c(rac|orall|hi|arphi)\b/g, '\\f$1')
    .replace(/\t(imes|heta|ext(?:bf|it|tt)?|au|riangle|op)\b/g, '\\t$1')
    .replace(/\r(ightarrow|ight|ceil|floor|ho)\b/g, '\\r$1');

  fixed = fixed.replace(/(\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g, (mathSpan) =>
    mathSpan
      .replace(/\n(eg|eq|abla|less|gtr|otin|u)(?![a-zA-Z])/g, '\\n$1')
      .replace(/\t(o)(?![a-zA-Z])/g, '\\t$1'),
  );

  fixed = fixed.replace(/(^|[\s(])\n(eg|eq)(?=\s*[(\[{A-Za-z0-9\\])/g, '$1\\n$2');
  return fixed;
}

function normalizeMathDelimiters(markdown: string): string {
  const repaired = repairCorruptedLatexForDisplay(markdown);
  const segments = repaired.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      const normalizedDelims = seg
        .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `\n$$\n${inner.trim()}\n$$\n`)
        .replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`);

      const mathParts = normalizedDelims.split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g);
      return mathParts
        .map((part, pIdx) => {
          if (pIdx % 2 === 1) return part;
          return part.replace(BARE_LATEX_TOKEN_REGEX, (tok) => `$${tok}$`);
        })
        .join('');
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

const studySanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [
      ...(defaultSchema.attributes?.code || []),
      ['className', /^language-./, 'math-inline', 'math-display'],
    ],
    div: [
      ...(defaultSchema.attributes?.div || []),
      ['className', 'math', 'math-display'],
    ],
    span: [
      ...(defaultSchema.attributes?.span || []),
      ['className', 'math', 'math-inline'],
    ],
  },
};

function safeUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (/^(javascript|vbscript|data):/i.test(trimmed)) {
    return '';
  }
  return trimmed;
}

export default function FormattedStudyContent({
  content,
  inline = false,
}: {
  content: string;
  inline?: boolean;
}) {
  const prepared = normalizeMathDelimiters(content.replace(/\r\n/g, '\n'));

  const markdownElement = (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[[rehypeSanitize, studySanitizeSchema], rehypeKatex]}
      urlTransform={safeUrlTransform}
      components={{
        a: ({ href, children }) => (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--accent)] underline underline-offset-2"
          >
            {children}
          </a>
        ),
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
        p: ({ children }) =>
          inline ? (
            <span>{children}</span>
          ) : (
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
          if (!inline && (langMatch || text.includes('\n'))) {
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
  );

  if (inline) {
    return <span className="summary-prose-inline">{markdownElement}</span>;
  }

  return (
    <div className="summary-prose space-y-3.5 text-[15px] leading-relaxed text-[var(--text)]">
      {markdownElement}
    </div>
  );
}
