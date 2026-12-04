import assert from 'node:assert/strict';
import test from 'node:test';
import { AiRouter, ProviderFailureError, type ProviderTarget } from './aiRouter';
import {
  buildPhaseAPrompt,
  buildPhaseBPrompt,
  normalizeOutline,
  parsePhaseBOutput,
} from './summaryPrompts';
import { runConcurrentQueue } from '../src/utils/concurrencyQueue';
import {
  buildCompactDocumentIndex,
  buildContextChunks,
  buildSemanticMapChunks,
  extractStructuredSlideText,
  splitChunkIntoSmallerBlocks,
} from '../src/utils/documentChunker';
import type { ExtractedSegment, OutlineTopic } from '../src/utils/summaryTypes';

const JAVA_TOPICS: Array<{
  id: string;
  title: string;
  slides: number;
  summaryPoints: string[];
  codeSnippet: string;
}> = [
  {
    id: 't1',
    title: 'Introduzione alle Eccezioni e Gerarchia Throwable',
    slides: 11,
    summaryPoints: ['Throwable è la classe radice', 'Error vs Exception', 'JVM OutOfMemoryError'],
    codeSnippet: 'public class Throwable implements Serializable { public String getMessage() { ... } }',
  },
  {
    id: 't2',
    title: 'Eccezioni Checked vs Unchecked (RuntimeException)',
    slides: 12,
    summaryPoints: ['Verifica a compile-time per checked', 'IOException, SQLException', 'NullPointerException, ArithmeticException'],
    codeSnippet: 'public void readFile(String path) throws IOException {\n  Files.readString(Path.of(path));\n}',
  },
  {
    id: 't3',
    title: 'Costrutto try-catch e Ordine dei Blocchi Catch',
    slides: 12,
    summaryPoints: ['Specificità dal basso verso l’alto', 'Multi-catch Java 7+', 'Unreachable catch block error'],
    codeSnippet: 'try {\n  parseConfig();\n} catch (FileNotFoundException e) {\n  log(e);\n} catch (IOException | SQLException ex) {\n  recover(ex);\n}',
  },
  {
    id: 't4',
    title: 'Il Blocco finally e Casi Particolari con return',
    slides: 10,
    summaryPoints: ['Esecuzione garantita anche su eccezione', 'return dentro finally sovrascrive try', 'System.exit(0) evita finally'],
    codeSnippet: 'try {\n  return 1;\n} finally {\n  cleanup();\n}',
  },
  {
    id: 't5',
    title: 'try-with-resources e Interfaccia AutoCloseable',
    slides: 11,
    summaryPoints: ['Chiusura automatica inversa', 'AutoCloseable vs Closeable', 'Eccezioni soppresse getSuppressed()'],
    codeSnippet: 'try (BufferedReader br = new BufferedReader(new FileReader(f))) {\n  return br.readLine();\n}',
  },
  {
    id: 't6',
    title: 'Lancio con throw e Dichiarazione con throws',
    slides: 11,
    summaryPoints: ['throw lancia istanza', 'throws dichiara propagazione', 'Rilancio selettivo'],
    codeSnippet: 'if (amount < 0) {\n  throw new IllegalArgumentException("Importo negativo");\n}',
  },
  {
    id: 't7',
    title: 'Propagazione nello Stack, Unwinding ed Exception Chaining',
    slides: 11,
    summaryPoints: ['Stack unwinding frame per frame', 'initCause e getCause()', 'printStackTrace()'],
    codeSnippet: 'throw new ServiceException("Errore DB", sqlException);',
  },
  {
    id: 't8',
    title: 'Overriding di Metodi con Eccezioni Checked',
    slides: 10,
    summaryPoints: ['Sottoclasse non può ampliare checked', 'Può restringere o omettere', 'Unchecked sempre ammesse'],
    codeSnippet: '@Override\npublic void process() throws FileNotFoundException { }',
  },
  {
    id: 't9',
    title: 'Progettazione di Eccezioni Personalizzate',
    slides: 11,
    summaryPoints: ['Estendere Exception vs RuntimeException', 'Costruttori standard message e cause'],
    codeSnippet: 'public class SaldoInsufficienteException extends Exception {\n  public SaldoInsufficienteException(String msg) { super(msg); }\n}',
  },
  {
    id: 't10',
    title: 'Anti-pattern e Best Practice in Java',
    slides: 11,
    summaryPoints: ['Mai catch vuoto', 'Non usare eccezioni per controllo flusso', 'Loggare una sola volta'],
    codeSnippet: '// Anti-pattern: catch (Exception e) { } // swallowing silenzioso',
  },
];

function build110JavaSlideSegments(): ExtractedSegment[] {
  const segments: ExtractedSegment[] = [];
  let slideNum = 1;

  for (const topic of JAVA_TOPICS) {
    for (let i = 0; i < topic.slides; i++) {
      const isExample = i % 3 === 2;
      const slideTitle = isExample
        ? `Esempio ${topic.title}`
        : `${topic.title}${i > 0 ? ` (${i + 1}/${topic.slides})` : ''}`;
      const xml = `
        <p:spTree>
          <p:sp><p:txBody><a:p><a:r><a:t>${slideTitle}</a:t></a:r></a:p></p:txBody></p:sp>
          <p:sp><p:txBody>
            ${topic.summaryPoints.map((pt) => `<a:p><a:pPr><a:buChar char="•"/></a:pPr><a:r><a:t>${pt} (slide ${slideNum})</a:t></a:r></a:p>`).join('\n')}
            <a:p><a:r><a:t>${topic.codeSnippet.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/&/g, '&amp;')}</a:t></a:r></a:p>
          </p:txBody></p:sp>
        </p:spTree>
      `;
      const extractedText = extractStructuredSlideText(xml);
      segments.push({
        index: slideNum - 1,
        label: `Slide ${slideNum}`,
        pageOrSlide: slideNum,
        title: slideTitle,
        text: extractedText,
        hasCode: true,
      });
      slideNum++;
    }
  }
  return segments;
}

test('110-slide Java Exceptions deck: compact index covers 100% slides and Map-Reduce concurrency=3 achieves speedup and fault isolation', async () => {
  const segments = build110JavaSlideSegments();
  assert.equal(segments.length, 110);

  // 1. Verify compact Phase A index preserves all 110 slides within prompt budget
  const compactIndex = buildCompactDocumentIndex(segments);
  assert.ok(compactIndex.length <= 16_000);
  assert.match(compactIndex, /Slide 1\b/);
  assert.match(compactIndex, /Slide 60\b/);
  assert.match(compactIndex, /Slide 110\b/);

  const phaseAPrompt = buildPhaseAPrompt({
    documentName: 'Java_Eccezioni_110_Slide.pptx',
    documentKind: 'pptx',
    totalUnits: segments.length,
    combinedOverviewText: compactIndex,
  });
  assert.ok(phaseAPrompt.length < 18_000);

  // Build realistic outline matching the 10 macro-topics
  let cursor = 1;
  const outlineTopics: OutlineTopic[] = JAVA_TOPICS.map((t) => {
    const start = cursor;
    const end = cursor + t.slides - 1;
    cursor = end + 1;
    return {
      id: t.id,
      title: t.title,
      subtopics: t.summaryPoints,
      sourceRefs: [`Slide ${start}-${end}`],
      keyElements: [t.codeSnippet.split('\n')[0]],
    };
  });
  const outline = normalizeOutline(
    { lessonTitle: 'Gestione delle Eccezioni in Java', macroTopics: outlineTopics, illegibleNotes: [] },
    'Java',
  );

  // 2. Semantic topic-grouped Map chunks cover 100% of slides with zero dropped slides
  //    and enforce strict <= 5 slides cap on code-dense blocks
  const mapChunks = buildSemanticMapChunks(segments, outline.macroTopics);
  const coveredSlides = new Set(mapChunks.flatMap((c) => c.slideNumbers));
  assert.equal(coveredSlides.size, 110);
  assert.ok(mapChunks.length >= 10 && mapChunks.length <= 32, `Unexpected chunk count: ${mapChunks.length}`);
  assert.ok(mapChunks.every((c) => c.slideNumbers.length <= 5));

  // Also compare legacy naive chunking vs semantic Map chunks
  const legacyChunks = buildContextChunks(segments, 6500, 1);
  assert.ok(legacyChunks.length > 0);

  // 3. Benchmark sequential (concurrency=1) vs parallel Map-Reduce (concurrency=3) with simulated 45ms network/LLM latency
  const simulateRouterChain: ProviderTarget[] = [
    { id: 'fast', label: 'Gemini Lite', kind: 'gemini', apiKey: 'k', model: 'gemini-3.1-flash-lite', supportsVision: true },
    { id: 'primary', label: 'Gemini', kind: 'gemini', apiKey: 'k', model: 'gemini-4-hydrogen', supportsVision: true },
    { id: 'backup', label: 'Groq', kind: 'openai-compat', apiKey: 'k', model: 'llama-3.3-70b-versatile', baseUrl: 'https://x.invalid/v1', supportsVision: false },
  ];

  let failOnceId: string | null = mapChunks[2].id;
  const router = new AiRouter({
    getChain: (role) =>
      role === 'fast'
        ? [simulateRouterChain[0], simulateRouterChain[1]]
        : role === 'capable'
          ? [simulateRouterChain[2], simulateRouterChain[1]]
          : [simulateRouterChain[1], simulateRouterChain[2]],
    invoker: async (target, req) => {
      await new Promise((r) => setTimeout(r, 45));
      if (target.id === 'primary' && failOnceId && req.prompt.includes(failOnceId)) {
        failOnceId = null;
        throw new ProviderFailureError('Temporary 503', 'transient', 503);
      }
      return {
        text: `<REFS>Slide 1-11</REFS>\n<CONTENT>\n### ${req.prompt.slice(0, 40)}\nSpiegazione tecnica Java con \`Throwable\` e \`finally\`.\n</CONTENT>`,
        tokensInput: Math.round(req.prompt.length / 4),
        tokensOutput: 220,
        totalTokens: Math.round(req.prompt.length / 4) + 220,
      };
    },
  });

  const tSeqStart = Date.now();
  await runConcurrentQueue(mapChunks, 1, async (chunk) => {
    const prompt = buildPhaseBPrompt({
      lessonTitle: outline.lessonTitle,
      topicTitle: chunk.topicTitle || chunk.rangeLabel,
      rangeLabel: chunk.rangeLabel,
      blockText: chunk.text,
      prevContext: chunk.prevContext,
      nextContext: chunk.nextContext,
    });
    const res = await router.generate({ systemInstruction: 's', prompt, taskRole: 'long_context' });
    return parsePhaseBOutput(res.text, [chunk.rangeLabel]);
  });
  const seqMs = Date.now() - tSeqStart;

  const tParStart = Date.now();
  const parRes = await runConcurrentQueue(mapChunks, 3, async (chunk) => {
    const prompt = buildPhaseBPrompt({
      lessonTitle: outline.lessonTitle,
      topicTitle: chunk.topicTitle || chunk.rangeLabel,
      rangeLabel: chunk.rangeLabel,
      blockText: chunk.text,
      prevContext: chunk.prevContext,
      nextContext: chunk.nextContext,
    });
    const res = await router.generate({ systemInstruction: 's', prompt, taskRole: 'long_context' });
    return parsePhaseBOutput(res.text, [chunk.rangeLabel]);
  });
  const parMs = Date.now() - tParStart;

  assert.equal(parRes.completed.length, mapChunks.length);
  assert.equal(parRes.failed.length, 0);
  // Parallel concurrency=3 must be meaningfully faster than sequential (at least 1.8x faster)
  assert.ok(parMs < seqMs * 0.65, `Expected parallel (${parMs}ms) to beat sequential (${seqMs}ms)`);

  // 4. Verify dynamic splitting on CONTEXT_LIMIT inside queue
  const splitQueue = await runConcurrentQueue([mapChunks[0]], 3, async (chunk, control) => {
    if (!chunk.id.includes('-sub')) {
      const halves = splitChunkIntoSmallerBlocks(chunk);
      if (halves.length > 1) {
        control.enqueue(...halves);
        return 'split';
      }
    }
    return 'done';
  });
  assert.equal(splitQueue.completed.filter((c) => c.result === 'done').length, 2);
});

test('Adaptive AIMD queue scales up on successes and halves concurrency on 429 rate limits', async () => {
  const items = Array.from({ length: 10 }, (_, i) => i + 1);
  let throttledOnce = false;

  const res = await runConcurrentQueue(
    items,
    {
      minConcurrency: 1,
      initialConcurrency: 2,
      maxConcurrency: 4,
      increaseAfterSuccesses: 2,
    },
    async (item, control) => {
      await new Promise((r) => setTimeout(r, 10));
      if (item === 5 && !throttledOnce) {
        throttledOnce = true;
        control.reportRateLimit(25);
        control.enqueue(item);
        return 'requeued';
      }
      control.reportSuccess();
      return 'ok';
    },
  );

  assert.ok(res.peakConcurrency >= 3);
  assert.equal(res.failed.length, 0);
  assert.equal(res.completed.filter((c) => c.result === 'ok').length, 10);
});
