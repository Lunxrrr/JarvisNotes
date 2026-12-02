import assert from 'node:assert/strict';
import test from 'node:test';
import { extractJsonObject, normalizeOutline } from './summaryPrompts';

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

