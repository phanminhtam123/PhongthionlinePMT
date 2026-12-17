import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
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
import { isInAppBrowser } from '../lib/firebase';

type PdfJsModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs');

interface LegacyWindowPdfJs {
  version?: string;
  GlobalWorkerOptions?: { workerSrc: string };
  getDocument: (src: { data: Uint8Array | ArrayBuffer }) => PDFDocumentLoadingTask;
}

function ensureCollectionPolyfills(): void {
  if (typeof Map !== 'undefined') {
    const mapProto = Map.prototype as unknown as Record<string, unknown>;
    if (typeof mapProto.getOrInsert !== 'function') {
      Object.defineProperty(Map.prototype, 'getOrInsert', {
        configurable: true,
        writable: true,
        value: function <K, V>(this: Map<K, V>, key: K, defaultValue: V): V {
          if (this.has(key)) return this.get(key) as V;
          this.set(key, defaultValue);
          return defaultValue;
        },
      });
    }
    if (typeof mapProto.getOrInsertComputed !== 'function') {
      Object.defineProperty(Map.prototype, 'getOrInsertComputed', {
        configurable: true,
        writable: true,
        value: function <K, V>(this: Map<K, V>, key: K, callbackFn: (key: K) => V): V {
          if (this.has(key)) return this.get(key) as V;
          const val = callbackFn(key);
          this.set(key, val);
          return val;
        },
      });
    }
  }
  if (typeof WeakMap !== 'undefined') {
    const weakMapProto = WeakMap.prototype as unknown as Record<string, unknown>;
    if (typeof weakMapProto.getOrInsert !== 'function') {
      Object.defineProperty(WeakMap.prototype, 'getOrInsert', {
        configurable: true,
        writable: true,
        value: function <K extends object, V>(this: WeakMap<K, V>, key: K, defaultValue: V): V {
          if (this.has(key)) return this.get(key) as V;
          this.set(key, defaultValue);
          return defaultValue;
        },
      });
    }
    if (typeof weakMapProto.getOrInsertComputed !== 'function') {
      Object.defineProperty(WeakMap.prototype, 'getOrInsertComputed', {
        configurable: true,
        writable: true,
        value: function <K extends object, V>(this: WeakMap<K, V>, key: K, callbackFn: (key: K) => V): V {
          if (this.has(key)) return this.get(key) as V;
          const val = callbackFn(key);
          this.set(key, val);
          return val;
        },
      });
    }
  }
}

let pdfJsPromise: Promise<PdfJsModule | LegacyWindowPdfJs> | null = null;

async function waitForWindowPdfJs(timeoutMs = 3000): Promise<LegacyWindowPdfJs | null> {
  if (typeof window === 'undefined') return null;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const lib = (window as unknown as { pdfjsLib?: LegacyWindowPdfJs }).pdfjsLib;
    if (lib && typeof lib.getDocument === 'function') {
      if (lib.GlobalWorkerOptions && !lib.GlobalWorkerOptions.workerSrc) {
        lib.GlobalWorkerOptions.workerSrc =
          'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      }
      return lib;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

async function getPdfJs(preferWindowLegacy = false): Promise<PdfJsModule | LegacyWindowPdfJs> {
  ensureCollectionPolyfills();
  if (preferWindowLegacy) {
    const winLib = await waitForWindowPdfJs(3500);
    if (winLib) return winLib;
  }
  if (!pdfJsPromise) {
    pdfJsPromise = Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
    ])
      .then(([pdfjsLib, workerMod]) => {
        if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
          pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
        }
        return pdfjsLib;
      })
      .catch(async (err) => {
        const winLib = await waitForWindowPdfJs(3000);
        if (winLib) return winLib;
        throw err;
      });
  }
  return pdfJsPromise;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return window.btoa(binary);
}

let serverPdfEndpointAvailable: boolean | null = null;

async function checkServerPdfDownloadEndpoint(): Promise<boolean> {
  if (serverPdfEndpointAvailable !== null) return serverPdfEndpointAvailable;
  try {
    const res = await fetch('/api/download-pdf', { method: 'HEAD' });
    serverPdfEndpointAvailable = res.ok;
  } catch {
    serverPdfEndpointAvailable = false;
  }
  return serverPdfEndpointAvailable;
}

function isMobileOrTouchDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile|Zalo|FBAN|FBAV|Messenger/i.test(navigator.userAgent || '');
}

export async function triggerSmartPdfDownload(options: {
  srcUrl: string;
  fileName?: string;
  rawBytes?: Uint8Array | null;
  onNotify?: (msg: string) => void;
}): Promise<void> {
  const safeName = (options.fileName || 'de-thi.pdf').trim() || 'de-thi.pdf';
  const finalName = safeName.toLowerCase().endsWith('.pdf') ? safeName : `${safeName}.pdf`;

  let bytes = options.rawBytes || null;
  if (!bytes && options.srcUrl) {
    try {
      const res = await fetch(options.srcUrl);
      if (res.ok) {
        bytes = new Uint8Array(await res.arrayBuffer());
      }
    } catch {
      bytes = null;
    }
  }

  const inApp = isInAppBrowser();
  const isMobile = isMobileOrTouchDevice();

  // Inside Zalo/Facebook/Messenger Android WebViews or mobile WebViews, <a href="blob:..."> fails with "Không tìm thấy ứng dụng".
  // Prefer a real HTTPS Content-Disposition attachment download via /api/download-pdf when available.
  if ((inApp || /Android/i.test(navigator.userAgent || '')) && bytes && bytes.length > 0) {
    const hasEndpoint = await checkServerPdfDownloadEndpoint();
    if (hasEndpoint) {
      try {
        const b64 = uint8ToBase64(bytes);
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = '/api/download-pdf';
        form.style.display = 'none';

        const fnInput = document.createElement('input');
        fnInput.type = 'hidden';
        fnInput.name = 'filename';
        fnInput.value = finalName;
        form.appendChild(fnInput);

        const dataInput = document.createElement('input');
        dataInput.type = 'hidden';
        dataInput.name = 'dataBase64';
        dataInput.value = b64;
        form.appendChild(dataInput);

        document.body.appendChild(form);
        form.submit();
        window.setTimeout(() => {
          form.remove();
        }, 1000);
        options.onNotify?.('Đang tải tệp PDF...');
        return;
      } catch {
        // fall through to Web Share / anchor download
      }
    }
  }

  // On iOS / mobile browsers that support File Web Share, present native Save/Open sheet
  if (isMobile && bytes && bytes.length > 0 && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([new Uint8Array(bytes)], finalName, { type: 'application/pdf' });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: finalName,
        });
        return;
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        return;
      }
    }
  }

  if (options.srcUrl) {
    const link = document.createElement('a');
    link.href = options.srcUrl;
    link.download = finalName;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();

    if (inApp) {
      options.onNotify?.(
        'Nếu ứng dụng Zalo/Messenger không tải được tệp, hãy bấm ⋮ hoặc ••• ở góc trên → chọn "Mở bằng trình duyệt (Chrome / Safari)".',
      );
    }
  }
}

interface PdfCanvasViewerProps {
  srcUrl: string;
  fileName?: string;
  title?: string;
  className?: string;
  compact?: boolean;
  showDownloadButton?: boolean;
  onClick?: (e: MouseEvent<HTMLDivElement>) => void;
  onNotify?: (msg: string) => void;
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  targetCssWidth: number;
  scrollRoot: HTMLDivElement | null;
  pageRefCallback: (pageNumber: number, el: HTMLDivElement | null) => void;
  onRenderEngineError?: () => void;
}

async function renderPageCompat(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  viewport: ReturnType<PDFPageProxy['getViewport']>,
  onTask?: (task: { cancel: () => void; promise: Promise<void> }) => void,
): Promise<void> {
  try {
    const task = page.render({
      canvas,
      viewport,
    });
    onTask?.(task);
    await task.promise;
    return;
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'RenderingCancelledException') throw err;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw err;
    const fallbackTask = page.render({
      canvas: null,
      canvasContext: ctx,
      viewport,
    });
    onTask?.(fallbackTask);
    await fallbackTask.promise;
  }
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  targetCssWidth,
  scrollRoot,
  pageRefCallback,
  onRenderEngineError,
}: PdfPageCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [shouldRender, setShouldRender] = useState(pageNumber <= 2);
  const [renderedOk, setRenderedOk] = useState(false);
  const [pageError, setPageError] = useState('');
  const [retrySeed, setRetrySeed] = useState(0);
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
        ensureCollectionPolyfills();
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const safeBaseWidth = Math.max(1, baseViewport.width);
        setAspectRatio(baseViewport.height / safeBaseWidth);

        const cssScale = targetCssWidth / safeBaseWidth;
        const cssViewport = page.getViewport({ scale: cssScale });

        // Cap canvas dimensions & pixel count cleanly to stay well inside iOS/Android WebKit 16MP canvas limits
        const rawDpr = Math.min(window.devicePixelRatio || 1, 2);
        const areaAt1x = Math.max(1, cssViewport.width * cssViewport.height);
        const maxAreaDpr = Math.sqrt(10_000_000 / areaAt1x);
        const maxSideDpr = Math.min(
          4096 / Math.max(1, cssViewport.width),
          4096 / Math.max(1, cssViewport.height),
        );
        const effectiveDpr = Math.max(0.75, Math.min(rawDpr, maxAreaDpr, maxSideDpr));
        const renderViewport = page.getViewport({ scale: cssScale * effectiveDpr });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        canvas.width = Math.max(1, Math.floor(renderViewport.width));
        canvas.height = Math.max(1, Math.floor(renderViewport.height));
        canvas.style.width = `${Math.max(1, Math.floor(cssViewport.width))}px`;
        canvas.style.height = `${Math.max(1, Math.floor(cssViewport.height))}px`;

        await renderPageCompat(page, canvas, renderViewport, (task) => {
          activeRenderTask = task;
        });
        if (!cancelled) {
          setRenderedOk(true);
        }
      } catch (err) {
        if (cancelled) return;
        const name = (err as { name?: string })?.name;
        if (name === 'RenderingCancelledException') return;
        console.error(`PdfPageCanvas page ${pageNumber} render failed:`, err);
        setPageError('Không hiển thị được trang này trên trình duyệt hiện tại.');
        onRenderEngineError?.();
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
  }, [pdfDoc, pageNumber, targetCssWidth, shouldRender, retrySeed, onRenderEngineError]);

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
          <div className="px-4 py-8 text-center text-xs text-[#b42318] bg-[#fef2f2] space-y-2">
            <p>{pageError}</p>
            <button
              type="button"
              onClick={() => {
                setRenderedOk(false);
                setRetrySeed((s) => s + 1);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#b42318]/30 bg-white text-[#b42318] font-semibold cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Thử tải lại trang</span>
            </button>
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            className={
              renderedOk
                ? 'block bg-white'
                : 'block opacity-0 absolute inset-0 pointer-events-none'
            }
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
  onNotify,
}: PdfCanvasViewerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const rawBytesRef = useRef<Uint8Array | null>(null);
  const fallbackAttemptedRef = useRef(false);

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [viewportWidth, setViewportWidth] = useState(640);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [engineMode, setEngineMode] = useState<'primary' | 'fallback'>('primary');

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
    fallbackAttemptedRef.current = false;
    setEngineMode('primary');
  }, [srcUrl]);

  useEffect(() => {
    if (!srcUrl) {
      setPdfDoc(null);
      setNumPages(0);
      setLoading(false);
      rawBytesRef.current = null;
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
        const useWindowFallback = engineMode === 'fallback';
        let bytes = rawBytesRef.current;
        if (!bytes) {
          const res = await fetch(srcUrl);
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          bytes = new Uint8Array(await res.arrayBuffer());
          rawBytesRef.current = bytes;
        }
        const pdfjsLib = await getPdfJs(useWindowFallback);
        if (cancelled) return;

        const loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(bytes),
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
        if (engineMode === 'primary' && !fallbackAttemptedRef.current) {
          fallbackAttemptedRef.current = true;
          setEngineMode('fallback');
          return;
        }
        setErrorMsg(
          'Không thể hiển thị trực tiếp tệp PDF này trong trình duyệt. Bạn có thể bấm Tải PDF hoặc mở bằng trình duyệt Chrome / Safari.',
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
  }, [srcUrl, engineMode]);

  const handleRenderEngineError = useCallback(() => {
    if (!fallbackAttemptedRef.current && engineMode === 'primary') {
      fallbackAttemptedRef.current = true;
      setEngineMode('fallback');
    }
  }, [engineMode]);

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

  const handleDownload = () => {
    void triggerSmartPdfDownload({
      srcUrl,
      fileName: fileName || 'tai-lieu.pdf',
      rawBytes: rawBytesRef.current,
      onNotify,
    });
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
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--card-border)] text-[11px] font-semibold text-[var(--accent)] hover:bg-black/5 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3 h-3" />
              <span>Tải PDF</span>
            </button>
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
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs font-bold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Tải tệp PDF về máy</span>
              </button>
            )}
          </div>
        ) : (
          pdfDoc &&
          Array.from({ length: numPages }, (_, idx) => (
            <PdfPageCanvas
              key={`${srcUrl}-${engineMode}-${idx + 1}`}
              pdfDoc={pdfDoc}
              pageNumber={idx + 1}
              targetCssWidth={targetCssWidth}
              scrollRoot={scrollRef.current}
              pageRefCallback={registerPageRef}
              onRenderEngineError={handleRenderEngineError}
            />
          ))
        )}
      </div>
    </div>
  );
}
