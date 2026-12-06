import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  extractStructuredDocxText,
  extractStructuredSlideText,
  looksLikeCode,
  normalizeExtractedPdfSymbols,
} from './documentChunker';
import type { ExtractedDocumentContent, ExtractedSegment } from './summaryTypes';

export { normalizeExtractedPdfSymbols };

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
      const pageText = normalizeExtractedPdfSymbols(
        content.items
          .map((item) => ('str' in item ? item.str : ''))
          .join(' '),
      )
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
      const rawPages: Array<{
        pageNum: number;
        pageText: string;
        hasLowText: boolean;
        hasCode: boolean;
        firstLine?: string;
      }> = [];

      // Parse PDF text pages in parallel batches of 8 to cut client extraction latency
      const batchSize = 8;
      for (let start = 1; start <= totalPages; start += batchSize) {
        const end = Math.min(totalPages, start + batchSize - 1);
        const batchNums = Array.from({ length: end - start + 1 }, (_, k) => start + k);
        const batchResults = await Promise.all(
          batchNums.map(async (pageNum) => {
            const page = await doc.getPage(pageNum);
            const content = await page.getTextContent();
            type PositionedItem = { str: string; x: number; width: number; yBucket: number };
            const items: PositionedItem[] = [];

            for (const item of content.items) {
              if (!('str' in item) || !item.str) continue;
              const normalizedStr = normalizeExtractedPdfSymbols(item.str);
              const tx = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
              const x = Number(tx[4]) || 0;
              const y = Number(tx[5]) || 0;
              const width =
                'width' in item && typeof item.width === 'number' && item.width > 0
                  ? item.width
                  : normalizedStr.length * 4;
              items.push({ str: normalizedStr, x, width, yBucket: Math.round(y / 3.5) });
            }

            // PDF coordinates start bottom-left: higher yBucket = higher on slide, then left-to-right x
            items.sort((a, b) => b.yBucket - a.yBucket || a.x - b.x);

            const lines: string[] = [];
            let currentY: number | null = null;
            let currentLine = '';
            let lastEndX = 0;

            for (const it of items) {
              if (currentY !== null && Math.abs(it.yBucket - currentY) > 1) {
                if (currentLine.trim()) lines.push(currentLine.trimEnd());
                currentLine = it.str;
                currentY = it.yBucket;
                lastEndX = it.x + it.width;
              } else {
                if (!currentLine) {
                  currentLine = it.str;
                } else {
                  const gap = it.x - lastEndX;
                  const needsSpace =
                    gap > 2 && !currentLine.endsWith(' ') && !it.str.startsWith(' ');
                  currentLine += needsSpace ? ` ${it.str}` : it.str;
                }
                currentY = it.yBucket;
                lastEndX = Math.max(lastEndX, it.x + it.width);
              }
            }
            if (currentLine.trim()) lines.push(currentLine.trimEnd());

            const pageText = lines.join('\n').trim();
            const hasLowText = pageText.replace(/\s+/g, '').length < 30;
            const firstLine = lines.find((l) => l.trim().length > 0)?.trim().slice(0, 90);
            return {
              pageNum,
              pageText,
              hasLowText,
              hasCode: looksLikeCode(pageText),
              firstLine,
            };
          }),
        );
        rawPages.push(...batchResults);
      }

      rawPages.sort((a, b) => a.pageNum - b.pageNum);

      // Prioritize up to 8 low-text pages adjacent to code/dense slides (or evenly distributed)
      // instead of burning the budget on the first 10 slides of the deck
      const lowTextIndices = rawPages
        .map((p, idx) => ({ p, idx }))
        .filter((entry) => entry.p.hasLowText);
      const selectedVisualIndices = new Set<number>();

      if (lowTextIndices.length <= 8) {
        for (const e of lowTextIndices) selectedVisualIndices.add(e.idx);
      } else {
        for (const e of lowTextIndices) {
          const prevHasCode = e.idx > 0 && rawPages[e.idx - 1].hasCode;
          const nextHasCode = e.idx + 1 < rawPages.length && rawPages[e.idx + 1].hasCode;
          if (prevHasCode || nextHasCode) {
            selectedVisualIndices.add(e.idx);
            if (selectedVisualIndices.size >= 8) break;
          }
        }
        const stride = lowTextIndices.length / 8;
        for (let k = 0; selectedVisualIndices.size < 8 && k < lowTextIndices.length; k++) {
          const pickIdx = Math.min(lowTextIndices.length - 1, Math.floor(k * stride));
          selectedVisualIndices.add(lowTextIndices[pickIdx].idx);
        }
      }

      const renderedMap = new Map<number, string>();
      if (selectedVisualIndices.size > 0) {
        const visualTargets = Array.from(selectedVisualIndices).map((idx) => rawPages[idx].pageNum);
        for (const pageNum of visualTargets) {
          const page = await doc.getPage(pageNum);
          const img = await renderPdfPageAsJpegBase64(page);
          if (img) renderedMap.set(pageNum, img);
        }
      }

      const segments: ExtractedSegment[] = rawPages.map((p, idx) => {
        const img = renderedMap.get(p.pageNum);
        return {
          index: idx,
          label: `Pagina ${p.pageNum}`,
          pageOrSlide: p.pageNum,
          title: p.firstLine,
          text: p.pageText,
          hasLowText: p.hasLowText,
          hasCode: p.hasCode,
          imageBase64: img,
          imageMimeType: img ? 'image/jpeg' : undefined,
        };
      });

      return {
        kind: 'pdf',
        totalUnits: doc.numPages,
        segments,
        hasVisualFallback: renderedMap.size > 0,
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
