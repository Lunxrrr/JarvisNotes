import type { DocumentChunk, ExtractedSegment, OutlineTopic } from './summaryTypes';

export function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

const SYMBOL_FONT_PUA_MAP: Record<string, string> = {
  '\uF022': '∀',
  '\uF024': '∃',
  '\uF02A': '∗',
  '\uF02D': '−',
  '\uF03C': '<',
  '\uF03D': '=',
  '\uF03E': '>',
  '\uF044': 'Δ',
  '\uF053': 'Σ',
  '\uF057': 'Ω',
  '\uF061': 'α',
  '\uF062': 'β',
  '\uF064': 'δ',
  '\uF065': 'ε',
  '\uF067': 'γ',
  '\uF06C': 'λ',
  '\uF06D': 'μ',
  '\uF070': 'π',
  '\uF071': 'θ',
  '\uF073': 'σ',
  '\uF0A3': '≤',
  '\uF0A5': '∞',
  '\uF0AB': '↔',
  '\uF0AC': '←',
  '\uF0AE': '→',
  '\uF0B1': '±',
  '\uF0B3': '≥',
  '\uF0B4': '×',
  '\uF0B7': '·',
  '\uF0B9': '≠',
  '\uF0BA': '≡',
  '\uF0BB': '≈',
  '\uF0C5': '⊕',
  '\uF0C6': '∅',
  '\uF0C7': '∩',
  '\uF0C8': '∪',
  '\uF0C9': '⊃',
  '\uF0CC': '⊂',
  '\uF0CE': '∈',
  '\uF0CF': '∉',
  '\uF0D6': '√',
  '\uF0D7': '·',
  '\uF0D8': '¬',
  '\uF0D9': '∧',
  '\uF0DA': '∨',
  '\uF0DB': '⇔',
  '\uF0DE': '⇒',
  '\uF0E5': '∑',
};

export function normalizeExtractedPdfSymbols(text: string): string {
  if (!text) return '';
  return text.replace(/[\uF020-\uF0FF]/g, (ch) => SYMBOL_FONT_PUA_MAP[ch] ?? ch);
}

const CODE_HINT_REGEX =
  /\b(public|private|protected|class|interface|extends|implements|throws|throw|try|catch|finally|new|return|void|static|import|package|super|this)\b|[{};]|=>|@Override|Exception|Throwable/;

const PAGE_NUMBER_LINE_REGEX = /^(?:pagina|page|slide|pag\.?)?\s*\d{1,3}(?:\s*(?:\/|di|of)\s*\d{1,3})?$/i;

export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  // Code and dense punctuation tokenize closer to ~3.2 chars/token; Italian prose ~3.8 chars/token
  const divisor = CODE_HINT_REGEX.test(trimmed) ? 3.3 : 3.75;
  return Math.max(1, Math.ceil(trimmed.length / divisor));
}

export function stripRepetitiveSlideBoilerplate(segments: ExtractedSegment[]): {
  segments: ExtractedSegment[];
  removedLinesCount: number;
  savedChars: number;
} {
  if (segments.length < 3) {
    return { segments, removedLinesCount: 0, savedChars: 0 };
  }

  const lineSegmentCounts = new Map<string, number>();
  for (const seg of segments) {
    const seenInSeg = new Set<string>();
    for (const rawLine of seg.text.split('\n')) {
      const norm = rawLine.replace(/\s+/g, ' ').trim();
      if (!norm || norm.length > 110) continue;
      if (CODE_HINT_REGEX.test(norm)) continue;
      const key = norm.toLowerCase();
      if (!seenInSeg.has(key)) {
        seenInSeg.add(key);
        lineSegmentCounts.set(key, (lineSegmentCounts.get(key) ?? 0) + 1);
      }
    }
  }

  // Lines repeating verbatim on >= 40% of slides/pages (min 3 slides) are deck headers/footers/copyrights
  const repeatThreshold = Math.max(3, Math.ceil(segments.length * 0.4));
  const boilerplateKeys = new Set<string>();
  for (const [key, count] of lineSegmentCounts.entries()) {
    if (count >= repeatThreshold) {
      boilerplateKeys.add(key);
    }
  }

  let removedLinesCount = 0;
  let savedChars = 0;

  const cleanedSegments = segments.map((seg) => {
    const originalLen = seg.text.length;
    const keptLines: string[] = [];

    for (const rawLine of seg.text.split('\n')) {
      const trimmed = rawLine.replace(/\s+/g, ' ').trim();
      if (!trimmed) continue;

      const isCode = CODE_HINT_REGEX.test(rawLine);
      const normKey = trimmed.toLowerCase();
      const isBoilerplate =
        !isCode &&
        (boilerplateKeys.has(normKey) ||
          PAGE_NUMBER_LINE_REGEX.test(trimmed) ||
          /^©|^copyright\b|tutti i diritti riservati/i.test(trimmed));

      if (isBoilerplate) {
        removedLinesCount++;
        continue;
      }
      keptLines.push(rawLine);
    }

    // Preserve original text if cleaning would leave an otherwise non-empty slide completely blank
    const nextText = keptLines.length > 0 ? keptLines.join('\n') : seg.text;
    savedChars += Math.max(0, originalLen - nextText.length);
    return nextText === seg.text ? seg : { ...seg, text: nextText };
  });

  return { segments: cleanedSegments, removedLinesCount, savedChars };
}

const STRUCTURAL_OBJECTIVES_TITLE_REGEX =
  /^(?:obiettivi(?:\s+(?:della\s+lezione|formativi|didattici|del\s+corso|di\s+apprendimento|principali|e\s+prerequisiti))?|learning\s+objectives?|prerequisiti|prerequisites?)(?:\s*\(.*?\))?\s*(?:[:\-–—.]|$)/i;

const STRUCTURAL_AGENDA_TITLE_REGEX =
  /^(?:sommario(?:\s+(?:e\s+contenuti|della\s+lezione))?|indice(?:\s+(?:della\s+lezione|degli\s+argomenti|dei\s+contenuti|generale))?|agenda|outline|contenuti(?:\s+della\s+lezione)?|programma(?:\s+(?:della\s+lezione|del\s+corso))?|argomenti(?:\s+(?:trattati|della\s+lezione))?|piano\s+della\s+lezione|table\s+of\s+contents|contents|topics)(?:\s*\(.*?\))?\s*(?:[:\-–—.]|$)/i;

const STRUCTURAL_CLOSING_TITLE_REGEX =
  /^(?:bibliografia(?:\s+e\s+(?:riferimenti|sitografia|fonti))?|riferimenti(?:\s+(?:bibliografici|e\s+fonti))?|references?|fonti|grazie(?:\s+per\s+l['’]?attenzione)?|thank\s+you|domande\??|questions\??|q\s*&\s*a|fine(?:\s+(?:della\s+lezione|presentazione))?)(?:\s*\(.*?\))?\s*(?:[:\-–—.!?]|$)/i;

const STRUCTURAL_COVER_METADATA_REGEX =
  /\b(?:corso\s+di|dipartimento\s+di|universit[àa]|facolt[àa]|laurea\s+in|prof\.?|docente|a\.a\.|anno\s+accademico|lezione\s+\d+|modulo\s+\d+|capitolo\s+\d+)\b/i;

export function isStructuralSegment(
  segment: ExtractedSegment,
  totalSegments: number,
): boolean {
  // Never filter tiny documents or slides containing code / high-density technical text
  if (totalSegments <= 3) return false;
  if (segment.hasCode || looksLikeCode(segment.text)) return false;

  const trimmedText = segment.text.trim();
  const title = inferSegmentTitle(segment)
    .replace(/^[-*•\d.]+\s*/, '')
    .trim();
  const lines = trimmedText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const hasTechnicalFormulas =
    /(?:O\([^)]+\)|=>|<=|>=|!=|===|\bthrow\b|\bcatch\b|\bclass\b)/i.test(trimmedText);
  if (hasTechnicalFormulas) return false;

  // 1. Explicit structural headings: Objectives, Prerequisites, Agenda/TOC, Bibliography, Closing
  const isExplicitStructuralTitle =
    STRUCTURAL_OBJECTIVES_TITLE_REGEX.test(title) ||
    STRUCTURAL_AGENDA_TITLE_REGEX.test(title) ||
    STRUCTURAL_CLOSING_TITLE_REGEX.test(title);

  if (isExplicitStructuralTitle && trimmedText.length <= 1200) {
    return true;
  }

  // 2. Closing / thank-you slides without substantive body
  if (
    lines.length <= 3 &&
    trimmedText.length <= 140 &&
    /^(?:grazie(?:\s+per\s+l['’]?attenzione)?|domande\??|thank\s+you|fine\s+(?:della\s+)?lezione)$/i.test(
      trimmedText.replace(/[.!?]+$/, ''),
    )
  ) {
    return true;
  }

  // 3. Title/cover or chapter-divider slide without technical prose
  if (lines.length <= 5 && trimmedText.length <= 240) {
    const isInitialCover =
      segment.index <= 1 &&
      (!segment.imageBase64 || STRUCTURAL_COVER_METADATA_REGEX.test(trimmedText) || lines.length <= 3);
    const isSectionDivider =
      !segment.imageBase64 &&
      /^(?:modulo|capitolo|lezione|parte|sezione|unit[àa])\s+\d+(?:\s*[:\-–—.]|\s|$)/i.test(title) &&
      lines.length <= 3 &&
      trimmedText.length <= 140;

    if (isInitialCover || isSectionDivider) {
      return true;
    }
  }

  return false;
}

/**
 * Marks non-didactic meta/structural slides (cover, learning objectives, agenda/TOC,
 * bibliography, closing slides) with skippedStructural: true at zero AI cost.
 */
export function markStructuralSegments(segments: ExtractedSegment[]): {
  segments: ExtractedSegment[];
  skippedSlideNumbers: number[];
} {
  if (segments.length <= 3) {
    return { segments, skippedSlideNumbers: [] };
  }

  const marked = segments.map((seg) =>
    isStructuralSegment(seg, segments.length)
      ? { ...seg, skippedStructural: true }
      : seg.skippedStructural
        ? { ...seg, skippedStructural: false }
        : seg,
  );

  const didacticCount = marked.filter((s) => !s.skippedStructural).length;
  // Safety net: never discard every segment in a document
  if (didacticCount === 0) {
    return {
      segments: segments.map((s) => (s.skippedStructural ? { ...s, skippedStructural: false } : s)),
      skippedSlideNumbers: [],
    };
  }

  const skippedSlideNumbers = marked
    .filter((s) => s.skippedStructural)
    .map((s) => s.pageOrSlide);

  return { segments: marked, skippedSlideNumbers };
}

export function estimateTextOverlapRatio(textA: string, textB: string): number {
  const tokenize = (s: string): Set<string> => {
    const tokens = s
      .toLowerCase()
      .replace(/[^a-z0-9àèéìòù]+/gi, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 4);
    return new Set(tokens.slice(0, 120));
  };
  const setA = tokenize(textA);
  const setB = tokenize(textB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection++;
  }
  return intersection / Math.min(setA.size, setB.size);
}

export function looksLikeCode(text: string): boolean {
  if (!text) return false;
  const lines = text.split('\n');
  let hits = 0;
  for (const line of lines) {
    if (CODE_HINT_REGEX.test(line)) hits++;
  }
  return hits >= 2 || /try\s*\{|catch\s*\(|public\s+class\b|throws\s+[A-Z]/.test(text);
}

export function extractStructuredSlideText(slideXml: string): string {
  const paragraphs = slideXml.split(/<\/a:p>/i);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const runs = Array.from(para.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/gi)).map((m) =>
      decodeXmlEntities(m[1]),
    );
    const rawJoined = runs.join('');
    if (!rawJoined.trim()) continue;

    // Preserve indentation & operator spacing for code-like lines; normalize prose lines cleanly
    const isCodeLine = CODE_HINT_REGEX.test(rawJoined);
    const line = isCodeLine
      ? rawJoined.replace(/\t/g, '  ').replace(/\s+$/g, '')
      : rawJoined.replace(/\s+/g, ' ').trim();

    if (!line.trim()) continue;
    const isBullet = !isCodeLine && /<a:buChar|<a:buAutoNum/i.test(para);
    lines.push(isBullet ? `- ${line}` : line);
  }

  if (lines.length === 0) {
    const fallback = decodeXmlEntities(slideXml.replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    return fallback;
  }

  return lines.join('\n');
}

export function extractStructuredDocxText(docXml: string): string {
  const paragraphs = docXml.split(/<\/w:p>/i);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const runs = Array.from(para.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/gi)).map((m) =>
      decodeXmlEntities(m[1]),
    );
    const rawJoined = runs.join('');
    if (!rawJoined.trim()) continue;
    const line = CODE_HINT_REGEX.test(rawJoined)
      ? rawJoined.replace(/\t/g, '  ').replace(/\s+$/g, '')
      : rawJoined.replace(/\s+/g, ' ').trim();
    if (line.trim()) lines.push(line);
  }

  if (lines.length === 0) {
    return decodeXmlEntities(docXml.replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
  }

  return lines.join('\n');
}

export function inferSegmentTitle(segment: ExtractedSegment): string {
  if (segment.title && segment.title.trim()) return segment.title.trim();
  const lines = segment.text
    .split('\n')
    .map((l) => l.replace(/^[-*•]\s+/, '').trim())
    .filter(Boolean);
  if (lines.length === 0) return segment.label;
  return lines[0].slice(0, 90);
}

export function buildCompactDocumentIndex(
  segments: ExtractedSegment[],
  maxTotalChars = 16_000,
): string {
  const activeSegments = segments.filter((s) => !s.skippedStructural);
  const targetSegments = activeSegments.length > 0 ? activeSegments : segments;
  if (targetSegments.length === 0) return '';
  const perLineMax = Math.max(
    48,
    Math.floor((maxTotalChars - targetSegments.length) / targetSegments.length),
  );

  const lines = targetSegments.map((seg) => {
    const title = inferSegmentTitle(seg).slice(0, Math.max(24, Math.floor(perLineMax * 0.55)));
    const tags: string[] = [];
    if (seg.hasCode || looksLikeCode(seg.text)) tags.push('codice');
    if (seg.imageBase64) tags.push('immagine');
    if (seg.hasLowText && !seg.imageBase64) tags.push('testo scarso');
    const tagStr = tags.length > 0 ? ` [${tags.join(', ')}]` : '';

    const prefix = `${seg.label}${tagStr} | ${title}`;
    const remaining = perLineMax - prefix.length - 3;
    if (remaining <= 12) {
      return prefix.slice(0, perLineMax);
    }

    const compactBody = seg.text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(1, 4)
      .join(' · ')
      .replace(/\s+/g, ' ')
      .slice(0, remaining);

    return compactBody ? `${prefix} — ${compactBody}` : prefix;
  });

  return lines.join('\n').slice(0, maxTotalChars);
}

function formatSegmentBlock(segment: ExtractedSegment): string {
  const textBody = segment.text.trim()
    ? segment.text.trim()
    : segment.imageBase64
      ? '[Pagina con testo scarso o immagine/scansione allegata per lettura visiva]'
      : '[Nessun testo estraibile in questa sezione]';
  return `[${segment.label}]\n${textBody}`;
}

function normalizeTopicKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/\b(esempio|esempi|codice|continuazione|parte\s*\d+|cont\.?|approfondimento|esercizio)\b/gi, '')
    .replace(/[^a-z0-9àèéìòù]+/gi, ' ')
    .trim();
}

function shouldKeepAdjacentSegmentsTogether(prevSeg: ExtractedSegment, nextSeg: ExtractedSegment): boolean {
  const prevText = prevSeg.text.trim();
  const nextTitle = inferSegmentTitle(nextSeg).toLowerCase();

  // Keep example / code / continuation slides attached to preceding definition slide
  if (/^(esempio|esempi|codice|demo|continuazione|segue|esercizio|caso\s+pratico|nota\b)/i.test(nextTitle)) {
    return true;
  }
  if (/\((cont\.?|segue|\d+\/\d+)\)/i.test(nextTitle)) {
    return true;
  }

  // Avoid splitting mid Java block / unbalanced braces
  const openBraces = (prevText.match(/\{/g) || []).length;
  const closeBraces = (prevText.match(/\}/g) || []).length;
  if (openBraces > closeBraces) {
    return true;
  }
  if (/\btry\s*\{/i.test(prevText) && !/\b(catch|finally)\b/i.test(prevText) && /\b(catch|finally)\b/i.test(nextSeg.text)) {
    return true;
  }

  // Same base heading (e.g. "Eccezioni Checked" -> "Eccezioni Checked (esempio)")
  const prevKey = normalizeTopicKey(inferSegmentTitle(prevSeg));
  const nextKey = normalizeTopicKey(inferSegmentTitle(nextSeg));
  if (prevKey.length >= 5 && prevKey === nextKey) {
    return true;
  }

  return false;
}

function buildBoundarySnippet(segment: ExtractedSegment | undefined, mode: 'prev' | 'next'): string | undefined {
  if (!segment) return undefined;
  const body = segment.text.trim();
  if (!body) return undefined;
  const snippet = mode === 'prev' ? body.slice(-260) : body.slice(0, 260);
  return `[${segment.label} — contesto adiacente]: ${snippet}`;
}

function buildOutlineBoundaryHint(
  topic: OutlineTopic | undefined,
  segment: ExtractedSegment | undefined,
  mode: 'prev' | 'next',
): string | undefined {
  if (!segment) return undefined;
  if (topic) {
    const subs = topic.subtopics.slice(0, 3).join('; ');
    return `[${segment.label} — ${mode === 'prev' ? 'precedente' : 'successivo'}: ${topic.title}${subs ? ` (${subs})` : ''}]`;
  }
  return buildBoundarySnippet(segment, mode);
}

export function buildContextChunks(
  segments: ExtractedSegment[],
  maxCharsPerChunk = 6500,
  overlapSegments = 1,
): DocumentChunk[] {
  if (segments.length === 0) return [];

  const chunks: DocumentChunk[] = [];
  let cursor = 0;

  while (cursor < segments.length) {
    const start = chunks.length > 0 ? Math.max(0, cursor - overlapSegments) : 0;
    const picked: ExtractedSegment[] = [];
    let lengthAcc = 0;
    let idx = start;

    while (idx < segments.length) {
      const seg = segments[idx];
      const formatted = formatSegmentBlock(seg);
      const mustStayTogether =
        picked.length > 0 && shouldKeepAdjacentSegmentsTogether(picked[picked.length - 1], seg);
      const effectiveCeiling = mustStayTogether ? Math.round(maxCharsPerChunk * 1.35) : maxCharsPerChunk;

      if (picked.length > 0 && lengthAcc + formatted.length + 2 > effectiveCeiling && idx >= cursor + 1) {
        break;
      }
      picked.push(seg);
      lengthAcc += formatted.length + 2;
      idx++;
      if (picked.length >= 16 && !mustStayTogether) break;
      if (picked.length >= 20) break;
    }

    const first = picked[0];
    const last = picked[picked.length - 1];
    const rangeLabel =
      first.label === last.label ? first.label : `${first.label} – ${last.label}`;

    chunks.push({
      chunkIndex: chunks.length,
      id: `chunk-${chunks.length + 1}-u${first.pageOrSlide}-${last.pageOrSlide}`,
      rangeLabel,
      slideNumbers: picked.map((s) => s.pageOrSlide),
      text: picked.map(formatSegmentBlock).join('\n\n'),
      prevContext: buildBoundarySnippet(segments[Math.max(0, first.index - 1) === first.index ? -1 : first.index - 1], 'prev'),
      nextContext: buildBoundarySnippet(segments[last.index + 1], 'next'),
      segments: picked,
    });

    if (idx >= segments.length) break;
    cursor = Math.max(cursor + 1, idx);
  }

  return chunks;
}

function extractCodeContinuityHint(segment: ExtractedSegment | undefined): string | undefined {
  if (!segment) return undefined;
  const sig = segment.text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /\b(class|interface|enum|public|private|protected)\b/.test(l))
    .slice(0, 2)
    .join(' | ')
    .slice(0, 140);
  if (sig) return `[Continua codice da ${segment.label}: ${sig}]`;
  return undefined;
}

export type SemanticChunkOptions = {
  maxCharsPerBlock?: number;
  maxSegmentsPerBlock?: number;
  maxCodeCharsPerBlock?: number;
  maxCodeSegmentsPerBlock?: number;
};

/**
 * Groups document segments semantically by outline macro-topics (when available) and
 * code/definition continuity, enforcing a strict hard cap on code-dense blocks so multi-slide
 * implementations (e.g. Java Stack across 6-8 slides) never create mega-blocks that truncate output.
 */
export function buildSemanticMapChunks(
  segments: ExtractedSegment[],
  outlineTopics: OutlineTopic[] = [],
  options: SemanticChunkOptions = {},
): DocumentChunk[] {
  const nonStructural = segments.filter((s) => !s.skippedStructural);
  const workingSegments = nonStructural.length > 0 ? nonStructural : segments;
  if (workingSegments.length === 0) return [];

  const maxChars = options.maxCharsPerBlock ?? 6500;
  const maxSegs = options.maxSegmentsPerBlock ?? 12;
  const codeMaxChars = Math.min(maxChars, options.maxCodeCharsPerBlock ?? 3800);
  const codeMaxSegs = Math.min(maxSegs, options.maxCodeSegmentsPerBlock ?? 5);
  const proseTopicBatchFloor = Math.min(2400, Math.round(maxChars * 0.45));

  // Map every segment to its best outline topic by slide/page reference (covering 100% of segments)
  const topicAssignments = new Map<number, OutlineTopic>();
  if (outlineTopics.length > 0) {
    const parsedTopicRanges = outlineTopics.map((topic) => ({
      topic,
      nums: parseReferencedNumbers(topic.sourceRefs),
    }));

    for (const seg of workingSegments) {
      const matched = parsedTopicRanges.find((entry) => entry.nums.has(seg.pageOrSlide));
      if (matched) {
        topicAssignments.set(seg.index, matched.topic);
      }
    }

    // Fill any unmapped segments smoothly using nearest assigned neighbor so nothing is orphaned
    let lastAssigned: OutlineTopic | undefined;
    for (const seg of workingSegments) {
      const existing = topicAssignments.get(seg.index);
      if (existing) {
        lastAssigned = existing;
      } else if (lastAssigned) {
        topicAssignments.set(seg.index, lastAssigned);
      }
    }
    let nextAssigned: OutlineTopic | undefined;
    for (let i = workingSegments.length - 1; i >= 0; i--) {
      const seg = workingSegments[i];
      const existing = topicAssignments.get(seg.index);
      if (existing) {
        nextAssigned = existing;
      } else if (nextAssigned) {
        topicAssignments.set(seg.index, nextAssigned);
      }
    }
  }

  const chunks: DocumentChunk[] = [];
  let cursor = 0;

  while (cursor < workingSegments.length) {
    const firstSeg = workingSegments[cursor];
    const picked: ExtractedSegment[] = [firstSeg];
    let lengthAcc = formatSegmentBlock(firstSeg).length;
    let blockHasCode = Boolean(firstSeg.hasCode || looksLikeCode(firstSeg.text));
    const startTopic = topicAssignments.get(firstSeg.index);
    let idx = cursor + 1;

    while (idx < workingSegments.length) {
      const prevSeg = picked[picked.length - 1];
      const candidate = workingSegments[idx];
      const candidateTopic = topicAssignments.get(candidate.index);
      const formattedLen = formatSegmentBlock(candidate).length + 2;
      const candidateHasCode = Boolean(candidate.hasCode || looksLikeCode(candidate.text));

      const keepTogether = shouldKeepAdjacentSegmentsTogether(prevSeg, candidate);
      const topicChanged =
        startTopic && candidateTopic && startTopic.id !== candidateTopic.id;

      // Batch lightweight short prose topics together up to proseTopicBatchFloor; keep code topics distinct
      const topicBreakFloor = blockHasCode || candidateHasCode ? 1400 : proseTopicBatchFloor;
      if (topicChanged && !keepTogether && lengthAcc >= topicBreakFloor) {
        break;
      }

      // Hard cap on code-dense blocks overrides brace-balancing cohesion to prevent truncated outputs
      if (blockHasCode || candidateHasCode) {
        if (picked.length >= codeMaxSegs) break;
        if (lengthAcc + formattedLen > codeMaxChars) break;
      } else {
        const ceiling = keepTogether ? Math.round(maxChars * 1.25) : maxChars;
        if (lengthAcc + formattedLen > ceiling) break;
        if (picked.length >= maxSegs && !keepTogether) break;
        if (picked.length >= maxSegs + 3) break;
      }

      picked.push(candidate);
      lengthAcc += formattedLen;
      if (candidateHasCode) blockHasCode = true;
      idx++;
    }

    const first = picked[0];
    const last = picked[picked.length - 1];
    const rangeLabel =
      first.label === last.label ? first.label : `${first.label} – ${last.label}`;
    const assignedTopic = startTopic ?? topicAssignments.get(first.index);
    const chunkNumber = chunks.length + 1;

    const prevSeg = cursor > 0 ? workingSegments[cursor - 1] : undefined;
    const nextSeg = idx < workingSegments.length ? workingSegments[idx] : undefined;
    const prevTopic = prevSeg ? topicAssignments.get(prevSeg.index) : undefined;
    const nextTopic = nextSeg ? topicAssignments.get(nextSeg.index) : undefined;
    const codeContinuity =
      blockHasCode && prevSeg && (prevSeg.hasCode || looksLikeCode(prevSeg.text))
        ? extractCodeContinuityHint(prevSeg)
        : undefined;
    const basePrevHint = buildOutlineBoundaryHint(prevTopic, prevSeg, 'prev');
    const prevContext =
      codeContinuity && basePrevHint
        ? `${codeContinuity} · ${basePrevHint}`
        : codeContinuity || basePrevHint;

    chunks.push({
      chunkIndex: chunks.length,
      id: `block-${chunkNumber}-u${first.pageOrSlide}-${last.pageOrSlide}`,
      rangeLabel,
      topicId: assignedTopic?.id,
      topicTitle: assignedTopic?.title || inferSegmentTitle(first),
      slideNumbers: picked.map((s) => s.pageOrSlide),
      text: picked.map(formatSegmentBlock).join('\n\n'),
      prevContext,
      nextContext: buildOutlineBoundaryHint(nextTopic, nextSeg, 'next'),
      segments: picked,
    });

    cursor = idx;
  }

  return chunks;
}

/**
 * Splits an oversized or failing chunk into two smaller sub-blocks while preserving context.
 */
export function splitChunkIntoSmallerBlocks(chunk: DocumentChunk): DocumentChunk[] {
  if (chunk.segments.length >= 2) {
    const mid = Math.ceil(chunk.segments.length / 2);
    const halves = [chunk.segments.slice(0, mid), chunk.segments.slice(mid)].filter(
      (arr) => arr.length > 0,
    );
    return halves.map((segs, partIdx) => {
      const first = segs[0];
      const last = segs[segs.length - 1];
      return {
        chunkIndex: chunk.chunkIndex,
        id: `${chunk.id}-sub${partIdx + 1}`,
        rangeLabel: first.label === last.label ? first.label : `${first.label} – ${last.label}`,
        topicId: chunk.topicId,
        topicTitle: `${chunk.topicTitle || first.label} (Parte ${partIdx + 1}/${halves.length})`,
        slideNumbers: segs.map((s) => s.pageOrSlide),
        text: segs.map(formatSegmentBlock).join('\n\n'),
        prevContext: partIdx === 0 ? chunk.prevContext : buildBoundarySnippet(halves[0][halves[0].length - 1], 'prev'),
        nextContext: partIdx === 1 ? chunk.nextContext : buildBoundarySnippet(halves[1][0], 'next'),
        segments: segs,
      };
    });
  }

  // Single massive segment: split text safely on paragraph/line boundaries
  const text = chunk.text;
  if (text.length <= 2400) return [chunk];
  const mid = Math.floor(text.length / 2);
  let splitAt = text.lastIndexOf('\n', mid + 300);
  if (splitAt < mid - 600) splitAt = mid;
  const partA = text.slice(0, splitAt).trim();
  const partB = text.slice(splitAt).trim();
  if (!partA || !partB) return [chunk];

  return [
    {
      ...chunk,
      id: `${chunk.id}-sub1`,
      topicTitle: `${chunk.topicTitle || chunk.rangeLabel} (Parte 1/2)`,
      text: partA,
      nextContext: partB.slice(0, 260),
    },
    {
      ...chunk,
      id: `${chunk.id}-sub2`,
      topicTitle: `${chunk.topicTitle || chunk.rangeLabel} (Parte 2/2)`,
      text: partB,
      prevContext: partA.slice(-260),
    },
  ];
}

export function parseReferencedNumbers(sourceRefs: string[]): Set<number> {
  const nums = new Set<number>();
  for (const ref of sourceRefs) {
    const rangeMatches = ref.matchAll(/(\d+)\s*[-–—]\s*(\d+)/g);
    for (const m of rangeMatches) {
      const a = Number.parseInt(m[1], 10);
      const b = Number.parseInt(m[2], 10);
      if (Number.isFinite(a) && Number.isFinite(b) && b >= a && b - a <= 40) {
        for (let n = a; n <= b; n++) nums.add(n);
      }
    }
    const singleMatches = ref.matchAll(/\d+/g);
    for (const m of singleMatches) {
      const n = Number.parseInt(m[0], 10);
      if (Number.isFinite(n)) nums.add(n);
    }
  }
  return nums;
}

export function selectRelevantChunksForTopic(
  chunks: DocumentChunk[],
  sourceRefs: string[],
  keywords: string[] = [],
  maxChunks = 3,
): DocumentChunk[] {
  if (chunks.length <= maxChunks) return chunks;

  const targetNums = parseReferencedNumbers(sourceRefs);
  const cleanKeywords = keywords
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length >= 3);

  const scored = chunks.map((chunk) => {
    let score = 0;
    for (const seg of chunk.segments) {
      if (targetNums.has(seg.pageOrSlide)) score += 10;
    }
    const lowerText = chunk.text.toLowerCase();
    for (const kw of cleanKeywords) {
      if (lowerText.includes(kw)) score += 2;
    }
    return { chunk, score };
  });

  scored.sort((a, b) => b.score - a.score || a.chunk.chunkIndex - b.chunk.chunkIndex);
  const top = scored.filter((s) => s.score > 0).slice(0, maxChunks).map((s) => s.chunk);
  if (top.length > 0) {
    return top.sort((a, b) => a.chunkIndex - b.chunkIndex);
  }
  return chunks.slice(0, maxChunks);
}
