import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
} from 'pdfjs-dist/types/src/display/api';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

type PdfJsModule = typeof import('pdfjs-dist');
let pdfJsPromise: Promise<PdfJsModule> | null = null;

async function getPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]).then(([pdfjsLib, workerMod]) => {
      if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
      }
      return pdfjsLib;
    });
  }
  return pdfJsPromise;
}

interface PdfCanvasViewerProps {
  srcUrl: string;
  fileName?: string;
  title?: string;
  className?: string;
  compact?: boolean;
  showDownloadButton?: boolean;
  onClick?: (e: MouseEvent<HTMLDivElement>) => void;
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  targetCssWidth: number;
  scrollRoot: HTMLDivElement | null;
  pageRefCallback: (pageNumber: number, el: HTMLDivElement | null) => void;
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  targetCssWidth,
  scrollRoot,
  pageRefCallback,
}: PdfPageCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [shouldRender, setShouldRender] = useState(pageNumber <= 2);
  const [renderedOk, setRenderedOk] = useState(false);
  const [pageError, setPageError] = useState('');
  const [aspectRatio, setAspectRatio] = useState(1.414);

  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      containerRef.current = el;
      pageRefCallback(pageNumber, el);
    },
    [pageNumber, pageRefCallback],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el || shouldRender) return;
    if (typeof IntersectionObserver === 'undefined') {
      setShouldRender(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldRender(true);
          observer.disconnect();
        }
      },
      {
        root: scrollRoot,
        rootMargin: '500px 0px',
        threshold: 0.01,
      },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot, shouldRender]);

  useEffect(() => {
    if (!shouldRender || targetCssWidth <= 0) return;

    let cancelled = false;
    let activeRenderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    const renderPage = async () => {
      try {
        setPageError('');
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const safeBaseWidth = Math.max(1, baseViewport.width);
        setAspectRatio(baseViewport.height / safeBaseWidth);

        const cssScale = targetCssWidth / safeBaseWidth;
        const cssViewport = page.getViewport({ scale: cssScale });

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const renderViewport = page.getViewport({ scale: cssScale * dpr });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        canvas.width = Math.max(1, Math.floor(renderViewport.width));
        canvas.height = Math.max(1, Math.floor(renderViewport.height));
        canvas.style.width = `${Math.max(1, Math.floor(cssViewport.width))}px`;
        canvas.style.height = `${Math.max(1, Math.floor(cssViewport.height))}px`;

        const task = page.render({
          canvas,
          viewport: renderViewport,
        });
        activeRenderTask = task;
        await task.promise;
        if (!cancelled) {
          setRenderedOk(true);
        }
      } catch (err) {
        if (cancelled) return;
        const name = (err as { name?: string })?.name;
        if (name === 'RenderingCancelledException') return;
        setPageError('Không hiển thị được trang này.');
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      if (activeRenderTask) {
        try {
          activeRenderTask.cancel();
        } catch {
          // ignore cancellation errors
        }
      }
    };
  }, [pdfDoc, pageNumber, targetCssWidth, shouldRender]);

  const estimatedHeightPx = Math.max(140, Math.round(targetCssWidth * aspectRatio));

  return (
    <div
      ref={setRefs}
      data-page-number={pageNumber}
      className="mx-auto flex flex-col items-center shrink-0"
    >
      <div className="relative bg-white shadow-md rounded-sm overflow-hidden border border-black/10">
        {!renderedOk && !pageError && (
          <div
            ref={(el) => {
              if (el) {
                el.style.width = `${Math.max(200, Math.round(targetCssWidth))}px`;
                el.style.height = `${estimatedHeightPx}px`;
              }
            }}
            className="flex flex-col items-center justify-center gap-2 bg-white text-[#667085]"
          >
            <Loader2 className="w-5 h-5 animate-spin text-[#14503c]" />
            <span className="text-[11px] font-medium">Đang tải trang {pageNumber}...</span>
          </div>
        )}
        {pageError ? (
          <div className="px-4 py-8 text-center text-xs text-[#b42318] bg-[#fef2f2]">
            {pageError}
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            className={renderedOk ? 'block bg-white' : 'hidden'}
          />
        )}
      </div>
      <div className="mt-1.5 text-[11px] font-mono text-[var(--muted)] tabular-nums">
        Trang {pageNumber}
      </div>
    </div>
  );
}

export function PdfCanvasViewer({
  srcUrl,
  fileName,
  title,
  className = '',
  compact = false,
  showDownloadButton = false,
  onClick,
}: PdfCanvasViewerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [viewportWidth, setViewportWidth] = useState(640);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const inner = Math.max(220, el.clientWidth - (compact ? 24 : 36));
      setViewportWidth(inner);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [compact]);

  useEffect(() => {
    if (!srcUrl) {
      setPdfDoc(null);
      setNumPages(0);
      setLoading(false);
      return;
    }

    let cancelled = false;
    let activeLoadingTask: PDFDocumentLoadingTask | null = null;
    let loadedDoc: PDFDocumentProxy | null = null;

    const loadPdf = async () => {
      setLoading(true);
      setErrorMsg('');
      setPdfDoc(null);
      setNumPages(0);
      setCurrentPage(1);

      try {
        const [pdfjsLib, res] = await Promise.all([getPdfJs(), fetch(srcUrl)]);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const buf = await res.arrayBuffer();
        if (cancelled) return;

        const loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(buf),
        });
        activeLoadingTask = loadingTask;
        const doc = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setCurrentPage(1);
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        console.error('PdfCanvasViewer load failed:', err);
        setErrorMsg(
          'Không thể hiển thị trực tiếp tệp PDF này trong trình duyệt. Bạn có thể bấm Tải về để mở bằng ứng dụng đọc PDF.',
        );
        setLoading(false);
      }
    };

    void loadPdf();

    return () => {
      cancelled = true;
      if (loadedDoc) {
        try {
          void loadedDoc.cleanup();
        } catch {
          // ignore
        }
      }
      if (activeLoadingTask) {
        try {
          void activeLoadingTask.destroy();
        } catch {
          // ignore
        }
      }
    };
  }, [srcUrl]);

  const registerPageRef = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    pageRefs.current[pageNum] = el;
  }, []);

  const jumpToPage = (target: number) => {
    if (numPages <= 0) return;
    const clamped = Math.max(1, Math.min(numPages, target));
    setCurrentPage(clamped);
    const el = pageRefs.current[clamped];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleScroll = () => {
    const root = scrollRef.current;
    if (!root || numPages <= 1) return;
    const rootTop = root.getBoundingClientRect().top;
    let bestPage = 1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let p = 1; p <= numPages; p++) {
      const node = pageRefs.current[p];
      if (!node) continue;
      const dist = Math.abs(node.getBoundingClientRect().top - rootTop - 16);
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = p;
      }
    }
    setCurrentPage(bestPage);
  };

  const baseFitWidth = compact
    ? Math.max(220, Math.min(viewportWidth, 820))
    : Math.max(240, Math.min(viewportWidth, 920));
  const targetCssWidth = Math.round(baseFitWidth * zoom);

  return (
    <div
      onClick={onClick}
      aria-label={title || fileName || 'Trình xem PDF'}
      className={`flex flex-col overflow-hidden bg-[#eef2ef] dark:bg-[#101714] ${className}`}
    >
      {/* Toolbar */}
      <div className="px-3 py-1.5 border-b border-[var(--card-border)] bg-[var(--card-bg)] flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
        <div className="flex items-center gap-1.5 tabular-nums">
          <button
            type="button"
            disabled={loading || numPages <= 1 || currentPage <= 1}
            onClick={() => jumpToPage(currentPage - 1)}
            aria-label="Trang trước"
            className="p-1 rounded border border-[var(--card-border)] text-[var(--ink)] hover:bg-black/5 disabled:opacity-40 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono font-semibold text-[var(--ink)] px-1 whitespace-nowrap">
            {numPages > 0 ? `${currentPage} / ${numPages} trang` : 'PDF'}
          </span>
          <button
            type="button"
            disabled={loading || numPages <= 1 || currentPage >= numPages}
            onClick={() => jumpToPage(currentPage + 1)}
            aria-label="Trang sau"
            className="p-1 rounded border border-[var(--card-border)] text-[var(--ink)] hover:bg-black/5 disabled:opacity-40 cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={loading || zoom <= 0.65}
            onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.2).toFixed(2))))}
            aria-label="Thu nhỏ PDF"
            className="p-1 rounded border border-[var(--card-border)] text-[var(--ink)] hover:bg-black/5 disabled:opacity-40 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono text-[11px] font-semibold text-[var(--muted)] w-11 text-center tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            disabled={loading || zoom >= 2.4}
            onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.2).toFixed(2))))}
            aria-label="Phóng to PDF"
            className="p-1 rounded border border-[var(--card-border)] text-[var(--ink)] hover:bg-black/5 disabled:opacity-40 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          {zoom !== 1 && (
            <button
              type="button"
              onClick={() => setZoom(1)}
              title="Khớp chiều rộng"
              aria-label="Khớp chiều rộng"
              className="p-1 rounded border border-[var(--card-border)] text-[var(--muted)] hover:text-[var(--ink)] hover:bg-black/5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
          {showDownloadButton && srcUrl && (
            <a
              href={srcUrl}
              download={fileName || 'tai-lieu.pdf'}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--card-border)] text-[11px] font-semibold text-[var(--accent)] hover:bg-black/5 whitespace-nowrap"
            >
              <Download className="w-3 h-3" />
              <span>Tải PDF</span>
            </a>
          )}
        </div>
      </div>

      {/* Scrollable Pages Viewport */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className={`flex-1 min-h-0 overflow-auto ${compact ? 'p-3 space-y-3' : 'p-4 space-y-4'}`}
      >
        {loading ? (
          <div className="h-full min-h-[160px] flex flex-col items-center justify-center gap-2 text-[var(--muted)]">
            <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
            <span className="text-xs font-medium">Đang kết xuất trang PDF...</span>
          </div>
        ) : errorMsg ? (
          <div className="h-full min-h-[160px] flex flex-col items-center justify-center gap-3 p-4 text-center">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#b42318] dark:text-[#fda29b]">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            {srcUrl && (
              <a
                href={srcUrl}
                download={fileName || 'tai-lieu.pdf'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs font-bold"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Tải tệp PDF về máy</span>
              </a>
            )}
          </div>
        ) : (
          pdfDoc &&
          Array.from({ length: numPages }, (_, idx) => (
            <PdfPageCanvas
              key={`${srcUrl}-${idx + 1}`}
              pdfDoc={pdfDoc}
              pageNumber={idx + 1}
              targetCssWidth={targetCssWidth}
              scrollRoot={scrollRef.current}
              pageRefCallback={registerPageRef}
            />
          ))
        )}
      </div>
    </div>
  );
}
