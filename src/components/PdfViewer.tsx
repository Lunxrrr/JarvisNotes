import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Menu, MessageSquare, Minus, Plus, Sparkles, X } from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type OutlineChapter = {
  title: string;
  pageNumber: number;
};

type PdfViewerProps = {
  url: string;
  name: string;
};

type PdfDocProxy = Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>;

export default function PdfViewer({ url, name }: PdfViewerProps) {
  const [pdfDoc, setPdfDoc] = useState<PdfDocProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [zoom, setZoom] = useState(1);
  const [menuOpen, setMenuOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chapters, setChapters] = useState<OutlineChapter[]>([]);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [pageDims, setPageDims] = useState<{ width: number; height: number }[]>([]);
  const [renderedPages, setRenderedPages] = useState<Record<number, boolean>>({});
  const [chatInput, setChatInput] = useState('');

  const areaRef = useRef<HTMLDivElement>(null);
  const sheetRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const canvasRefs = useRef<Record<number, HTMLCanvasElement | null>>({});
  const renderingRef = useRef<Set<number>>(new Set());
  const renderKeyRef = useRef<string>('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setPdfDoc(null);
    setNumPages(0);
    setCurrentPage(1);
    setPageInput('1');
    setChapters([]);
    setPageDims([]);
    setRenderedPages({});
    renderingRef.current.clear();

    const loadingTask = pdfjsLib.getDocument({ url });
    loadingTask.promise
      .then(async (doc) => {
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }

        const dims: { width: number; height: number }[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          if (cancelled) return;
          const page = await doc.getPage(i);
          const vp = page.getViewport({ scale: 1 });
          dims.push({ width: vp.width, height: vp.height });
        }

        try {
          const outline = await doc.getOutline();
          if (!cancelled && outline && outline.length > 0) {
            const parsed: OutlineChapter[] = [];
            for (const item of outline) {
              let pageNumber = 1;
              if (typeof item.dest === 'string') {
                const dest = await doc.getDestination(item.dest);
                if (dest && dest[0]) {
                  const idx = await doc.getPageIndex(dest[0] as Parameters<PdfDocProxy['getPageIndex']>[0]);
                  pageNumber = idx + 1;
                }
              } else if (Array.isArray(item.dest) && item.dest[0]) {
                const idx = await doc.getPageIndex(item.dest[0] as Parameters<PdfDocProxy['getPageIndex']>[0]);
                pageNumber = idx + 1;
              }
              parsed.push({ title: item.title || 'Capitolo', pageNumber });
            }
            setChapters(parsed);
          }
        } catch {
          // Outline is optional
        }

        if (!cancelled) {
          setPdfDoc(doc);
          setNumPages(doc.numPages);
          setPageDims(dims);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Impossibile aprire il documento PDF.');
        setLoading(false);
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [url]);

  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  useEffect(() => {
    if (!pdfDoc || loading || numPages === 0) return;

    const currentRenderKey = `${url}::${zoom}`;
    if (renderKeyRef.current !== currentRenderKey) {
      renderKeyRef.current = currentRenderKey;
      setRenderedPages({});
      renderingRef.current.clear();
    }

    const pagesToRender = [currentPage - 1, currentPage, currentPage + 1, currentPage + 2].filter(
      (p) => p >= 1 && p <= numPages,
    );

    let cancelled = false;
    pagesToRender.forEach((pageNum) => {
      if (renderingRef.current.has(pageNum)) return;
      const canvas = canvasRefs.current[pageNum];
      if (!canvas) return;

      renderingRef.current.add(pageNum);
      void pdfDoc
        .getPage(pageNum)
        .then((page) => {
          if (cancelled) return;
          const dpr = window.devicePixelRatio || 1;
          const viewport = page.getViewport({ scale: zoom });
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${viewport.width}px`;
          canvas.style.height = `${viewport.height}px`;

          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          return page.render({ canvasContext: ctx, viewport, canvas }).promise;
        })
        .then(() => {
          if (!cancelled) {
            setRenderedPages((prev) => ({ ...prev, [pageNum]: true }));
          }
        })
        .catch(() => {
          renderingRef.current.delete(pageNum);
        });
    });

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, loading, numPages, currentPage, zoom, url]);

  function scrollToPage(pageNum: number) {
    const clamped = Math.max(1, Math.min(numPages || 1, pageNum));
    setCurrentPage(clamped);
    const el = sheetRefs.current[clamped];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function handleAreaScroll() {
    const container = areaRef.current;
    if (!container || numPages === 0) return;
    const containerTop = container.getBoundingClientRect().top;
    let closestPage = currentPage;
    let minDistance = Infinity;

    for (let i = 1; i <= numPages; i++) {
      const sheet = sheetRefs.current[i];
      if (!sheet) continue;
      const dist = Math.abs(sheet.getBoundingClientRect().top - containerTop - 16);
      if (dist < minDistance) {
        minDistance = dist;
        closestPage = i;
      }
    }

    if (closestPage !== currentPage) {
      setCurrentPage(closestPage);
    }
  }

  function handlePageInputSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseInt(pageInput, 10);
    if (!Number.isNaN(parsed)) {
      scrollToPage(parsed);
    } else {
      setPageInput(String(currentPage));
    }
  }

  function changeZoom(delta: number) {
    setZoom((prev) => {
      const next = Math.round((prev + delta) * 100) / 100;
      return Math.max(0.5, Math.min(2.2, next));
    });
  }

  const activeChapterPage = chapters.reduce<number>((acc, ch) => {
    return ch.pageNumber <= currentPage ? ch.pageNumber : acc;
  }, -1);

  return (
    <div className="pdf-viewer" data-testid="pdf-viewer">
      <div className="pdf-toolbar">
        <strong title={name}>{name}</strong>

        <div className="pdf-center">
          <form className="pdf-controls" onSubmit={handlePageInputSubmit}>
            <button
              type="button"
              aria-label="Pagina precedente"
              disabled={currentPage <= 1}
              onClick={() => scrollToPage(currentPage - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <input
              type="number"
              min={1}
              max={Math.max(1, numPages)}
              aria-label="Numero pagina"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={handlePageInputSubmit}
            />
            <span>/ {numPages || '—'}</span>
            <button
              type="button"
              aria-label="Pagina successiva"
              disabled={currentPage >= numPages}
              onClick={() => scrollToPage(currentPage + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </form>

          <div className="pdf-controls" aria-label="Controlli zoom">
            <button
              type="button"
              aria-label="Riduci zoom"
              disabled={zoom <= 0.5}
              onClick={() => changeZoom(-0.15)}
            >
              <Minus size={15} />
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              aria-label="Aumenta zoom"
              disabled={zoom >= 2.2}
              onClick={() => changeZoom(0.15)}
            >
              <Plus size={15} />
            </button>
          </div>
        </div>

        <div className="pdf-menu-wrap">
          <button
            type="button"
            aria-label="Menu documento"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            <Menu size={17} />
            <span>Menu</span>
          </button>
        </div>
      </div>

      <div className="pdf-body">
        {menuOpen && (
          <nav className="pdf-menu" aria-label="Menu documento">
            {chapters.length > 0 && (
              <>
                <small>INDICE CAPITOLI</small>
                {chapters.map((ch, idx) => (
                  <button
                    key={`${ch.title}-${idx}`}
                    type="button"
                    aria-current={ch.pageNumber === activeChapterPage ? 'page' : undefined}
                    onClick={() => scrollToPage(ch.pageNumber)}
                  >
                    <span>{ch.title}</span>
                    <small>{ch.pageNumber}</small>
                  </button>
                ))}
              </>
            )}

            <button
              type="button"
              onClick={() => setChatOpen((prev) => !prev)}
              aria-pressed={chatOpen}
            >
              <MessageSquare size={16} />
              <span>Chat AI</span>
            </button>
          </nav>
        )}

        <div ref={areaRef} className="pdf-area" onScroll={handleAreaScroll}>
          {loading && <p className="muted">Caricamento documento…</p>}
          {loadError && (
            <p role="alert" className="error">
              {loadError}
            </p>
          )}
          {!loading &&
            !loadError &&
            Array.from({ length: numPages }, (_, idx) => {
              const pageNum = idx + 1;
              const dim = pageDims[idx] || { width: 595, height: 842 };
              return (
                <div
                  key={pageNum}
                  ref={(el) => {
                    sheetRefs.current[pageNum] = el;
                  }}
                  className="pdf-sheet"
                  style={{
                    width: Math.floor(dim.width * zoom),
                    height: Math.floor(dim.height * zoom),
                  }}
                >
                  <canvas
                    ref={(el) => {
                      canvasRefs.current[pageNum] = el;
                    }}
                    hidden={!renderedPages[pageNum]}
                  />
                </div>
              );
            })}
        </div>

        {chatOpen && (
          <aside className="pdf-chat" aria-label="Chat AI sul documento">
            <div>
              <strong>
                <Sparkles size={16} /> Chat AI
              </strong>
              <button type="button" aria-label="Chiudi Chat AI" onClick={() => setChatOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <p className="muted">
              Chiedi spiegazioni o chiarimenti sul contenuto di <strong>{name}</strong>.
            </p>
            <div className="pdf-chat-space">
              <p className="muted">
                L&apos;integrazione multi-modello IA sarà attivata nella fase v0.3 di JarvisNotes.
              </p>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setChatInput('');
              }}
            >
              <input
                type="text"
                placeholder="Fai una domanda sul documento…"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                disabled
              />
            </form>
          </aside>
        )}
      </div>
    </div>
  );
}
