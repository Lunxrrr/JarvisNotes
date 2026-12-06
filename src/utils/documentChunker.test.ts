import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCompactDocumentIndex,
  buildContextChunks,
  buildSemanticMapChunks,
  estimateTextOverlapRatio,
  estimateTokenCount,
  extractStructuredSlideText,
  markStructuralSegments,
  normalizeExtractedPdfSymbols,
  selectRelevantChunksForTopic,
  splitChunkIntoSmallerBlocks,
  stripRepetitiveSlideBoilerplate,
} from './documentChunker';
import type { ExtractedSegment, OutlineTopic } from './summaryTypes';

test('extractStructuredSlideText preserves Java syntax indentation, titles, bullets, and XML entities', () => {
  const xml = `
    <p:spTree>
      <p:sp><p:txBody><a:p><a:r><a:t>Architettura &amp; Memoria</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:txBody>
        <a:p><a:pPr><a:buChar char="•"/></a:pPr><a:r><a:t>Cache L1 &lt; L2</a:t></a:r></a:p>
        <a:p><a:r><a:t>public void read() throws IOException {</a:t></a:r></a:p>
        <a:p><a:r><a:t>  throw new IOException("errore");</a:t></a:r></a:p>
        <a:p><a:r><a:t>}</a:t></a:r></a:p>
      </p:txBody></p:sp>
    </p:spTree>
  `;
  const text = extractStructuredSlideText(xml);
  assert.match(text, /Architettura & Memoria/);
  assert.match(text, /- Cache L1 < L2/);
  assert.match(text, /public void read\(\) throws IOException \{/);
  assert.match(text, / {2}throw new IOException\("errore"\);/);
});

test('buildCompactDocumentIndex covers all 110 slides without dropping trailing units', () => {
  const segments: ExtractedSegment[] = Array.from({ length: 110 }, (_, i) => ({
    index: i,
    label: `Slide ${i + 1}`,
    pageOrSlide: i + 1,
    title: `Argomento ${i + 1}`,
    text: `Argomento ${i + 1}\nDettaglio slide ${i + 1}`,
  }));
  const index = buildCompactDocumentIndex(segments);
  assert.match(index, /Slide 1 \|/);
  assert.match(index, /Slide 55 \|/);
  assert.match(index, /Slide 110 \|/);
});

test('buildSemanticMapChunks groups by outline macro-topic and keeps adjacent examples/code attached', () => {
  const segments: ExtractedSegment[] = [
    {
      index: 0,
      label: 'Slide 1',
      pageOrSlide: 1,
      title: 'Eccezioni Checked',
      text: 'Eccezioni Checked\nControllate dal compilatore Java.\n' + 'a'.repeat(1500),
    },
    {
      index: 1,
      label: 'Slide 2',
      pageOrSlide: 2,
      title: 'Esempio Eccezioni Checked',
      text: 'Esempio Eccezioni Checked\npublic void open() throws IOException {\n  throw new IOException();\n}',
      hasCode: true,
    },
    {
      index: 2,
      label: 'Slide 3',
      pageOrSlide: 3,
      title: 'Blocco finally',
      text: 'Blocco finally\nViene sempre eseguito.',
    },
  ];
  const outline: OutlineTopic[] = [
    { id: 't1', title: 'Eccezioni Checked', subtopics: [], sourceRefs: ['Slide 1'], keyElements: [] },
    { id: 't2', title: 'Esempio e Finally', subtopics: [], sourceRefs: ['Slide 2-3'], keyElements: [] },
  ];

  // Even though topic switches after Slide 1, Slide 2 is titled "Esempio ..." so it stays with Slide 1!
  const chunks = buildSemanticMapChunks(segments, outline, { maxCharsPerBlock: 2500 });
  assert.ok(chunks[0].slideNumbers.includes(1));
  assert.ok(chunks[0].slideNumbers.includes(2));
  assert.ok(chunks[0].nextContext?.includes('Esempio e Finally'));
  const covered = new Set(chunks.flatMap((c) => c.slideNumbers));
  assert.deepEqual([...covered], [1, 2, 3]);
});

test('splitChunkIntoSmallerBlocks halves oversized chunks while preserving adjacent context', () => {
  const segments: ExtractedSegment[] = Array.from({ length: 4 }, (_, i) => ({
    index: i,
    label: `Slide ${i + 1}`,
    pageOrSlide: i + 1,
    text: `Slide ${i + 1}\nContenuto esteso ` + 'z'.repeat(400),
  }));
  const chunks = buildSemanticMapChunks(segments);
  assert.equal(chunks.length, 1);
  const split = splitChunkIntoSmallerBlocks(chunks[0]);
  assert.equal(split.length, 2);
  assert.deepEqual(split[0].slideNumbers, [1, 2]);
  assert.deepEqual(split[1].slideNumbers, [3, 4]);
  assert.ok(split[0].nextContext);
  assert.ok(split[1].prevContext);
});

test('buildContextChunks and selectRelevantChunksForTopic remain backwards compatible', () => {
  const segments: ExtractedSegment[] = Array.from({ length: 12 }, (_, i) => ({
    index: i,
    label: `Slide ${i + 1}`,
    pageOrSlide: i + 1,
    text: `Argomento slide ${i + 1} ` + 'y'.repeat(120),
  }));
  const legacyChunks = buildContextChunks(segments, 350, 0);
  const picked = selectRelevantChunksForTopic(legacyChunks, ['Slide 9-10'], ['slide 9'], 2);
  const coveredSlides = new Set(picked.flatMap((c) => c.segments.map((s) => s.pageOrSlide)));
  assert.ok(coveredSlides.has(9));
  assert.ok(coveredSlides.has(10));
});

test('stripRepetitiveSlideBoilerplate removes repeated headers/footers and page numbers without harming Java code', () => {
  const segments: ExtractedSegment[] = Array.from({ length: 5 }, (_, i) => ({
    index: i,
    label: `Slide ${i + 1}`,
    pageOrSlide: i + 1,
    text: [
      'Corso di Programmazione II - Università',
      `Contenuto reale slide ${i + 1}`,
      'try { throw new RuntimeException(); } catch (RuntimeException e) {}',
      `Pagina ${i + 1} / 5`,
      '© Dipartimento di Informatica',
    ].join('\n'),
  }));

  const cleaned = stripRepetitiveSlideBoilerplate(segments);
  assert.ok(cleaned.removedLinesCount >= 15);
  assert.ok(cleaned.savedChars > 200);
  assert.ok(!cleaned.segments[0].text.includes('Corso di Programmazione II - Università'));
  assert.ok(!cleaned.segments[0].text.includes('Pagina 1 / 5'));
  assert.ok(cleaned.segments[0].text.includes('throw new RuntimeException()'));
  assert.ok(estimateTokenCount(cleaned.segments[0].text) > 10);
  assert.ok(estimateTextOverlapRatio('Try catch finally Java', 'Finally try block') > 0);
});

test('buildSemanticMapChunks enforces strict code hard cap on 8-slide Java Stack<T> example and preserves continuity hint', () => {
  const segments: ExtractedSegment[] = Array.from({ length: 8 }, (_, i) => ({
    index: i,
    label: `Slide ${i + 1}`,
    pageOrSlide: i + 1,
    title: `Stack in Java (${i + 1}/8)`,
    text:
      (i === 0
        ? 'public class Stack<T> {\n  private Node<T> top;\n'
        : `public void step${i}(T val) {\n  if (val == null) throw new RuntimeException();\n`) +
      '  // ' +
      'code '.repeat(140),
    hasCode: true,
  }));

  const outline: OutlineTopic[] = [
    {
      id: 'stack',
      title: 'Implementazione Stack in Java',
      subtopics: ['push', 'pop', 'peek'],
      sourceRefs: ['Slide 1-8'],
      keyElements: ['Stack<T>'],
    },
  ];

  const chunks = buildSemanticMapChunks(segments, outline);
  assert.ok(chunks.length >= 2, `Expected 8-slide Stack to split safely, got ${chunks.length} chunk`);
  assert.ok(chunks.every((c) => c.slideNumbers.length <= 5));
  assert.ok(chunks[1].prevContext?.includes('Continua codice'));
  const covered = new Set(chunks.flatMap((c) => c.slideNumbers));
  assert.equal(covered.size, 8);
});

test('markStructuralSegments skips cover, objectives, agenda and closing slides without dropping real content', () => {
  const segments: ExtractedSegment[] = [
    {
      index: 0,
      label: 'Slide 1',
      pageOrSlide: 1,
      title: 'Corso di Programmazione II',
      text: 'Corso di Programmazione II\nLezione 4: Strutture Dati\nProf. Mario Rossi\nA.A. 2025/2026',
    },
    {
      index: 1,
      label: 'Slide 2',
      pageOrSlide: 2,
      title: 'Obiettivi della lezione',
      text: 'Obiettivi della lezione\n- Comprendere le pile LIFO\n- Implementare uno Stack generico',
    },
    {
      index: 2,
      label: 'Slide 3',
      pageOrSlide: 3,
      title: 'Sommario',
      text: 'Sommario\n1. Definizione di Stack\n2. Implementazione con array\n3. Complessità temporale',
    },
    {
      index: 3,
      label: 'Slide 4',
      pageOrSlide: 4,
      title: 'Indice di un Array e Gestione Top',
      text: 'Indice di un Array e Gestione Top\nPer rappresentare una pila su array manteniamo un indice top inizializzato a -1. Quando eseguiamo push incrementiamo top e scriviamo il valore.',
    },
    {
      index: 4,
      label: 'Slide 5',
      pageOrSlide: 5,
      title: 'Implementazione Push',
      text: 'public void push(T item) {\n  if (top == data.length - 1) resize();\n  data[++top] = item;\n}',
      hasCode: true,
    },
    {
      index: 5,
      label: 'Slide 6',
      pageOrSlide: 6,
      title: 'Bibliografia e Riferimenti',
      text: 'Bibliografia\n- Cay Horstmann, Concetti di informatica\n- Grazie per l’attenzione!',
    },
  ];

  const res = markStructuralSegments(segments);
  assert.deepEqual(res.skippedSlideNumbers, [1, 2, 3, 6]);
  assert.equal(res.segments[3].skippedStructural, undefined);
  assert.equal(res.segments[4].skippedStructural, undefined);

  // Phase 1 index and Phase 2 chunks exclude skipped structural slides cleanly
  const compactIndex = buildCompactDocumentIndex(res.segments);
  assert.ok(!compactIndex.includes('Obiettivi della lezione'));
  assert.ok(!compactIndex.includes('Slide 3 | Sommario'));
  assert.match(compactIndex, /Slide 4/);
  assert.match(compactIndex, /Slide 5/);

  const chunks = buildSemanticMapChunks(res.segments);
  const coveredSlides = chunks.flatMap((c) => c.slideNumbers);
  assert.deepEqual(coveredSlides, [4, 5]);
});

test('normalizeExtractedPdfSymbols decodes Windows Symbol-font PUA logical and mathematical glyphs', () => {
  const raw = '\uF0D8(\uF0D8A \uF0D9 \uF0D8B) \uF0DE A \uF0DA B, A \uF0C5 B, A \uF0B7 B \uF0B9 0';
  assert.equal(
    normalizeExtractedPdfSymbols(raw),
    '¬(¬A ∧ ¬B) ⇒ A ∨ B, A ⊕ B, A · B ≠ 0',
  );
});


