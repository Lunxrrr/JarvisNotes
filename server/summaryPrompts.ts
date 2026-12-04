import { Type } from '@google/genai';
import type { DocumentOutline, OutlineTopic } from '../src/utils/summaryTypes.js';

function sanitizeJsonControlChars(input: string): string {
  // Replace unescaped literal newlines/tabs inside JSON strings and strip trailing commas
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString) {
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
    }
    out += ch;
  }

  return out.replace(/,\s*([}\]])/g, '$1');
}

export function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  const tryParse = (text: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return null;
    } catch {
      return null;
    }
  };

  const tryParseAndRepair = (candidate: string): Record<string, unknown> | null => {
    const direct = tryParse(candidate);
    if (direct) return direct;

    const repairedWhole = tryParse(sanitizeJsonControlChars(candidate));
    if (repairedWhole) return repairedWhole;

    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const sliced = candidate.slice(start, end + 1);
      return tryParse(sliced) ?? tryParse(sanitizeJsonControlChars(sliced));
    }
    return null;
  };

  // Only strip an outer ```json ... ``` wrapper if the payload doesn't already start with '{'
  if (!trimmed.startsWith('{')) {
    const outerFenced = trimmed.match(/```(?:json)?\s*\n([\s\S]*?)\n```\s*$/i);
    if (outerFenced) {
      const parsedOuter = tryParseAndRepair(outerFenced[1].trim());
      if (parsedOuter) return parsedOuter;
    }
  }

  const parsedTrimmed = tryParseAndRepair(trimmed);
  if (parsedTrimmed) return parsedTrimmed;

  throw new Error('Risposta strutturata non interpretabile.');
}

export const PHASE_A_SYSTEM =
  'Sei un docente universitario esperto nella strutturazione di dispense e presentazioni tecniche/accademiche. ' +
  'Analizzi l’indice completo del documento (tutte le slide o pagine) per individuare il titolo della lezione, i macroargomenti principali nell’ordine logico originale e i rispettivi intervalli di slide/pagine. ' +
  'Non inventare argomenti assenti. Segnala eventuali parti illeggibili o incomplete in illegibleNotes. ' +
  'Restituisci ESCLUSIVAMENTE JSON valido conforme allo schema.';

export const PHASE_A_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    lessonTitle: { type: Type.STRING },
    macroTopics: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          title: { type: Type.STRING },
          subtopics: { type: Type.ARRAY, items: { type: Type.STRING } },
          sourceRefs: { type: Type.ARRAY, items: { type: Type.STRING } },
          keyElements: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['id', 'title', 'subtopics', 'sourceRefs', 'keyElements'],
      },
    },
    illegibleNotes: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ['lessonTitle', 'macroTopics', 'illegibleNotes'],
};

export function buildPhaseAPrompt(params: {
  documentName: string;
  documentKind: string;
  totalUnits: number;
  combinedOverviewText: string;
}): string {
  return (
    `Documento: "${params.documentName}" (tipo: ${params.documentKind}, unità totali: ${params.totalUnits}).\n\n` +
    'Fase 1 — Mappatura rapida della struttura (Map Index):\n' +
    'Sulla base dell’indice completo seguente (che copre tutte le unità da 1 a ' +
    `${params.totalUnits}` +
    '), individua:\n' +
    '1. Titolo chiaro della lezione (lessonTitle).\n' +
    '2. Tutti i macroargomenti principali (macroTopics) nell’ordine esatto del documento (tipicamente da 3 a 14 macroargomenti per coprire tutto senza saltare nessuna sezione).\n' +
    '3. Per ogni macroargomento: subtopics, sourceRefs con intervalli continui precisi (es. "Slide 1-12", "Pagina 4-9") così da coprire l’intero documento, ed elementi/classi/termini chiave (keyElements).\n' +
    '4. Eventuali passaggi o unità indicate come illeggibili/vuote (illegibleNotes).\n\n' +
    'Restituisci JSON valido con chiavi: lessonTitle, macroTopics (id, title, subtopics, sourceRefs, keyElements), illegibleNotes.\n\n' +
    `INDICE COMPLETO DEL DOCUMENTO:\n${params.combinedOverviewText}`
  );
}

export function normalizeOutline(
  raw: Record<string, unknown>,
  fallbackTitle: string,
): DocumentOutline {
  const lessonTitle =
    typeof raw.lessonTitle === 'string' && raw.lessonTitle.trim()
      ? raw.lessonTitle.trim().slice(0, 180)
      : fallbackTitle;

  const rawTopics = Array.isArray(raw.macroTopics) ? raw.macroTopics : [];
  const macroTopics: OutlineTopic[] = rawTopics
    .slice(0, 16)
    .map((entry, idx): OutlineTopic | null => {
      if (!entry || typeof entry !== 'object') return null;
      const obj = entry as Record<string, unknown>;
      const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 180) : '';
      if (!title) return null;
      const toList = (val: unknown) =>
        Array.isArray(val)
          ? val
              .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
              .map((v) => v.trim().slice(0, 260))
              .slice(0, 24)
          : [];
      return {
        id:
          typeof obj.id === 'string' && obj.id.trim()
            ? obj.id.trim().slice(0, 64)
            : `topic-${idx + 1}`,
        title,
        subtopics: toList(obj.subtopics),
        sourceRefs: toList(obj.sourceRefs),
        keyElements: toList(obj.keyElements),
      };
    })
    .filter((t): t is OutlineTopic => t !== null);

  if (macroTopics.length === 0) {
    macroTopics.push({
      id: 'topic-1',
      title: lessonTitle,
      subtopics: ['Contenuto principale del documento'],
      sourceRefs: ['Documento completo'],
      keyElements: [],
    });
  }

  const illegibleNotes = Array.isArray(raw.illegibleNotes)
    ? raw.illegibleNotes
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => v.trim().slice(0, 300))
        .slice(0, 14)
    : [];

  return { lessonTitle, macroTopics, illegibleNotes };
}

export const PHASE_B_SYSTEM =
  'Sei un docente universitario di informatica e materie accademiche. Devi elaborare un singolo blocco di slide/pagine in italiano per uno studio universitario approfondito.\n' +
  'Istruzioni obbligatorie per ogni blocco:\n' +
  '- Usa intestazioni "### Titolo sottoargomento" ed elenchi "- ..." dove utile.\n' +
  '- NON produrre una sintesi superficiale o telegrafica: mantieni definizioni, distinzioni, regole, formule ed esempi.\n' +
  '- Per codice/tecnico (es. Java): mantieni INTATTI i nomi esatti di classi, interfacce, generici (es. Stack<T>, Throwable, AutoCloseable) e metodi dentro blocchi ```java ... ```, spiegandoli passo dopo passo senza inventare comportamenti assenti nel documento.\n' +
  '- Indica sempre i riferimenti alle slide/pagine (es. [Slide 12], [Pagina 4]).\n' +
  '- Se un passaggio o diagramma è incompleto/ambiguo, segnalalo con "[Passaggio incompleto o ambiguo nel documento: ...]".\n' +
  'FORMATO OBBLIGATORIO DI RISPOSTA (NON usare JSON):\n' +
  '<REFS>Slide X-Y</REFS>\n' +
  '<CONTENT>\n' +
  '### ...\n' +
  '</CONTENT>';

export const PHASE_B_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    content: { type: Type.STRING },
    sourceRefs: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ['content', 'sourceRefs'],
};

export function parsePhaseBOutput(
  raw: string,
  fallbackRefs: string[] = [],
): { content: string; sourceRefs: string[] } {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!withoutThink) {
    return { content: '', sourceRefs: fallbackRefs };
  }

  let sourceRefs = fallbackRefs;
  const refsMatch = withoutThink.match(/<REFS>([\s\S]*?)<\/REFS>/i);
  if (refsMatch) {
    const parsedRefs = refsMatch[1]
      .split(/[,;\n]+/)
      .map((r) => r.trim())
      .filter(Boolean);
    if (parsedRefs.length > 0) {
      sourceRefs = parsedRefs;
    }
  }

  // Extract delimited <CONTENT>...</CONTENT> (tolerate missing closing tag on partial truncation)
  const contentMatch = withoutThink.match(/<CONTENT>\s*([\s\S]*?)(?:<\/CONTENT>|$)/i);
  if (contentMatch) {
    const extracted = contentMatch[1].replace(/<\/?CONTENT>/gi, '').trim();
    if (extracted.length > 0) {
      return { content: extracted, sourceRefs };
    }
  }

  // Fallback compatibility if a model still emitted JSON
  if (withoutThink.startsWith('{') || /^```json/i.test(withoutThink)) {
    try {
      const parsed = extractJsonObject(withoutThink);
      const jsonContent = typeof parsed.content === 'string' ? parsed.content.trim() : '';
      if (Array.isArray(parsed.sourceRefs)) {
        const cleanedRefs = parsed.sourceRefs.filter(
          (r): r is string => typeof r === 'string' && r.trim().length > 0,
        );
        if (cleanedRefs.length > 0) sourceRefs = cleanedRefs;
      }
      if (jsonContent) {
        return { content: jsonContent, sourceRefs };
      }
    } catch {
      // Fall through to cleaned plain Markdown
    }
  }

  const plain = withoutThink
    .replace(/<REFS>[\s\S]*?<\/REFS>/gi, '')
    .replace(/<\/?CONTENT>/gi, '')
    .trim();
  return { content: plain, sourceRefs };
}

export function buildPhaseBPrompt(params: {
  lessonTitle: string;
  topicTitle: string;
  rangeLabel: string;
  subtopics?: string[];
  keyElements?: string[];
  blockText: string;
  prevContext?: string;
  nextContext?: string;
}): string {
  const contextLines: string[] = [];
  if (params.prevContext) {
    contextLines.push(`Contesto precedente (solo orientamento, non ripetere):\n${params.prevContext}`);
  }
  if (params.nextContext) {
    contextLines.push(`Contesto successivo (solo orientamento, non anticipare):\n${params.nextContext}`);
  }

  return (
    `Lezione: "${params.lessonTitle}"\n` +
    `Macroargomento / Blocco assegnato: "${params.topicTitle}" (${params.rangeLabel})\n` +
    (params.subtopics && params.subtopics.length > 0
      ? `Sottoargomenti attesi: ${params.subtopics.join(', ')}\n`
      : '') +
    (params.keyElements && params.keyElements.length > 0
      ? `Termini/classi/elementi chiave: ${params.keyElements.join('; ')}\n`
      : '') +
    (contextLines.length > 0 ? `\n${contextLines.join('\n\n')}\n` : '') +
    `\nBLOCCO PRINCIPALE DA ELABORARE (${params.rangeLabel}):\n${params.blockText}\n\n` +
    'Rispondi ESCLUSIVAMENTE con <REFS>...</REFS> e <CONTENT>...</CONTENT> in Markdown pulito (senza JSON).'
  );
}

export const PHASE_C_SYSTEM =
  'Sei un revisore accademico nella fase Reduce finale. Ricevi i titoli e gli estratti delle sezioni già elaborate dai blocchi paralleli del documento.\n' +
  'Il tuo compito è:\n' +
  '1. Redigere "consolidationNotes": un quadro chiaro e ben collegato in italiano che evidenzi le relazioni logiche tra i diversi macroargomenti della lezione (senza ripetere elenchi generici).\n' +
  '2. Solo se rilevi una evidente duplicazione letterale tra due blocchi adiacenti, segnala/restituisci in "refinedSections" la versione ripulita SENZA mai eliminare definizioni tecniche, esempi di codice, classi Java, condizioni o riferimenti a slide/pagine. Se le sezioni sono già pulite, lascia refinedSections vuoto [].\n' +
  'Restituisci ESCLUSIVAMENTE JSON valido.';

export const PHASE_C_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    consolidationNotes: { type: Type.STRING },
    refinedSections: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          topicId: { type: Type.STRING },
          content: { type: Type.STRING },
        },
        required: ['topicId', 'content'],
      },
    },
  },
  required: ['consolidationNotes', 'refinedSections'],
};

export const PHASE_D_SYSTEM =
  'Sei un revisore accademico. Confronta la struttura iniziale del documento con i titoli/estratti delle sezioni prodotte e gli eventuali blocchi non completati.\n' +
  'Verifica che:\n' +
  '1. I macroargomenti importanti della struttura iniziale siano coperti.\n' +
  '2. Segnala in missingTopics eventuali macroargomenti importanti rimasti scoperti.\n' +
  'Restituisci JSON valido con: complete (boolean), missingTopics (array di stringhe), warnings (array di stringhe), notes (stringa sintetica in italiano per lo studente).';

export const PHASE_D_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    complete: { type: Type.BOOLEAN },
    missingTopics: { type: Type.ARRAY, items: { type: Type.STRING } },
    warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    notes: { type: Type.STRING },
  },
  required: ['complete', 'missingTopics', 'warnings', 'notes'],
};
