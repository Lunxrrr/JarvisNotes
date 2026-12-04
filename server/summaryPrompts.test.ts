import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPhaseBPrompt,
  extractJsonObject,
  normalizeOutline,
  parsePhaseBOutput,
  PHASE_B_SYSTEM,
} from './summaryPrompts';

test('extractJsonObject parses fenced JSON blocks and leading/trailing prose', () => {
  const fenced = 'Ecco il risultato:\n```json\n{"lessonTitle": "Reti Neurali", "macroTopics": []}\n```\nFine.';
  const parsed = extractJsonObject(fenced);
  assert.equal(parsed.lessonTitle, 'Reti Neurali');
});

test('normalizeOutline cleans topics and provides safe fallback when empty', () => {
  const empty = normalizeOutline({}, 'Lezione 1');
  assert.equal(empty.lessonTitle, 'Lezione 1');
  assert.equal(empty.macroTopics.length, 1);
  assert.equal(empty.macroTopics[0].title, 'Lezione 1');

  const valid = normalizeOutline(
    {
      lessonTitle: 'Eccezioni in Java',
      macroTopics: [
        {
          id: 't1',
          title: 'Gerarchia Throwable',
          subtopics: ['Error', 'Exception'],
          sourceRefs: ['Slide 2'],
          keyElements: ['try-catch-finally'],
        },
      ],
      illegibleNotes: ['Formula a pagina 9 parzialmente tagliata'],
    },
    'Fallback',
  );
  assert.equal(valid.macroTopics[0].id, 't1');
  assert.equal(valid.illegibleNotes.length, 1);
});

test('extractJsonObject repairs unescaped literal newlines and trailing commas inside Java code JSON', () => {
  const brokenJson = `{"content": "### Try-Catch
\`\`\`java
try {
  open();
} catch (IOException e) {
  handle(e);
}
\`\`\`", "sourceRefs": ["Slide 14",],}`;
  const parsed = extractJsonObject(brokenJson);
  assert.equal(typeof parsed.content, 'string');
  assert.match(String(parsed.content), /catch \(IOException e\)/);
  assert.deepEqual(parsed.sourceRefs, ['Slide 14']);
});

test('parsePhaseBOutput parses delimited <REFS>/<CONTENT> with Java Stack<T> code and handles truncated closing tags', () => {
  const raw = `<think>ragionamento interno</think>
<REFS>Slide 41-44</REFS>
<CONTENT>
### Implementazione Stack<T>
\`\`\`java
public class Stack<T> {
  private Node<T> top;
  public void push(T item) {
    if (item == null) throw new IllegalArgumentException("null");
  }
}
\`\`\`
</CONTENT>`;
  const parsed = parsePhaseBOutput(raw, ['Slide 41']);
  assert.deepEqual(parsed.sourceRefs, ['Slide 41-44']);
  assert.match(parsed.content, /public class Stack<T>/);
  assert.ok(!parsed.content.includes('<think>'));

  // Partial truncation without </CONTENT>
  const truncated = `<REFS>Slide 45-48</REFS>\n<CONTENT>\n### Pop & Peek\nControlla isEmpty() prima.`;
  const parsedTrunc = parsePhaseBOutput(truncated, ['Slide 45']);
  assert.deepEqual(parsedTrunc.sourceRefs, ['Slide 45-48']);
  assert.match(parsedTrunc.content, /Pop & Peek/);
});

test('PHASE_B_SYSTEM and buildPhaseBPrompt enforce Metodo @Studia visual rhythm, LaTeX, tables, and typed IDE code within free-tier budget', () => {
  assert.match(PHASE_B_SYSTEM, /Metodo @Studia/);
  assert.match(PHASE_B_SYSTEM, /Micro-paragrafi ariosi/i);
  assert.match(PHASE_B_SYSTEM, /\\boxed/);
  assert.match(PHASE_B_SYSTEM, /\$\$...\$\$/);
  assert.match(PHASE_B_SYSTEM, /tabelle Markdown/i);
  assert.match(PHASE_B_SYSTEM, /```java/);
  assert.match(PHASE_B_SYSTEM, /Zero meta-commenti/i);
  assert.match(PHASE_B_SYSTEM, /<REFS>Slide X-Y<\/REFS>/);
  assert.match(PHASE_B_SYSTEM, /<CONTENT>/);
  assert.ok(PHASE_B_SYSTEM.length <= 2400, `Expected compact system prompt for free-tier TPM, got ${PHASE_B_SYSTEM.length} chars`);

  const prompt = buildPhaseBPrompt({
    lessonTitle: 'Strutture Dati in Java',
    topicTitle: 'Stack<T>',
    rangeLabel: 'Slide 12-15',
    blockText: '[Slide 12]\npublic class Stack<T> {}',
  });
  assert.match(prompt, /Metodo @Studia/);
  assert.match(prompt, /LaTeX/);
  assert.match(prompt, /<REFS>\.\.\.<\/REFS>/);
});
