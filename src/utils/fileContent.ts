import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  extractStructuredDocxText,
  extractStructuredSlideText,
  looksLikeCode,
} from './documentChunker';
import type { ExtractedDocumentContent, ExtractedSegment } from './summaryTypes';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export type ExtractedFilePayload = {
  name: string;
  mimeType: string;
  size: number;
  textExcerpt: string;
  pdfBase64?: string;
};

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function extractPdfText(buffer: ArrayBuffer): Promise<string> {
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  try {
    const doc = await loadingTask.promise;
    const maxPages = Math.min(doc.numPages, 5);
    const chunks: string[] = [];
    let totalLen = 0;

    for (let i = 1; i <= maxPages && totalLen < 5000; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const pageText = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (pageText) {
        chunks.push(pageText);
        totalLen += pageText.length;
      }
    }

    return chunks.join('\n').slice(0, 5000);
  } finally {
    await loadingTask.destroy();
  }
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  await writer.write(copy);
  await writer.close();
  const decompressed = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(decompressed);
}

type ZipTextEntry = {
  name: string;
  content: string;
};

async function readZipXmlEntries(
  buffer: ArrayBuffer,
  predicate: (entryName: string) => boolean,
): Promise<ZipTextEntry[]> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries: ZipTextEntry[] = [];
  let offset = 0;

  while (offset + 30 <= bytes.length) {
    const signature = view.getUint32(offset, true);
    if (signature !== 0x04034b50) break;

    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);

    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart > bytes.length) break;

    const entryName = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    const hasDataDescriptor = (flags & 0x08) !== 0;

    if (compressedSize === 0 && hasDataDescriptor) break;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) break;

    if (predicate(entryName) && (method === 0 || method === 8)) {
      try {
        const slice = bytes.subarray(dataStart, dataEnd);
        const rawXml = method === 8 ? await inflateRawBytes(slice) : slice;
        entries.push({
          name: entryName,
          content: decoder.decode(rawXml),
        });
      } catch {
        // Ignore single malformed entry
      }
    }

    offset = dataEnd;
  }

  return entries;
}

async function extractOfficeXmlText(buffer: ArrayBuffer, ext: 'docx' | 'pptx'): Promise<string> {
  const entries = await readZipXmlEntries(buffer, (entryName) =>
    ext === 'docx'
      ? entryName === 'word/document.xml'
      : /^ppt\/slides\/slide\d+\.xml$/i.test(entryName),
  );
  const collected = entries
    .map((e) =>
      ext === 'docx' ? extractStructuredDocxText(e.content) : extractStructuredSlideText(e.content),
    )
    .filter(Boolean);
  return collected.join('\n').slice(0, 5000);
}

async function renderPdfPageAsJpegBase64(page: pdfjsLib.PDFPageProxy): Promise<string | undefined> {
  if (typeof document === 'undefined') return undefined;
  try {
    const baseViewport = page.getViewport({ scale: 1 });
    const targetWidth = Math.min(960, Math.max(480, baseViewport.width));
    const scale = targetWidth / Math.max(1, baseViewport.width);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    await page.render({ canvasContext: ctx, canvas, viewport }).promise;
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    const commaIdx = dataUrl.indexOf(',');
    return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : undefined;
  } catch {
    return undefined;
  }
}

export async function extractFullDocumentForSummary(
  blob: Blob,
  name: string,
  mime = '',
): Promise<ExtractedDocumentContent> {
  const lower = name.toLowerCase();
  const mimeType = (mime || blob.type || '').toLowerCase();
  const buffer = await blob.arrayBuffer();

  if (lower.endsWith('.pdf') || mimeType === 'application/pdf') {
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
    try {
      const doc = await loadingTask.promise;
      const totalPages = Math.min(doc.numPages, 160);
      const segments: ExtractedSegment[] = [];
      let visualCount = 0;

      for (let i = 1; i <= totalPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        const lines: string[] = [];
        let currentLine = '';
        let lastY: number | null = null;

        for (const item of content.items) {
          if (!('str' in item)) continue;
          const str = item.str;
          const y = Array.isArray(item.transform) ? Number(item.transform[5]) : null;
          if (lastY !== null && y !== null && Math.abs(y - lastY) > 3) {
            if (currentLine.trim()) lines.push(currentLine.trimEnd());
            currentLine = str;
          } else {
            currentLine += currentLine && str && !currentLine.endsWith(' ') && !str.startsWith(' ') ? ` ${str}` : str;
          }
          if ('hasEOL' in item && item.hasEOL) {
            if (currentLine.trim()) lines.push(currentLine.trimEnd());
            currentLine = '';
            lastY = null;
          } else if (y !== null) {
            lastY = y;
          }
        }
        if (currentLine.trim()) lines.push(currentLine.trimEnd());

        const pageText = lines.join('\n').trim();
        const hasLowText = pageText.replace(/\s+/g, '').length < 30;
        let imageBase64: string | undefined;
        let imageMimeType: string | undefined;
        if (hasLowText && visualCount < 10) {
          imageBase64 = await renderPdfPageAsJpegBase64(page);
          if (imageBase64) {
            imageMimeType = 'image/jpeg';
            visualCount++;
          }
        }

        const firstLine = lines.find((l) => l.trim().length > 0)?.trim().slice(0, 90);
        segments.push({
          index: i - 1,
          label: `Pagina ${i}`,
          pageOrSlide: i,
          title: firstLine,
          text: pageText,
          hasLowText,
          hasCode: looksLikeCode(pageText),
          imageBase64,
          imageMimeType,
        });
      }

      return {
        kind: 'pdf',
        totalUnits: doc.numPages,
        segments,
        hasVisualFallback: visualCount > 0,
      };
    } finally {
      await loadingTask.destroy();
    }
  }

  if (lower.endsWith('.pptx') || mimeType.includes('presentation')) {
    const entries = await readZipXmlEntries(
      buffer,
      (entryName) =>
        /^ppt\/slides\/slide\d+\.xml$/i.test(entryName) ||
        /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(entryName),
    );

    const slidesMap = new Map<number, string>();
    const notesMap = new Map<number, string>();

    for (const entry of entries) {
      const slideMatch = entry.name.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
      if (slideMatch) {
        const slideNum = Number.parseInt(slideMatch[1], 10);
        slidesMap.set(slideNum, extractStructuredSlideText(entry.content));
        continue;
      }
      const noteMatch = entry.name.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/i);
      if (noteMatch) {
        const noteNum = Number.parseInt(noteMatch[1], 10);
        const noteText = extractStructuredSlideText(entry.content);
        if (noteText) notesMap.set(noteNum, noteText);
      }
    }

    const slideNumbers = Array.from(slidesMap.keys()).sort((a, b) => a - b);
    const segments: ExtractedSegment[] = slideNumbers.map((num, idx) => {
      const body = slidesMap.get(num) || '';
      const note = notesMap.get(num);
      const combined = (note ? `${body}\n[Note relatore]: ${note}` : body).trim();
      const firstLine = body
        .split('\n')
        .map((l) => l.replace(/^[-*•]\s+/, '').trim())
        .find(Boolean)
        ?.slice(0, 90);
      return {
        index: idx,
        label: `Slide ${num}`,
        pageOrSlide: num,
        title: firstLine,
        text: combined,
        hasLowText: combined.length < 20,
        hasCode: looksLikeCode(combined),
      };
    });

    return {
      kind: 'pptx',
      totalUnits: segments.length,
      segments,
      hasVisualFallback: false,
    };
  }

  if (lower.endsWith('.docx') || mimeType.includes('wordprocessingml')) {
    const entries = await readZipXmlEntries(buffer, (entryName) => entryName === 'word/document.xml');
    const fullText = entries.map((e) => extractStructuredDocxText(e.content)).join('\n\n').trim();
    const paragraphs = fullText.split('\n').filter(Boolean);
    const segments: ExtractedSegment[] = [];
    let currentBlock: string[] = [];
    let currentLen = 0;

    for (const p of paragraphs) {
      if (currentBlock.length > 0 && currentLen + p.length > 2200) {
        const idx = segments.length;
        segments.push({
          index: idx,
          label: `Sezione ${idx + 1}`,
          pageOrSlide: idx + 1,
          text: currentBlock.join('\n'),
        });
        currentBlock = [];
        currentLen = 0;
      }
      currentBlock.push(p);
      currentLen += p.length;
    }

    if (currentBlock.length > 0) {
      const idx = segments.length;
      segments.push({
        index: idx,
        label: `Sezione ${idx + 1}`,
        pageOrSlide: idx + 1,
        text: currentBlock.join('\n'),
      });
    }

    return {
      kind: 'docx',
      totalUnits: segments.length,
      segments,
      hasVisualFallback: false,
    };
  }

  const fallbackText = new TextDecoder('utf-8', { fatal: false }).decode(buffer).trim();
  return {
    kind: 'other',
    totalUnits: fallbackText ? 1 : 0,
    segments: fallbackText
      ? [{ index: 0, label: 'Sezione 1', pageOrSlide: 1, text: fallbackText.slice(0, 60000) }]
      : [],
    hasVisualFallback: false,
  };
}

export async function extractFileSummaryForAi(file: File): Promise<ExtractedFilePayload> {
  const mimeType = file.type || 'application/octet-stream';
  const lower = file.name.toLowerCase();

  try {
    const buffer = await file.arrayBuffer();
    if (lower.endsWith('.pdf') || mimeType === 'application/pdf') {
      const textExcerpt = await extractPdfText(buffer);
      const pdfBase64 =
        !textExcerpt && buffer.byteLength <= 2_500_000
          ? arrayBufferToBase64(buffer)
          : undefined;
      return {
        name: file.name,
        mimeType: 'application/pdf',
        size: file.size,
        textExcerpt,
        pdfBase64,
      };
    }

    if (lower.endsWith('.docx')) {
      const textExcerpt = await extractOfficeXmlText(buffer, 'docx');
      return { name: file.name, mimeType, size: file.size, textExcerpt };
    }

    if (lower.endsWith('.pptx')) {
      const textExcerpt = await extractOfficeXmlText(buffer, 'pptx');
      return { name: file.name, mimeType, size: file.size, textExcerpt };
    }
  } catch {
    // Fall back cleanly to filename/metadata summary if content extraction fails
  }

  return {
    name: file.name,
    mimeType,
    size: file.size,
    textExcerpt: '',
  };
}
