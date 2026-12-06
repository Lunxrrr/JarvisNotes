import { Type } from '@google/genai';
import type { FlashcardItem, QuizQuestion } from '../src/utils/summaryTypes.js';
import { extractJsonObject, repairCorruptedLatexControls } from './summaryPrompts.js';

const SYMBOL_STYLE_RULE =
  'SIMBOLI ED ESPRESSIONI LOGICHE/MATEMATICHE:\n' +
  '- Scrivi SEMPRE in modo esplicito ogni operatore tra gli operandi: non omettere mai un operatore per giustapposizione (es. scrivi sempre "$\\neg(\\neg A \\land \\neg B)$" oppure "¬(¬A ∧ ¬B)", MAI "¬(¬A ¬B)" o "(¬A) ¬(B)").\n' +
  '- Usa LaTeX inline `$ ... $` per formule booleane, matematiche o complessità (es. `$A \\land B$`, `$A \\lor B$`, `$A \\oplus B$`, `$\\overline{A \\cdot B}$`, `$O(n \\log n)$`), ricordando di raddoppiare sempre i backslash nel JSON (`\\\\land`, `\\\\lor`, `\\\\neg`, `\\\\oplus`, `\\\\cdot`, `\\\\overline`).\n' +
  '- Mantieni coerenza notazionale tra domanda, tutte le opzioni e la spiegazione.';

export const QUIZ_SYSTEM = `Sei un docente universitario e instructional designer italiano (Metodo @Studia).
Crea domande a risposta multipla ad alto valore concettuale (comprensione profonda, casi limite, analisi codice/formule, non banale memoria).
${SYMBOL_STYLE_RULE}
Rispondi ESCLUSIVAMENTE con JSON valido che rispetta esattamente lo schema richiesto.`;

export const QUIZ_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    questions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          question: { type: Type.STRING, description: 'Testo chiaro della domanda in italiano.' },
          options: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Esattamente 4 opzioni plausibili e distinte.',
          },
          correctIndex: {
            type: Type.INTEGER,
            description: 'Indice 0-based (0..3) della risposta corretta.',
          },
          explanation: {
            type: Type.STRING,
            description: 'Spiegazione didattica breve del perché la risposta è corretta e perché le altre sono errate.',
          },
          sourceRef: {
            type: Type.STRING,
            description: 'Riferimento breve alla sezione o slide/pagina.',
          },
        },
        required: ['question', 'options', 'correctIndex', 'explanation'],
      },
    },
  },
  required: ['questions'],
};

export const FLASHCARDS_SYSTEM = `Sei un docente universitario italiano esperto di active recall e spaced repetition.
Genera flashcard atomiche, precise e memorizzabili: ogni carta testa UN concetto chiave, una formula, una distinzione o un comportamento di codice.
${SYMBOL_STYLE_RULE}
Rispondi ESCLUSIVAMENTE con JSON valido secondo lo schema richiesto.`;

export const FLASHCARDS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    flashcards: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          front: { type: Type.STRING, description: 'Domanda mirata o concetto sul fronte della carta.' },
          back: { type: Type.STRING, description: 'Risposta chiara, precisa e sintetica sul retro.' },
          hint: { type: Type.STRING, description: 'Eventuale indizio breve (opzionale).' },
          sourceRef: { type: Type.STRING, description: 'Riferimento breve alla sezione o slide/pagina.' },
        },
        required: ['front', 'back'],
      },
    },
  },
  required: ['flashcards'],
};

export const EXPLAIN_SHORT_SYSTEM = `Sei il tutor universitario di JarvisNotes (Metodo @Studia).
Fornisci una spiegazione breve, chiara e rigorosa (massimo 180-240 parole) in italiano:
- Apri con l'idea fondamentale in 1-2 frasi.
- Se utile usa formule LaTeX ($...$ o $$...$$) con tutti gli operatori sempre espliciti (es. $\\neg(\\neg A \\land \\neg B)$, mai omettere l'operatore) o un micro-esempio di codice.
- Chiudi con 1 frase chiave da ricordare all'esame.
Basati fedelmente sul contesto fornito senza inventare fatti esterni contraddittori.`;

export function buildQuizPrompt(params: {
  documentName: string;
  sectionTitle?: string;
  sourceText: string;
  count: number;
}): string {
  const safeText = params.sourceText.slice(0, 12_000);
  const scope = params.sectionTitle ? `Sezione: "${params.sectionTitle}"` : 'Intero documento';
  return (
    `Documento: "${params.documentName}" (${scope})\n` +
    `Genera esattamente ${params.count} domande a risposta multipla (4 opzioni ciascuna, 1 sola corretta) in italiano.\n\n` +
    `MATERIALE DI STUDIO:\n${safeText}\n\n` +
    `Restituisci JSON valido: {"questions":[{"question":"...","options":["...","...","...","..."],"correctIndex":0,"explanation":"...","sourceRef":"..."}]}`
  );
}

export function buildFlashcardsPrompt(params: {
  documentName: string;
  sectionTitle?: string;
  sourceText: string;
  count: number;
}): string {
  const safeText = params.sourceText.slice(0, 12_000);
  const scope = params.sectionTitle ? `Sezione: "${params.sectionTitle}"` : 'Intero documento';
  return (
    `Documento: "${params.documentName}" (${scope})\n` +
    `Genera esattamente ${params.count} flashcard di active recall in italiano.\n\n` +
    `MATERIALE DI STUDIO:\n${safeText}\n\n` +
    `Restituisci JSON valido: {"flashcards":[{"front":"...","back":"...","hint":"...","sourceRef":"..."}]}`
  );
}

export function buildExplainShortPrompt(params: {
  documentName: string;
  sectionTitle?: string;
  sourceText: string;
  question: string;
}): string {
  const safeText = params.sourceText.slice(0, 10_000);
  const scope = params.sectionTitle ? `Sezione: "${params.sectionTitle}"` : 'Documento';
  return (
    `Documento: "${params.documentName}" (${scope})\n` +
    `DOMANDA DELLO STUDENTE:\n${params.question.trim().slice(0, 600)}\n\n` +
    `CONTESTO DI RIFERIMENTO:\n${safeText}`
  );
}

const BARE_LATEX_TOKEN_REGEX =
  /\\(?:(?:overline|bar|sqrt)\{[^{}]+\}|frac\{[^{}]+\}\{[^{}]+\}|(?:land|lor|neg|oplus|cdot|rightarrow|leftrightarrow|Rightarrow|Leftrightarrow|forall|exists|neq|leq?|geq?|times|approx|equiv|subseteq?|in|notin|cup|cap|emptyset|infty|alpha|beta|gamma|delta|lambda|theta|sigma|sum|prod)\b)/g;

export function normalizeStudyMathSymbols(text: string): string {
  const repaired = repairCorruptedLatexControls(text).trim();
  if (!repaired) return '';
  // Split by code spans and existing $...$/$$...$$ math blocks so we only wrap bare LaTeX tokens outside them
  const segments = repaired.split(/(```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      return seg.replace(BARE_LATEX_TOKEN_REGEX, (tok) => `$${tok}$`);
    })
    .join('');
}

export function normalizeQuizQuestions(rawText: string, fallbackRef?: string): QuizQuestion[] {
  const parsed = extractJsonObject(rawText);
  const rawList = Array.isArray(parsed.questions) ? parsed.questions : [];
  const questions: QuizQuestion[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const question =
      typeof item.question === 'string' ? normalizeStudyMathSymbols(item.question) : '';
    const options = Array.isArray(item.options)
      ? item.options
          .filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
          .map((o) => normalizeStudyMathSymbols(o))
      : [];
    if (!question || options.length < 2) continue;
    const rawIdx = typeof item.correctIndex === 'number' ? Math.floor(item.correctIndex) : 0;
    const correctIndex = rawIdx >= 0 && rawIdx < options.length ? rawIdx : 0;
    const explanation =
      typeof item.explanation === 'string' && item.explanation.trim()
        ? normalizeStudyMathSymbols(item.explanation)
        : 'Verifica questo passaggio nei concetti chiave della sezione.';
    const sourceRef =
      typeof item.sourceRef === 'string' && item.sourceRef.trim() ? item.sourceRef.trim() : fallbackRef;
    questions.push({
      id: `q-${i + 1}`,
      question,
      options: options.slice(0, 4),
      correctIndex,
      explanation,
      ...(sourceRef ? { sourceRef } : {}),
    });
  }
  return questions;
}

export function normalizeFlashcards(rawText: string, fallbackRef?: string): FlashcardItem[] {
  const parsed = extractJsonObject(rawText);
  const rawList = Array.isArray(parsed.flashcards) ? parsed.flashcards : [];
  const cards: FlashcardItem[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const front = typeof item.front === 'string' ? normalizeStudyMathSymbols(item.front) : '';
    const back = typeof item.back === 'string' ? normalizeStudyMathSymbols(item.back) : '';
    if (!front || !back) continue;
    const hint =
      typeof item.hint === 'string' && item.hint.trim()
        ? normalizeStudyMathSymbols(item.hint)
        : undefined;
    const sourceRef =
      typeof item.sourceRef === 'string' && item.sourceRef.trim() ? item.sourceRef.trim() : fallbackRef;
    cards.push({
      id: `fc-${i + 1}`,
      front,
      back,
      ...(hint ? { hint } : {}),
      ...(sourceRef ? { sourceRef } : {}),
    });
  }
  return cards;
}
