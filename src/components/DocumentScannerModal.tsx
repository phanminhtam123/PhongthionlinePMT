import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  ChevronDown,
  Contrast,
  Crop,
  Download,
  ExternalLink,
  FilePlus2,
  FileText,
  FlipHorizontal2,
  ImageDown,
  ImagePlus,
  Layers,
  Loader2,
  Maximize2,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScanLine,
  Send,
  SlidersHorizontal,
  Sparkles,
  SwitchCamera,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import {
  buildMergedScannerPdf,
  canvasToTypedBlob,
  clampRectWithAspect,
  createScannerDraftFromFile,
  createScannerId,
  DEFAULT_SCANNER_QUAD,
  DEFAULT_SCANNER_RECT,
  exportScannerPageToImageFile,
  FULL_SCANNER_QUAD,
  loadScannerHtmlImage,
  renderRotatedBaseCanvas,
  renderScannerPageCanvas,
  triggerSmartImageDownload,
  type ScannerAspectPreset,
  type ScannerCropMode,
  type ScannerFilterMode,
  type ScannerPageDraft,
  type ScannerPdfCompression,
  type ScannerQuad,
  type ScannerRect,
  type ScannerTextAnnotation,
} from '../lib/documentScanner';
import { triggerSmartPdfDownload } from './PdfCanvasViewer';
import { formatBytesCompact } from '../types/essay';

export interface DocumentScannerModalProps {
  open: boolean;
  initialMode?: 'camera' | 'studio';
  maxPages?: number;
  contextTitle?: string;
  submitMode?: 'essay_images' | 'question_attachment' | 'export_only';
  defaultPdfFileName?: string;
  onAttachImages?: (files: File[]) => void | Promise<void>;
  onAttachPdf?: (file: File) => void | Promise<void>;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}

type StudioToolTab = 'crop' | 'filter' | 'text' | 'export';

type DragTarget =
  | { kind: 'quad'; cornerIndex: 0 | 1 | 2 | 3 }
  | { kind: 'rect_corner'; corner: 'tl' | 'tr' | 'br' | 'bl' }
  | { kind: 'rect_move'; startX: number; startY: number; origRect: ScannerRect }
  | { kind: 'text'; annotationId: string; offsetX: number; offsetY: number };

const FILTER_OPTIONS: {
  id: ScannerFilterMode;
  title: string;
  subtitle: string;
}[] = [
  {
    id: 'bw_crisp',
    title: 'Trắng đen sắc nét',
    subtitle: 'Tiết kiệm dung lượng tối đa',
  },
  {
    id: 'magic_color',
    title: 'Tẩy nền trắng (Màu)',
    subtitle: 'Sáng giấy, giữ rõ mực xanh/đỏ',
  },
  {
    id: 'grayscale_sharp',
    title: 'Xám rõ chữ',
    subtitle: 'Cân bằng sáng, dễ đọc',
  },
  {
    id: 'original',
    title: 'Ảnh gốc',
    subtitle: 'Giữ nguyên màu tự nhiên',
  },
];

const ASPECT_OPTIONS: { id: ScannerAspectPreset; label: string }[] = [
  { id: 'free', label: 'Tự do' },
  { id: 'a4_portrait', label: 'A4 dọc' },
  { id: 'a4_landscape', label: 'A4 ngang' },
  { id: '3:4', label: '3:4' },
  { id: '1:1', label: 'Vuông 1:1' },
];

const TEXT_COLORS: { value: ScannerTextAnnotation['color']; label: string; dotClass: string }[] = [
  { value: '#111827', label: 'Đen', dotClass: 'bg-[#111827]' },
  { value: '#1d4ed8', label: 'Xanh dương', dotClass: 'bg-[#1d4ed8]' },
  { value: '#b91c1c', label: 'Đỏ', dotClass: 'bg-[#b91c1c]' },
  { value: '#ffffff', label: 'Trắng', dotClass: 'bg-white border border-slate-400' },
];

const TEXT_SNIPPETS = ['Họ và tên: ', 'Lớp: ', 'Câu 1: ', 'Câu 2: ', 'Trang 1'];

export function DocumentScannerModal({
  open,
  initialMode = 'camera',
  maxPages = 16,
  contextTitle = 'Máy quét bài làm (Scanner)',
  submitMode = 'export_only',
  defaultPdfFileName = 'Bai-scan-bai-lam.pdf',
  onAttachImages,
  onAttachPdf,
  onNotify,
  onClose,
}: DocumentScannerModalProps) {
  const [stage, setStage] = useState<'camera' | 'studio'>(initialMode);
  const [pages, setPages] = useState<ScannerPageDraft[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [toolTab, setToolTab] = useState<StudioToolTab>('filter');
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [pdfCompression, setPdfCompression] = useState<ScannerPdfCompression>(
    submitMode === 'question_attachment' ? 'compact' : 'standard',
  );
  const [pdfFileName, setPdfFileName] = useState(defaultPdfFileName);

  // Camera state
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [flashBurst, setFlashBurst] = useState(false);
  const [importing, setImporting] = useState(false);

  // Rendering & Export busy states
  const [renderingPreview, setRenderingPreview] = useState(false);
  const [previewInfo, setPreviewInfo] = useState<{
    width: number;
    height: number;
    approxBytes: number;
  } | null>(null);
  const [exportBusy, setExportBusy] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement | null>(null);

  const baseCropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const resultCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlaySvgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const pagesRef = useRef<ScannerPageDraft[]>([]);
  pagesRef.current = pages;

  const activePage = pages[activeIndex] || null;

  const notify = useCallback(
    (msg: string) => {
      setStatusMessage(msg);
      onNotify?.(msg);
    },
    [onNotify],
  );

  // Stop live camera stream helper
  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }, []);

  // Cleanup all object URLs & camera stream on unmount/close
  useEffect(() => {
    if (!open) {
      stopCameraStream();
      return;
    }
    setStage(initialMode);
    setPdfCompression(submitMode === 'question_attachment' ? 'compact' : 'standard');
    setPdfFileName(defaultPdfFileName);
    setStatusMessage('');
  }, [open, initialMode, submitMode, defaultPdfFileName, stopCameraStream]);

  useEffect(() => {
    return () => {
      stopCameraStream();
      pagesRef.current.forEach((p) => {
        try {
          URL.revokeObjectURL(p.sourceUrl);
        } catch {
          // ignore
        }
      });
    };
  }, [stopCameraStream]);

  // Start WebRTC camera when open && stage === 'camera'
  useEffect(() => {
    if (!open || stage !== 'camera') {
      stopCameraStream();
      return;
    }
    let cancelled = false;
    setCameraError('');
    setCameraReady(false);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraError(
        'Trình duyệt hiện tại chưa cho phép mở Camera trực tiếp. Em hãy bấm "Mở Camera điện thoại" bên dưới để chụp nét như máy ảnh.',
      );
      return;
    }

    navigator.mediaDevices
      .getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
        setCameraReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setCameraError(
            'Chưa có quyền mở Camera trực tiếp trên khung này. Em hãy bấm "Mở Camera điện thoại" hoặc "Chọn ảnh từ máy".',
          );
        }
      });

    return () => {
      cancelled = true;
      stopCameraStream();
    };
  }, [open, stage, facingMode, stopCameraStream]);

  const appendBlobsAsPages = useCallback(
    async (items: { blob: Blob; name: string }[], goStudioAfter = true) => {
      if (items.length === 0) return;
      const room = Math.max(0, maxPages - pagesRef.current.length);
      if (room <= 0) {
        notify(`Chỉ quét tối đa ${maxPages} trang trong lượt này.`);
        return;
      }
      const allowed = items.slice(0, room);
      if (items.length > room) {
        notify(`Đã nhận ${room} ảnh đầu tiên (tối đa ${maxPages} trang).`);
      }

      setImporting(true);
      try {
        const created: ScannerPageDraft[] = [];
        for (let i = 0; i < allowed.length; i++) {
          const item = allowed[i];
          const draft = await createScannerDraftFromFile(
            item.blob,
            item.name || `Trang ${pagesRef.current.length + i + 1}`,
            {
              filter: 'magic_color',
              cropMode: 'quad',
            },
          );
          created.push(draft);
        }
        setPages((prev) => {
          const next = [...prev, ...created];
          setActiveIndex(next.length - 1);
          return next;
        });
        if (goStudioAfter) {
          setStage('studio');
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Không đọc được ảnh đã chọn.');
      } finally {
        setImporting(false);
      }
    },
    [maxPages, notify],
  );

  // Capture photo from live WebRTC viewfinder
  const handleShutterCapture = () => {
    const video = videoRef.current;
    if (!video || !cameraReady || video.videoWidth <= 0 || video.videoHeight <= 0) return;
    if (pages.length >= maxPages) {
      notify(`Đã đủ tối đa ${maxPages} trang. Hãy bấm "Chỉnh & Xuất" để xử lý.`);
      return;
    }

    setFlashBurst(true);
    window.setTimeout(() => setFlashBurst(false), 180);

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d')!;
    if (facingMode === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const pageNum = pagesRef.current.length + 1;
        void appendBlobsAsPages(
          [{ blob, name: `Scan-trang-${pageNum}.jpg` }],
          false,
        );
      },
      'image/jpeg',
      0.93,
    );
  };

  const handleFilesInput = async (fileList: FileList | null, goStudioAfter = true) => {
    if (!fileList || fileList.length === 0) return;
    const valid = Array.from(fileList).filter(
      (f) =>
        f.type.startsWith('image/') ||
        /\.(png|jpe?g|webp|bmp|gif|heic|heif)$/i.test(f.name),
    );
    if (valid.length === 0) {
      notify('Vui lòng chọn tệp ảnh hợp lệ (JPG, PNG, WEBP...).');
      return;
    }
    await appendBlobsAsPages(
      valid.map((f) => ({ blob: f, name: f.name })),
      goStudioAfter,
    );
  };

  const updateActivePage = useCallback(
    (updater: (prev: ScannerPageDraft) => ScannerPageDraft) => {
      setPages((prev) =>
        prev.map((pg, idx) => (idx === activeIndex ? updater(pg) : pg)),
      );
    },
    [activeIndex],
  );

  // Render rotated base canvas when inside Crop tab
  useEffect(() => {
    if (!open || stage !== 'studio' || toolTab !== 'crop' || !activePage) return;
    let cancelled = false;
    loadScannerHtmlImage(activePage.sourceUrl)
      .then((img) => {
        if (cancelled) return;
        const c = renderRotatedBaseCanvas(
          img,
          activePage.rotation,
          activePage.flipH,
          1100,
        );
        const target = baseCropCanvasRef.current;
        if (!target) return;
        target.width = c.width;
        target.height = c.height;
        target.getContext('2d')!.drawImage(c, 0, 0);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [
    open,
    stage,
    toolTab,
    activePage?.id,
    activePage?.sourceUrl,
    activePage?.rotation,
    activePage?.flipH,
  ]);

  // Render enhanced Scanner output preview whenever activePage adjustments change
  useEffect(() => {
    if (!open || stage !== 'studio' || toolTab === 'crop' || !activePage) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setRenderingPreview(true);
      try {
        const rendered = await renderScannerPageCanvas(activePage, {
          maxDim: 980,
          includeAnnotations: true,
        });
        if (cancelled) return;
        const target = resultCanvasRef.current;
        if (target) {
          target.width = rendered.width;
          target.height = rendered.height;
          target.getContext('2d')!.drawImage(rendered, 0, 0);
        }
        const jpgBlob = await canvasToTypedBlob(
          rendered,
          'image/jpeg',
          activePage.filter === 'bw_crisp' ? 0.72 : 0.82,
        );
        if (!cancelled) {
          setPreviewInfo({
            width: rendered.width,
            height: rendered.height,
            approxBytes: jpgBlob.size,
          });
        }
      } catch {
        // ignore transient render cancel
      } finally {
        if (!cancelled) setRenderingPreview(false);
      }
    }, 80);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, stage, toolTab, activePage]);

  // Pointer coordinate mapping inside SVG 0..1000 space
  const clientToNormalized = (clientX: number, clientY: number): { nx: number; ny: number } => {
    const svg = overlaySvgRef.current;
    if (!svg) return { nx: 0.5, ny: 0.5 };
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { nx: 0.5, ny: 0.5 };
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return { nx, ny };
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || !activePage) return;
    e.preventDefault();
    const { nx, ny } = clientToNormalized(e.clientX, e.clientY);

    if (drag.kind === 'quad') {
      updateActivePage((pg) => {
        const nextQuad = pg.quad.map((p, i) =>
          i === drag.cornerIndex ? { x: nx, y: ny } : p,
        ) as ScannerQuad;
        return { ...pg, quad: nextQuad };
      });
    } else if (drag.kind === 'rect_move') {
      const dx = nx - drag.startX;
      const dy = ny - drag.startY;
      updateActivePage((pg) => {
        const x = Math.max(0, Math.min(1 - drag.origRect.w, drag.origRect.x + dx));
        const y = Math.max(0, Math.min(1 - drag.origRect.h, drag.origRect.y + dy));
        return { ...pg, rect: { ...drag.origRect, x, y } };
      });
    } else if (drag.kind === 'rect_corner') {
      updateActivePage((pg) => {
        const r = pg.rect;
        const minSize = 0.12;
        let x1 = r.x;
        let y1 = r.y;
        let x2 = r.x + r.w;
        let y2 = r.y + r.h;

        if (drag.corner === 'tl') {
          x1 = Math.min(x2 - minSize, nx);
          y1 = Math.min(y2 - minSize, ny);
        } else if (drag.corner === 'tr') {
          x2 = Math.max(x1 + minSize, nx);
          y1 = Math.min(y2 - minSize, ny);
        } else if (drag.corner === 'br') {
          x2 = Math.max(x1 + minSize, nx);
          y2 = Math.max(y1 + minSize, ny);
        } else {
          x1 = Math.min(x2 - minSize, nx);
          y2 = Math.max(y1 + minSize, ny);
        }
        const baseW = baseCropCanvasRef.current?.width || pg.sourceWidth;
        const baseH = baseCropCanvasRef.current?.height || pg.sourceHeight;
        return {
          ...pg,
          rect: clampRectWithAspect(
            { x: x1, y: y1, w: x2 - x1, h: y2 - y1 },
            pg.aspectPreset,
            baseW,
            baseH,
          ),
        };
      });
    } else if (drag.kind === 'text') {
      updateActivePage((pg) => ({
        ...pg,
        annotations: pg.annotations.map((ann) =>
          ann.id === drag.annotationId
            ? {
                ...ann,
                xPct: Math.max(4, Math.min(96, (nx - drag.offsetX) * 100)),
                yPct: Math.max(4, Math.min(96, (ny - drag.offsetY) * 100)),
              }
            : ann,
        ),
      }));
    }
  };

  const handleSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (dragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      dragRef.current = null;
    }
  };

  const startDrag = (
    e: ReactPointerEvent<Element>,
    target: DragTarget,
  ) => {
    e.stopPropagation();
    e.preventDefault();
    dragRef.current = target;
    try {
      overlaySvgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  // Page management
  const movePageOrder = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= pages.length) return;
    setPages((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
    setActiveIndex(target);
  };

  const deletePageAt = (idx: number) => {
    const target = pages[idx];
    if (target) {
      try {
        URL.revokeObjectURL(target.sourceUrl);
      } catch {
        // ignore
      }
    }
    setPages((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      if (next.length === 0) {
        setStage('camera');
        setActiveIndex(0);
      } else {
        setActiveIndex((cur) => Math.min(cur, next.length - 1));
      }
      return next;
    });
    setSelectedAnnId(null);
  };

  // Text Annotation Actions
  const selectedAnnotation = useMemo(() => {
    if (!activePage || !selectedAnnId) return null;
    return activePage.annotations.find((a) => a.id === selectedAnnId) || null;
  }, [activePage, selectedAnnId]);

  const handleAddAnnotation = (initialText = 'Họ tên: ') => {
    if (!activePage) return;
    const newId = createScannerId('txt');
    const ann: ScannerTextAnnotation = {
      id: newId,
      text: initialText,
      xPct: 50,
      yPct: Math.min(86, 14 + activePage.annotations.length * 10),
      fontSize: 'md',
      color: '#111827',
      boxBg: 'white',
      bold: true,
    };
    updateActivePage((pg) => ({
      ...pg,
      annotations: [...pg.annotations, ann],
    }));
    setSelectedAnnId(newId);
    setToolTab('text');
  };

  const updateSelectedAnnotation = (
    patch: Partial<ScannerTextAnnotation>,
  ) => {
    if (!selectedAnnId) return;
    updateActivePage((pg) => ({
      ...pg,
      annotations: pg.annotations.map((ann) =>
        ann.id === selectedAnnId ? { ...ann, ...patch } : ann,
      ),
    }));
  };

  const handleDeleteSelectedAnnotation = () => {
    if (!selectedAnnId) return;
    updateActivePage((pg) => ({
      ...pg,
      annotations: pg.annotations.filter((ann) => ann.id !== selectedAnnId),
    }));
    setSelectedAnnId(null);
  };

  const applyCurrentFilterToAllPages = () => {
    if (!activePage) return;
    const { filter, brightness, contrast, sharpen } = activePage;
    setPages((prev) =>
      prev.map((pg) => ({
        ...pg,
        filter,
        brightness,
        contrast,
        sharpen,
      })),
    );
    notify(`Đã áp dụng bộ lọc & độ nét cho toàn bộ ${pages.length} trang.`);
  };

  // Export Actions
  const handleSaveCurrentImage = async (format: 'jpeg' | 'png') => {
    if (!activePage || exportBusy) return;
    setExportBusy(`img-${format}`);
    try {
      const file = await exportScannerPageToImageFile(activePage, format, {
        fileName: `Scan-Trang-${activeIndex + 1}`,
      });
      await triggerSmartImageDownload(file, notify);
      notify(`Đã xuất ảnh Trang ${activeIndex + 1} (${formatBytesCompact(file.size)}).`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không xuất được tệp ảnh.');
    } finally {
      setExportBusy(null);
    }
  };

  const handleDownloadMergedPdf = async () => {
    if (pages.length === 0 || exportBusy) return;
    setExportBusy('pdf-download');
    try {
      const { blob, bytes, file } = await buildMergedScannerPdf(
        pages,
        pdfCompression,
        pdfFileName || defaultPdfFileName,
      );
      const blobUrl = URL.createObjectURL(blob);
      await triggerSmartPdfDownload({
        srcUrl: blobUrl,
        fileName: file.name,
        rawBytes: bytes,
        onNotify: notify,
      });
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
      notify(
        `Đã ghép ${pages.length} trang thành PDF (${formatBytesCompact(bytes.length)}).`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không ghép được tệp PDF.');
    } finally {
      setExportBusy(null);
    }
  };

  const handleAttachImagesToExam = async () => {
    if (!onAttachImages || pages.length === 0 || exportBusy) return;
    setExportBusy('attach-images');
    try {
      const files: File[] = [];
      for (let i = 0; i < pages.length; i++) {
        const f = await exportScannerPageToImageFile(pages[i], 'jpeg', {
          maxDim: 1500,
          quality: pages[i].filter === 'bw_crisp' ? 0.78 : 0.85,
          fileName: `Scan-Trang-${i + 1}`,
        });
        files.push(f);
      }
      await onAttachImages(files);
      onClose();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không đính kèm được ảnh đã quét.');
    } finally {
      setExportBusy(null);
    }
  };

  const handleAttachMergedPdfToQuestion = async () => {
    if (!onAttachPdf || pages.length === 0 || exportBusy) return;
    setExportBusy('attach-pdf');
    try {
      const { file } = await buildMergedScannerPdf(
        pages,
        'compact',
        pdfFileName || defaultPdfFileName,
      );
      if (file.size > 2 * 1024 * 1024) {
        notify(
          `PDF hiện nặng ${formatBytesCompact(file.size)} (> 2 MB). Em hãy chuyển thêm trang sang bộ lọc "Trắng đen sắc nét" hoặc giảm số trang.`,
        );
        setExportBusy(null);
        return;
      }
      await onAttachPdf(file);
      onClose();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không tạo được PDF để nộp bài.');
    } finally {
      setExportBusy(null);
    }
  };

  if (!open) return null;

  const cropPathD = activePage
    ? activePage.cropMode === 'quad'
      ? `M0 0 H1000 V1000 H0 Z M${activePage.quad[0].x * 1000} ${activePage.quad[0].y * 1000} L${activePage.quad[1].x * 1000} ${activePage.quad[1].y * 1000} L${activePage.quad[2].x * 1000} ${activePage.quad[2].y * 1000} L${activePage.quad[3].x * 1000} ${activePage.quad[3].y * 1000} Z`
      : `M0 0 H1000 V1000 H0 Z M${activePage.rect.x * 1000} ${activePage.rect.y * 1000} H${(activePage.rect.x + activePage.rect.w) * 1000} V${(activePage.rect.y + activePage.rect.h) * 1000} H${activePage.rect.x * 1000} Z`
    : '';

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0b110e] text-white flex flex-col overflow-hidden select-none"
      role="dialog"
      aria-modal="true"
      aria-label={contextTitle}
    >
      {/* Hidden File Pickers (Album multi-select & Native Camera fallback) */}
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleFilesInput(e.target.files, true);
          e.target.value = '';
        }}
      />
      <input
        ref={nativeCameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          void handleFilesInput(e.target.files, true);
          e.target.value = '';
        }}
      />

      {/* Top App Bar (~52px) */}
      <header className="shrink-0 h-13 px-3 sm:px-4 bg-[#111916] border-b border-white/10 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] -ml-1 flex items-center justify-center rounded-xl text-white/80 hover:text-white hover:bg-white/10 cursor-pointer"
            aria-label="Đóng máy quét"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold truncate flex items-center gap-2">
              <ScanLine className="w-4 h-4 text-[#f2c14e] shrink-0" />
              <span className="truncate">{contextTitle}</span>
            </h2>
            {stage === 'studio' && activePage && (
              <div className="text-[11px] text-white/65 tabular-nums flex items-center gap-2">
                <span>
                  Trang {activeIndex + 1}/{pages.length}
                </span>
                {previewInfo && toolTab !== 'crop' && (
                  <span>
                    · {previewInfo.width}×{previewInfo.height}px (~
                    {formatBytesCompact(previewInfo.approxBytes)})
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <a
            href="/scanner/"
            className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-xl bg-[#162720] hover:bg-[#1f362d] border border-[#2b493d] text-[#c7e6d8] text-xs font-bold transition-colors"
            title="Mở app Quét & Chỉnh Ảnh độc lập để cài đặt trên điện thoại hoặc PC"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Mở app riêng</span>
          </a>
          {stage === 'camera' && pages.length > 0 && (
            <button
              type="button"
              onClick={() => setStage('studio')}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl bg-[#f2c14e] text-[#17231e] text-xs font-extrabold cursor-pointer"
            >
              <span>Chỉnh &amp; Xuất ({pages.length})</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          )}
          {stage === 'studio' && pages.length > 0 && (
            <button
              type="button"
              onClick={() => setToolTab('export')}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl bg-[#14503c] hover:bg-[#19664d] border border-[#2a8668] text-white text-xs font-bold cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span className="hidden sm:inline">Lưu / Ghép PDF</span>
              <span className="sm:hidden">Xuất</span>
            </button>
          )}
        </div>
      </header>

      {/* Inline Status Banner (non-blocking) */}
      {statusMessage && (
        <div className="shrink-0 px-4 py-1.5 bg-[#16382b] border-b border-[#25604a] text-xs text-[#c7f5df] flex items-center justify-between gap-2">
          <span className="truncate">{statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage('')}
            className="text-white/70 hover:text-white px-1 cursor-pointer"
            aria-label="Ẩn thông báo"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* STAGE 1: CAMERA CAPTURE VIEWFINDER */}
      {stage === 'camera' && (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="relative flex-1 min-h-0 bg-black flex items-center justify-center overflow-hidden">
            {cameraError ? (
              <div className="max-w-md mx-auto p-6 text-center space-y-4">
                <div className="w-14 h-14 rounded-2xl bg-white/10 flex items-center justify-center mx-auto text-[#f2c14e]">
                  <Camera className="w-7 h-7" />
                </div>
                <div className="space-y-1.5">
                  <h3 className="text-base font-bold text-white">
                    Chụp bài làm từ Camera điện thoại
                  </h3>
                  <p className="text-xs text-white/75 leading-relaxed">{cameraError}</p>
                </div>
                <div className="flex flex-col gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => nativeCameraInputRef.current?.click()}
                    className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 rounded-xl bg-[#14503c] hover:bg-[#19664d] text-white text-sm font-bold cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    <span>Mở Camera điện thoại</span>
                  </button>
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => galleryInputRef.current?.click()}
                    className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-sm font-semibold cursor-pointer"
                  >
                    <ImagePlus className="w-4 h-4" />
                    <span>Chọn nhiều ảnh từ thư viện</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className={`w-full h-full object-contain ${
                    facingMode === 'user' ? '-scale-x-100' : ''
                  }`}
                />
                {/* Document Alignment Brackets Overlay */}
                <div className="pointer-events-none absolute inset-5 sm:inset-10 border border-dashed border-white/35 rounded-2xl">
                  <div className="absolute -top-0.5 -left-0.5 w-7 h-7 border-t-4 border-l-4 border-[#f2c14e] rounded-tl-xl" />
                  <div className="absolute -top-0.5 -right-0.5 w-7 h-7 border-t-4 border-r-4 border-[#f2c14e] rounded-tr-xl" />
                  <div className="absolute -bottom-0.5 -left-0.5 w-7 h-7 border-b-4 border-l-4 border-[#f2c14e] rounded-bl-xl" />
                  <div className="absolute -bottom-0.5 -right-0.5 w-7 h-7 border-b-4 border-r-4 border-[#f2c14e] rounded-br-xl" />
                </div>

                {/* Top hint pill-less text */}
                <div className="pointer-events-none absolute top-3 inset-x-4 flex items-center justify-between text-[11px] font-medium text-white/85">
                  <span className="px-2.5 py-1 rounded-lg bg-black/55 backdrop-blur-sm">
                    Canh trang giấy vào khung · Chụp liên tiếp nhiều trang
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-black/55 backdrop-blur-sm tabular-nums">
                    {pages.length}/{maxPages} trang
                  </span>
                </div>

                {/* Shutter visual flash */}
                {flashBurst && (
                  <div className="pointer-events-none absolute inset-0 bg-white/70 transition-opacity" />
                )}

                {!cameraReady && (
                  <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center gap-2 text-xs text-white/80">
                    <Loader2 className="w-6 h-6 animate-spin text-[#f2c14e]" />
                    <span>Đang khởi động camera...</span>
                  </div>
                )}
              </>
            )}

            {importing && (
              <div className="absolute inset-0 bg-black/70 flex flex-col items-center justify-center gap-2 text-xs">
                <Loader2 className="w-6 h-6 animate-spin text-[#f2c14e]" />
                <span>Đang nạp ảnh vào máy quét...</span>
              </div>
            )}
          </div>

          {/* Camera Thumb-Zone Controls */}
          <div className="shrink-0 bg-[#111916] border-t border-white/10 px-4 py-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold cursor-pointer"
              >
                <ImagePlus className="w-4 h-4 text-[#8fd3b6]" />
                <span>Chọn ảnh</span>
              </button>
              <button
                type="button"
                onClick={() => nativeCameraInputRef.current?.click()}
                className="min-h-[44px] hidden sm:inline-flex items-center gap-1.5 px-3 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold cursor-pointer"
                title="Chụp bằng app Camera gốc của máy"
              >
                <Camera className="w-4 h-4" />
                <span>Camera gốc</span>
              </button>
            </div>

            {!cameraError && (
              <button
                type="button"
                disabled={!cameraReady || pages.length >= maxPages}
                onClick={handleShutterCapture}
                aria-label="Chụp trang tài liệu"
                className="w-16 h-16 rounded-full border-4 border-white bg-[#f2c14e] hover:brightness-95 active:scale-95 disabled:opacity-40 flex items-center justify-center shadow-lg transition-transform cursor-pointer"
              >
                <div className="w-12 h-12 rounded-full border-2 border-[#17231e]/30 flex items-center justify-center text-[#17231e]">
                  <Camera className="w-6 h-6" />
                </div>
              </button>
            )}

            <div className="flex items-center gap-2">
              {!cameraError && (
                <button
                  type="button"
                  onClick={() =>
                    setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))
                  }
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-white/10 hover:bg-white/15 cursor-pointer"
                  aria-label="Đổi camera trước/sau"
                  title="Đổi camera trước/sau"
                >
                  <SwitchCamera className="w-5 h-5" />
                </button>
              )}
              {pages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setStage('studio')}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl bg-[#14503c] text-white text-xs font-bold cursor-pointer"
                >
                  <span>Xong ({pages.length})</span>
                  <Check className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* STAGE 2: STUDIO WORKSPACE (CROP, ENHANCE, TEXT, MERGE PDF) */}
      {stage === 'studio' && (
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* Center Interactive Preview Area */}
          <div className="flex-1 min-h-0 flex flex-col bg-[#0d1310] overflow-hidden">
            {!activePage ? (
              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-4">
                <ScanLine className="w-12 h-12 text-[#8fd3b6]" />
                <div className="space-y-1">
                  <p className="text-base font-bold">Chưa có trang tài liệu nào</p>
                  <p className="text-xs text-white/65">
                    Chụp bằng Camera hoặc chọn nhiều ảnh bài tập từ thiết bị để quét thành bản scan sắc nét.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setStage('camera')}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 rounded-xl bg-[#14503c] text-white text-xs font-bold cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    <span>Quét Camera</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => galleryInputRef.current?.click()}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold cursor-pointer"
                  >
                    <ImagePlus className="w-4 h-4" />
                    <span>Chọn ảnh từ máy</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Canvas Stage */}
                <div className="flex-1 min-h-0 p-2 sm:p-4 flex items-center justify-center overflow-hidden relative">
                  {toolTab === 'crop' ? (
                    <div className="relative inline-flex items-center justify-center max-w-full max-h-full shadow-2xl rounded-lg overflow-hidden border border-white/15">
                      <canvas
                        ref={baseCropCanvasRef}
                        className="block max-w-full max-h-[54vh] lg:max-h-[72vh] w-auto h-auto object-contain"
                      />
                      {/* Interactive 4-Corner / Rect SVG Overlay */}
                      <svg
                        ref={overlaySvgRef}
                        viewBox="0 0 1000 1000"
                        preserveAspectRatio="none"
                        onPointerMove={handleSvgPointerMove}
                        onPointerUp={handleSvgPointerUp}
                        onPointerCancel={handleSvgPointerUp}
                        className="absolute inset-0 w-full h-full touch-none"
                      >
                        <path
                          d={cropPathD}
                          fill="rgba(0, 0, 0, 0.56)"
                          fillRule="evenodd"
                          className="pointer-events-none"
                        />
                        {activePage.cropMode === 'quad' ? (
                          <>
                            <polygon
                              points={activePage.quad
                                .map((p) => `${p.x * 1000},${p.y * 1000}`)
                                .join(' ')}
                              fill="none"
                              stroke="#f2c14e"
                              strokeWidth="4"
                              className="pointer-events-none"
                            />
                            {activePage.quad.map((pt, idx) => (
                              <g
                                key={idx}
                                onPointerDown={(e) =>
                                  startDrag(e, {
                                    kind: 'quad',
                                    cornerIndex: idx as 0 | 1 | 2 | 3,
                                  })
                                }
                                className="cursor-grab active:cursor-grabbing"
                              >
                                <circle
                                  cx={pt.x * 1000}
                                  cy={pt.y * 1000}
                                  r={52}
                                  fill="transparent"
                                />
                                <circle
                                  cx={pt.x * 1000}
                                  cy={pt.y * 1000}
                                  r={18}
                                  fill="#14503c"
                                  stroke="#f2c14e"
                                  strokeWidth="5"
                                />
                              </g>
                            ))}
                          </>
                        ) : (
                          <>
                            <rect
                              x={activePage.rect.x * 1000}
                              y={activePage.rect.y * 1000}
                              width={activePage.rect.w * 1000}
                              height={activePage.rect.h * 1000}
                              fill="rgba(255,255,255,0.02)"
                              stroke="#f2c14e"
                              strokeWidth="4"
                              onPointerDown={(e) => {
                                const { nx, ny } = clientToNormalized(e.clientX, e.clientY);
                                startDrag(e, {
                                  kind: 'rect_move',
                                  startX: nx,
                                  startY: ny,
                                  origRect: activePage.rect,
                                });
                              }}
                              className="cursor-move"
                            />
                            {(
                              [
                                {
                                  key: 'tl' as const,
                                  x: activePage.rect.x * 1000,
                                  y: activePage.rect.y * 1000,
                                },
                                {
                                  key: 'tr' as const,
                                  x: (activePage.rect.x + activePage.rect.w) * 1000,
                                  y: activePage.rect.y * 1000,
                                },
                                {
                                  key: 'br' as const,
                                  x: (activePage.rect.x + activePage.rect.w) * 1000,
                                  y: (activePage.rect.y + activePage.rect.h) * 1000,
                                },
                                {
                                  key: 'bl' as const,
                                  x: activePage.rect.x * 1000,
                                  y: (activePage.rect.y + activePage.rect.h) * 1000,
                                },
                              ] as const
                            ).map((c) => (
                              <g
                                key={c.key}
                                onPointerDown={(e) =>
                                  startDrag(e, { kind: 'rect_corner', corner: c.key })
                                }
                                className="cursor-nwse-resize"
                              >
                                <circle cx={c.x} cy={c.y} r={52} fill="transparent" />
                                <circle
                                  cx={c.x}
                                  cy={c.y}
                                  r={17}
                                  fill="#14503c"
                                  stroke="#f2c14e"
                                  strokeWidth="5"
                                />
                              </g>
                            ))}
                          </>
                        )}
                      </svg>
                    </div>
                  ) : (
                    <div className="relative inline-flex items-center justify-center max-w-full max-h-full shadow-2xl rounded-lg overflow-hidden border border-white/15 bg-white">
                      <canvas
                        ref={resultCanvasRef}
                        className="block max-w-full max-h-[54vh] lg:max-h-[72vh] w-auto h-auto object-contain"
                      />
                      {/* Text Dragging Overlay when inside Text tab */}
                      {toolTab === 'text' && (
                        <svg
                          ref={overlaySvgRef}
                          viewBox="0 0 1000 1000"
                          preserveAspectRatio="none"
                          onPointerMove={handleSvgPointerMove}
                          onPointerUp={handleSvgPointerUp}
                          onPointerCancel={handleSvgPointerUp}
                          className="absolute inset-0 w-full h-full touch-none"
                        >
                          {activePage.annotations.map((ann) => {
                            const cx = ann.xPct * 10;
                            const cy = ann.yPct * 10;
                            const isSelected = ann.id === selectedAnnId;
                            return (
                              <g
                                key={ann.id}
                                onPointerDown={(e) => {
                                  setSelectedAnnId(ann.id);
                                  const { nx, ny } = clientToNormalized(e.clientX, e.clientY);
                                  startDrag(e, {
                                    kind: 'text',
                                    annotationId: ann.id,
                                    offsetX: nx - ann.xPct / 100,
                                    offsetY: ny - ann.yPct / 100,
                                  });
                                }}
                                className="cursor-move"
                              >
                                <rect
                                  x={Math.max(0, cx - 130)}
                                  y={Math.max(0, cy - 44)}
                                  width={260}
                                  height={88}
                                  rx={14}
                                  fill={isSelected ? 'rgba(20, 80, 60, 0.14)' : 'transparent'}
                                  stroke={isSelected ? '#14503c' : 'rgba(242, 193, 78, 0.7)'}
                                  strokeWidth={isSelected ? 4 : 2}
                                  strokeDasharray={isSelected ? undefined : '8 6'}
                                />
                              </g>
                            );
                          })}
                        </svg>
                      )}
                      {renderingPreview && (
                        <div className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-lg bg-black/70 text-[11px] font-semibold text-white flex items-center gap-1.5">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#f2c14e]" />
                          <span>Đang xử lý...</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Multi-page Thumbnail Strip + Add Page */}
                <div className="shrink-0 bg-[#121a17] border-t border-white/10 px-3 py-2 flex items-center gap-2 overflow-x-auto">
                  {pages.map((pg, idx) => {
                    const isActive = idx === activeIndex;
                    return (
                      <div
                        key={pg.id}
                        className={`shrink-0 flex items-center gap-1 rounded-xl p-1 border transition-colors ${
                          isActive
                            ? 'border-[#f2c14e] bg-[#192822]'
                            : 'border-white/10 bg-white/5 hover:bg-white/10'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setActiveIndex(idx);
                            setSelectedAnnId(null);
                          }}
                          className="min-h-[40px] flex items-center gap-2 px-1.5 cursor-pointer"
                        >
                          <img
                            src={pg.sourceUrl}
                            alt={`Trang ${idx + 1}`}
                            className="w-8 h-10 object-cover rounded border border-white/15 bg-black"
                          />
                          <div className="text-left">
                            <div className="text-[11px] font-bold text-white tabular-nums">
                              Tr.{idx + 1}
                            </div>
                            <div className="text-[10px] text-white/60">
                              {pg.filter === 'bw_crisp'
                                ? 'Đen trắng'
                                : pg.filter === 'magic_color'
                                  ? 'Tẩy nền'
                                  : pg.filter === 'grayscale_sharp'
                                    ? 'Xám'
                                    : 'Gốc'}
                            </div>
                          </div>
                        </button>
                        {isActive && (
                          <div className="flex flex-col gap-0.5 pr-0.5">
                            <div className="flex items-center gap-0.5">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => movePageOrder(idx, -1)}
                                className="p-1 rounded text-white/75 hover:text-white disabled:opacity-25 cursor-pointer"
                                title="Đưa lên trước"
                              >
                                <ArrowLeft className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === pages.length - 1}
                                onClick={() => movePageOrder(idx, 1)}
                                className="p-1 rounded text-white/75 hover:text-white disabled:opacity-25 cursor-pointer"
                                title="Đưa ra sau"
                              >
                                <ArrowRight className="w-3 h-3" />
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() => deletePageAt(idx)}
                              className="p-1 rounded text-red-300 hover:bg-red-500/20 flex items-center justify-center cursor-pointer"
                              title="Xóa trang này"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {pages.length < maxPages && (
                    <div className="shrink-0 flex items-center gap-1.5 pl-1">
                      <button
                        type="button"
                        onClick={() => setStage('camera')}
                        className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-xl border border-dashed border-[#f2c14e]/60 text-[#f2c14e] hover:bg-[#f2c14e]/10 text-xs font-bold cursor-pointer whitespace-nowrap"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        <span>+ Chụp trang</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => galleryInputRef.current?.click()}
                        className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-xl border border-dashed border-white/25 text-white/85 hover:bg-white/10 text-xs font-semibold cursor-pointer whitespace-nowrap"
                      >
                        <ImagePlus className="w-3.5 h-3.5" />
                        <span>+ Ảnh</span>
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Right/Bottom Control Drawer */}
          {activePage && (
            <aside className="shrink-0 lg:w-96 bg-[#131c18] border-t lg:border-t-0 lg:border-l border-white/10 flex flex-col max-h-[44vh] lg:max-h-none">
              {/* 4 Tool Tabs */}
              <div className="shrink-0 grid grid-cols-4 border-b border-white/10 bg-[#101815]">
                {(
                  [
                    { id: 'crop' as const, icon: Crop, label: 'Cắt & Xoay' },
                    { id: 'filter' as const, icon: Sparkles, label: 'Bộ lọc' },
                    { id: 'text' as const, icon: Type, label: 'Chèn chữ' },
                    { id: 'export' as const, icon: Layers, label: 'Xuất / PDF' },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  const active = toolTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setToolTab(t.id)}
                      className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold border-b-2 transition-colors cursor-pointer ${
                        active
                          ? 'border-[#f2c14e] text-[#f2c14e] bg-white/[0.04]'
                          : 'border-transparent text-white/65 hover:text-white'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Scrollable Tool Content */}
              <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-4">
                {toolTab === 'crop' && (
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-white/60">
                        Chế độ cắt khung
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {(
                          [
                            {
                              id: 'quad' as ScannerCropMode,
                              title: '4 góc tự do',
                              desc: 'Kéo 4 góc phẳng giấy',
                            },
                            {
                              id: 'rect' as ScannerCropMode,
                              title: 'Khung chữ nhật',
                              desc: 'Cắt theo tỉ lệ chuẩn',
                            },
                          ] as const
                        ).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() =>
                              updateActivePage((pg) => ({ ...pg, cropMode: m.id }))
                            }
                            className={`min-h-[48px] p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                              activePage.cropMode === m.id
                                ? 'border-[#f2c14e] bg-[#1b3127] text-white'
                                : 'border-white/10 bg-white/5 text-white/75 hover:bg-white/10'
                            }`}
                          >
                            <div className="text-xs font-bold">{m.title}</div>
                            <div className="text-[10px] text-white/60">{m.desc}</div>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-white/60">
                        Tỉ lệ trang đầu ra
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {ASPECT_OPTIONS.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              updateActivePage((pg) => {
                                const baseW = baseCropCanvasRef.current?.width || pg.sourceWidth;
                                const baseH = baseCropCanvasRef.current?.height || pg.sourceHeight;
                                return {
                                  ...pg,
                                  aspectPreset: opt.id,
                                  rect: clampRectWithAspect(pg.rect, opt.id, baseW, baseH),
                                };
                              })
                            }
                            className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold border cursor-pointer ${
                              activePage.aspectPreset === opt.id
                                ? 'border-[#f2c14e] bg-[#f2c14e] text-[#17231e]'
                                : 'border-white/15 bg-white/5 text-white/80 hover:bg-white/10'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-white/60">
                        Xoay &amp; Lật ảnh
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            updateActivePage((pg) => ({
                              ...pg,
                              rotation: ((pg.rotation + 270) % 360) as 0 | 90 | 180 | 270,
                            }))
                          }
                          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold cursor-pointer"
                        >
                          <RotateCcw className="w-4 h-4" />
                          <span>Xoay trái</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateActivePage((pg) => ({
                              ...pg,
                              rotation: ((pg.rotation + 90) % 360) as 0 | 90 | 180 | 270,
                            }))
                          }
                          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold cursor-pointer"
                        >
                          <RotateCw className="w-4 h-4" />
                          <span>Xoay phải</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateActivePage((pg) => ({ ...pg, flipH: !pg.flipH }))
                          }
                          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold cursor-pointer"
                        >
                          <FlipHorizontal2 className="w-4 h-4" />
                          <span>Lật ngang</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          updateActivePage((pg) => ({
                            ...pg,
                            quad: FULL_SCANNER_QUAD.map((p) => ({ ...p })) as ScannerQuad,
                            rect: { x: 0, y: 0, w: 1, h: 1 },
                          }))
                        }
                        className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold cursor-pointer"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                        <span>Lấy toàn ảnh</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateActivePage((pg) => ({
                            ...pg,
                            quad: DEFAULT_SCANNER_QUAD.map((p) => ({ ...p })) as ScannerQuad,
                            rect: { ...DEFAULT_SCANNER_RECT },
                          }))
                        }
                        className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Khung chuẩn</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setToolTab('filter')}
                      className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#14503c] hover:bg-[#19664d] text-white text-xs font-bold cursor-pointer"
                    >
                      <Check className="w-4 h-4" />
                      <span>Xem kết quả sau khi cắt</span>
                    </button>
                  </div>
                )}

                {toolTab === 'filter' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-2">
                      {FILTER_OPTIONS.map((f) => {
                        const selected = activePage.filter === f.id;
                        return (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() =>
                              updateActivePage((pg) => ({ ...pg, filter: f.id }))
                            }
                            className={`min-h-[54px] p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                              selected
                                ? 'border-[#f2c14e] bg-[#1a3328] text-white'
                                : 'border-white/10 bg-white/5 text-white/80 hover:bg-white/10'
                            }`}
                          >
                            <div className="text-xs font-bold">{f.title}</div>
                            <div className="text-[10px] text-white/60 leading-snug mt-0.5">
                              {f.subtitle}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {/* Sliders */}
                    <div className="space-y-3 rounded-xl bg-white/[0.04] border border-white/10 p-3">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-white/85 flex items-center gap-1.5">
                            <SlidersHorizontal className="w-3.5 h-3.5 text-[#f2c14e]" />
                            <span>Độ sáng</span>
                          </span>
                          <span className="font-mono text-[11px] text-white/70 tabular-nums">
                            {activePage.brightness > 0
                              ? `+${activePage.brightness}`
                              : activePage.brightness}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={-40}
                          max={40}
                          value={activePage.brightness}
                          onChange={(e) =>
                            updateActivePage((pg) => ({
                              ...pg,
                              brightness: Number(e.target.value),
                            }))
                          }
                          className="w-full accent-[#f2c14e]"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-white/85 flex items-center gap-1.5">
                            <Contrast className="w-3.5 h-3.5 text-[#f2c14e]" />
                            <span>Tương phản</span>
                          </span>
                          <span className="font-mono text-[11px] text-white/70 tabular-nums">
                            {activePage.contrast > 0
                              ? `+${activePage.contrast}`
                              : activePage.contrast}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={-30}
                          max={50}
                          value={activePage.contrast}
                          onChange={(e) =>
                            updateActivePage((pg) => ({
                              ...pg,
                              contrast: Number(e.target.value),
                            }))
                          }
                          className="w-full accent-[#f2c14e]"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-white/85">Độ sắc nét chữ</span>
                          <span className="font-mono text-[11px] text-white/70 tabular-nums">
                            {activePage.sharpen}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={activePage.sharpen}
                          onChange={(e) =>
                            updateActivePage((pg) => ({
                              ...pg,
                              sharpen: Number(e.target.value),
                            }))
                          }
                          className="w-full accent-[#f2c14e]"
                        />
                      </div>
                    </div>

                    {pages.length > 1 && (
                      <button
                        type="button"
                        onClick={applyCurrentFilterToAllPages}
                        className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-semibold cursor-pointer"
                      >
                        <Layers className="w-3.5 h-3.5 text-[#8fd3b6]" />
                        <span>Áp dụng bộ lọc này cho cả {pages.length} trang</span>
                      </button>
                    )}
                  </div>
                )}

                {toolTab === 'text' && (
                  <div className="space-y-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-white/75">
                        Chèn chữ lên trang {activeIndex + 1} (kéo trên ảnh để đổi vị trí)
                      </span>
                      <button
                        type="button"
                        onClick={() => handleAddAnnotation('Họ tên: ')}
                        className="min-h-[40px] inline-flex items-center gap-1 px-3 rounded-xl bg-[#f2c14e] text-[#17231e] text-xs font-bold cursor-pointer shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Thêm chữ</span>
                      </button>
                    </div>

                    {/* Quick Snippets */}
                    <div className="flex flex-wrap gap-1.5">
                      {TEXT_SNIPPETS.map((sn) => (
                        <button
                          key={sn}
                          type="button"
                          onClick={() => handleAddAnnotation(sn)}
                          className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-medium text-white/85 cursor-pointer"
                        >
                          + {sn.trim()}
                        </button>
                      ))}
                    </div>

                    {activePage.annotations.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {activePage.annotations.map((ann, i) => (
                          <button
                            key={ann.id}
                            type="button"
                            onClick={() => setSelectedAnnId(ann.id)}
                            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border cursor-pointer max-w-[160px] truncate ${
                              ann.id === selectedAnnId
                                ? 'border-[#f2c14e] bg-[#1b3127] text-white'
                                : 'border-white/10 bg-white/5 text-white/75'
                            }`}
                          >
                            {i + 1}. {ann.text.trim() || '(Chữ trống)'}
                          </button>
                        ))}
                      </div>
                    )}

                    {selectedAnnotation ? (
                      <div className="rounded-xl bg-white/[0.04] border border-white/10 p-3 space-y-3">
                        <textarea
                          rows={2}
                          value={selectedAnnotation.text}
                          onChange={(e) =>
                            updateSelectedAnnotation({ text: e.target.value })
                          }
                          placeholder="Nhập nội dung chữ cần chèn..."
                          className="w-full px-3 py-2 rounded-lg bg-[#0c120f] border border-white/15 text-xs text-white focus:outline-none focus:ring-2 focus:ring-[#f2c14e]"
                        />

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1">
                            {(
                              [
                                { id: 'sm' as const, label: 'Nhỏ' },
                                { id: 'md' as const, label: 'Vừa' },
                                { id: 'lg' as const, label: 'Lớn' },
                              ] as const
                            ).map((sz) => (
                              <button
                                key={sz.id}
                                type="button"
                                onClick={() =>
                                  updateSelectedAnnotation({ fontSize: sz.id })
                                }
                                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer ${
                                  selectedAnnotation.fontSize === sz.id
                                    ? 'border-[#f2c14e] bg-[#f2c14e] text-[#17231e]'
                                    : 'border-white/15 bg-white/5 text-white/80'
                                }`}
                              >
                                {sz.label}
                              </button>
                            ))}
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              updateSelectedAnnotation({
                                bold: !selectedAnnotation.bold,
                              })
                            }
                            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer ${
                              selectedAnnotation.bold
                                ? 'border-[#f2c14e] bg-[#1a3328] text-[#f2c14e]'
                                : 'border-white/15 bg-white/5 text-white/75'
                            }`}
                          >
                            Đậm (B)
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {TEXT_COLORS.map((c) => (
                              <button
                                key={c.value}
                                type="button"
                                onClick={() =>
                                  updateSelectedAnnotation({ color: c.value })
                                }
                                title={c.label}
                                className={`w-7 h-7 rounded-full ${c.dotClass} ${
                                  selectedAnnotation.color === c.value
                                    ? 'ring-2 ring-[#f2c14e] ring-offset-2 ring-offset-[#131c18]'
                                    : ''
                                } cursor-pointer`}
                              />
                            ))}
                          </div>

                          <div className="flex items-center gap-1">
                            {(
                              [
                                { id: 'white' as const, label: 'Nền trắng' },
                                { id: 'dark' as const, label: 'Nền tối' },
                                { id: 'none' as const, label: 'Trong' },
                              ] as const
                            ).map((bg) => (
                              <button
                                key={bg.id}
                                type="button"
                                onClick={() =>
                                  updateSelectedAnnotation({ boxBg: bg.id })
                                }
                                className={`px-2 py-1 rounded-lg text-[10px] font-semibold border cursor-pointer ${
                                  selectedAnnotation.boxBg === bg.id
                                    ? 'border-[#f2c14e] bg-[#1a3328] text-white'
                                    : 'border-white/10 bg-white/5 text-white/70'
                                }`}
                              >
                                {bg.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={handleDeleteSelectedAnnotation}
                          className="w-full min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-400/30 text-red-300 hover:bg-red-500/15 text-xs font-semibold cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Xóa dòng chữ này</span>
                        </button>
                      </div>
                    ) : (
                      <div className="p-4 rounded-xl border border-dashed border-white/15 text-center text-xs text-white/60">
                        Bấm &ldquo;+ Thêm chữ&rdquo; hoặc chọn mẫu gợi ý phía trên để chèn Họ tên, Lớp, Số câu lên bài scan.
                      </div>
                    )}
                  </div>
                )}

                {toolTab === 'export' && (
                  <div className="space-y-4">
                    {/* Attach back to Exam CTA (if launched from submission card) */}
                    {submitMode === 'essay_images' && onAttachImages && (
                      <div className="rounded-xl bg-[#16382b] border border-[#2a7357] p-3 space-y-2">
                        <div className="text-xs font-bold text-[#c7f5df]">
                          Nộp trực tiếp vào bài thi tự luận
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(exportBusy)}
                          onClick={() => void handleAttachImagesToExam()}
                          className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#f2c14e] hover:brightness-95 disabled:opacity-50 text-[#17231e] text-xs font-extrabold cursor-pointer"
                        >
                          {exportBusy === 'attach-images' ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Send className="w-4 h-4" />
                          )}
                          <span>Dùng {pages.length} ảnh đã quét để nộp bài</span>
                        </button>
                      </div>
                    )}

                    {submitMode === 'question_attachment' && (
                      <div className="rounded-xl bg-[#16382b] border border-[#2a7357] p-3 space-y-2.5">
                        <div className="text-xs font-bold text-[#c7f5df]">
                          Đính kèm bài làm vào câu hỏi
                        </div>
                        {onAttachPdf && (
                          <button
                            type="button"
                            disabled={Boolean(exportBusy)}
                            onClick={() => void handleAttachMergedPdfToQuestion()}
                            className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#f2c14e] hover:brightness-95 disabled:opacity-50 text-[#17231e] text-xs font-extrabold cursor-pointer"
                          >
                            {exportBusy === 'attach-pdf' ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <FilePlus2 className="w-4 h-4" />
                            )}
                            <span>
                              Ghép {pages.length} trang thành 1 PDF &amp; Nộp (≤ 2 MB)
                            </span>
                          </button>
                        )}
                        {onAttachImages && pages.length <= 4 && (
                          <button
                            type="button"
                            disabled={Boolean(exportBusy)}
                            onClick={() => void handleAttachImagesToExam()}
                            className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-white/15 hover:bg-white/20 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                          >
                            {exportBusy === 'attach-images' ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Send className="w-4 h-4" />
                            )}
                            <span>Hoặc đính kèm {pages.length} ảnh scan rời</span>
                          </button>
                        )}
                      </div>
                    )}

                    {/* Merge PDF & Download */}
                    <div className="rounded-xl bg-white/[0.04] border border-white/10 p-3 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white flex items-center gap-1.5">
                          <FileText className="w-4 h-4 text-[#f2c14e]" />
                          <span>Ghép {pages.length} ảnh thành 1 file PDF</span>
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="scanner-pdf-filename"
                          className="block text-[11px] text-white/65"
                        >
                          Tên file PDF
                        </label>
                        <input
                          id="scanner-pdf-filename"
                          type="text"
                          value={pdfFileName}
                          onChange={(e) => setPdfFileName(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-[#0c120f] border border-white/15 text-xs text-white focus:outline-none focus:ring-2 focus:ring-[#f2c14e]"
                        />
                      </div>

                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'compact' as const, label: 'Gọn nhẹ ≤2MB' },
                            { id: 'standard' as const, label: 'Chuẩn nét' },
                            { id: 'hd' as const, label: 'Nét cao' },
                          ] as const
                        ).map((q) => (
                          <button
                            key={q.id}
                            type="button"
                            onClick={() => setPdfCompression(q.id)}
                            className={`min-h-[38px] px-2 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                              pdfCompression === q.id
                                ? 'border-[#f2c14e] bg-[#1a3328] text-[#f2c14e]'
                                : 'border-white/10 bg-white/5 text-white/75'
                            }`}
                          >
                            {q.label}
                          </button>
                        ))}
                      </div>

                      <button
                        type="button"
                        disabled={Boolean(exportBusy)}
                        onClick={() => void handleDownloadMergedPdf()}
                        className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#14503c] hover:bg-[#19664d] disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                      >
                        {exportBusy === 'pdf-download' ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Download className="w-4 h-4" />
                        )}
                        <span>Tải về 1 file PDF ({pages.length} trang)</span>
                      </button>
                    </div>

                    {/* Save Individual Page Image */}
                    <div className="rounded-xl bg-white/[0.04] border border-white/10 p-3 space-y-2">
                      <div className="text-xs font-bold text-white flex items-center gap-1.5">
                        <ImageDown className="w-4 h-4 text-[#8fd3b6]" />
                        <span>Lưu ảnh Trang {activeIndex + 1}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={Boolean(exportBusy)}
                          onClick={() => void handleSaveCurrentImage('jpeg')}
                          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-bold cursor-pointer"
                        >
                          {exportBusy === 'img-jpeg' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                          <span>Lưu JPG (Nhẹ)</span>
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(exportBusy)}
                          onClick={() => void handleSaveCurrentImage('png')}
                          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-bold cursor-pointer"
                        >
                          {exportBusy === 'img-png' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                          <span>Lưu PNG (Nét)</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Persistent Sticky Bottom Action CTA on Mobile/Desktop */}
              <div className="shrink-0 p-3 border-t border-white/10 bg-[#101815] flex items-center gap-2">
                {submitMode === 'essay_images' && onAttachImages ? (
                  <button
                    type="button"
                    disabled={Boolean(exportBusy)}
                    onClick={() => void handleAttachImagesToExam()}
                    className="flex-1 min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#f2c14e] hover:brightness-95 disabled:opacity-50 text-[#17231e] text-xs font-extrabold cursor-pointer"
                  >
                    {exportBusy === 'attach-images' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                    <span>Dùng {pages.length} ảnh để nộp bài</span>
                  </button>
                ) : submitMode === 'question_attachment' && onAttachPdf ? (
                  <button
                    type="button"
                    disabled={Boolean(exportBusy)}
                    onClick={() => void handleAttachMergedPdfToQuestion()}
                    className="flex-1 min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#f2c14e] hover:brightness-95 disabled:opacity-50 text-[#17231e] text-xs font-extrabold cursor-pointer"
                  >
                    {exportBusy === 'attach-pdf' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <FilePlus2 className="w-4 h-4" />
                    )}
                    <span>Ghép PDF ({pages.length} tr) &amp; Đính kèm</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(exportBusy)}
                    onClick={() => void handleDownloadMergedPdf()}
                    className="flex-1 min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#f2c14e] hover:brightness-95 disabled:opacity-50 text-[#17231e] text-xs font-extrabold cursor-pointer"
                  >
                    {exportBusy === 'pdf-download' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Download className="w-4 h-4" />
                    )}
                    <span>Ghép &amp; Tải 1 file PDF ({pages.length})</span>
                  </button>
                )}

                {toolTab !== 'export' && (
                  <button
                    type="button"
                    onClick={() => setToolTab('export')}
                    className="min-h-[46px] px-3 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-semibold text-white/85 flex items-center gap-1 cursor-pointer shrink-0"
                    title="Tùy chọn xuất ảnh / PDF"
                  >
                    <ChevronDown className="w-4 h-4 rotate-180" />
                    <span>Thêm</span>
                  </button>
                )}
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
