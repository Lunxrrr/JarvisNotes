import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildExplainShortPrompt,
  buildFlashcardsPrompt,
  buildQuizPrompt,
  normalizeFlashcards,
  normalizeQuizQuestions,
} from './studyPrompts';

test('normalizeQuizQuestions parses valid quiz JSON and clamps invalid correctIndex safely', () => {
  const raw = `\`\`\`json
{
  "questions": [
    {
      "question": "Quale metodo inserisce un elemento in cima a uno Stack LIFO?",
      "options": ["push()", "enqueue()", "poll()", "peek()"],
      "correctIndex": 0,
      "explanation": "push() inserisce in cima allo stack, mentre peek() legge soltanto."
    },
    {
      "question": "Cosa succede se pop() viene chiamato su uno stack vuoto?",
      "options": ["Restituisce true", "Lancia EmptyStackException", "Raddoppia capacità", "Non fa nulla"],
      "correctIndex": 99,
      "explanation": "Richiede controllo isEmpty()."
    }
  ]
}
\`\`\``;

  const parsed = normalizeQuizQuestions(raw, 'Sezione Stack');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].correctIndex, 0);
  assert.equal(parsed[0].sourceRef, 'Sezione Stack');
  assert.equal(parsed[1].correctIndex, 0);
});

test('normalizeFlashcards parses active-recall cards and build prompts respect compact budgets', () => {
  const cards = normalizeFlashcards(
    JSON.stringify({
      flashcards: [
        {
          front: 'Cos’è la complessità ammortizzata di push() con array dinamico?',
          back: '$O(1)$ ammortizzato con raddoppio della capacità.',
          hint: 'Raddoppio geometrico',
        },
      ],
    }),
    'Slide 12',
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0].hint, 'Raddoppio geometrico');
  assert.equal(cards[0].sourceRef, 'Slide 12');

  const quizPrompt = buildQuizPrompt({
    documentName: 'Strutture_Dati.pdf',
    sectionTitle: 'Stack in Java',
    sourceText: 'x'.repeat(20_000),
    count: 5,
  });
  assert.ok(quizPrompt.length < 13_000);

  const fcPrompt = buildFlashcardsPrompt({
    documentName: 'Strutture_Dati.pdf',
    sourceText: 'y'.repeat(20_000),
    count: 6,
  });
  assert.ok(fcPrompt.length < 13_000);

  const explainPrompt = buildExplainShortPrompt({
    documentName: 'Strutture_Dati.pdf',
    sectionTitle: 'Stack',
    sourceText: 'z'.repeat(20_000),
    question: 'Perché serve il resize?',
  });
  assert.ok(explainPrompt.length < 11_000);
});

test('normalizeQuizQuestions preserves single-backslash LaTeX without control-char corruption and wraps bare macros', () => {
  const rawWithSingleBackslashes = String.raw`{
    "questions": [
      {
        "question": "Quale espressione equivale a $A \lor B$ usando solo NOT e AND?",
        "options": [
          "$\neg(\neg A \land \neg B)$",
          "$\overline{A \cdot B}$",
          "\neg A \land \neg B",
          "A \oplus B \rightarrow \frac{1}{2} \times 2"
        ],
        "correctIndex": 0,
        "explanation": "Per De Morgan: $\neg(\neg A \land \neg B) \equiv A \lor B$."
      }
    ]
  }`;

  const parsed = normalizeQuizQuestions(rawWithSingleBackslashes, 'Algebra di Boole');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].question, 'Quale espressione equivale a $A \\lor B$ usando solo NOT e AND?');
  assert.equal(parsed[0].options[0], '$\\neg(\\neg A \\land \\neg B)$');
  assert.equal(parsed[0].options[1], '$\\overline{A \\cdot B}$');
  assert.equal(parsed[0].options[2], '$\\neg$ A $\\land$ $\\neg$ B');
  assert.equal(parsed[0].options[3], 'A $\\oplus$ B $\\rightarrow$ $\\frac{1}{2}$ $\\times$ 2');
  assert.ok(!parsed[0].options.some((o) => /[\x08\x0c\n\t\r]/.test(o)));
  assert.equal(parsed[0].explanation, 'Per De Morgan: $\\neg(\\neg A \\land \\neg B) \\equiv A \\lor B$.');
});

