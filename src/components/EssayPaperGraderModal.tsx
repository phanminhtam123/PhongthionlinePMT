import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileCheck2,
  FileImage,
  FileText,
  GripVertical,
  Loader2,
  Minimize2,
  Maximize2,
  RotateCw,
  Send,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  EssayExamRecord,
  EssayGradeMarkKind,
  EssayGradeStamp,
  EssayManualGrading,
  EssaySubmissionRecord,
} from '../types/essay';
import type { DecryptedEssayImage } from '../lib/essayCrypto';
import {
  buildReturnedEssayUrl,
  clearEssayManualGrading,
  saveEssayManualGrading,
  upsertStudentEssayScoreNotice,
} from '../lib/essayFirebase';
import {
  computeStampsTotalScore,
  exportEssayGradedImage,
  exportEssayGradedPdf,
  formatVnScore,
  rotateImageToDataUrl,
  summarizeComponentScores,
} from '../lib/essayPaperExport';
import { formatFirestoreErrorForUser } from '../lib/firebase';

interface EssayPaperGraderModalProps {
  exam: EssayExamRecord;
  submission: EssaySubmissionRecord;
  decryptedPages: DecryptedEssayImage[];
  decrypting?: boolean;
  decryptError?: string;
  hasPrevSubmission?: boolean;
  hasNextSubmission?: boolean;
  onPrevSubmission?: () => void;
  onNextSubmission?: () => void;
  onUpdatedSubmission: (updated: EssaySubmissionRecord) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

interface PalettePreset {
  id: string;
  kind: EssayGradeMarkKind;
  score: number;
  label: string;
  sub?: string;
  primary?: boolean;
}

const CORE_PALETTE_PRESETS: PalettePreset[] = [
  { id: 'p025', kind: 'score', score: 0.25, label: '+0,25', primary: true },
  { id: 'p05', kind: 'score', score: 0.5, label: '+0,5', primary: true },
  { id: 'p10', kind: 'score', score: 1.0, label: '+1,0', primary: true },
  { id: 'p075', kind: 'score', score: 0.75, label: '+0,75' },
  { id: 'p15', kind: 'score', score: 1.5, label: '+1,5' },
  { id: 'p20', kind: 'score', score: 2.0, label: '+2,0' },
  { id: 'p0', kind: 'score', score: 0, label: '0 đ' },
  { id: 'ok', kind: 'correct', score: 0, label: '✓ Đúng' },
  { id: 'err', kind: 'wrong', score: 0, label: '✗ Sai' },
];

const QUICK_QUESTION_TAGS = [
  'Câu 1',
  'Câu 1a',
  'Câu 1b',
  'Câu 2',
  'Câu 2a',
  'Câu 2b',
  'Câu 3',
  'Câu 4',
  'Câu 5',
];

const QUICK_TEACHER_NOTES = [
  'Trình bày sạch sẽ, lập luận chặt chẽ.',
  'Đúng hướng nhưng thiếu điều kiện xác định.',
  'Cần cẩn thận hơn ở bước biến đổi và tính toán.',
  'Bài làm đầy đủ, đáp số chính xác.',
];

const ZOOM_CLASSES = [
  'max-w-[560px]',
  'max-w-[740px]',
  'max-w-[920px]',
  'max-w-[1120px]',
  'max-w-full',
] as const;
const ZOOM_LABELS = ['75%', '100%', '125%', '150%', 'Vừa khung'] as const;

function makeStampId(): string {
  return `st_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function buildRotationsMapFromRecord(
  raw?: Record<string, number>,
): Record<number, number> {
  const out: Record<number, number> = {};
  if (!raw) return out;
  for (const [k, v] of Object.entries(raw)) {
    const idx = Number(k);
    if (Number.isInteger(idx)) {
      out[idx] = ((Math.round(Number(v) || 0) % 360) + 360) % 360;
    }
  }
  return out;
}

function toStringRotationsMap(map: Record<number, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(map)) {
    const deg = ((Math.round(Number(v) || 0) % 360) + 360) % 360;
    if (deg !== 0) out[String(k)] = deg;
  }
  return out;
}

export function EssayPaperGraderModal({
  exam,
  submission,
  decryptedPages,
  decrypting = false,
  decryptError = '',
  hasPrevSubmission = false,
  hasNextSubmission = false,
  onPrevSubmission,
  onNextSubmission,
  onUpdatedSubmission,
  onClose,
  onNotify,
}: EssayPaperGraderModalProps) {
  const initialGrading = submission.manualGrading;

  const [stamps, setStamps] = useState<EssayGradeStamp[]>(() => initialGrading?.stamps || []);
  const [undoStack, setUndoStack] = useState<EssayGradeStamp[][]>([]);
  const [teacherNote, setTeacherNote] = useState<string>(
    () => initialGrading?.teacherNote || submission.ocrReport?.teacherNote || '',
  );
  const [maxScore, setMaxScore] = useState<number>(() => initialGrading?.maxScore || 10);
  const [manualTotalOverride, setManualTotalOverride] = useState<string>(() => {
    if (!initialGrading) return '';
    const computed = computeStampsTotalScore(initialGrading.stamps || []);
    return Math.abs(computed - initialGrading.totalScore) > 0.001
      ? formatVnScore(initialGrading.totalScore)
      : '';
  });
  const [pageRotations, setPageRotations] = useState<Record<number, number>>(() =>
    buildRotationsMapFromRecord(initialGrading?.pageRotations),
  );
  const [returnedToStudent, setReturnedToStudent] = useState<boolean>(() =>
    Boolean(initialGrading?.returnedToStudent),
  );
  const [returnedAtMs, setReturnedAtMs] = useState<number>(
    () => initialGrading?.returnedAtMs || 0,
  );

  // Active tool & selection
  const [armedPreset, setArmedPreset] = useState<PalettePreset>(CORE_PALETTE_PRESETS[1]); // default +0,5
  const [customPointInput, setCustomPointInput] = useState('0,25');
  const [activeTag, setActiveTag] = useState('');
  const [selectedStampId, setSelectedStampId] = useState<string | null>(null);
  const [draggingPreset, setDraggingPreset] = useState<PalettePreset | null>(null);
  const [hoverDropPage, setHoverDropPage] = useState<number | null>(null);

  // Floating palette state (draggable inside grading desk)
  const [palettePos, setPalettePos] = useState<{ x: number; y: number }>({ x: 24, y: 20 });
  const [paletteMinimized, setPaletteMinimized] = useState(false);
  const paletteDragRef = useRef<{
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const paletteBoxRef = useRef<HTMLDivElement | null>(null);

  // Right sidebar tab & UI controls
  const [sidebarTab, setSidebarTab] = useState<'grade' | 'slip'>('grade');
  const [zoomIdx, setZoomIdx] = useState<number>(1);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportingImage, setExportingImage] = useState(false);
  const [copiedReturnLink, setCopiedReturnLink] = useState(false);

  // Auto-save tracking
  const [saveState, setSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>(
    initialGrading ? 'saved' : 'idle',
  );
  const [lastSavedAtMs, setLastSavedAtMs] = useState<number>(initialGrading?.gradedAtMs || 0);
  const [saveErrorText, setSaveErrorText] = useState('');

  // Pre-rendered rotated images so coordinate overlays match canvas exports 1:1
  const [rotatedPageMap, setRotatedPageMap] = useState<
    Record<number, { dataUrl: string; width: number; height: number }>
  >({});

  const deskFrameRef = useRef<HTMLDivElement | null>(null);
  const deskViewportRef = useRef<HTMLDivElement | null>(null);
  const pageContainerRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const stampDragRef = useRef<{
    stampId: string;
    pageIndex: number;
    moved: boolean;
    startX: number;
    startY: number;
  } | null>(null);

  const computedSum = useMemo(() => computeStampsTotalScore(stamps), [stamps]);
  const totalScore = useMemo(() => {
    const trimmed = manualTotalOverride.trim();
    if (trimmed) {
      const parsed = Number(trimmed.replace(',', '.'));
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) {
        return Math.round(parsed * 100) / 100;
      }
    }
    return Math.min(maxScore, Math.max(0, computedSum));
  }, [manualTotalOverride, computedSum, maxScore]);

  const componentRows = useMemo(() => summarizeComponentScores(stamps), [stamps]);
  const selectedStamp = useMemo(
    () => stamps.find((s) => s.id === selectedStampId) || null,
    [stamps, selectedStampId],
  );

  // Sync state when switching to another student submission via Prev / Next
  const prevSubIdRef = useRef<string | undefined>(submission.id);
  useEffect(() => {
    if (prevSubIdRef.current === submission.id) return;
    prevSubIdRef.current = submission.id;
    const mg = submission.manualGrading;
    setStamps(mg?.stamps || []);
    setUndoStack([]);
    setTeacherNote(mg?.teacherNote || submission.ocrReport?.teacherNote || '');
    setMaxScore(mg?.maxScore || 10);
    if (mg) {
      const c = computeStampsTotalScore(mg.stamps || []);
      setManualTotalOverride(
        Math.abs(c - mg.totalScore) > 0.001 ? formatVnScore(mg.totalScore) : '',
      );
      setSaveState('saved');
      setLastSavedAtMs(mg.gradedAtMs || 0);
    } else {
      setManualTotalOverride('');
      setSaveState('idle');
      setLastSavedAtMs(0);
    }
    setPageRotations(buildRotationsMapFromRecord(mg?.pageRotations));
    setReturnedToStudent(Boolean(mg?.returnedToStudent));
    setReturnedAtMs(mg?.returnedAtMs || 0);
    setSelectedStampId(null);
    setConfirmClearAll(false);
    setSaveErrorText('');
    deskViewportRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [submission]);

  // Bake rotated image dataUrls cleanly when decryptedPages or pageRotations change
  useEffect(() => {
    let cancelled = false;
    if (decryptedPages.length === 0) {
      setRotatedPageMap({});
      return;
    }
    Promise.all(
      decryptedPages.map(async (pg) => {
        const deg = pageRotations[pg.pageIndex] || 0;
        const rotated = await rotateImageToDataUrl(pg.dataUrl, deg);
        return [pg.pageIndex, rotated] as const;
      }),
    )
      .then((entries) => {
        if (cancelled) return;
        const next: Record<number, { dataUrl: string; width: number; height: number }> = {};
        for (const [idx, info] of entries) {
          next[idx] = info;
        }
        setRotatedPageMap(next);
      })
      .catch(() => {
        // Fallback to original urls
      });
    return () => {
      cancelled = true;
    };
  }, [decryptedPages, pageRotations]);

  // Keep palette inside ref position without JSX inline styles & clamp within desk frame on resize
  useEffect(() => {
    const el = paletteBoxRef.current;
    if (!el) return;
    el.style.left = `${palettePos.x}px`;
    el.style.top = `${palettePos.y}px`;
  }, [palettePos]);

  useEffect(() => {
    const frame = deskFrameRef.current;
    if (!frame || typeof ResizeObserver === 'undefined') return;
    const clampToFrame = () => {
      const box = paletteBoxRef.current;
      const boxW = box?.offsetWidth || 268;
      const boxH = box?.offsetHeight || 120;
      const maxX = Math.max(8, frame.clientWidth - boxW - 8);
      const maxY = Math.max(8, frame.clientHeight - Math.min(boxH, 160) - 8);
      setPalettePos((curr) => {
        const clampedX = Math.max(8, Math.min(maxX, curr.x));
        const clampedY = Math.max(8, Math.min(maxY, curr.y));
        if (clampedX === curr.x && clampedY === curr.y) return curr;
        return { x: Math.round(clampedX), y: Math.round(clampedY) };
      });
    };
    const ro = new ResizeObserver(clampToFrame);
    ro.observe(frame);
    return () => ro.disconnect();
  }, []);

  const buildCurrentGradingPayload = useCallback(
    (overrides?: Partial<EssayManualGrading>): EssayManualGrading => ({
      stamps,
      totalScore,
      maxScore,
      teacherNote: teacherNote.trim(),
      pageRotations: toStringRotationsMap(pageRotations),
      gradedAtMs: Date.now(),
      returnedToStudent,
      ...(returnedAtMs ? { returnedAtMs } : {}),
      ...overrides,
    }),
    [stamps, totalScore, maxScore, teacherNote, pageRotations, returnedToStudent, returnedAtMs],
  );

  // Persist helper
  const latestPayloadRef = useRef<EssayManualGrading>(buildCurrentGradingPayload());
  latestPayloadRef.current = buildCurrentGradingPayload();

  const dirtyRef = useRef(false);
  const persistTimerRef = useRef<number | null>(null);

  const commitSaveToFirestore = useCallback(
    async (overrides?: Partial<EssayManualGrading>, showToast = false) => {
      if (!submission.id) return null;
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }
      const payload: EssayManualGrading = {
        ...latestPayloadRef.current,
        ...overrides,
        gradedAtMs: Date.now(),
      };
      setSaveState('saving');
      setSaveErrorText('');
      try {
        const saved = await saveEssayManualGrading(exam.code, submission.id, payload);
        dirtyRef.current = false;
        setSaveState('saved');
        setLastSavedAtMs(saved.gradedAtMs);
        if (saved.returnedToStudent) {
          setReturnedToStudent(true);
          if (saved.returnedAtMs) setReturnedAtMs(saved.returnedAtMs);
          void upsertStudentEssayScoreNotice(exam, submission, {
            totalScore: saved.totalScore,
            maxScore: saved.maxScore,
            teacherNote: saved.teacherNote,
            gradedAtMs: saved.gradedAtMs,
            returnedAtMs: saved.returnedAtMs || Date.now(),
          }).catch(() => {});
        }
        onUpdatedSubmission({
          ...submission,
          manualGrading: saved,
        });
        if (showToast) {
          onNotify(
            `Đã lưu kết quả chấm (${formatVnScore(saved.totalScore, true)}/${formatVnScore(saved.maxScore)} điểm) cho ${submission.studentName}.`,
          );
        }
        return saved;
      } catch (err) {
        const msg = formatFirestoreErrorForUser(err, 'Không tự lưu được bài chấm.');
        setSaveState('error');
        setSaveErrorText(msg);
        onNotify(msg);
        return null;
      }
    },
    [exam.code, submission, onUpdatedSubmission, onNotify],
  );

  const scheduleAutoSave = useCallback(() => {
    dirtyRef.current = true;
    setSaveState('dirty');
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
    }
    persistTimerRef.current = window.setTimeout(() => {
      void commitSaveToFirestore(undefined, false);
    }, 750);
  }, [commitSaveToFirestore]);

  // Flush unsaved edits on unmount or before switching/closing
  const flushIfDirty = useCallback(async () => {
    if (dirtyRef.current) {
      await commitSaveToFirestore(undefined, false);
    }
  }, [commitSaveToFirestore]);

  useEffect(() => {
    return () => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
      }
    };
  }, []);

  const updateStampsWithUndo = useCallback(
    (updater: (prev: EssayGradeStamp[]) => EssayGradeStamp[]) => {
      setStamps((prev) => {
        setUndoStack((stk) => [...stk.slice(-19), prev]);
        return updater(prev);
      });
      scheduleAutoSave();
    },
    [scheduleAutoSave],
  );

  const handleUndo = useCallback(() => {
    setUndoStack((stk) => {
      if (stk.length === 0) return stk;
      const previous = stk[stk.length - 1];
      setStamps(previous);
      scheduleAutoSave();
      return stk.slice(0, -1);
    });
  }, [scheduleAutoSave]);

  const handleDeleteStamp = useCallback(
    (id: string) => {
      updateStampsWithUndo((prev) => prev.filter((s) => s.id !== id));
      setSelectedStampId((curr) => (curr === id ? null : curr));
    },
    [updateStampsWithUndo],
  );

  // Keyboard shortcuts: Escape closes, Delete deletes selected stamp, Ctrl+Z undoes
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        if (selectedStampId) {
          setSelectedStampId(null);
        } else {
          void flushIfDirty().then(onClose);
        }
        return;
      }
      if (!inInput && (e.key === 'Delete' || e.key === 'Backspace') && selectedStampId) {
        e.preventDefault();
        handleDeleteStamp(selectedStampId);
        return;
      }
      if (!inInput && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedStampId, flushIfDirty, onClose, handleDeleteStamp, handleUndo]);

  const placePresetAtClientPoint = useCallback(
    (pageIndex: number, clientX: number, clientY: number, preset: PalettePreset) => {
      const container = pageContainerRefs.current[pageIndex];
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const xPct = Math.max(3, Math.min(97, ((clientX - rect.left) / rect.width) * 100));
      const yPct = Math.max(3, Math.min(97, ((clientY - rect.top) / rect.height) * 100));

      const newStamp: EssayGradeStamp = {
        id: makeStampId(),
        pageIndex,
        xPct: Math.round(xPct * 100) / 100,
        yPct: Math.round(yPct * 100) / 100,
        kind: preset.kind,
        score: preset.score,
        ...(activeTag.trim() ? { label: activeTag.trim().slice(0, 60) } : {}),
      };
      updateStampsWithUndo((prev) => [...prev, newStamp]);
      setSelectedStampId(newStamp.id);
    },
    [activeTag, updateStampsWithUndo],
  );

  // Dragging floating score palette inside the grading desk
  const handlePaletteGripPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    paletteDragRef.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: palettePos.x,
      originY: palettePos.y,
    };
  };

  const handlePaletteGripPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = paletteDragRef.current;
    if (!drag) return;
    const frame = deskFrameRef.current || deskViewportRef.current;
    const box = paletteBoxRef.current;
    const boxW = box?.offsetWidth || 268;
    const boxH = box?.offsetHeight || 120;
    const maxW = frame ? Math.max(8, frame.clientWidth - boxW - 8) : 800;
    const maxH = frame ? Math.max(8, frame.clientHeight - Math.min(boxH, 160) - 8) : 500;
    const nextX = Math.max(8, Math.min(maxW, drag.originX + (e.clientX - drag.startClientX)));
    const nextY = Math.max(8, Math.min(maxH, drag.originY + (e.clientY - drag.startClientY)));
    setPalettePos({ x: Math.round(nextX), y: Math.round(nextY) });
  };

  const handlePaletteGripPointerUp = () => {
    paletteDragRef.current = null;
  };

  // Repositioning an existing stamp directly on the paper
  const handleStampPointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    stamp: EssayGradeStamp,
  ) => {
    e.stopPropagation();
    setSelectedStampId(stamp.id);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    stampDragRef.current = {
      stampId: stamp.id,
      pageIndex: stamp.pageIndex,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
    };
  };

  const handleStampPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = stampDragRef.current;
    if (!drag) return;
    if (
      !drag.moved &&
      Math.abs(e.clientX - drag.startX) < 3 &&
      Math.abs(e.clientY - drag.startY) < 3
    ) {
      return;
    }
    drag.moved = true;
    const container = pageContainerRefs.current[drag.pageIndex];
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const xPct = Math.max(3, Math.min(97, ((e.clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(3, Math.min(97, ((e.clientY - rect.top) / rect.height) * 100));

    setStamps((prev) =>
      prev.map((s) =>
        s.id === drag.stampId
          ? {
              ...s,
              xPct: Math.round(xPct * 100) / 100,
              yPct: Math.round(yPct * 100) / 100,
            }
          : s,
      ),
    );
  };

  const handleStampPointerUp = () => {
    if (stampDragRef.current?.moved) {
      scheduleAutoSave();
    }
    stampDragRef.current = null;
  };

  // HTML5 Drag & Drop from floating palette onto page
  const handlePageDragOver = (e: DragEvent<HTMLDivElement>, pageIndex: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (hoverDropPage !== pageIndex) {
      setHoverDropPage(pageIndex);
    }
  };

  const handlePageDrop = (e: DragEvent<HTMLDivElement>, pageIndex: number) => {
    e.preventDefault();
    setHoverDropPage(null);
    let preset = draggingPreset;
    if (!preset) {
      try {
        const raw = e.dataTransfer.getData('application/json');
        if (raw) preset = JSON.parse(raw) as PalettePreset;
      } catch {
        // fallback to armedPreset
      }
    }
    const targetPreset = preset || armedPreset;
    setDraggingPreset(null);
    setArmedPreset(targetPreset);
    placePresetAtClientPoint(pageIndex, e.clientX, e.clientY, targetPreset);
  };

  const handleRotatePage = (pageIndex: number) => {
    setPageRotations((prev) => ({
      ...prev,
      [pageIndex]: ((prev[pageIndex] || 0) + 90) % 360,
    }));
    scheduleAutoSave();
  };

  const handleClearAllGrading = async () => {
    if (!submission.id) return;
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    setSaveState('saving');
    try {
      await clearEssayManualGrading(exam.code, submission.id, submission.submitterUid);
      dirtyRef.current = false;
      setStamps([]);
      setUndoStack([]);
      setManualTotalOverride('');
      setTeacherNote('');
      setReturnedToStudent(false);
      setReturnedAtMs(0);
      setSelectedStampId(null);
      setConfirmClearAll(false);
      setSaveState('idle');
      setLastSavedAtMs(0);
      onUpdatedSubmission({
        ...submission,
        manualGrading: null,
      });
      onNotify(`Đã xóa toàn bộ điểm chấm của ${submission.studentName}.`);
    } catch (err) {
      setSaveState('error');
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được điểm chấm.'));
    }
  };

  const updateSelectedStamp = (patch: Partial<EssayGradeStamp>) => {
    if (!selectedStampId) return;
    updateStampsWithUndo((prev) =>
      prev.map((s) => (s.id === selectedStampId ? { ...s, ...patch } : s)),
    );
  };

  const applyCustomPreset = () => {
    const val = Number(customPointInput.replace(',', '.'));
    if (!Number.isFinite(val) || val < 0 || val > 20) {
      onNotify('Con điểm tự nhập phải là số từ 0 đến 20.');
      return;
    }
    const rounded = Math.round(val * 100) / 100;
    const preset: PalettePreset = {
      id: `custom_${rounded}`,
      kind: 'score',
      score: rounded,
      label: `+${formatVnScore(rounded)}`,
    };
    setArmedPreset(preset);
    onNotify(`Đã chọn con điểm +${formatVnScore(rounded)}. Kéo hoặc chạm vào bài làm để chấm.`);
  };

  const buildExportPayload = () => ({
    exam,
    submission,
    decryptedPages,
    stamps,
    totalScore,
    maxScore,
    teacherNote: teacherNote.trim(),
    pageRotations,
    gradedAtMs: lastSavedAtMs || Date.now(),
  });

  const handleExportPdf = async () => {
    if (decryptedPages.length === 0) {
      onNotify('Chưa giải mã xong ảnh bài làm để xuất PDF.');
      return;
    }
    setExportingPdf(true);
    try {
      await flushIfDirty();
      const filename = await exportEssayGradedPdf(buildExportPayload());
      onNotify(`Đã xuất PDF phiếu chấm & bài làm: ${filename}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không xuất được tệp PDF bài chấm.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleExportImages = async (mode: 'combined' | 'pages') => {
    if (decryptedPages.length === 0) {
      onNotify('Chưa giải mã xong ảnh bài làm để xuất ảnh.');
      return;
    }
    setExportingImage(true);
    try {
      await flushIfDirty();
      const count = await exportEssayGradedImage(buildExportPayload(), mode);
      onNotify(
        mode === 'combined'
          ? `Đã tải 1 ảnh phiếu chấm tổng hợp cho ${submission.studentName} (gửi ngay qua Zalo/Messenger).`
          : `Đã tải ${count} ảnh trang phiếu chấm bài.`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không xuất được ảnh bài chấm.');
    } finally {
      setExportingImage(false);
    }
  };

  const handleMarkReturnedToStudent = async () => {
    const now = Date.now();
    const saved = await commitSaveToFirestore(
      {
        returnedToStudent: true,
        returnedAtMs: now,
      },
      false,
    );
    if (saved) {
      setReturnedToStudent(true);
      setReturnedAtMs(now);
      onNotify(
        `Đã xác nhận Trả bài làm (${formatVnScore(saved.totalScore, true)}/${formatVnScore(saved.maxScore)} điểm) cho ${submission.studentName}.`,
      );
    }
  };

  const returnedStudentUrl = submission.id
    ? buildReturnedEssayUrl(exam.code, submission.id)
    : '';

  const handleCopyReturnedUrl = async () => {
    if (!returnedStudentUrl) return;
    if (!returnedToStudent) {
      await handleMarkReturnedToStudent();
    } else {
      await flushIfDirty();
    }
    try {
      await navigator.clipboard.writeText(returnedStudentUrl);
      setCopiedReturnLink(true);
      setTimeout(() => setCopiedReturnLink(false), 2200);
      onNotify('Đã sao chép link Trả bài làm (học sinh mở để xem phiếu điểm thành phần & nhận xét).');
    } catch {
      onNotify(`Link trả bài: ${returnedStudentUrl}`);
    }
  };

  const handleSwitchStudent = async (dir: 'prev' | 'next') => {
    await flushIfDirty();
    if (dir === 'prev') onPrevSubmission?.();
    else onNextSubmission?.();
  };

  const handleCloseModal = async () => {
    await flushIfDirty();
    onClose();
  };

  const jumpToStamp = (stamp: EssayGradeStamp) => {
    setSelectedStampId(stamp.id);
    const el = pageContainerRefs.current[stamp.pageIndex];
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#eef2f0] dark:bg-[#0d1411] text-[#17231e] dark:text-[#e6eee9]"
      role="dialog"
      aria-modal="true"
      aria-label={`Chấm bài tự luận trên giấy — ${submission.studentName}`}
    >
      {/* Top 3-Zone Studio Toolbar */}
      <header className="shrink-0 bg-white dark:bg-[#16201c] border-b border-[#cdd9d2] dark:border-[#2a3b33] px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-3">
        {/* Zone 1: Navigation & Student Meta */}
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => void handleCloseModal()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-bold hover:border-[#14503c] dark:hover:border-[#8fd3b6] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Quay lại</span>
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-sm sm:text-base font-bold truncate">
                {submission.studentName}
              </h2>
              <span className="text-xs text-[#546960] dark:text-[#98aea3] whitespace-nowrap shrink-0">
                Lớp {submission.studentClass}
              </span>
            </div>
            <div className="text-[11px] text-[#546960] dark:text-[#98aea3] truncate">
              {exam.title} · {decryptedPages.length} trang bài làm
            </div>
          </div>

          {(onPrevSubmission || onNextSubmission) && (
            <div className="hidden md:flex items-center gap-1 ml-1">
              <button
                type="button"
                disabled={!hasPrevSubmission}
                onClick={() => void handleSwitchStudent('prev')}
                title="Chấm bài học sinh trước"
                className="p-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] disabled:opacity-35 hover:border-[#14503c] cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={!hasNextSubmission}
                onClick={() => void handleSwitchStudent('next')}
                title="Chấm bài học sinh tiếp theo"
                className="p-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] disabled:opacity-35 hover:border-[#14503c] cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        {/* Zone 2: Paper Zoom, Undo & Auto-save Factual Status */}
        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#f1f5f3] dark:bg-[#101815] border border-[#dce6e0] dark:border-[#2a3b33]">
            <button
              type="button"
              disabled={zoomIdx <= 0}
              onClick={() => setZoomIdx((z) => Math.max(0, z - 1))}
              title="Thu nhỏ trang"
              className="p-1 rounded hover:bg-white dark:hover:bg-[#1c2a24] disabled:opacity-35 cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5 text-xs font-mono font-semibold tabular-nums min-w-[54px] text-center">
              {ZOOM_LABELS[zoomIdx]}
            </span>
            <button
              type="button"
              disabled={zoomIdx >= ZOOM_CLASSES.length - 1}
              onClick={() => setZoomIdx((z) => Math.min(ZOOM_CLASSES.length - 1, z + 1))}
              title="Phóng to trang"
              className="p-1 rounded hover:bg-white dark:hover:bg-[#1c2a24] disabled:opacity-35 cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            title="Hoàn tác thao tác chấm gần nhất (Ctrl+Z)"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold disabled:opacity-40 hover:border-[#14503c] cursor-pointer whitespace-nowrap shrink-0"
          >
            <Undo2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Hoàn tác</span>
          </button>

          <div className="text-xs font-medium px-2 whitespace-nowrap hidden xl:block">
            {saveState === 'saving' ? (
              <span className="text-[#14503c] dark:text-[#8fd3b6] inline-flex items-center gap-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Đang tự lưu...</span>
              </span>
            ) : saveState === 'dirty' ? (
              <span className="text-[#b45309] dark:text-[#fcd34d]">Đang chờ lưu...</span>
            ) : saveState === 'error' ? (
              <span className="text-[#b42318] dark:text-[#fda29b]" title={saveErrorText}>
                Lỗi lưu điểm
              </span>
            ) : saveState === 'saved' && lastSavedAtMs ? (
              <span className="text-[#0f6b4b] dark:text-[#7ee0b8] inline-flex items-center gap-1 tabular-nums">
                <Check className="w-3.5 h-3.5" />
                <span>
                  Đã lưu {new Date(lastSavedAtMs).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
                </span>
              </span>
            ) : (
              <span className="text-[#546960] dark:text-[#98aea3]">Chưa chấm điểm</span>
            )}
          </div>
        </div>

        {/* Zone 3: Total Score + Quick Save / Return Actions */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="px-3 py-1 rounded-lg bg-[#fff5f5] dark:bg-[#2c1515] border border-[#f5b8b8] dark:border-[#6e2c2c] text-xs font-bold text-[#c81e1e] dark:text-[#fda29b] tabular-nums whitespace-nowrap">
            Tổng: <span className="text-base">{formatVnScore(totalScore, true)}</span>/{formatVnScore(maxScore)}
          </div>

          <button
            type="button"
            onClick={() => void commitSaveToFirestore(undefined, true)}
            disabled={saveState === 'saving'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-bold hover:border-[#14503c] dark:hover:border-[#8fd3b6] cursor-pointer whitespace-nowrap"
          >
            <Check className="w-3.5 h-3.5 text-[#14503c] dark:text-[#8fd3b6]" />
            <span>Lưu điểm</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSidebarTab('slip');
              void handleMarkReturnedToStudent();
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-bold cursor-pointer whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{returnedToStudent ? 'Đã trả bài' : 'Trả bài làm'}</span>
          </button>
        </div>
      </header>

      {/* Main 2-Zone Body */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left/Center Zone: Non-scrolling Desk Frame (keeps Floating Score Palette fixed while paper scrolls) */}
        <div
          ref={deskFrameRef}
          className="relative flex-1 min-h-0 flex flex-col overflow-hidden"
        >
          {/* Floating Score Palette ("Giao diện nổi chọn con điểm") */}
          <aside
            ref={paletteBoxRef}
            aria-label="Bảng chọn con điểm nổi"
            className="absolute z-30 w-[268px] max-h-[calc(100%-24px)] overflow-y-auto rounded-xl bg-white/95 dark:bg-[#1a2621]/95 backdrop-blur-md border border-[#cdd9d2] dark:border-[#34463d] shadow-xl select-none"
          >
            {/* Draggable Grip Bar */}
            <div
              onPointerDown={handlePaletteGripPointerDown}
              onPointerMove={handlePaletteGripPointerMove}
              onPointerUp={handlePaletteGripPointerUp}
              onPointerCancel={handlePaletteGripPointerUp}
              className="px-3 py-2 border-b border-[#e5ede8] dark:border-[#2a3b33] flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing bg-[#f6f9f7] dark:bg-[#131d19] rounded-t-xl"
            >
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#17231e] dark:text-[#e6eee9]">
                <GripVertical className="w-3.5 h-3.5 text-[#546960]" />
                <span>Bảng điểm chấm nổi</span>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPaletteMinimized((v) => !v);
                }}
                onPointerDown={(e) => e.stopPropagation()}
                title={paletteMinimized ? 'Mở rộng bảng con điểm' : 'Thu gọn bảng con điểm'}
                className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 text-[#546960] cursor-pointer"
              >
                {paletteMinimized ? (
                  <Maximize2 className="w-3.5 h-3.5" />
                ) : (
                  <Minimize2 className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            {!paletteMinimized && (
              <div className="p-3 space-y-3">
                <p className="text-[11px] leading-snug text-[#546960] dark:text-[#98aea3]">
                  Kéo con điểm thả vào vị trí cần chấm trên giấy, hoặc bấm chọn rồi chạm lên bài làm.
                </p>

                {/* Primary requested scores: 0,25 | 0,5 | 1,0 */}
                <div className="grid grid-cols-3 gap-1.5">
                  {CORE_PALETTE_PRESETS.filter((p) => p.primary).map((preset) => {
                    const isArmed = armedPreset.id === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        draggable
                        onDragStart={(e) => {
                          setDraggingPreset(preset);
                          setArmedPreset(preset);
                          e.dataTransfer.setData('application/json', JSON.stringify(preset));
                          e.dataTransfer.effectAllowed = 'copy';
                        }}
                        onDragEnd={() => {
                          setDraggingPreset(null);
                          setHoverDropPage(null);
                        }}
                        onClick={() => setArmedPreset(preset)}
                        className={`py-2 px-2 rounded-lg border-2 text-sm font-extrabold tabular-nums transition-transform active:scale-95 cursor-grab active:cursor-grabbing ${
                          isArmed
                            ? 'bg-[#c81e1e] border-[#c81e1e] text-white shadow-sm'
                            : 'bg-[#fff5f5] dark:bg-[#2a1515] border-[#f2b3b3] dark:border-[#6e2c2c] text-[#c81e1e] dark:text-[#fda29b] hover:border-[#c81e1e]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                {/* Secondary scores & Red pen marks */}
                <div className="grid grid-cols-3 gap-1.5">
                  {CORE_PALETTE_PRESETS.filter((p) => !p.primary).map((preset) => {
                    const isArmed = armedPreset.id === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        draggable
                        onDragStart={(e) => {
                          setDraggingPreset(preset);
                          setArmedPreset(preset);
                          e.dataTransfer.setData('application/json', JSON.stringify(preset));
                          e.dataTransfer.effectAllowed = 'copy';
                        }}
                        onDragEnd={() => {
                          setDraggingPreset(null);
                          setHoverDropPage(null);
                        }}
                        onClick={() => setArmedPreset(preset)}
                        className={`py-1.5 px-1.5 rounded-lg border text-xs font-bold tabular-nums transition-colors cursor-grab active:cursor-grabbing ${
                          isArmed
                            ? 'bg-[#14503c] border-[#14503c] text-white'
                            : 'bg-white dark:bg-[#121a17] border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#c81e1e]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                {/* Custom score entry */}
                <div className="flex items-center gap-1.5 pt-1 border-t border-[#e5ede8] dark:border-[#2a3b33]">
                  <input
                    type="text"
                    value={customPointInput}
                    onChange={(e) => setCustomPointInput(e.target.value)}
                    placeholder="Điểm khác"
                    aria-label="Nhập con điểm tùy chọn"
                    className="w-20 px-2 py-1 rounded-md border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-xs font-bold text-[#c81e1e] dark:text-[#fda29b] tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={applyCustomPreset}
                    className="flex-1 py-1 px-2 rounded-md border border-[#c81e1e]/40 bg-[#fff5f5] dark:bg-[#2a1515] text-[11px] font-bold text-[#c81e1e] dark:text-[#fda29b] hover:bg-[#fee2e2] cursor-pointer whitespace-nowrap"
                  >
                    Chọn điểm này
                  </button>
                </div>

                {/* Component tag quick selector for next stamp */}
                <div className="space-y-1 pt-1 border-t border-[#e5ede8] dark:border-[#2a3b33]">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-[#546960] dark:text-[#98aea3]">
                    <span>Gắn mục thành phần:</span>
                    {activeTag && (
                      <button
                        type="button"
                        onClick={() => setActiveTag('')}
                        className="text-[#b42318] hover:underline cursor-pointer"
                      >
                        Bỏ gắn
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={activeTag}
                    onChange={(e) => setActiveTag(e.target.value)}
                    placeholder="VD: Câu 1a, Câu 2..."
                    className="w-full px-2 py-1 rounded-md border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-xs"
                  />
                  <div className="flex flex-wrap gap-1">
                    {QUICK_QUESTION_TAGS.slice(0, 6).map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setActiveTag((curr) => (curr === tag ? '' : tag))}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border cursor-pointer ${
                          activeTag === tag
                            ? 'bg-[#14503c] border-[#14503c] text-white'
                            : 'border-[#cdd9d2] dark:border-[#34463d] text-[#546960] dark:text-[#98aea3] hover:border-[#14503c]'
                        }`}
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </aside>

          {/* Scrollable Student Paper Pages */}
          <div
            ref={deskViewportRef}
            className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-6"
          >
            {decrypting ? (
            <div className="py-24 text-center space-y-3">
              <Loader2 className="w-8 h-8 animate-spin mx-auto text-[#14503c]" />
              <p className="text-sm text-[#546960] dark:text-[#98aea3]">
                Đang giải mã trang bài làm của học sinh...
              </p>
            </div>
          ) : decryptError ? (
            <div className="max-w-xl mx-auto mt-12 p-5 rounded-xl bg-[#fee4e2] dark:bg-[#3a1616] text-sm text-[#b42318] dark:text-[#fda29b]">
              {decryptError}
            </div>
          ) : decryptedPages.length === 0 ? (
            <div className="max-w-xl mx-auto mt-12 p-8 rounded-xl bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] text-center text-sm text-[#546960]">
              Không có trang ảnh bài làm nào để chấm.
            </div>
          ) : (
            <div className="space-y-6 pb-20">
              {decryptedPages.map((pg, idx) => {
                const rotatedInfo = rotatedPageMap[pg.pageIndex];
                const displaySrc = rotatedInfo?.dataUrl || pg.dataUrl;
                const pageStamps = stamps.filter((s) => s.pageIndex === pg.pageIndex);
                const pageScoreSum = computeStampsTotalScore(pageStamps);

                return (
                  <div
                    key={pg.pageIndex}
                    className={`mx-auto w-full ${ZOOM_CLASSES[zoomIdx]} bg-white dark:bg-[#18221e] border rounded-xl shadow-md overflow-hidden transition-colors ${
                      hoverDropPage === pg.pageIndex
                        ? 'border-2 border-[#c81e1e] ring-4 ring-[#c81e1e]/15'
                        : 'border-[#cdd9d2] dark:border-[#34463d]'
                    }`}
                  >
                    {/* Page Sheet Top Strip */}
                    <div className="px-4 py-2 bg-[#f8faf9] dark:bg-[#131d19] border-b border-[#e5ede8] dark:border-[#2a3b33] flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 font-bold">
                        <span>
                          Trang {idx + 1}/{decryptedPages.length}
                        </span>
                        <span className="text-[#546960] dark:text-[#98aea3] font-normal tabular-nums">
                          · {pageStamps.length} dấu chấm ({formatVnScore(pageScoreSum)} đ)
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-[#c81e1e] dark:text-[#fda29b] font-semibold hidden sm:inline">
                          Công cụ đang chọn: {armedPreset.label}
                          {activeTag ? ` (${activeTag})` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRotatePage(pg.pageIndex)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#cdd9d2] dark:border-[#34463d] hover:border-[#14503c] font-semibold cursor-pointer"
                          title="Xoay trang giấy 90°"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                          <span>Xoay 90°</span>
                        </button>
                      </div>
                    </div>

                    {/* Interactive Paper Surface */}
                    <div
                      ref={(el) => {
                        pageContainerRefs.current[pg.pageIndex] = el;
                      }}
                      onDragOver={(e) => handlePageDragOver(e, pg.pageIndex)}
                      onDragLeave={() =>
                        setHoverDropPage((curr) => (curr === pg.pageIndex ? null : curr))
                      }
                      onDrop={(e) => handlePageDrop(e, pg.pageIndex)}
                      onClick={(e) => {
                        // Clicking directly on the paper places the currently armed score stamp
                        if ((e.target as HTMLElement).closest('[data-grade-stamp="true"]')) return;
                        placePresetAtClientPoint(pg.pageIndex, e.clientX, e.clientY, armedPreset);
                      }}
                      className="relative w-full bg-white cursor-crosshair select-none overflow-hidden"
                    >
                      <img
                        src={displaySrc}
                        alt={`Bài làm trang ${idx + 1} của ${submission.studentName}`}
                        draggable={false}
                        className="w-full h-auto block pointer-events-none select-none"
                      />

                      {/* Placed Red-Ink Score Stamps */}
                      {pageStamps.map((stamp) => {
                        const isSelected = selectedStampId === stamp.id;
                        let stampDisplay = `+${formatVnScore(stamp.score)}`;
                        if (stamp.kind === 'correct') {
                          stampDisplay =
                            stamp.score > 0 ? `✓ +${formatVnScore(stamp.score)}` : '✓';
                        } else if (stamp.kind === 'wrong') {
                          stampDisplay =
                            stamp.score > 0 ? `✗ +${formatVnScore(stamp.score)}` : '✗';
                        } else if (stamp.kind === 'note') {
                          stampDisplay =
                            stamp.score > 0 ? `+${formatVnScore(stamp.score)}` : 'Ghi chú';
                        }

                        return (
                          <div
                            key={stamp.id}
                            data-grade-stamp="true"
                            ref={(el) => {
                              if (!el) return;
                              el.style.left = `${stamp.xPct}%`;
                              el.style.top = `${stamp.yPct}%`;
                            }}
                            className="absolute -translate-x-1/2 -translate-y-1/2 z-10 flex flex-col items-center"
                          >
                            {stamp.label && (
                              <span className="mb-0.5 px-1.5 py-0.5 rounded bg-[#fff5f5]/95 border border-[#c81e1e]/70 text-[10px] font-bold text-[#9b1c1c] whitespace-nowrap shadow-xs pointer-events-none">
                                {stamp.label}
                              </span>
                            )}

                            <button
                              type="button"
                              data-grade-stamp="true"
                              onPointerDown={(e) => handleStampPointerDown(e, stamp)}
                              onPointerMove={handleStampPointerMove}
                              onPointerUp={handleStampPointerUp}
                              onPointerCancel={handleStampPointerUp}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedStampId(stamp.id);
                                setSidebarTab('grade');
                              }}
                              title="Kéo để di chuyển vị trí hoặc bấm để sửa/xóa điểm"
                              className={`min-w-[52px] h-9 px-3 rounded-full border-2 font-extrabold text-sm tabular-nums bg-white/95 text-[#c81e1e] shadow-md cursor-move transition-transform ${
                                isSelected
                                  ? 'border-[#14503c] ring-4 ring-[#c81e1e]/25 scale-110'
                                  : 'border-[#c81e1e] hover:scale-105'
                              }`}
                            >
                              {stampDisplay}
                            </button>

                            {stamp.comment && (
                              <span className="mt-0.5 max-w-[180px] truncate px-1.5 py-0.5 rounded bg-white/95 border border-[#e05252] text-[10px] font-semibold text-[#b91c1c] shadow-xs pointer-events-none">
                                {stamp.comment}
                              </span>
                            )}

                            {isSelected && (
                              <button
                                type="button"
                                data-grade-stamp="true"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteStamp(stamp.id);
                                }}
                                title="Xóa con điểm này"
                                className="absolute -top-2 -right-2 w-5 h-5 rounded-full bg-[#b42318] text-white flex items-center justify-center shadow hover:bg-[#912018] cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          </div>
        </div>

        {/* Right Zone: Component Scores, Stamp Editor & Virtual Grade Slip ("Phiếu làm bài (ảo)") */}
        <aside className="w-full lg:w-[390px] xl:w-[420px] shrink-0 bg-white dark:bg-[#16201c] border-t lg:border-t-0 lg:border-l border-[#cdd9d2] dark:border-[#2a3b33] flex flex-col max-h-[45vh] lg:max-h-none">
          {/* Segmented Tab Switch */}
          <div className="p-2.5 border-b border-[#e5ede8] dark:border-[#2a3b33] shrink-0">
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#f1f5f3] dark:bg-[#101815]">
              <button
                type="button"
                onClick={() => setSidebarTab('grade')}
                className={`py-1.5 px-2.5 rounded-md text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                  sidebarTab === 'grade'
                    ? 'bg-white dark:bg-[#1d2b25] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                    : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                }`}
              >
                Điểm thành phần ({stamps.length})
              </button>
              <button
                type="button"
                onClick={() => setSidebarTab('slip')}
                className={`py-1.5 px-2.5 rounded-md text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                  sidebarTab === 'slip'
                    ? 'bg-white dark:bg-[#1d2b25] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                    : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                }`}
              >
                Phiếu làm bài &amp; Trả bài
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
            {sidebarTab === 'grade' ? (
              <>
                {/* Selected Stamp Quick Editor */}
                {selectedStamp && (
                  <div className="rounded-xl border border-[#f2b3b3] dark:border-[#6e2c2c] bg-[#fff8f8] dark:bg-[#271515] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#c81e1e] dark:text-[#fda29b]">
                        Chỉnh sửa điểm đang chọn (Trang {selectedStamp.pageIndex + 1})
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDeleteStamp(selectedStamp.id)}
                        className="inline-flex items-center gap-1 text-xs font-bold text-[#b42318] dark:text-[#fda29b] hover:underline cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Xóa điểm</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-1">
                      {[0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 0].map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => updateSelectedStamp({ score: v, kind: 'score' })}
                          className={`px-2 py-1 rounded border text-xs font-bold tabular-nums cursor-pointer ${
                            selectedStamp.score === v && selectedStamp.kind === 'score'
                              ? 'bg-[#c81e1e] border-[#c81e1e] text-white'
                              : 'bg-white dark:bg-[#18221e] border-[#cdd9d2] dark:border-[#34463d] text-[#c81e1e] dark:text-[#fda29b]'
                          }`}
                        >
                          {v === 0 ? '0 đ' : `+${formatVnScore(v)}`}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] font-semibold text-[#546960] dark:text-[#98aea3] mb-0.5">
                          Điểm số
                        </label>
                        <input
                          type="text"
                          value={String(selectedStamp.score).replace('.', ',')}
                          onChange={(e) => {
                            const num = Number(e.target.value.replace(',', '.'));
                            if (Number.isFinite(num) && num >= 0 && num <= 20) {
                              updateSelectedStamp({
                                score: Math.round(num * 100) / 100,
                              });
                            }
                          }}
                          className="w-full px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-xs font-bold tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#546960] dark:text-[#98aea3] mb-0.5">
                          Câu / Mục thành phần
                        </label>
                        <input
                          type="text"
                          value={selectedStamp.label || ''}
                          onChange={(e) =>
                            updateSelectedStamp({ label: e.target.value.slice(0, 60) })
                          }
                          placeholder="VD: Câu 1a"
                          className="w-full px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-[#546960] dark:text-[#98aea3] mb-0.5">
                        Ghi chú bút đỏ ngay tại điểm này
                      </label>
                      <input
                        type="text"
                        value={selectedStamp.comment || ''}
                        onChange={(e) =>
                          updateSelectedStamp({ comment: e.target.value.slice(0, 240) })
                        }
                        placeholder="VD: Thiếu điều kiện x > 0"
                        className="w-full px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-xs"
                      />
                    </div>
                  </div>
                )}

                {/* Total Score Summary & Manual Adjustment */}
                <div className="rounded-xl border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#121a17] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold">Tổng hợp điểm bài làm</span>
                    <span className="text-lg font-extrabold text-[#c81e1e] dark:text-[#fda29b] tabular-nums">
                      {formatVnScore(totalScore, true)} / {formatVnScore(maxScore)} đ
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <label className="block text-[11px] text-[#546960] dark:text-[#98aea3] mb-0.5">
                        Điều chỉnh tổng điểm (tùy chọn)
                      </label>
                      <input
                        type="text"
                        value={manualTotalOverride}
                        onChange={(e) => {
                          setManualTotalOverride(e.target.value);
                          scheduleAutoSave();
                        }}
                        placeholder={`Tự cộng: ${formatVnScore(computedSum)}`}
                        className="w-full px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-bold tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#546960] dark:text-[#98aea3] mb-0.5">
                        Thang điểm tối đa
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={maxScore}
                        onChange={(e) => {
                          const val = Math.max(1, Math.min(100, Number(e.target.value) || 10));
                          setMaxScore(val);
                          scheduleAutoSave();
                        }}
                        className="w-full px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-bold tabular-nums"
                      />
                    </div>
                  </div>
                </div>

                {/* Component Breakdown + Placed Stamps List */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wide text-[#546960] dark:text-[#98aea3]">
                      Các con điểm đã chấm trên giấy
                    </h3>
                    {stamps.length > 0 && (
                      confirmClearAll ? (
                        <div className="inline-flex items-center gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() => void handleClearAllGrading()}
                            className="font-bold text-[#b42318] hover:underline cursor-pointer"
                          >
                            Xác nhận xóa hết
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmClearAll(false)}
                            className="text-[#546960] hover:underline cursor-pointer"
                          >
                            Hủy
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmClearAll(true)}
                          className="text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:underline cursor-pointer"
                        >
                          Xóa hết điểm
                        </button>
                      )
                    )}
                  </div>

                  {stamps.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[#cdd9d2] dark:border-[#34463d] p-4 text-center text-xs text-[#546960] dark:text-[#98aea3]">
                      Chưa có con điểm nào. Hãy kéo điểm <strong>0,25</strong>, <strong>0,5</strong>,{' '}
                      <strong>1,0</strong> từ bảng nổi thả vào bài làm bên trái.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#e5ede8] dark:divide-[#26352e] rounded-xl border border-[#cdd9d2] dark:border-[#34463d] overflow-hidden">
                      {stamps.map((s, idx) => {
                        const isSel = selectedStampId === s.id;
                        return (
                          <div
                            key={s.id}
                            onClick={() => jumpToStamp(s)}
                            className={`px-3 py-2 flex items-center justify-between gap-2 text-xs cursor-pointer transition-colors ${
                              isSel
                                ? 'bg-[#fff5f5] dark:bg-[#2a1515]'
                                : 'hover:bg-[#f6f9f7] dark:hover:bg-[#1a2621]'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
                                {s.label || `Điểm #${idx + 1}`}
                                <span className="ml-1.5 font-normal text-[#546960] dark:text-[#98aea3]">
                                  · Trang {s.pageIndex + 1}
                                </span>
                              </div>
                              {s.comment && (
                                <div className="text-[11px] text-[#546960] dark:text-[#98aea3] truncate">
                                  {s.comment}
                                </div>
                              )}
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-extrabold text-sm text-[#c81e1e] dark:text-[#fda29b] tabular-nums">
                                {s.kind === 'correct'
                                  ? s.score > 0
                                    ? `✓ +${formatVnScore(s.score)}`
                                    : '✓'
                                  : s.kind === 'wrong'
                                    ? s.score > 0
                                      ? `✗ +${formatVnScore(s.score)}`
                                      : '✗'
                                    : `+${formatVnScore(s.score)}`}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteStamp(s.id);
                                }}
                                title="Xóa điểm này"
                                className="p-1 text-[#b42318] dark:text-[#fda29b] hover:bg-[#fee4e2] dark:hover:bg-[#3a1616] rounded cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Teacher Comment */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-[#17231e] dark:text-[#e6eee9]">
                    Nhận xét của giáo viên (hiện trên phiếu trả bài)
                  </label>
                  <textarea
                    rows={3}
                    value={teacherNote}
                    onChange={(e) => {
                      setTeacherNote(e.target.value);
                      scheduleAutoSave();
                    }}
                    placeholder="Nhập nhận xét chi tiết gửi học sinh..."
                    className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs"
                  />
                  <div className="flex flex-wrap gap-1">
                    {QUICK_TEACHER_NOTES.map((note) => (
                      <button
                        key={note}
                        type="button"
                        onClick={() => {
                          setTeacherNote((prev) => (prev ? `${prev} ${note}` : note));
                          scheduleAutoSave();
                        }}
                        className="px-2 py-0.5 rounded border border-[#cdd9d2] dark:border-[#34463d] text-[10px] text-[#546960] dark:text-[#98aea3] hover:border-[#14503c] cursor-pointer text-left"
                      >
                        + {note}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              /* Tab 2: Virtual Graded Slip ("Phiếu làm bài (ảo)") & Export / Return */
              <div className="space-y-4">
                <div className="rounded-xl border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] overflow-hidden shadow-xs">
                  <div className="bg-[#14503c] text-white px-4 py-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[10px] uppercase tracking-wider text-white/80">
                        Phiếu làm bài (ảo)
                      </div>
                      <div className="text-sm font-bold truncate">{exam.title}</div>
                    </div>
                    <div className="px-2.5 py-1 rounded-lg bg-white text-[#c81e1e] text-sm font-extrabold tabular-nums shrink-0">
                      {formatVnScore(totalScore, true)}/{formatVnScore(maxScore)}
                    </div>
                  </div>

                  <div className="p-3.5 space-y-3 text-xs">
                    <div className="grid grid-cols-2 gap-2 text-[11px] pb-2 border-b border-[#e5ede8] dark:border-[#26352e]">
                      <div>
                        <span className="text-[#546960] dark:text-[#98aea3] block">Học sinh</span>
                        <strong className="text-[#17231e] dark:text-[#e6eee9]">
                          {submission.studentName}
                        </strong>
                      </div>
                      <div>
                        <span className="text-[#546960] dark:text-[#98aea3] block">Lớp</span>
                        <strong className="text-[#17231e] dark:text-[#e6eee9]">
                          {submission.studentClass}
                        </strong>
                      </div>
                    </div>

                    <div>
                      <div className="font-bold text-[#17231e] dark:text-[#e6eee9] mb-1.5">
                        Điểm thành phần:
                      </div>
                      {componentRows.length === 0 ? (
                        <div className="text-[#546960] dark:text-[#98aea3] italic">
                          Tổng điểm trực tiếp: {formatVnScore(totalScore, true)}/{formatVnScore(maxScore)} đ
                        </div>
                      ) : (
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="border-b border-[#e5ede8] dark:border-[#26352e] text-[11px] text-[#546960] dark:text-[#98aea3]">
                              <th className="py-1 text-left font-semibold">Câu / Phần</th>
                              <th className="py-1 text-center font-semibold">Trang</th>
                              <th className="py-1 text-right font-semibold">Điểm</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#eef3f0] dark:divide-[#202d27]">
                            {componentRows.map((row) => (
                              <tr key={row.key}>
                                <td className="py-1.5 font-semibold">{row.label}</td>
                                <td className="py-1.5 text-center text-[#546960] dark:text-[#98aea3] tabular-nums">
                                  {row.pages.join(', ')}
                                </td>
                                <td className="py-1.5 text-right font-bold text-[#c81e1e] dark:text-[#fda29b] tabular-nums">
                                  +{formatVnScore(row.score)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>

                    {teacherNote.trim() && (
                      <div className="pt-2 border-t border-[#e5ede8] dark:border-[#26352e]">
                        <span className="font-bold block mb-0.5">Nhận xét:</span>
                        <p className="text-[#546960] dark:text-[#98aea3] whitespace-pre-wrap">
                          {teacherNote.trim()}
                        </p>
                      </div>
                    )}

                    <div className="pt-2 border-t border-[#e5ede8] dark:border-[#26352e] text-[11px] text-[#546960] dark:text-[#98aea3]">
                      Kèm {decryptedPages.length} trang bài làm có dấu chấm đỏ trực tiếp khi xuất PDF hoặc Ảnh.
                    </div>
                  </div>
                </div>

                {/* Export PDF & Image Actions */}
                <div className="space-y-2">
                  <button
                    type="button"
                    disabled={exportingPdf || decryptedPages.length === 0}
                    onClick={() => void handleExportPdf()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                  >
                    {exportingPdf ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <FileText className="w-4 h-4" />
                    )}
                    <span>Xuất Phiếu &amp; Bài chấm PDF (.pdf)</span>
                  </button>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={exportingImage || decryptedPages.length === 0}
                      onClick={() => void handleExportImages('combined')}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#edf6f1] dark:bg-[#163026] text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#e1efe7] disabled:opacity-50 cursor-pointer"
                    >
                      {exportingImage ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <FileImage className="w-3.5 h-3.5" />
                      )}
                      <span>Tải 1 Ảnh tổng hợp</span>
                    </button>
                    <button
                      type="button"
                      disabled={exportingImage || decryptedPages.length === 0}
                      onClick={() => void handleExportImages('pages')}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-bold hover:border-[#14503c] disabled:opacity-50 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Tải từng trang PNG</span>
                    </button>
                  </div>
                </div>

                {/* Return Graded Paper to Student */}
                <div className="rounded-xl border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#121a17] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold">
                      <FileCheck2 className="w-4 h-4 text-[#0f6b4b]" />
                      <span>Trả bài làm cho học sinh</span>
                    </div>
                    {returnedToStudent && (
                      <span className="text-[11px] font-bold text-[#0f6b4b] dark:text-[#7ee0b8] inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Đã trả bài</span>
                      </span>
                    )}
                  </div>

                  <p className="text-[11px] text-[#546960] dark:text-[#98aea3]">
                    Bấm để lưu trạng thái đã trả bài và sao chép link xem phiếu điểm thành phần gửi về lại cho học sinh (hoặc gửi file PDF / Ảnh vừa tải qua Zalo).
                  </p>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleMarkReturnedToStudent()}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#0f6b4b] hover:bg-[#0c563c] text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{returnedToStudent ? 'Cập nhật kết quả trả bài' : 'Xác nhận Trả bài làm'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleCopyReturnedUrl()}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-bold hover:border-[#14503c] cursor-pointer whitespace-nowrap"
                    >
                      {copiedReturnLink ? (
                        <Check className="w-3.5 h-3.5 text-[#0f6b4b]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedReturnLink ? 'Đã chép link' : 'Chép link trả bài'}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
