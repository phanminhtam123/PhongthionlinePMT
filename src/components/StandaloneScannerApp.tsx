import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  Copy,
  Crop,
  Download,
  Eye,
  FileText,
  FlipHorizontal2,
  FlipVertical2,
  Home,
  ImageDown,
  ImagePlus,
  Loader2,
  Maximize2,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Send,
  Share2,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  SwitchCamera,
  Trash2,
  Type,
  Upload,
  WifiOff,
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
  formatScannerBytes,
  FULL_SCANNER_QUAD,
  loadScannerHtmlImage,
  renderRotatedBaseCanvas,
  renderScannerPageCanvas,
  triggerSmartImageDownload,
  triggerStandalonePdfDownload,
  type ScannerAspectPreset,
  type ScannerFilterMode,
  type ScannerPageDraft,
  type ScannerPdfCompression,
  type ScannerQuad,
  type ScannerRect,
  type ScannerTextAnnotation,
} from '../lib/documentScanner';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

type AppStage = 'welcome' | 'camera' | 'studio';
type ToolTab = 'crop' | 'filter' | 'text' | 'export';
type ImageExportFormat = 'jpeg' | 'png' | 'webp';

const ASPECT_OPTIONS: { id: ScannerAspectPreset; label: string }[] = [
  { id: 'free', label: 'Tự do' },
  { id: 'a4_portrait', label: 'A4 dọc' },
  { id: 'a4_landscape', label: 'A4 ngang' },
  { id: '3:4', label: '3:4' },
  { id: '4:3', label: '4:3' },
  { id: '1:1', label: '1:1' },
  { id: '16:9', label: '16:9' },
];

const FILTER_OPTIONS: { id: ScannerFilterMode; label: string; hint: string }[] = [
  { id: 'magic_color', label: 'Tẩy nền màu', hint: 'Giữ nét mực xanh/đỏ' },
  { id: 'bw_crisp', label: 'Trắng đen nét', hint: 'Nhẹ dung lượng nhất' },
  { id: 'grayscale_sharp', label: 'Xám rõ chữ', hint: 'Đều sáng, dịu mắt' },
  { id: 'original', label: 'Ảnh gốc', hint: 'Chỉnh màu tự do' },
];

const TEXT_COLORS: { hex: ScannerTextAnnotation['color']; label: string }[] = [
  { hex: '#111827', label: 'Đen' },
  { hex: '#1d4ed8', label: 'Xanh' },
  { hex: '#b91c1c', label: 'Đỏ' },
  { hex: '#ffffff', label: 'Trắng' },
];

const PDF_PRESETS: { id: ScannerPdfCompression; label: string; hint: string }[] = [
  { id: 'compact', label: 'Gọn nhẹ ≤ 2 MB', hint: 'Dễ nộp bài / gửi Zalo' },
  { id: 'standard', label: 'Chuẩn nét', hint: 'Cân bằng chữ & dung lượng' },
  { id: 'hd', label: 'Nét cao', hint: 'Lưu trữ & in ấn rõ nét' },
];

function getInitialStage(): AppStage {
  if (typeof window === 'undefined') return 'welcome';
  const mode = new URLSearchParams(window.location.search).get('mode');
  if (mode === 'camera') return 'camera';
  return 'welcome';
}

interface EmbedConfig {
  enabled: boolean;
  targetOrigin: string;
  customTitle: string;
  defaultFileName: string;
}

function getEmbedConfig(): EmbedConfig {
  if (typeof window === 'undefined') {
    return { enabled: false, targetOrigin: '', customTitle: '', defaultFileName: '' };
  }
  const params = new URLSearchParams(window.location.search);
  const enabled = params.get('embed') === '1' || params.get('embed') === 'true';
  let targetOrigin = '';
  const rawOrigin = (params.get('parentOrigin') || '').trim();
  if (rawOrigin) {
    try {
      const parsed = new URL(rawOrigin);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        targetOrigin = parsed.origin;
      }
    } catch {
      targetOrigin = '';
    }
  }
  if (!targetOrigin && document.referrer) {
    try {
      const refUrl = new URL(document.referrer);
      if (refUrl.protocol === 'https:' || refUrl.protocol === 'http:') {
        targetOrigin = refUrl.origin;
      }
    } catch {
      targetOrigin = '';
    }
  }
  const customTitle = (params.get('title') || '').trim().slice(0, 80);
  const defaultFileName = (params.get('filename') || '').trim().slice(0, 120);
  return { enabled, targetOrigin, customTitle, defaultFileName };
}

export default function StandaloneScannerApp() {
  const isOnline = useOnlineStatus();
  const embedConfig = useMemo(() => getEmbedConfig(), []);
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isAndroid,
    isInAppBrowser,
    install,
  } = usePWAInstall();

  const [stage, setStage] = useState<AppStage>(() => getInitialStage());
  const [toolTab, setToolTab] = useState<ToolTab>('filter');
  const [pages, setPages] = useState<ScannerPageDraft[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');

  // Camera state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState('');
  const [cameraStarting, setCameraStarting] = useState(false);
  const [captureFlash, setCaptureFlash] = useState(false);

  // Inputs
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const nativeCamRef = useRef<HTMLInputElement | null>(null);

  // Preview rendering
  const [previewUrl, setPreviewUrl] = useState('');
  const [previewInfo, setPreviewInfo] = useState<{
    width: number;
    height: number;
    approxBytes: number;
  } | null>(null);
  const [isRenderingPreview, setIsRenderingPreview] = useState(false);
  const [compareOriginal, setCompareOriginal] = useState(false);

  // Crop base image
  const [cropBaseUrl, setCropBaseUrl] = useState('');
  const [cropBaseDims, setCropBaseDims] = useState<{ width: number; height: number }>({
    width: 1000,
    height: 1400,
  });
  const cropStageRef = useRef<HTMLDivElement | null>(null);
  const dragCornerRef = useRef<{
    kind: 'quad' | 'rect';
    handle: number | 'tl' | 'tr' | 'br' | 'bl' | 'move';
    startX: number;
    startY: number;
    origRect?: ScannerRect;
  } | null>(null);

  // Text annotations
  const [selectedAnnId, setSelectedAnnId] = useState('');
  const [newAnnText, setNewAnnText] = useState('');
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const dragAnnRef = useRef<{ id: string } | null>(null);

  // Export state
  const [imageFormat, setImageFormat] = useState<ImageExportFormat>('jpeg');
  const [pdfFileName, setPdfFileName] = useState(
    () => embedConfig.defaultFileName || 'Ban-scan-tai-lieu.pdf',
  );
  const [pdfCompression, setPdfCompression] = useState<ScannerPdfCompression>('standard');

  // Track object URLs created for page sources so we can cleanly revoke on delete/unmount
  const trackedUrlsRef = useRef<Set<string>>(new Set());

  const notify = useCallback((msg: string) => {
    setStatusMessage(msg);
  }, []);

  useEffect(() => {
    if (!statusMessage) return;
    const t = window.setTimeout(() => setStatusMessage(''), 4200);
    return () => window.clearTimeout(t);
  }, [statusMessage]);

  useEffect(() => {
    const urls = trackedUrlsRef.current;
    return () => {
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls.clear();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  useEffect(() => {
    return () => {
      if (cropBaseUrl) URL.revokeObjectURL(cropBaseUrl);
    };
  }, [cropBaseUrl]);

  const activeIndex = useMemo(() => {
    const idx = pages.findIndex((p) => p.id === activeId);
    return idx >= 0 ? idx : 0;
  }, [pages, activeId]);

  const activePage = pages[activeIndex] ?? null;

  const updateActivePage = useCallback(
    (updater: (prev: ScannerPageDraft) => ScannerPageDraft) => {
      if (!activePage) return;
      const targetId = activePage.id;
      setPages((prev) => prev.map((p) => (p.id === targetId ? updater(p) : p)));
    },
    [activePage],
  );

  // Stop camera helper
  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  // Start camera when entering camera stage
  useEffect(() => {
    if (stage !== 'camera') {
      stopCamera();
      return;
    }
    let cancelled = false;
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Thiết bị không hỗ trợ camera trực tiếp. Hãy dùng nút "Chụp bằng Camera máy" bên dưới.');
        return;
      }
      setCameraStarting(true);
      setCameraError('');
      try {
        stopCamera();
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch {
        if (!cancelled) {
          setCameraError(
            'Chưa được cấp quyền camera. Bạn có thể cấp quyền trên trình duyệt hoặc dùng nút "Chụp bằng Camera máy".',
          );
        }
      } finally {
        if (!cancelled) setCameraStarting(false);
      }
    };
    void start();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [stage, facingMode, stopCamera]);

  // Add image files/blobs
  const ingestFiles = useCallback(
    async (fileList: File[] | Blob[], openStudioAfter = true) => {
      if (!fileList.length) return;
      setIsBusy(true);
      setBusyLabel('Đang nạp ảnh...');
      try {
        const added: ScannerPageDraft[] = [];
        for (let i = 0; i < fileList.length; i++) {
          const item = fileList[i];
          if (item.type && !item.type.startsWith('image/')) continue;
          const rawName =
            item instanceof File && item.name
              ? item.name
              : `Trang-${pages.length + added.length + 1}`;
          const draft = await createScannerDraftFromFile(item, rawName, {
            filter: 'magic_color',
            cropMode: 'quad',
          });
          trackedUrlsRef.current.add(draft.sourceUrl);
          added.push(draft);
        }
        if (!added.length) {
          notify('Không có tệp ảnh hợp lệ (JPG, PNG, WebP...).');
          return;
        }
        setPages((prev) => [...prev, ...added]);
        setActiveId(added[added.length - 1].id);
        if (openStudioAfter) {
          setStage('studio');
        }
        notify(`Đã thêm ${added.length} trang ảnh.`);
      } catch (err) {
        notify((err as Error)?.message || 'Không thể đọc tệp ảnh.');
      } finally {
        setIsBusy(false);
        setBusyLabel('');
      }
    },
    [notify, pages.length],
  );

  // PC Paste (Ctrl+V) support
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      const imgs: Blob[] = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const blob = items[i].getAsFile();
          if (blob) imgs.push(blob);
        }
      }
      if (imgs.length > 0) {
        e.preventDefault();
        void ingestFiles(imgs, true);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [ingestFiles]);

  // Global drag & drop handlers
  const handleDragOver = (e: ReactDragEvent) => {
    e.preventDefault();
    if (!isDraggingFiles) setIsDraggingFiles(true);
  };
  const handleDragLeave = (e: ReactDragEvent) => {
    if (e.currentTarget === e.target) {
      setIsDraggingFiles(false);
    }
  };
  const handleDrop = (e: ReactDragEvent) => {
    e.preventDefault();
    setIsDraggingFiles(false);
    const files = Array.from(e.dataTransfer?.files || []).filter((f) =>
      f.type.startsWith('image/'),
    );
    if (files.length > 0) {
      void ingestFiles(files, true);
    }
  };

  // Capture frame from live WebRTC camera
  const handleShutter = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      notify('Camera chưa sẵn sàng, vui lòng thử lại sau giây lát.');
      return;
    }
    setCaptureFlash(true);
    window.setTimeout(() => setCaptureFlash(false), 180);

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d')!;
    if (facingMode === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    try {
      const blob = await canvasToTypedBlob(canvas, 'image/jpeg', 0.92);
      const draft = await createScannerDraftFromFile(blob, `Chup-${pages.length + 1}.jpg`, {
        filter: 'magic_color',
        cropMode: 'quad',
      });
      trackedUrlsRef.current.add(draft.sourceUrl);
      setPages((prev) => [...prev, draft]);
      setActiveId(draft.id);
      notify(`Đã chụp trang ${pages.length + 1}. Bấm "Chỉnh & Xuất" khi chụp xong.`);
    } catch (err) {
      notify((err as Error)?.message || 'Chụp ảnh thất bại.');
    }
  }, [facingMode, notify, pages.length]);

  // Render rotated base image for Crop mode
  useEffect(() => {
    if (stage !== 'studio' || !activePage || toolTab !== 'crop') return;
    let cancelled = false;
    const run = async () => {
      try {
        const img = await loadScannerHtmlImage(activePage.sourceUrl);
        if (cancelled) return;
        const base = renderRotatedBaseCanvas(
          img,
          activePage.rotation,
          activePage.flipH,
          1400,
          Boolean(activePage.flipV),
        );
        const blob = await canvasToTypedBlob(base, 'image/jpeg', 0.85);
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        setCropBaseDims({ width: base.width, height: base.height });
        setCropBaseUrl(url);
      } catch {
        // Ignore transient errors while switching pages
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [
    stage,
    toolTab,
    activePage?.id,
    activePage?.sourceUrl,
    activePage?.rotation,
    activePage?.flipH,
    activePage?.flipV,
  ]);

  // Render enhanced preview canvas when outside crop mode
  useEffect(() => {
    if (stage !== 'studio' || !activePage || toolTab === 'crop') return;
    let cancelled = false;
    setIsRenderingPreview(true);
    const timer = window.setTimeout(async () => {
      try {
        const pageToRender: ScannerPageDraft = compareOriginal
          ? {
              ...activePage,
              filter: 'original',
              brightness: 0,
              contrast: 0,
              saturation: 0,
              warmth: 0,
              sharpen: 0,
            }
          : activePage;
        const canvas = await renderScannerPageCanvas(pageToRender, {
          maxDim: 1200,
          includeAnnotations: toolTab !== 'text',
        });
        if (cancelled) return;
        const mime =
          imageFormat === 'png'
            ? 'image/png'
            : imageFormat === 'webp'
              ? 'image/webp'
              : 'image/jpeg';
        const q = activePage.filter === 'bw_crisp' ? 0.78 : 0.86;
        const blob = await canvasToTypedBlob(canvas, mime, q);
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        setPreviewUrl(url);
        setPreviewInfo({
          width: canvas.width,
          height: canvas.height,
          approxBytes: blob.size,
        });
      } catch {
        // Ignore transient errors
      } finally {
        if (!cancelled) setIsRenderingPreview(false);
      }
    }, 90);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    stage,
    toolTab,
    compareOriginal,
    imageFormat,
    activePage,
  ]);

  // Page management helpers
  const movePage = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= pages.length) return;
    setPages((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const duplicatePage = (page: ScannerPageDraft) => {
    const clone: ScannerPageDraft = {
      ...page,
      id: createScannerId('pg'),
      name: `${page.name}-copy`,
      quad: page.quad.map((p) => ({ ...p })) as ScannerQuad,
      rect: { ...page.rect },
      annotations: page.annotations.map((a) => ({ ...a, id: createScannerId('tx') })),
    };
    setPages((prev) => [...prev, clone]);
    setActiveId(clone.id);
    notify('Đã nhân bản trang hiện tại.');
  };

  const deletePage = (id: string) => {
    setPages((prev) => {
      const target = prev.find((p) => p.id === id);
      const remaining = prev.filter((p) => p.id !== id);
      if (target && !remaining.some((p) => p.sourceUrl === target.sourceUrl)) {
        URL.revokeObjectURL(target.sourceUrl);
        trackedUrlsRef.current.delete(target.sourceUrl);
      }
      if (activeId === id) {
        setActiveId(remaining[0]?.id || '');
      }
      if (remaining.length === 0) {
        setStage('welcome');
      }
      return remaining;
    });
  };

  const applyFilterToAll = () => {
    if (!activePage) return;
    setPages((prev) =>
      prev.map((p) => ({
        ...p,
        filter: activePage.filter,
        brightness: activePage.brightness,
        contrast: activePage.contrast,
        saturation: activePage.saturation ?? 0,
        warmth: activePage.warmth ?? 0,
        sharpen: activePage.sharpen,
      })),
    );
    notify(`Đã áp dụng bộ lọc & màu cho cả ${pages.length} trang.`);
  };

  // Crop pointer drag handlers
  const handleCropPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragCornerRef.current;
    const container = cropStageRef.current;
    if (!drag || !container || !activePage) return;
    const rect = container.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));

    if (drag.kind === 'quad' && typeof drag.handle === 'number') {
      const idx = drag.handle;
      updateActivePage((p) => {
        const nextQuad = p.quad.map((pt, i) => (i === idx ? { x: nx, y: ny } : pt)) as ScannerQuad;
        return { ...p, quad: nextQuad };
      });
    } else if (drag.kind === 'rect' && drag.origRect) {
      const o = drag.origRect;
      const dx = nx - drag.startX;
      const dy = ny - drag.startY;
      let next: ScannerRect = { ...o };
      if (drag.handle === 'move') {
        next.x = Math.max(0, Math.min(1 - o.w, o.x + dx));
        next.y = Math.max(0, Math.min(1 - o.h, o.y + dy));
      } else if (drag.handle === 'tl') {
        next.x = Math.min(o.x + o.w - 0.12, Math.max(0, o.x + dx));
        next.y = Math.min(o.y + o.h - 0.12, Math.max(0, o.y + dy));
        next.w = o.x + o.w - next.x;
        next.h = o.y + o.h - next.y;
      } else if (drag.handle === 'tr') {
        next.y = Math.min(o.y + o.h - 0.12, Math.max(0, o.y + dy));
        next.w = Math.max(0.12, Math.min(1 - o.x, o.w + dx));
        next.h = o.y + o.h - next.y;
      } else if (drag.handle === 'br') {
        next.w = Math.max(0.12, Math.min(1 - o.x, o.w + dx));
        next.h = Math.max(0.12, Math.min(1 - o.y, o.h + dy));
      } else if (drag.handle === 'bl') {
        next.x = Math.min(o.x + o.w - 0.12, Math.max(0, o.x + dx));
        next.w = o.x + o.w - next.x;
        next.h = Math.max(0.12, Math.min(1 - o.y, o.h + dy));
      }
      const clamped = clampRectWithAspect(
        next,
        activePage.aspectPreset,
        cropBaseDims.width,
        cropBaseDims.height,
      );
      updateActivePage((p) => ({ ...p, rect: clamped }));
    }
  };

  // Text annotation drag handlers
  const handleAnnPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragAnnRef.current;
    const box = previewBoxRef.current;
    if (!drag || !box) return;
    const rect = box.getBoundingClientRect();
    const xPct = Math.max(6, Math.min(94, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100));
    const yPct = Math.max(6, Math.min(94, ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100));
    updateActivePage((p) => ({
      ...p,
      annotations: p.annotations.map((a) => (a.id === drag.id ? { ...a, xPct, yPct } : a)),
    }));
  };

  const addAnnotation = () => {
    if (!activePage) return;
    const text = newAnnText.trim() || 'Ghi chú';
    const ann: ScannerTextAnnotation = {
      id: createScannerId('tx'),
      text,
      xPct: 50,
      yPct: 16 + ((activePage.annotations.length * 10) % 60),
      fontSize: 'md',
      color: '#111827',
      boxBg: 'white',
      bold: true,
    };
    updateActivePage((p) => ({ ...p, annotations: [...p.annotations, ann] }));
    setSelectedAnnId(ann.id);
    setNewAnnText('');
  };

  const selectedAnn = activePage?.annotations.find((a) => a.id === selectedAnnId) ?? null;

  // Export actions
  const handleExportCurrentImage = async () => {
    if (!activePage) return;
    setIsBusy(true);
    setBusyLabel('Đang xuất ảnh...');
    try {
      const file = await exportScannerPageToImageFile(activePage, imageFormat, {
        maxDim: 1900,
        fileName: `scan-trang-${activeIndex + 1}`,
      });
      await triggerSmartImageDownload(file, notify);
      notify(`Đã xuất ${file.name} (${formatScannerBytes(file.size)}).`);
    } catch (err) {
      notify((err as Error)?.message || 'Không xuất được ảnh.');
    } finally {
      setIsBusy(false);
      setBusyLabel('');
    }
  };

  const handleExportAllImages = async () => {
    if (!pages.length) return;
    setIsBusy(true);
    try {
      for (let i = 0; i < pages.length; i++) {
        setBusyLabel(`Đang xuất ảnh ${i + 1}/${pages.length}...`);
        const file = await exportScannerPageToImageFile(pages[i], imageFormat, {
          maxDim: 1850,
          fileName: `scan-trang-${i + 1}`,
        });
        await triggerSmartImageDownload(file, notify);
        if (i < pages.length - 1) {
          await new Promise((r) => window.setTimeout(r, 260));
        }
      }
      notify(`Đã xuất xong ${pages.length} tệp ảnh.`);
    } catch (err) {
      notify((err as Error)?.message || 'Xuất hàng loạt thất bại.');
    } finally {
      setIsBusy(false);
      setBusyLabel('');
    }
  };

  const getHostWindow = useCallback((): Window | null => {
    if (typeof window === 'undefined') return null;
    if (window.parent && window.parent !== window) return window.parent;
    if (window.opener && !window.opener.closed) return window.opener;
    return null;
  }, []);

  const postToHost = useCallback(
    (payload: Record<string, unknown>) => {
      const host = getHostWindow();
      if (!host) return false;
      const origin = embedConfig.targetOrigin || '*';
      host.postMessage(payload, origin);
      return true;
    },
    [embedConfig.targetOrigin, getHostWindow],
  );

  useEffect(() => {
    if (!embedConfig.enabled) return;
    postToHost({ type: 'SCANPDF_READY' });
  }, [embedConfig.enabled, postToHost]);

  const handleSendCurrentImageToHost = async () => {
    if (!activePage) return;
    setIsBusy(true);
    setBusyLabel('Đang gửi ảnh về ứng dụng...');
    try {
      const file = await exportScannerPageToImageFile(activePage, imageFormat, {
        maxDim: 1900,
        fileName: `scan-trang-${activeIndex + 1}`,
      });
      const sent = postToHost({
        type: 'SCANPDF_RESULT',
        kind: 'image',
        file,
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
        pageCount: 1,
      });
      if (sent) {
        notify(`Đã gửi ${file.name} (${formatScannerBytes(file.size)}) về ứng dụng.`);
      } else {
        await triggerSmartImageDownload(file, notify);
        notify(`Không tìm thấy ứng dụng nhúng, đã tải ${file.name} về máy.`);
      }
    } catch (err) {
      notify((err as Error)?.message || 'Không gửi được ảnh.');
    } finally {
      setIsBusy(false);
      setBusyLabel('');
    }
  };

  const handleSendMergedPdfToHost = async () => {
    if (!pages.length) return;
    setIsBusy(true);
    setBusyLabel(`Đang ghép & gửi ${pages.length} trang PDF...`);
    try {
      const { file } = await buildMergedScannerPdf(
        pages,
        pdfCompression,
        pdfFileName.trim() || 'Ban-scan-tai-lieu.pdf',
      );
      const sent = postToHost({
        type: 'SCANPDF_RESULT',
        kind: 'pdf',
        file,
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
        pageCount: pages.length,
      });
      if (sent) {
        notify(`Đã gửi ${file.name} (${formatScannerBytes(file.size)}) về ứng dụng.`);
      } else {
        await triggerStandalonePdfDownload(file, notify);
        notify(`Không tìm thấy ứng dụng nhúng, đã tải ${file.name} về máy.`);
      }
    } catch (err) {
      notify((err as Error)?.message || 'Không thể ghép & gửi PDF.');
    } finally {
      setIsBusy(false);
      setBusyLabel('');
    }
  };

  const handleExportMergedPdf = async () => {
    if (!pages.length) return;
    setIsBusy(true);
    setBusyLabel(`Đang ghép ${pages.length} trang thành PDF...`);
    try {
      const { file } = await buildMergedScannerPdf(
        pages,
        pdfCompression,
        pdfFileName.trim() || 'Ban-scan-tai-lieu.pdf',
      );
      await triggerStandalonePdfDownload(file, notify);
      notify(`Đã tạo ${file.name} (${formatScannerBytes(file.size)}).`);
    } catch (err) {
      notify((err as Error)?.message || 'Không thể ghép PDF.');
    } finally {
      setIsBusy(false);
      setBusyLabel('');
    }
  };

  const handleInstallClick = async () => {
    if (isInstallable) {
      const result = await install();
      if (result === 'accepted') {
        notify('Đã cài ứng dụng "Scan Ảnh" lên thiết bị.');
        return;
      }
      if (result === 'dismissed') return;
    }
    setShowInstallModal(true);
  };

  const rotateActive = (delta: 90 | -90) => {
    updateActivePage((p) => {
      const next = (((p.rotation + delta) % 360) + 360) % 360;
      return { ...p, rotation: next as 0 | 90 | 180 | 270 };
    });
  };

  const quadPointsStr = activePage
    ? activePage.quad.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')
    : '';

  return (
    <div
      className="h-full w-full flex flex-col bg-[#0b1411] text-[#edf4f0] overflow-hidden relative"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Hidden File Pickers */}
      <input
        ref={filePickerRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          if (files.length) void ingestFiles(files, true);
        }}
      />
      <input
        ref={nativeCamRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          if (files.length) void ingestFiles(files, true);
        }}
      />

      {/* Global Drag-and-Drop Overlay (PC) */}
      {isDraggingFiles && (
        <div className="fixed inset-0 z-50 bg-[#0b1411]/88 backdrop-blur-sm border-4 border-dashed border-[#f2c14e] flex flex-col items-center justify-center gap-3 pointer-events-none">
          <Upload className="w-12 h-12 text-[#f2c14e]" />
          <p className="text-xl font-extrabold text-white">Thả ảnh vào đây để quét &amp; chỉnh sửa</p>
          <p className="text-sm text-[#b9d4c7]">Hỗ trợ JPG, PNG, WebP · Có thể thả nhiều ảnh cùng lúc</p>
        </div>
      )}

      {/* Top App Bar */}
      <header
        className="shrink-0 bg-[#101b17] border-b border-[#21352d] px-3 sm:px-5 flex items-center justify-between gap-2 z-30"
        style={{
          paddingTop: 'max(0.5rem, env(safe-area-inset-top))',
          paddingBottom: '0.5rem',
        }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {stage === 'camera' && pages.length > 0 ? (
            <button
              type="button"
              onClick={() => setStage('studio')}
              className="min-h-[40px] min-w-[40px] rounded-xl bg-[#162620] hover:bg-[#1e332b] border border-[#284238] flex items-center justify-center text-[#edf4f0] cursor-pointer shrink-0"
              aria-label="Quay lại chỉnh sửa"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          ) : (
            <img
              src="/scanner/icon.svg"
              alt="Scan Ảnh"
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg shrink-0"
            />
          )}
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-extrabold leading-tight tracking-tight truncate">
              {embedConfig.customTitle || 'Quét & Chỉnh Ảnh'}
            </h1>
            <div className="text-[11px] text-[#96b2a5] truncate font-mono flex items-center gap-1.5">
              {stage === 'studio' && activePage ? (
                <span>
                  {activeIndex + 1}/{pages.length} trang
                  {previewInfo && toolTab !== 'crop'
                    ? ` · ${previewInfo.width}×${previewInfo.height} · ~${formatScannerBytes(previewInfo.approxBytes)}`
                    : ''}
                </span>
              ) : (
                <span>ScanPDF · Ngoại tuyến</span>
              )}
              {!isOnline && (
                <span className="inline-flex items-center gap-1 text-[#f2c14e]">
                  · <WifiOff className="w-3 h-3" /> Offline
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {stage === 'camera' && pages.length > 0 && (
            <button
              type="button"
              onClick={() => setStage('studio')}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 rounded-xl bg-[#f2c14e] hover:bg-[#f6cc68] text-[#13201b] text-xs font-extrabold cursor-pointer"
            >
              <span>Chỉnh ({pages.length})</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
          {stage === 'studio' && pages.length > 0 && (
            <button
              type="button"
              onClick={() => setToolTab('export')}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 rounded-xl bg-[#14503c] hover:bg-[#19634a] border border-[#2a8265] text-white text-xs font-bold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Xuất / PDF</span>
            </button>
          )}
          {!embedConfig.enabled && !isInstalled && (
            <button
              type="button"
              onClick={handleInstallClick}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 rounded-xl bg-[#1b2d26] hover:bg-[#233a31] border border-[#f2c14e]/55 text-[#f2c14e] text-xs font-bold cursor-pointer"
              title="Cài đặt ứng dụng Quét & Chỉnh Ảnh lên điện thoại hoặc PC"
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>Cài app</span>
            </button>
          )}
          {embedConfig.enabled ? (
            <button
              type="button"
              onClick={() => postToHost({ type: 'SCANPDF_CLOSE' })}
              className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-xl bg-[#1a2923] hover:bg-[#263c33] border border-[#2d483e] text-[#dbe9e2] hover:text-white cursor-pointer"
              title="Đóng máy quét"
              aria-label="Đóng máy quét"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <a
              href="/"
              className="min-h-[38px] inline-flex items-center gap-1.5 px-2.5 rounded-xl bg-[#15231d] hover:bg-[#1e3129] border border-[#273d34] text-[#bdd4c9] hover:text-white text-xs font-semibold transition-colors"
              title="Về trang Phòng thi Toán online"
            >
              <Home className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Phòng thi</span>
            </a>
          )}
        </div>
      </header>

      {/* Transient Inline Notification */}
      {statusMessage && (
        <div className="shrink-0 px-4 py-1.5 bg-[#16382b] border-b border-[#25604a] text-xs text-[#c7f5df] flex items-center justify-between gap-2 z-20">
          <span className="truncate">{statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage('')}
            className="text-white/70 hover:text-white p-0.5 cursor-pointer"
            aria-label="Đóng thông báo"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Busy Overlay */}
      {isBusy && (
        <div className="fixed inset-0 z-50 bg-[#0b1411]/75 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="bg-[#12201b] border border-[#2b493d] rounded-2xl px-6 py-5 flex items-center gap-3 shadow-2xl">
            <Loader2 className="w-5 h-5 text-[#f2c14e] animate-spin shrink-0" />
            <span className="text-sm font-bold text-white">{busyLabel || 'Đang xử lý...'}</span>
          </div>
        </div>
      )}

      {/* STAGE 1: WELCOME / EMPTY WORKSPACE */}
      {stage === 'welcome' && (
        <main className="flex-1 overflow-y-auto scanner-scroll flex items-center justify-center px-4 py-8">
          <div className="w-full max-w-4xl grid lg:grid-cols-12 gap-6 items-center">
            <div className="lg:col-span-7 space-y-5">
              <div className="flex items-center gap-3">
                <img
                  src="/scanner/icon.svg"
                  alt="Scan Ảnh"
                  className="w-14 h-14 rounded-2xl shadow-lg"
                />
                <div>
                  <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                    Quét &amp; Chỉnh Ảnh Độc Lập
                  </h2>
                  <p className="text-sm text-[#98b6a8] mt-0.5">
                    Chạy ngay trên trình duyệt hoặc cài thành app riêng cho điện thoại &amp; PC
                  </p>
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setStage('camera')}
                  className="min-h-[64px] flex items-center gap-3.5 px-5 py-4 rounded-2xl bg-[#14503c] hover:bg-[#19634a] border border-[#2a8668] text-left transition-colors cursor-pointer"
                >
                  <div className="w-11 h-11 rounded-xl bg-[#f2c14e] text-[#13201b] flex items-center justify-center shrink-0">
                    <Camera className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="text-sm font-extrabold text-white">Mở Camera Quét</div>
                    <div className="text-xs text-[#cde8dc] mt-0.5">Chụp liên tiếp nhiều trang</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => filePickerRef.current?.click()}
                  className="min-h-[64px] flex items-center gap-3.5 px-5 py-4 rounded-2xl bg-[#15241f] hover:bg-[#1d312a] border border-[#2b443b] text-left transition-colors cursor-pointer"
                >
                  <div className="w-11 h-11 rounded-xl bg-[#20382f] text-[#f2c14e] flex items-center justify-center shrink-0">
                    <ImagePlus className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="text-sm font-extrabold text-white">Chọn Ảnh Từ Máy</div>
                    <div className="text-xs text-[#9cb9ab] mt-0.5">JPG, PNG, WebP · Nhiều file</div>
                  </div>
                </button>
              </div>

              <div className="border-t border-[#20332b] pt-4 grid sm:grid-cols-3 gap-3 text-xs text-[#a5c1b4]">
                <div>
                  <div className="font-bold text-[#edf4f0]">Cắt 4 góc &amp; Xoay</div>
                  <div className="mt-0.5 text-[#8ca89b]">Nắn phẳng giấy nghiêng, tỷ lệ A4, 4:3, 1:1</div>
                </div>
                <div>
                  <div className="font-bold text-[#edf4f0]">Lọc nét &amp; Chỉnh màu</div>
                  <div className="mt-0.5 text-[#8ca89b]">Trắng đen nhẹ máy, tẩy nền trắng, chèn chữ</div>
                </div>
                <div>
                  <div className="font-bold text-[#edf4f0]">Xuất Ảnh &amp; Ghép PDF</div>
                  <div className="mt-0.5 text-[#8ca89b]">Lưu JPG/PNG/WebP, ghép nhiều trang 1 PDF</div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-5">
              <button
                type="button"
                onClick={() => filePickerRef.current?.click()}
                className="w-full min-h-[240px] rounded-3xl border-2 border-dashed border-[#2d4a3f] hover:border-[#f2c14e]/80 bg-[#101c17] hover:bg-[#13221c] p-6 flex flex-col items-center justify-center text-center gap-3 transition-colors cursor-pointer"
              >
                <div className="w-14 h-14 rounded-2xl bg-[#182c25] text-[#f2c14e] flex items-center justify-center">
                  <Upload className="w-7 h-7" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-bold text-white">
                    Kéo &amp; thả ảnh vào đây
                  </p>
                  <p className="text-xs text-[#90ada0]">
                    Hoặc nhấn <span className="font-mono text-[#f2c14e]">Ctrl + V</span> để dán ảnh từ clipboard trên PC
                  </p>
                </div>
                {!isInstalled && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleInstallClick();
                    }}
                    className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-[#f2c14e] underline underline-offset-4 hover:text-[#f8d77d]"
                  >
                    <Monitor className="w-3.5 h-3.5" />
                    <span>Hướng dẫn cài lên màn hình chính / PC</span>
                  </span>
                )}
              </button>
            </div>
          </div>
        </main>
      )}

      {/* STAGE 2: CAMERA VIEWFINDER */}
      {stage === 'camera' && (
        <main className="flex-1 flex flex-col overflow-hidden bg-black relative">
          <div className="flex-1 relative flex items-center justify-center overflow-hidden">
            {cameraError ? (
              <div className="max-w-sm mx-auto px-6 text-center space-y-4">
                <Camera className="w-12 h-12 text-[#f2c14e] mx-auto opacity-80" />
                <p className="text-sm text-[#dbe7e1] leading-relaxed">{cameraError}</p>
                <div className="flex flex-col sm:flex-row gap-2.5 justify-center">
                  <button
                    type="button"
                    onClick={() => nativeCamRef.current?.click()}
                    className="min-h-[46px] px-4 rounded-xl bg-[#f2c14e] text-[#13201b] text-xs font-extrabold cursor-pointer"
                  >
                    Chụp bằng Camera máy
                  </button>
                  <button
                    type="button"
                    onClick={() => filePickerRef.current?.click()}
                    className="min-h-[46px] px-4 rounded-xl bg-[#182923] border border-[#2d4a3f] text-white text-xs font-bold cursor-pointer"
                  >
                    Chọn ảnh từ máy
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
                  className={`w-full h-full object-contain ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
                />
                {cameraStarting && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/50">
                    <Loader2 className="w-8 h-8 text-[#f2c14e] animate-spin" />
                  </div>
                )}
                {/* Document Guide Brackets */}
                <div className="pointer-events-none absolute inset-6 sm:inset-10 max-w-2xl max-h-[82%] m-auto">
                  <div className="absolute top-0 left-0 w-9 h-9 border-t-4 border-l-4 border-[#f2c14e] rounded-tl-xl" />
                  <div className="absolute top-0 right-0 w-9 h-9 border-t-4 border-r-4 border-[#f2c14e] rounded-tr-xl" />
                  <div className="absolute bottom-0 left-0 w-9 h-9 border-b-4 border-l-4 border-[#f2c14e] rounded-bl-xl" />
                  <div className="absolute bottom-0 right-0 w-9 h-9 border-b-4 border-r-4 border-[#f2c14e] rounded-br-xl" />
                </div>
                {captureFlash && (
                  <div className="pointer-events-none absolute inset-0 bg-white/80" />
                )}
              </>
            )}
          </div>

          {/* Camera Bottom Controls (Thumb Zone) */}
          <div
            className="shrink-0 bg-[#0d1714]/95 border-t border-[#20342c] px-4 pt-3 flex items-center justify-between max-w-3xl w-full mx-auto gap-3"
            style={{ paddingBottom: 'max(0.9rem, env(safe-area-inset-bottom))' }}
          >
            <button
              type="button"
              onClick={() => filePickerRef.current?.click()}
              className="min-h-[48px] px-3.5 rounded-xl bg-[#162620] hover:bg-[#1e332b] border border-[#294339] flex items-center gap-2 text-xs font-bold text-white cursor-pointer"
            >
              <ImagePlus className="w-4 h-4 text-[#f2c14e]" />
              <span className="hidden sm:inline">Chọn ảnh</span>
            </button>

            <button
              type="button"
              onClick={handleShutter}
              disabled={Boolean(cameraError)}
              className="w-[68px] h-[68px] rounded-full border-4 border-white bg-[#14503c] hover:bg-[#19634a] disabled:opacity-40 flex items-center justify-center active:scale-95 transition-transform cursor-pointer shadow-lg"
              aria-label="Chụp ảnh"
            >
              <div className="w-12 h-12 rounded-full bg-[#f2c14e]" />
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                className="min-h-[48px] min-w-[48px] rounded-xl bg-[#162620] hover:bg-[#1e332b] border border-[#294339] flex items-center justify-center text-white cursor-pointer"
                aria-label="Đổi camera trước/sau"
              >
                <SwitchCamera className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={() => nativeCamRef.current?.click()}
                className="min-h-[48px] min-w-[48px] rounded-xl bg-[#162620] hover:bg-[#1e332b] border border-[#294339] flex items-center justify-center text-[#9fd1bb] cursor-pointer sm:hidden"
                aria-label="Camera mặc định"
                title="Mở camera mặc định"
              >
                <Camera className="w-5 h-5" />
              </button>
            </div>
          </div>
        </main>
      )}

      {/* STAGE 3: STUDIO EDITOR */}
      {stage === 'studio' && activePage && (
        <main className="flex-1 flex flex-col lg:flex-row overflow-hidden">
          {/* Page Thumbnail Rail (Vertical on Desktop) */}
          <aside className="hidden lg:flex lg:flex-col w-[144px] shrink-0 bg-[#0e1814] border-r border-[#20332b] p-2.5 gap-2 overflow-y-auto scanner-scroll">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setStage('camera')}
                className="min-h-[38px] rounded-lg bg-[#14503c] hover:bg-[#19634a] text-white flex items-center justify-center cursor-pointer"
                title="Chụp thêm bằng camera"
              >
                <Camera className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => filePickerRef.current?.click()}
                className="min-h-[38px] rounded-lg bg-[#182923] hover:bg-[#21362e] border border-[#2b453b] text-[#f2c14e] flex items-center justify-center cursor-pointer"
                title="Thêm ảnh từ máy"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 pt-1">
              {pages.map((pg, idx) => {
                const selected = pg.id === activePage.id;
                return (
                  <div
                    key={pg.id}
                    className={`rounded-xl overflow-hidden border transition-colors ${
                      selected
                        ? 'border-[#f2c14e] bg-[#172822]'
                        : 'border-[#21362e] bg-[#111e19] hover:border-[#345448]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveId(pg.id)}
                      className="w-full block relative cursor-pointer"
                    >
                      <img
                        src={pg.sourceUrl}
                        alt={pg.name}
                        className="w-full h-24 object-cover"
                      />
                      <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/70 text-[10px] font-mono font-bold text-white">
                        {idx + 1}
                      </span>
                    </button>
                    <div className="flex items-center justify-between px-1 py-1 bg-[#0d1613]">
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => movePage(idx, -1)}
                          disabled={idx === 0}
                          className="p-1 text-[#95b3a5] hover:text-white disabled:opacity-25 cursor-pointer"
                          title="Lên trên"
                        >
                          <ArrowLeft className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => movePage(idx, 1)}
                          disabled={idx === pages.length - 1}
                          className="p-1 text-[#95b3a5] hover:text-white disabled:opacity-25 cursor-pointer"
                          title="Xuống dưới"
                        >
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => duplicatePage(pg)}
                          className="p-1 text-[#95b3a5] hover:text-[#f2c14e] cursor-pointer"
                          title="Nhân bản trang"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => deletePage(pg.id)}
                          className="p-1 text-[#95b3a5] hover:text-red-400 cursor-pointer"
                          title="Xóa trang"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>

          {/* Center Preview / Crop Stage */}
          <section className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#08100d] relative">
            <div className="flex-1 min-h-0 flex items-center justify-center p-3 sm:p-5 overflow-hidden relative">
              {toolTab === 'crop' && cropBaseUrl ? (
                <div
                  ref={cropStageRef}
                  className="relative select-none touch-none max-w-full max-h-full flex items-center justify-center"
                  onPointerMove={handleCropPointerMove}
                  onPointerUp={() => {
                    dragCornerRef.current = null;
                  }}
                  onPointerCancel={() => {
                    dragCornerRef.current = null;
                  }}
                >
                  <img
                    src={cropBaseUrl}
                    alt="Cắt ảnh"
                    draggable={false}
                    className="max-w-full max-h-[calc(100vh-22rem)] lg:max-h-[calc(100vh-7.5rem)] w-auto h-auto object-contain rounded shadow-2xl pointer-events-none"
                  />

                  {activePage.cropMode === 'quad' ? (
                    <>
                      <svg
                        viewBox="0 0 100 100"
                        preserveAspectRatio="none"
                        className="absolute inset-0 w-full h-full pointer-events-none"
                      >
                        <polygon
                          points={quadPointsStr}
                          fill="rgba(242,193,78,0.14)"
                          stroke="#f2c14e"
                          strokeWidth="0.7"
                        />
                      </svg>
                      {activePage.quad.map((pt, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onPointerDown={(e) => {
                            e.currentTarget.setPointerCapture(e.pointerId);
                            dragCornerRef.current = {
                              kind: 'quad',
                              handle: idx,
                              startX: pt.x,
                              startY: pt.y,
                            };
                          }}
                          className="absolute -translate-x-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center touch-none cursor-grab active:cursor-grabbing"
                          style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%` }}
                          aria-label={`Kéo góc ${idx + 1}`}
                        >
                          <span className="w-5 h-5 rounded-full bg-[#f2c14e] border-2 border-[#0b1411] shadow-lg" />
                        </button>
                      ))}
                    </>
                  ) : (
                    <div
                      className="absolute border-2 border-[#f2c14e] bg-[#f2c14e]/10 touch-none cursor-move"
                      style={{
                        left: `${activePage.rect.x * 100}%`,
                        top: `${activePage.rect.y * 100}%`,
                        width: `${activePage.rect.w * 100}%`,
                        height: `${activePage.rect.h * 100}%`,
                      }}
                      onPointerDown={(e) => {
                        const container = cropStageRef.current;
                        if (!container) return;
                        const cr = container.getBoundingClientRect();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        dragCornerRef.current = {
                          kind: 'rect',
                          handle: 'move',
                          startX: (e.clientX - cr.left) / Math.max(1, cr.width),
                          startY: (e.clientY - cr.top) / Math.max(1, cr.height),
                          origRect: { ...activePage.rect },
                        };
                      }}
                    >
                      {(['tl', 'tr', 'br', 'bl'] as const).map((corner) => (
                        <button
                          key={corner}
                          type="button"
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            const container = cropStageRef.current;
                            if (!container) return;
                            const cr = container.getBoundingClientRect();
                            e.currentTarget.setPointerCapture(e.pointerId);
                            dragCornerRef.current = {
                              kind: 'rect',
                              handle: corner,
                              startX: (e.clientX - cr.left) / Math.max(1, cr.width),
                              startY: (e.clientY - cr.top) / Math.max(1, cr.height),
                              origRect: { ...activePage.rect },
                            };
                          }}
                          className={`absolute w-8 h-8 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center touch-none cursor-nwse-resize ${
                            corner === 'tl'
                              ? 'left-0 top-0'
                              : corner === 'tr'
                                ? 'left-full top-0 cursor-nesw-resize'
                                : corner === 'br'
                                  ? 'left-full top-full'
                                  : 'left-0 top-full cursor-nesw-resize'
                          }`}
                          aria-label={`Kéo góc ${corner}`}
                        >
                          <span className="w-4 h-4 rounded-full bg-[#f2c14e] border-2 border-[#0b1411] shadow" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div
                  ref={previewBoxRef}
                  className="relative max-w-full max-h-full flex items-center justify-center select-none"
                  onPointerMove={handleAnnPointerMove}
                  onPointerUp={() => {
                    dragAnnRef.current = null;
                  }}
                  onPointerCancel={() => {
                    dragAnnRef.current = null;
                  }}
                >
                  {previewUrl ? (
                    <img
                      src={previewUrl}
                      alt={activePage.name}
                      draggable={false}
                      className="max-w-full max-h-[calc(100vh-22rem)] lg:max-h-[calc(100vh-7.5rem)] w-auto h-auto object-contain rounded shadow-2xl bg-white"
                    />
                  ) : (
                    <div className="w-64 h-80 rounded-xl bg-[#111e19] flex items-center justify-center">
                      <Loader2 className="w-7 h-7 text-[#f2c14e] animate-spin" />
                    </div>
                  )}

                  {/* Draggable Text Annotation Overlays */}
                  {toolTab === 'text' &&
                    activePage.annotations.map((ann) => {
                      const isSel = ann.id === selectedAnnId;
                      return (
                        <button
                          key={ann.id}
                          type="button"
                          onPointerDown={(e) => {
                            e.currentTarget.setPointerCapture(e.pointerId);
                            setSelectedAnnId(ann.id);
                            dragAnnRef.current = { id: ann.id };
                          }}
                          className={`absolute -translate-x-1/2 -translate-y-1/2 px-2.5 py-1 rounded-md cursor-move touch-none whitespace-pre-wrap text-center leading-snug ${
                            ann.bold ? 'font-bold' : 'font-medium'
                          } ${
                            ann.fontSize === 'sm'
                              ? 'text-xs'
                              : ann.fontSize === 'lg'
                                ? 'text-lg'
                                : 'text-sm'
                          } ${isSel ? 'ring-2 ring-[#f2c14e]' : ''}`}
                          style={{
                            left: `${ann.xPct}%`,
                            top: `${ann.yPct}%`,
                            color: ann.color,
                            backgroundColor:
                              ann.boxBg === 'dark'
                                ? 'rgba(17,24,39,0.88)'
                                : ann.boxBg === 'white'
                                  ? 'rgba(255,255,255,0.92)'
                                  : 'transparent',
                            border:
                              ann.boxBg === 'none'
                                ? '1px dashed rgba(242,193,78,0.65)'
                                : '1px solid rgba(15,23,42,0.16)',
                          }}
                        >
                          {ann.text || 'Chữ'}
                        </button>
                      );
                    })}

                  {isRenderingPreview && (
                    <div className="absolute top-2.5 right-2.5 bg-black/70 rounded-full p-1.5">
                      <Loader2 className="w-3.5 h-3.5 text-[#f2c14e] animate-spin" />
                    </div>
                  )}
                </div>
              )}

              {/* Before / After compare toggle */}
              {toolTab === 'filter' && (
                <button
                  type="button"
                  onPointerDown={() => setCompareOriginal(true)}
                  onPointerUp={() => setCompareOriginal(false)}
                  onPointerLeave={() => setCompareOriginal(false)}
                  onPointerCancel={() => setCompareOriginal(false)}
                  className="absolute bottom-3 right-3 min-h-[36px] px-3 rounded-lg bg-[#12201b]/90 hover:bg-[#192c25] border border-[#2d4a3f] text-xs font-bold text-[#d5e8df] flex items-center gap-1.5 cursor-pointer select-none"
                  title="Nhấn giữ để so sánh với ảnh gốc"
                >
                  <Eye className="w-3.5 h-3.5 text-[#f2c14e]" />
                  <span>{compareOriginal ? 'Đang xem gốc' : 'Giữ so sánh'}</span>
                </button>
              )}
            </div>

            {/* Mobile Horizontal Thumbnail Strip */}
            <div className="lg:hidden shrink-0 bg-[#0d1714] border-t border-[#1e3129] px-2.5 py-2 flex items-center gap-2 overflow-x-auto scanner-scroll">
              <button
                type="button"
                onClick={() => setStage('camera')}
                className="w-12 h-14 shrink-0 rounded-lg bg-[#14503c] text-white flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold cursor-pointer"
              >
                <Camera className="w-4 h-4" />
                <span>Chụp</span>
              </button>
              <button
                type="button"
                onClick={() => filePickerRef.current?.click()}
                className="w-12 h-14 shrink-0 rounded-lg bg-[#182923] border border-[#2b453b] text-[#f2c14e] flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Ảnh</span>
              </button>
              {pages.map((pg, idx) => (
                <button
                  key={pg.id}
                  type="button"
                  onClick={() => setActiveId(pg.id)}
                  className={`relative w-12 h-14 shrink-0 rounded-lg overflow-hidden border-2 cursor-pointer ${
                    pg.id === activePage.id ? 'border-[#f2c14e]' : 'border-[#253b32]'
                  }`}
                >
                  <img src={pg.sourceUrl} alt="" className="w-full h-full object-cover" />
                  <span className="absolute bottom-0 right-0 px-1 bg-black/75 text-[10px] font-mono text-white">
                    {idx + 1}
                  </span>
                </button>
              ))}
            </div>
          </section>

          {/* Right Inspector Panel (Desktop) / Bottom Drawer (Mobile) */}
          <aside className="lg:w-[336px] shrink-0 bg-[#101b17] border-t lg:border-t-0 lg:border-l border-[#21352d] flex flex-col max-h-[44vh] lg:max-h-none">
            {/* Tool Tab Navigation */}
            <nav className="grid grid-cols-4 border-b border-[#21352d] shrink-0">
              {(
                [
                  { id: 'crop', label: 'Cắt/Xoay', icon: Crop },
                  { id: 'filter', label: 'Lọc/Màu', icon: SlidersHorizontal },
                  { id: 'text', label: 'Chèn chữ', icon: Type },
                  { id: 'export', label: 'Xuất/PDF', icon: Download },
                ] as const
              ).map(({ id, label, icon: Icon }) => {
                const active = toolTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setToolTab(id)}
                    className={`min-h-[46px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold border-b-2 transition-colors cursor-pointer ${
                      active
                        ? 'border-[#f2c14e] text-[#f2c14e] bg-[#162620]'
                        : 'border-transparent text-[#8faea0] hover:text-white'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </nav>

            {/* Tool Content */}
            <div
              className="flex-1 overflow-y-auto scanner-scroll p-3.5 space-y-4"
              style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
            >
              {/* TAB: CROP & ROTATE */}
              {toolTab === 'crop' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => updateActivePage((p) => ({ ...p, cropMode: 'quad' }))}
                      className={`min-h-[40px] rounded-xl text-xs font-bold border cursor-pointer ${
                        activePage.cropMode === 'quad'
                          ? 'bg-[#14503c] border-[#2d8869] text-white'
                          : 'bg-[#15231d] border-[#283f36] text-[#a7c3b6]'
                      }`}
                    >
                      4 góc phối cảnh
                    </button>
                    <button
                      type="button"
                      onClick={() => updateActivePage((p) => ({ ...p, cropMode: 'rect' }))}
                      className={`min-h-[40px] rounded-xl text-xs font-bold border cursor-pointer ${
                        activePage.cropMode === 'rect'
                          ? 'bg-[#14503c] border-[#2d8869] text-white'
                          : 'bg-[#15231d] border-[#283f36] text-[#a7c3b6]'
                      }`}
                    >
                      Chữ nhật
                    </button>
                  </div>

                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[#8faea0] mb-2">
                      Tỷ lệ khung
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {ASPECT_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            updateActivePage((p) => ({
                              ...p,
                              aspectPreset: opt.id,
                              rect:
                                p.cropMode === 'rect'
                                  ? clampRectWithAspect(
                                      p.rect,
                                      opt.id,
                                      cropBaseDims.width,
                                      cropBaseDims.height,
                                    )
                                  : p.rect,
                            }))
                          }
                          className={`min-h-[34px] rounded-lg text-[11px] font-bold border cursor-pointer ${
                            activePage.aspectPreset === opt.id
                              ? 'bg-[#f2c14e] text-[#13201b] border-[#f2c14e]'
                              : 'bg-[#15231d] border-[#283f36] text-[#b4cec2] hover:border-[#3c5e51]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[#8faea0] mb-2">
                      Xoay &amp; Lật
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      <button
                        type="button"
                        onClick={() => rotateActive(-90)}
                        className="min-h-[42px] rounded-xl bg-[#15231d] hover:bg-[#1e322a] border border-[#283f36] flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer"
                      >
                        <RotateCcw className="w-4 h-4" />
                        <span>-90°</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => rotateActive(90)}
                        className="min-h-[42px] rounded-xl bg-[#15231d] hover:bg-[#1e322a] border border-[#283f36] flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer"
                      >
                        <RotateCw className="w-4 h-4" />
                        <span>+90°</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => updateActivePage((p) => ({ ...p, flipH: !p.flipH }))}
                        className={`min-h-[42px] rounded-xl border flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
                          activePage.flipH
                            ? 'bg-[#14503c] border-[#2d8869] text-white'
                            : 'bg-[#15231d] hover:bg-[#1e322a] border-[#283f36]'
                        }`}
                      >
                        <FlipHorizontal2 className="w-4 h-4" />
                        <span>Lật ngang</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => updateActivePage((p) => ({ ...p, flipV: !p.flipV }))}
                        className={`min-h-[42px] rounded-xl border flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
                          activePage.flipV
                            ? 'bg-[#14503c] border-[#2d8869] text-white'
                            : 'bg-[#15231d] hover:bg-[#1e322a] border-[#283f36]'
                        }`}
                      >
                        <FlipVertical2 className="w-4 h-4" />
                        <span>Lật dọc</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        updateActivePage((p) => ({
                          ...p,
                          quad: FULL_SCANNER_QUAD.map((pt) => ({ ...pt })) as ScannerQuad,
                          rect: { x: 0, y: 0, w: 1, h: 1 },
                        }))
                      }
                      className="min-h-[38px] rounded-xl bg-[#15231d] hover:bg-[#1e322a] border border-[#283f36] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      <span>Toàn khung</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateActivePage((p) => ({
                          ...p,
                          quad: DEFAULT_SCANNER_QUAD.map((pt) => ({ ...pt })) as ScannerQuad,
                          rect: { ...DEFAULT_SCANNER_RECT },
                          aspectPreset: 'free',
                        }))
                      }
                      className="min-h-[38px] rounded-xl bg-[#15231d] hover:bg-[#1e322a] border border-[#283f36] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Đặt lại cắt</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setToolTab('filter')}
                    className="w-full min-h-[44px] rounded-xl bg-[#f2c14e] hover:bg-[#f6cc68] text-[#13201b] text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    <span>Áp dụng cắt &amp; Xem kết quả</span>
                  </button>
                </div>
              )}

              {/* TAB: FILTER & COLOR */}
              {toolTab === 'filter' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2">
                    {FILTER_OPTIONS.map((opt) => {
                      const sel = activePage.filter === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => updateActivePage((p) => ({ ...p, filter: opt.id }))}
                          className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                            sel
                              ? 'bg-[#14503c] border-[#f2c14e] text-white'
                              : 'bg-[#15231d] border-[#283f36] text-[#c7ddd2] hover:border-[#3c5e51]'
                          }`}
                        >
                          <div className="text-xs font-bold">{opt.label}</div>
                          <div className={`text-[10px] mt-0.5 ${sel ? 'text-[#d4efe3]' : 'text-[#84a395]'}`}>
                            {opt.hint}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="space-y-3">
                    <SliderRow
                      label="Độ sáng"
                      value={activePage.brightness}
                      min={-40}
                      max={40}
                      onChange={(v) => updateActivePage((p) => ({ ...p, brightness: v }))}
                    />
                    <SliderRow
                      label="Tương phản"
                      value={activePage.contrast}
                      min={-40}
                      max={50}
                      onChange={(v) => updateActivePage((p) => ({ ...p, contrast: v }))}
                    />
                    <SliderRow
                      label="Độ nét"
                      value={activePage.sharpen}
                      min={0}
                      max={100}
                      onChange={(v) => updateActivePage((p) => ({ ...p, sharpen: v }))}
                    />
                    {(activePage.filter === 'original' || activePage.filter === 'magic_color') && (
                      <>
                        <SliderRow
                          label="Độ bão hòa màu"
                          value={activePage.saturation ?? 0}
                          min={-100}
                          max={100}
                          onChange={(v) => updateActivePage((p) => ({ ...p, saturation: v }))}
                        />
                        <SliderRow
                          label="Tông ấm / lạnh"
                          value={activePage.warmth ?? 0}
                          min={-50}
                          max={50}
                          onChange={(v) => updateActivePage((p) => ({ ...p, warmth: v }))}
                        />
                      </>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        updateActivePage((p) => ({
                          ...p,
                          brightness: p.filter === 'original' ? 0 : 4,
                          contrast: p.filter === 'original' ? 0 : 18,
                          saturation: 0,
                          warmth: 0,
                          sharpen: p.filter === 'original' ? 0 : 40,
                        }))
                      }
                      className="min-h-[38px] rounded-xl bg-[#15231d] hover:bg-[#1e322a] border border-[#283f36] text-xs font-semibold cursor-pointer"
                    >
                      Đặt lại màu
                    </button>
                    <button
                      type="button"
                      onClick={applyFilterToAll}
                      disabled={pages.length <= 1}
                      className="min-h-[38px] rounded-xl bg-[#16382b] hover:bg-[#1d4a39] disabled:opacity-40 border border-[#28634d] text-xs font-bold text-[#c7f5df] flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Áp dụng tất cả</span>
                    </button>
                  </div>
                </div>
              )}

              {/* TAB: TEXT ANNOTATIONS */}
              {toolTab === 'text' && (
                <div className="space-y-3.5">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newAnnText}
                      onChange={(e) => setNewAnnText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') addAnnotation();
                      }}
                      placeholder="Nhập chữ muốn chèn (VD: Họ tên, Lớp)..."
                      className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#0d1714] border border-[#283f36] focus:border-[#f2c14e] focus:outline-none text-xs text-white placeholder:text-[#6f8d80]"
                    />
                    <button
                      type="button"
                      onClick={addAnnotation}
                      className="min-h-[40px] px-3.5 rounded-xl bg-[#f2c14e] text-[#13201b] text-xs font-extrabold cursor-pointer shrink-0"
                    >
                      Thêm
                    </button>
                  </div>

                  {activePage.annotations.length === 0 ? (
                    <p className="text-xs text-[#89a799] py-2">
                      Chưa có nhãn chữ nào trên trang này. Thêm chữ rồi kéo trực tiếp trên ảnh để đặt vị trí.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {activePage.annotations.map((ann, idx) => (
                          <button
                            key={ann.id}
                            type="button"
                            onClick={() => setSelectedAnnId(ann.id)}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer max-w-[160px] truncate ${
                              ann.id === selectedAnnId
                                ? 'bg-[#14503c] border-[#f2c14e] text-white'
                                : 'bg-[#15231d] border-[#283f36] text-[#b4cec2]'
                            }`}
                          >
                            {idx + 1}. {ann.text}
                          </button>
                        ))}
                      </div>

                      {selectedAnn && (
                        <div className="p-3 rounded-xl bg-[#14221c] border border-[#274036] space-y-3">
                          <textarea
                            rows={2}
                            value={selectedAnn.text}
                            onChange={(e) =>
                              updateActivePage((p) => ({
                                ...p,
                                annotations: p.annotations.map((a) =>
                                  a.id === selectedAnn.id ? { ...a, text: e.target.value } : a,
                                ),
                              }))
                            }
                            className="w-full px-2.5 py-2 rounded-lg bg-[#0c1512] border border-[#283f36] text-xs text-white focus:border-[#f2c14e] focus:outline-none"
                          />

                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] text-[#90ada0]">Cỡ chữ</span>
                            <div className="flex gap-1">
                              {(['sm', 'md', 'lg'] as const).map((sz) => (
                                <button
                                  key={sz}
                                  type="button"
                                  onClick={() =>
                                    updateActivePage((p) => ({
                                      ...p,
                                      annotations: p.annotations.map((a) =>
                                        a.id === selectedAnn.id ? { ...a, fontSize: sz } : a,
                                      ),
                                    }))
                                  }
                                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold border cursor-pointer ${
                                    selectedAnn.fontSize === sz
                                      ? 'bg-[#f2c14e] text-[#13201b] border-[#f2c14e]'
                                      : 'bg-[#0e1814] border-[#283f36] text-[#b4cec2]'
                                  }`}
                                >
                                  {sz === 'sm' ? 'Nhỏ' : sz === 'lg' ? 'Lớn' : 'Vừa'}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] text-[#90ada0]">Màu chữ</span>
                            <div className="flex gap-1.5">
                              {TEXT_COLORS.map((c) => (
                                <button
                                  key={c.hex}
                                  type="button"
                                  onClick={() =>
                                    updateActivePage((p) => ({
                                      ...p,
                                      annotations: p.annotations.map((a) =>
                                        a.id === selectedAnn.id ? { ...a, color: c.hex } : a,
                                      ),
                                    }))
                                  }
                                  className={`w-6 h-6 rounded-full border-2 cursor-pointer ${
                                    selectedAnn.color === c.hex
                                      ? 'border-[#f2c14e] scale-110'
                                      : 'border-white/30'
                                  }`}
                                  style={{ backgroundColor: c.hex }}
                                  title={c.label}
                                />
                              ))}
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] text-[#90ada0]">Nền nhãn</span>
                            <div className="flex gap-1">
                              {(
                                [
                                  { id: 'white', label: 'Trắng' },
                                  { id: 'dark', label: 'Tối' },
                                  { id: 'none', label: 'Trong' },
                                ] as const
                              ).map((bg) => (
                                <button
                                  key={bg.id}
                                  type="button"
                                  onClick={() =>
                                    updateActivePage((p) => ({
                                      ...p,
                                      annotations: p.annotations.map((a) =>
                                        a.id === selectedAnn.id ? { ...a, boxBg: bg.id } : a,
                                      ),
                                    }))
                                  }
                                  className={`px-2 py-1 rounded-md text-[11px] font-bold border cursor-pointer ${
                                    selectedAnn.boxBg === bg.id
                                      ? 'bg-[#14503c] border-[#f2c14e] text-white'
                                      : 'bg-[#0e1814] border-[#283f36] text-[#b4cec2]'
                                  }`}
                                >
                                  {bg.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="flex items-center justify-between pt-1">
                            <label className="inline-flex items-center gap-2 text-xs text-[#d1e4db] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={selectedAnn.bold}
                                onChange={(e) =>
                                  updateActivePage((p) => ({
                                    ...p,
                                    annotations: p.annotations.map((a) =>
                                      a.id === selectedAnn.id
                                        ? { ...a, bold: e.target.checked }
                                        : a,
                                    ),
                                  }))
                                }
                                className="accent-[#f2c14e]"
                              />
                              <span>Chữ in đậm</span>
                            </label>
                            <button
                              type="button"
                              onClick={() => {
                                updateActivePage((p) => ({
                                  ...p,
                                  annotations: p.annotations.filter((a) => a.id !== selectedAnn.id),
                                }));
                                setSelectedAnnId('');
                              }}
                              className="inline-flex items-center gap-1 text-xs font-bold text-red-400 hover:text-red-300 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Xóa</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* TAB: EXPORT & PDF MERGE */}
              {toolTab === 'export' && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[#8faea0]">
                      Xuất ảnh
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'jpeg', label: 'JPG' },
                          { id: 'png', label: 'PNG' },
                          { id: 'webp', label: 'WebP' },
                        ] as const
                      ).map((fmt) => (
                        <button
                          key={fmt.id}
                          type="button"
                          onClick={() => setImageFormat(fmt.id)}
                          className={`min-h-[36px] rounded-lg text-xs font-bold border cursor-pointer ${
                            imageFormat === fmt.id
                              ? 'bg-[#f2c14e] text-[#13201b] border-[#f2c14e]'
                              : 'bg-[#15231d] border-[#283f36] text-[#b4cec2]'
                          }`}
                        >
                          {fmt.label}
                        </button>
                      ))}
                    </div>
                    {embedConfig.enabled && (
                      <button
                        type="button"
                        onClick={handleSendCurrentImageToHost}
                        className="w-full min-h-[42px] rounded-xl bg-[#14503c] hover:bg-[#19634a] border border-[#2d8869] text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <Send className="w-4 h-4 text-[#f2c14e]" />
                        <span>Gửi ảnh trang {activeIndex + 1} về ứng dụng</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleExportCurrentImage}
                      className="w-full min-h-[42px] rounded-xl bg-[#162922] hover:bg-[#1e372e] border border-[#2b4c40] text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <ImageDown className="w-4 h-4 text-[#f2c14e]" />
                      <span>Lưu ảnh trang {activeIndex + 1} ({imageFormat.toUpperCase()})</span>
                    </button>
                    {pages.length > 1 && (
                      <button
                        type="button"
                        onClick={handleExportAllImages}
                        className="w-full min-h-[40px] rounded-xl bg-[#14231d] hover:bg-[#1b2f27] border border-[#263f35] text-[#c3ddd1] text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <Download className="w-4 h-4" />
                        <span>Tải lần lượt cả {pages.length} ảnh</span>
                      </button>
                    )}
                  </div>

                  <div className="border-t border-[#21352d] pt-4 space-y-2.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[#8faea0]">
                      Ghép thành 1 file PDF
                    </div>
                    <input
                      type="text"
                      value={pdfFileName}
                      onChange={(e) => setPdfFileName(e.target.value)}
                      placeholder="Tên file PDF..."
                      className="w-full min-h-[40px] px-3 rounded-xl bg-[#0c1512] border border-[#283f36] focus:border-[#f2c14e] focus:outline-none text-xs text-white"
                    />
                    <div className="space-y-1.5">
                      {PDF_PRESETS.map((pr) => (
                        <button
                          key={pr.id}
                          type="button"
                          onClick={() => setPdfCompression(pr.id)}
                          className={`w-full px-3 py-2 rounded-xl border text-left flex items-center justify-between cursor-pointer ${
                            pdfCompression === pr.id
                              ? 'bg-[#14503c] border-[#f2c14e] text-white'
                              : 'bg-[#15231d] border-[#283f36] text-[#bfd6cb]'
                          }`}
                        >
                          <div>
                            <div className="text-xs font-bold">{pr.label}</div>
                            <div className="text-[10px] opacity-80">{pr.hint}</div>
                          </div>
                          {pdfCompression === pr.id && (
                            <Check className="w-4 h-4 text-[#f2c14e] shrink-0" />
                          )}
                        </button>
                      ))}
                    </div>
                    {embedConfig.enabled && (
                      <button
                        type="button"
                        onClick={handleSendMergedPdfToHost}
                        className="w-full min-h-[46px] rounded-xl bg-[#f2c14e] hover:bg-[#f6cc68] text-[#13201b] text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer shadow-md"
                      >
                        <Send className="w-4 h-4" />
                        <span>Gửi PDF ({pages.length} trang) về ứng dụng</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleExportMergedPdf}
                      className={`w-full min-h-[44px] rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer ${
                        embedConfig.enabled
                          ? 'bg-[#162922] hover:bg-[#1e372e] border border-[#2b4c40] text-white'
                          : 'bg-[#f2c14e] hover:bg-[#f6cc68] text-[#13201b] shadow-md'
                      }`}
                    >
                      <FileText className="w-4 h-4" />
                      <span>Ghép {pages.length} trang thành 1 PDF</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </aside>
        </main>
      )}

      {/* Install App Guide Modal */}
      {showInstallModal && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowInstallModal(false)}
        >
          <div
            className="w-full max-w-md bg-[#111e19] border border-[#2a453a] rounded-2xl p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <img
                  src="/scanner/icon.svg"
                  alt="Scan Ảnh"
                  className="w-11 h-11 rounded-xl shrink-0"
                />
                <div>
                  <h3 className="text-base font-extrabold text-white">
                    Cài app Quét &amp; Chỉnh Ảnh
                  </h3>
                  <p className="text-xs text-[#94b1a3]">
                    App riêng biệt trên màn hình chính &amp; PC, dùng được offline
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowInstallModal(false)}
                className="p-1.5 rounded-lg text-[#94b1a3] hover:text-white hover:bg-[#1b2e27] cursor-pointer"
                aria-label="Đóng"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isInAppBrowser && (
              <div className="rounded-xl bg-[#2a2210] border border-[#f2c14e]/40 p-3 text-xs text-[#fae1a2]">
                Bạn đang mở trong trình duyệt của ứng dụng (Zalo / Facebook / Messenger). Hãy bấm menu góc trên → chọn <strong>Mở bằng Chrome / Safari</strong> để cài app.
              </div>
            )}

            {isIOS ? (
              <ol className="space-y-2.5 text-xs text-[#d6e7de] list-decimal list-inside">
                <li>
                  Nhấn biểu tượng <strong>Chia sẻ</strong>{' '}
                  <Share2 className="w-3.5 h-3.5 inline text-[#f2c14e]" /> trên thanh Safari.
                </li>
                <li>
                  Chọn <strong>Thêm vào MH chính (Add to Home Screen)</strong>.
                </li>
                <li>
                  Nhấn <strong>Thêm</strong> — icon <strong>Scan Ảnh</strong> sẽ xuất hiện riêng biệt trên màn hình chính iPhone / iPad.
                </li>
              </ol>
            ) : isAndroid ? (
              <ol className="space-y-2.5 text-xs text-[#d6e7de] list-decimal list-inside">
                <li>
                  Nhấn menu <strong>⋮</strong> góc trên bên phải của Chrome / Edge.
                </li>
                <li>
                  Chọn <strong>Cài đặt ứng dụng</strong> hoặc <strong>Thêm vào màn hình chính</strong>.
                </li>
                <li>
                  Xác nhận cài đặt để dùng <strong>Scan Ảnh</strong> như app độc lập không cần thanh địa chỉ.
                </li>
              </ol>
            ) : (
              <ol className="space-y-2.5 text-xs text-[#d6e7de] list-decimal list-inside">
                <li>
                  Trên Chrome / Edge máy tính, nhấn biểu tượng <strong>Cài đặt</strong>{' '}
                  <Monitor className="w-3.5 h-3.5 inline text-[#f2c14e]" /> ở cuối thanh địa chỉ.
                </li>
                <li>
                  Hoặc vào menu <strong>⋮ → Lưu và chia sẻ → Cài đặt trang này dưới dạng ứng dụng</strong>.
                </li>
                <li>
                  Ứng dụng <strong>Scan Ảnh</strong> sẽ có cửa sổ &amp; biểu tượng riêng trên Desktop / Taskbar.
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowInstallModal(false)}
              className="w-full min-h-[42px] rounded-xl bg-[#14503c] hover:bg-[#19634a] text-white text-xs font-bold cursor-pointer"
            >
              Đã hiểu
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (val: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-[#c5dcd1] font-medium">{label}</span>
        <span className="font-mono text-[11px] text-[#f2c14e]">
          {value > 0 ? `+${value}` : value}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[#f2c14e] h-2 cursor-pointer"
      />
    </div>
  );
}
