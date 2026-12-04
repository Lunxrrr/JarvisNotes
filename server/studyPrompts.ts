import { Type } from '@google/genai';
import type { FlashcardItem, QuizQuestion } from '../src/utils/summaryTypes.js';
import { extractJsonObject } from './summaryPrompts.js';

export const QUIZ_SYSTEM = `Sei un docente universitario e instructional designer italiano (Metodo @Studia).
Crea domande a risposta multipla ad alto valore concettuale (comprensione profonda, casi limite, analisi codice/formule, non banale memoria).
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
- Se utile usa una formula LaTeX ($...$ o $$...$$) o un micro-esempio di codice.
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

export function normalizeQuizQuestions(rawText: string, fallbackRef?: string): QuizQuestion[] {
  const parsed = extractJsonObject(rawText);
  const rawList = Array.isArray(parsed.questions) ? parsed.questions : [];
  const questions: QuizQuestion[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const question = typeof item.question === 'string' ? item.question.trim() : '';
    const options = Array.isArray(item.options)
      ? item.options.filter((o): o is string => typeof o === 'string' && o.trim().length > 0).map((o) => o.trim())
      : [];
    if (!question || options.length < 2) continue;
    const rawIdx = typeof item.correctIndex === 'number' ? Math.floor(item.correctIndex) : 0;
    const correctIndex = rawIdx >= 0 && rawIdx < options.length ? rawIdx : 0;
    const explanation =
      typeof item.explanation === 'string' && item.explanation.trim()
        ? item.explanation.trim()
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
    const front = typeof item.front === 'string' ? item.front.trim() : '';
    const back = typeof item.back === 'string' ? item.back.trim() : '';
    if (!front || !back) continue;
    const hint = typeof item.hint === 'string' && item.hint.trim() ? item.hint.trim() : undefined;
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
