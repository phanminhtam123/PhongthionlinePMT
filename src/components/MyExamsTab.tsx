import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Eye,
  FolderLock,
  GraduationCap,
  Link2,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Shuffle,
  Trash2,
  Unlock,
  Upload,
  Video,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  DEFAULT_EXAM_RESULT_OPTIONS,
  FIELD_LIMITS,
  describeExamResultOptions,
  detectResultPreset,
  formatExamMinutes,
  formatMaxAttempts,
  getPresetResultOptions,
  getSafeSolutionVideoUrl,
  hasActiveStudentShuffle,
  hasAnyStudentResult,
  normalizeExamMinutes,
  normalizeMaxAttempts,
  resolveExamResultOptions,
  type ExamAuditReport,
  type ExamDraft,
  type ExamKeyRecord,
  type ExamResultOptions,
  type ExamResultPreset,
  type FileImportSummary,
  type UserProfile,
} from '../types/exam';
import { auditExam } from '../lib/mathParser';
import {
  buildOnlineExamUrl,
  extractUploadedExamFile,
  getBaseWebUrl,
} from '../lib/webExport';
import { formatFirestoreErrorForUser, saveExamToCloud, utf8ByteLength } from '../lib/firebase';
import { SolutionVideoModal } from './SolutionVideoModal';

export type BatchItemStatus =
  | 'queued'
  | 'parsing'
  | 'ready'
  | 'needs_review'
  | 'saving'
  | 'saved'
  | 'error';

export interface BatchExamItem {
  id: string;
  file: File;
  fileName: string;
  examName: string;
  school: string;
  cls: string;
  minutes: number;
  minutesText: string;
  maxAttempts: number;
  show: boolean;
  resultOptions: ExamResultOptions;
  status: BatchItemStatus;
  progressLabel?: string;
  summary?: FileImportSummary;
  audit?: ExamAuditReport;
  savedRecord?: ExamKeyRecord;
  errorMessage?: string;
}

interface MyExamsTabProps {
  user: User;
  profile: UserProfile | null;
  cloudExams: ExamKeyRecord[];
  loadingExams: boolean;
  defaultSchool: string;
  defaultCls: string;
  defaultMinutes: number;
  defaultShow: boolean;
  defaultResultOptions?: ExamResultOptions;
  pendingBatchFiles: File[] | null;
  onConsumePendingBatchFiles: () => void;
  onRefreshExams: () => Promise<void>;
  onExamSavedToCloud: (record: ExamKeyRecord) => void;
  onSelectExamForEdit: (exam: ExamKeyRecord) => void;
  onShuffleExam?: (exam: ExamKeyRecord) => void;
  onGoToAuditExam: (exam: ExamKeyRecord) => void;
  onLoadBatchItemForReview: (draft: ExamDraft, summary: FileImportSummary) => void;
  onGoToStatsForExam: (code: string) => void;
  onToggleLockExam?: (exam: ExamKeyRecord) => Promise<void>;
  onUpdateSolutionVideoUrl?: (exam: ExamKeyRecord, videoUrl: string) => Promise<void>;
  onBatchUpdateResultOptions?: (
    exams: ExamKeyRecord[],
    options: ExamResultOptions,
  ) => Promise<{ updatedCodes: string[]; failed: Array<{ code: string; name: string; reason: string }> }>;
  onDeleteCloudExam: (code: string) => Promise<void>;
  onOpenExamInApp: (targetUrl: string) => void;
  onPreviewAsStudent?: (exam: ExamKeyRecord) => void;
  onCreateNewExam: () => void;
  onNotify: (msg: string) => void;
}

function deriveExamNameFromFile(fileName: string, detectedName?: string): string {
  const fromMeta = String(detectedName ?? '').trim();
  if (fromMeta.length >= FIELD_LIMITS.NAME_MIN) {
    return fromMeta.slice(0, FIELD_LIMITS.NAME_MAX);
  }
  const stem = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (stem || 'Đề thi mới').slice(0, FIELD_LIMITS.NAME_MAX);
}

function makeBatchId(): string {
  return `b_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function MyExamsTab({
  user,
  profile,
  cloudExams,
  loadingExams,
  defaultSchool,
  defaultCls,
  defaultMinutes,
  defaultShow,
  defaultResultOptions,
  pendingBatchFiles,
  onConsumePendingBatchFiles,
  onRefreshExams,
  onExamSavedToCloud,
  onSelectExamForEdit,
  onShuffleExam,
  onGoToAuditExam,
  onLoadBatchItemForReview,
  onGoToStatsForExam,
  onToggleLockExam,
  onUpdateSolutionVideoUrl,
  onBatchUpdateResultOptions,
  onDeleteCloudExam,
  onOpenExamInApp,
  onPreviewAsStudent,
  onCreateNewExam,
  onNotify,
}: MyExamsTabProps) {
  const [lockingCode, setLockingCode] = useState<string | null>(null);
  const [videoModalExamCode, setVideoModalExamCode] = useState<string | null>(null);
  const multiFileInputRef = useRef<HTMLInputElement>(null);
  const processingRef = useRef(false);
  const cancelRequestedRef = useRef(false);
  const queueRef = useRef<BatchExamItem[]>([]);

  const [batchSchool, setBatchSchool] = useState(defaultSchool);
  const [batchCls, setBatchCls] = useState(defaultCls);
  const [batchMinutes, setBatchMinutes] = useState<number>(normalizeExamMinutes(defaultMinutes));
  const [batchMinutesText, setBatchMinutesText] = useState<string>(
    String(normalizeExamMinutes(defaultMinutes)),
  );
  const [batchMaxAttempts, setBatchMaxAttempts] = useState<number>(0);
  const [batchResultOptions, setBatchResultOptions] = useState<ExamResultOptions>(() =>
    defaultResultOptions
      ? { ...defaultResultOptions }
      : resolveExamResultOptions({ show: defaultShow, resultOptions: DEFAULT_EXAM_RESULT_OPTIONS }),
  );
  const [autoSaveValid, setAutoSaveValid] = useState(true);
  const [isDragging, setIsDragging] = useState(false);

  const [queue, setQueue] = useState<BatchExamItem[]>([]);
  const [isProcessingQueue, setIsProcessingQueue] = useState(false);
  const [savingAllReady, setSavingAllReady] = useState(false);

  const [searchTerm, setSearchTerm] = useState('');
  const [classFilter, setClassFilter] = useState('__all__');
  const [sortBy, setSortBy] = useState<'recent' | 'name' | 'questions'>('recent');
  const [copiedCode, setCopiedCode] = useState('');
  const [confirmDeleteCode, setConfirmDeleteCode] = useState<string | null>(null);

  // Bulk Result Display Options panel state
  const [showResultPanel, setShowResultPanel] = useState(true);
  const [selectedExamCodes, setSelectedExamCodes] = useState<string[]>([]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [dropdownSearch, setDropdownSearch] = useState('');
  const [applyingBulkResult, setApplyingBulkResult] = useState(false);
  const [bulkResultFeedback, setBulkResultFeedback] = useState<{
    okCount: number;
    failed: Array<{ code: string; name: string; reason: string }>;
  } | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const baseUrl = useMemo(() => getBaseWebUrl(), []);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [dropdownOpen]);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  useEffect(() => {
    return () => {
      cancelRequestedRef.current = true;
    };
  }, []);

  // Strict per-owner defense-in-depth filter
  const ownExams = useMemo(
    () => cloudExams.filter((ex) => ex.ownerId === user.uid),
    [cloudExams, user.uid],
  );

  // Drop stale selections if an exam was deleted
  useEffect(() => {
    const validCodes = new Set(ownExams.map((ex) => ex.code));
    setSelectedExamCodes((prev) => {
      const next = prev.filter((c) => validCodes.has(c));
      return next.length === prev.length ? prev : next;
    });
  }, [ownExams]);

  const toggleSelectExam = (code: string) => {
    setSelectedExamCodes((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  };

  const dropdownFilteredExams = useMemo(() => {
    const q = dropdownSearch.trim().toLowerCase();
    if (!q) return ownExams;
    return ownExams.filter(
      (ex) =>
        ex.name.toLowerCase().includes(q) ||
        ex.code.toLowerCase().includes(q) ||
        ex.cls.toLowerCase().includes(q),
    );
  }, [ownExams, dropdownSearch]);

  const handleApplyBulkResultOptions = async (targets: ExamKeyRecord[]) => {
    if (!onBatchUpdateResultOptions || targets.length === 0 || applyingBulkResult) return;
    setApplyingBulkResult(true);
    setBulkResultFeedback(null);
    try {
      const res = await onBatchUpdateResultOptions(targets, batchResultOptions);
      setBulkResultFeedback({ okCount: res.updatedCodes.length, failed: res.failed });
      setDropdownOpen(false);
    } finally {
      setApplyingBulkResult(false);
    }
  };

  const uniqueClasses = useMemo(() => {
    const set = new Set<string>();
    ownExams.forEach((ex) => {
      const c = ex.cls.trim();
      if (c) set.add(c);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [ownExams]);

  const filteredExams = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = ownExams.filter((ex) => {
      if (classFilter !== '__all__' && ex.cls.trim() !== classFilter) return false;
      if (!q) return true;
      return (
        ex.name.toLowerCase().includes(q) ||
        ex.code.toLowerCase().includes(q) ||
        ex.cls.toLowerCase().includes(q) ||
        ex.school.toLowerCase().includes(q)
      );
    });
    if (sortBy === 'name') {
      return [...list].sort((a, b) => a.name.localeCompare(b.name, 'vi'));
    }
    if (sortBy === 'questions') {
      return [...list].sort((a, b) => b.questionCount - a.questionCount);
    }
    return list;
  }, [ownExams, searchTerm, classFilter, sortBy]);

  const updateQueueItem = (id: string, patch: Partial<BatchExamItem>) => {
    setQueue((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const saveSingleBatchItem = async (item: BatchExamItem): Promise<ExamKeyRecord | null> => {
    if (!item.summary || !item.audit || !item.audit.canExport) {
      return null;
    }
    const srcBytes = utf8ByteLength(item.summary.latex);
    if (srcBytes > FIELD_LIMITS.SRC_MAX) {
      updateQueueItem(item.id, {
        status: 'error',
        errorMessage: `Nội dung đề (${Math.round(srcBytes / 1024)} KB) vượt quá giới hạn ${Math.round(FIELD_LIMITS.SRC_MAX / 1024)} KB (có thể do ảnh quá lớn).`,
      });
      return null;
    }

    updateQueueItem(item.id, { status: 'saving', progressLabel: 'Đang lưu lên kho đề riêng...' });
    try {
      const itemDraft: ExamDraft = {
        code: '',
        name: item.examName.trim() || deriveExamNameFromFile(item.fileName),
        school: item.school.trim(),
        cls: item.cls.trim(),
        minutes: normalizeExamMinutes(item.minutes),
        maxAttempts: normalizeMaxAttempts(item.maxAttempts),
        show: hasAnyStudentResult(item.resultOptions),
        resultOptions: item.resultOptions,
        src: item.summary.latex,
      };
      const saved = await saveExamToCloud(itemDraft, item.audit.questions);
      onExamSavedToCloud(saved);
      updateQueueItem(item.id, {
        status: 'saved',
        savedRecord: saved,
        progressLabel: undefined,
        errorMessage: undefined,
      });
      return saved;
    } catch (err) {
      const msg = formatFirestoreErrorForUser(err, 'Không lưu được đề lên đám mây.');
      updateQueueItem(item.id, {
        status: 'error',
        progressLabel: undefined,
        errorMessage: msg,
      });
      return null;
    }
  };

  const processQueuedItems = async (shouldAutoSave: boolean) => {
    if (processingRef.current) return;
    processingRef.current = true;
    cancelRequestedRef.current = false;
    setIsProcessingQueue(true);

    let savedCount = 0;
    let reviewCount = 0;
    let readyCount = 0;
    let errorCount = 0;

    try {
      while (!cancelRequestedRef.current) {
        const nextItem = queueRef.current.find((item) => item.status === 'queued');
        if (!nextItem) break;

        updateQueueItem(nextItem.id, {
          status: 'parsing',
          progressLabel: 'Đang đọc tệp & nhận dạng câu hỏi...',
          errorMessage: undefined,
        });

        try {
          const summary = await extractUploadedExamFile(nextItem.file, (progress) => {
            updateQueueItem(nextItem.id, {
              progressLabel: `Bước ${progress.step}/4: ${progress.label}`,
            });
          });

          if (summary.questionCount === 0) {
            errorCount++;
            updateQueueItem(nextItem.id, {
              status: 'error',
              progressLabel: undefined,
              errorMessage:
                'Không nhận diện được câu hỏi nào (mỗi câu cần bắt đầu bằng "Câu 1.", "Bài 1." hoặc \\begin{ex}).',
            });
            continue;
          }

          const resolvedName = deriveExamNameFromFile(nextItem.fileName, summary.detectedMeta?.name);
          const resolvedSchool = summary.detectedMeta?.school || nextItem.school;
          const resolvedCls = summary.detectedMeta?.cls || nextItem.cls;
          const resolvedMinutes =
            typeof summary.detectedMeta?.minutes === 'number' && summary.detectedMeta.minutes > 0
              ? normalizeExamMinutes(summary.detectedMeta.minutes)
              : normalizeExamMinutes(nextItem.minutes);

          const itemDraft: ExamDraft = {
            code: '',
            name: resolvedName,
            school: resolvedSchool,
            cls: resolvedCls,
            minutes: resolvedMinutes,
            maxAttempts: normalizeMaxAttempts(nextItem.maxAttempts),
            show: nextItem.show,
            src: summary.latex,
          };
          const audit = auditExam(itemDraft);

          const updatedItem: BatchExamItem = {
            ...nextItem,
            examName: resolvedName,
            school: resolvedSchool,
            cls: resolvedCls,
            minutes: resolvedMinutes,
            minutesText: String(resolvedMinutes),
            summary,
            audit,
            progressLabel: undefined,
          };

          if (!audit.canExport) {
            reviewCount++;
            updateQueueItem(nextItem.id, {
              examName: resolvedName,
              school: resolvedSchool,
              cls: resolvedCls,
              minutes: resolvedMinutes,
              minutesText: String(resolvedMinutes),
              summary,
              audit,
              status: 'needs_review',
              progressLabel: undefined,
            });
          } else if (shouldAutoSave) {
            updateQueueItem(nextItem.id, {
              examName: resolvedName,
              school: resolvedSchool,
              cls: resolvedCls,
              minutes: resolvedMinutes,
              minutesText: String(resolvedMinutes),
              summary,
              audit,
              status: 'saving',
              progressLabel: 'Đang lưu vào kho đề riêng...',
            });
            const saved = await saveSingleBatchItem(updatedItem);
            if (saved) {
              savedCount++;
            } else {
              errorCount++;
            }
          } else {
            readyCount++;
            updateQueueItem(nextItem.id, {
              examName: resolvedName,
              school: resolvedSchool,
              cls: resolvedCls,
              minutes: resolvedMinutes,
              minutesText: String(resolvedMinutes),
              summary,
              audit,
              status: 'ready',
              progressLabel: undefined,
            });
          }
        } catch (err) {
          errorCount++;
          const msg =
            err instanceof Error
              ? err.message
              : 'Không đọc được tệp. Hãy dùng .tex, .docx hoặc .pdf.';
          updateQueueItem(nextItem.id, {
            status: 'error',
            progressLabel: undefined,
            errorMessage: msg,
          });
        }
      }

      if (cancelRequestedRef.current) {
        onNotify('Đã dừng xử lý các tệp còn lại trong hàng đợi.');
      } else if (savedCount + reviewCount + readyCount + errorCount > 0) {
        const parts = [
          savedCount > 0 ? `đã lưu ${savedCount} đề` : '',
          readyCount > 0 ? `${readyCount} đề sẵn sàng lưu` : '',
          reviewCount > 0 ? `${reviewCount} đề cần kiểm duyệt` : '',
          errorCount > 0 ? `${errorCount} tệp lỗi` : '',
        ].filter(Boolean);
        onNotify(`Hoàn tất tải lên hàng loạt: ${parts.join(' · ')}.`);
      }
    } finally {
      processingRef.current = false;
      setIsProcessingQueue(false);
    }
  };

  const enqueueFiles = (files: FileList | File[]) => {
    const arr = Array.from(files).filter((f) => f && f.size > 0);
    if (arr.length === 0) return;

    const initialMins = normalizeExamMinutes(batchMinutes);
    const newItems: BatchExamItem[] = arr.map((file) => ({
      id: makeBatchId(),
      file,
      fileName: file.name,
      examName: deriveExamNameFromFile(file.name),
      school: batchSchool.trim(),
      cls: batchCls.trim(),
      minutes: initialMins,
      minutesText: String(initialMins),
      maxAttempts: normalizeMaxAttempts(batchMaxAttempts),
      show: hasAnyStudentResult(batchResultOptions),
      resultOptions: { ...batchResultOptions },
      status: 'queued',
    }));

    const nextQueue = [...queueRef.current, ...newItems];
    queueRef.current = nextQueue;
    setQueue(nextQueue);
    void processQueuedItems(autoSaveValid);
  };

  // Pick up files forwarded from Tab 0 (Thông tin đề) multi-file button
  useEffect(() => {
    if (pendingBatchFiles && pendingBatchFiles.length > 0) {
      enqueueFiles(pendingBatchFiles);
      onConsumePendingBatchFiles();
    }
  }, [pendingBatchFiles]);

  const handleSaveAllReady = async () => {
    const readyItems = queue.filter((i) => i.status === 'ready');
    if (readyItems.length === 0 || savingAllReady) return;
    setSavingAllReady(true);
    let ok = 0;
    try {
      for (const item of readyItems) {
        const saved = await saveSingleBatchItem(item);
        if (saved) ok++;
      }
      if (ok > 0) {
        onNotify(`Đã lưu ${ok}/${readyItems.length} đề thi vào kho riêng của bạn.`);
      }
    } finally {
      setSavingAllReady(false);
    }
  };

  const handleRetryItem = (id: string) => {
    setQueue((prev) => {
      const next = prev.map((item) =>
        item.id === id ? { ...item, status: 'queued' as BatchItemStatus, errorMessage: undefined } : item,
      );
      queueRef.current = next;
      return next;
    });
    void processQueuedItems(autoSaveValid);
  };

  const handleCopyLink = async (code: string) => {
    const link = buildOnlineExamUrl(code, baseUrl);
    try {
      await navigator.clipboard.writeText(link);
      setCopiedCode(code);
      onNotify(`Đã sao chép link web đề ${code}.`);
      setTimeout(() => setCopiedCode((prev) => (prev === code ? '' : prev)), 2000);
    } catch {
      onNotify('Không sao chép tự động được.');
    }
  };

  const queueStats = useMemo(() => {
    const total = queue.length;
    const saved = queue.filter((i) => i.status === 'saved').length;
    const ready = queue.filter((i) => i.status === 'ready').length;
    const review = queue.filter((i) => i.status === 'needs_review').length;
    const error = queue.filter((i) => i.status === 'error').length;
    const pending = queue.filter(
      (i) => i.status === 'queued' || i.status === 'parsing' || i.status === 'saving',
    ).length;
    return { total, saved, ready, review, error, pending };
  }, [queue]);

  const roleText =
    profile?.role === 'admin' ? 'Quản trị · Giáo viên' : 'Giáo viên đã xác thực';

  return (
    <div className="space-y-6">
      {/* Private Account Workspace Header */}
      <section className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6] flex items-center justify-center shrink-0">
            <FolderLock className="w-5 h-5" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-[#17231e] dark:text-[#e6eee9]">
                Kho đề thi riêng của tôi
              </h2>
              <span className="px-2 py-0.5 rounded bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6] text-[11px] font-bold">
                {roleText}
              </span>
            </div>
            <p className="text-xs text-[#546960] dark:text-[#98aea3]">
              Tài khoản <strong className="text-[#17231e] dark:text-[#e6eee9]">{user.email}</strong> · Phân luồng quản lý riêng: bạn chỉ thấy, chỉnh sửa và xem thống kê các đề do chính tài khoản này tạo ra.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          <button
            type="button"
            onClick={onCreateNewExam}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Soạn 1 đề mới</span>
          </button>
          <button
            type="button"
            disabled={loadingExams}
            onClick={onRefreshExams}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] disabled:opacity-60 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingExams ? 'animate-spin' : ''}`} />
            <span>Làm mới ({ownExams.length})</span>
          </button>
        </div>
      </section>

      {/* Multi-Exam Batch Upload Section */}
      <section className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
              Upload nhiều đề thi cùng lúc (.tex / .docx / .pdf)
            </h3>
            <p className="text-xs text-[#546960] dark:text-[#98aea3]">
              Chọn hoặc kéo thả nhiều tệp đề cùng lúc. Hệ thống tự tách câu, kiểm duyệt từng đề và lưu trực tiếp vào kho riêng của tài khoản này.
            </p>
          </div>
          <button
            type="button"
            onClick={() => multiFileInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-4 h-4" />
            <span>Chọn nhiều tệp đề thi</span>
          </button>
          <input
            ref={multiFileInputRef}
            type="file"
            multiple
            accept=".tex,.docx,.pdf,.png,.jpg,.jpeg,.webp,.txt,.doc"
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                enqueueFiles(e.target.files);
              }
              e.target.value = '';
            }}
          />
        </div>

        {/* Default Metadata for Batch Upload */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#4a5d54] dark:text-[#a2b5ab] mb-1">
              Trường mặc định (nếu tệp chưa ghi)
            </label>
            <input
              type="text"
              maxLength={FIELD_LIMITS.SCHOOL_MAX}
              value={batchSchool}
              onChange={(e) => setBatchSchool(e.target.value)}
              placeholder="Ví dụ: THPT Chi Lăng"
              className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#4a5d54] dark:text-[#a2b5ab] mb-1">
              Lớp / Khối mặc định
            </label>
            <input
              type="text"
              maxLength={FIELD_LIMITS.CLS_MAX}
              value={batchCls}
              onChange={(e) => setBatchCls(e.target.value)}
              placeholder="Ví dụ: 12A1"
              className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#4a5d54] dark:text-[#a2b5ab] mb-1">
              Thời gian mặc định (phút — 0 = tự do)
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={batchMinutesText}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, '');
                if (digits === '') {
                  setBatchMinutesText('');
                  setBatchMinutes(0);
                  return;
                }
                const num = Math.min(FIELD_LIMITS.MINUTES_MAX, parseInt(digits, 10));
                setBatchMinutesText(String(num));
                setBatchMinutes(num);
              }}
              onBlur={() => {
                if (batchMinutesText === '') {
                  setBatchMinutesText('0');
                  setBatchMinutes(0);
                }
              }}
              placeholder="0 (Làm tự do)"
              className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#4a5d54] dark:text-[#a2b5ab] mb-1">
              Số lần làm bài mặc định
            </label>
            <select
              value={batchMaxAttempts}
              onChange={(e) => setBatchMaxAttempts(normalizeMaxAttempts(Number(e.target.value)))}
              className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            >
              <option value={0}>Nhiều lần (mặc định)</option>
              <option value={1}>Tối đa 1 lần</option>
              <option value={2}>Tối đa 2 lần</option>
              <option value={3}>Tối đa 3 lần</option>
              <option value={5}>Tối đa 5 lần</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-[#17231e] dark:text-[#e6eee9]">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoSaveValid}
              onChange={(e) => setAutoSaveValid(e.target.checked)}
              className="w-4 h-4 accent-[#14503c] rounded"
            />
            <span>Tự động lưu lên kho đề riêng ngay sau khi nhận dạng xong (với đề không có lỗi)</span>
          </label>
          <label className="inline-flex flex-wrap items-center gap-2 select-none">
            <span className="font-medium text-[#4a5d54] dark:text-[#a2b5ab]">
              Hiển thị sau nộp bài:
            </span>
            <select
              value={
                detectResultPreset(batchResultOptions) === 'custom'
                  ? 'full_solution'
                  : detectResultPreset(batchResultOptions)
              }
              onChange={(e) =>
                setBatchResultOptions(
                  getPresetResultOptions(
                    e.target.value as ExamResultPreset,
                    batchResultOptions.requireLoginForResults,
                  ),
                )
              }
              className="px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs font-medium text-[#17231e] dark:text-[#e6eee9]"
              title={describeExamResultOptions(batchResultOptions)}
            >
              <option value="score_only">Chỉ biết điểm</option>
              <option value="correct_wrong">Điểm &amp; Các câu đúng/sai</option>
              <option value="answer_key">Điểm, Đúng/sai &amp; Đáp án</option>
              <option value="full_solution">Đầy đủ + Lời giải chi tiết</option>
              <option value="hidden">Ẩn kết quả (công bố sau)</option>
            </select>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={batchResultOptions.requireLoginForResults}
              onChange={(e) =>
                setBatchResultOptions((prev) => ({
                  ...prev,
                  requireLoginForResults: e.target.checked,
                }))
              }
              className="w-4 h-4 accent-[#14503c] rounded"
            />
            <span>Chỉ xem kết quả khi đã đăng nhập</span>
          </label>
        </div>

        {/* Drag & Drop Area */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
              enqueueFiles(e.dataTransfer.files);
            }
          }}
          onClick={() => multiFileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              multiFileInputRef.current?.click();
            }
          }}
          className={`rounded-xl border-2 border-dashed p-6 text-center cursor-pointer transition-colors ${
            isDragging
              ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026]'
              : 'border-[#a6bdb1] dark:border-[#3a5247] bg-[#f8faf9] dark:bg-[#131c18] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
          }`}
        >
          <Upload className="w-6 h-6 mx-auto text-[#14503c] dark:text-[#8fd3b6] mb-2" />
          <p className="text-sm font-semibold text-[#17231e] dark:text-[#e6eee9]">
            Kéo thả nhiều tệp đề thi vào đây hoặc bấm để chọn
          </p>
          <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-1">
            Hỗ trợ đồng thời nhiều tệp .tex, .docx, .pdf, ảnh đề — tự xử lý tuần tự và cấp mã đề riêng từng tệp.
          </p>
        </div>

        {/* Batch Upload Queue Table */}
        {queue.length > 0 && (
          <div className="space-y-3 pt-2 border-t border-[#e5ede8] dark:border-[#26352e]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] tabular-nums">
                Hàng đợi tải lên: {queueStats.total} tệp
                {queueStats.saved > 0 ? ` · Đã lưu ${queueStats.saved}` : ''}
                {queueStats.ready > 0 ? ` · Sẵn sàng ${queueStats.ready}` : ''}
                {queueStats.review > 0 ? ` · Cần kiểm duyệt ${queueStats.review}` : ''}
                {queueStats.error > 0 ? ` · Lỗi ${queueStats.error}` : ''}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {queueStats.ready > 0 && (
                  <button
                    type="button"
                    disabled={savingAllReady || isProcessingQueue}
                    onClick={handleSaveAllReady}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] disabled:opacity-60 transition-colors"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>
                      {savingAllReady
                        ? 'Đang lưu...'
                        : `Lưu tất cả đề hợp lệ (${queueStats.ready})`}
                    </span>
                  </button>
                )}
                {isProcessingQueue && (
                  <button
                    type="button"
                    onClick={() => {
                      cancelRequestedRef.current = true;
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#f04438]/50 text-[#b42318] dark:text-[#fda29b] text-xs font-semibold hover:bg-[#fef3f2] dark:hover:bg-[#2b1414] transition-colors"
                  >
                    <span>Dừng hàng đợi</span>
                  </button>
                )}
                {!isProcessingQueue && (
                  <button
                    type="button"
                    onClick={() => {
                      queueRef.current = [];
                      setQueue([]);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9] transition-colors"
                  >
                    <span>Xóa hàng đợi</span>
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-2.5">
              {queue.map((item) => {
                const isBusy = item.status === 'parsing' || item.status === 'saving';
                const canEditMeta = item.status === 'ready' || item.status === 'needs_review';
                return (
                  <div
                    key={item.id}
                    className={`rounded-xl border p-3.5 space-y-2.5 ${
                      item.status === 'saved'
                        ? 'border-[#14503c]/35 dark:border-[#8fd3b6]/35 bg-[#f4faf7] dark:bg-[#13261f]'
                        : item.status === 'needs_review'
                          ? 'border-amber-300 dark:border-amber-700/60 bg-amber-50/70 dark:bg-amber-950/25'
                          : item.status === 'error'
                            ? 'border-[#f04438]/40 bg-[#fef3f2] dark:bg-[#2b1414]'
                            : 'border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#131c18]'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {isBusy && (
                            <Loader2 className="w-4 h-4 animate-spin text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
                          )}
                          {item.status === 'saved' && (
                            <CheckCircle2 className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
                          )}
                          {item.status === 'needs_review' && (
                            <AlertTriangle className="w-4 h-4 text-[#b54708] dark:text-[#fec84b] shrink-0" />
                          )}
                          {item.status === 'error' && (
                            <AlertTriangle className="w-4 h-4 text-[#b42318] dark:text-[#fda29b] shrink-0" />
                          )}
                          <span className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
                            {item.examName}
                          </span>
                          <span className="text-[11px] font-mono text-[#546960] dark:text-[#98aea3] truncate">
                            ({item.fileName})
                          </span>
                        </div>

                        <div className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                          {item.status === 'queued' && 'Đang chờ đến lượt xử lý...'}
                          {isBusy && (item.progressLabel || 'Đang xử lý...')}
                          {item.status === 'saved' && item.savedRecord && (
                            <span className="text-[#14503c] dark:text-[#8fd3b6] font-semibold">
                              Đã lưu vào kho đề riêng · Mã đề: {item.savedRecord.code} ·{' '}
                              {item.savedRecord.questionCount} câu ·{' '}
                              {formatExamMinutes(item.savedRecord.minutes)}
                            </span>
                          )}
                          {item.status === 'ready' && item.audit && (
                            <span>
                              Nhận dạng xong: <strong>{item.audit.questions.length} câu</strong> · 0 lỗi
                              {item.audit.warnings.length > 0
                                ? ` · ${item.audit.warnings.length} cảnh báo`
                                : ''}{' '}
                              — sẵn sàng lưu.
                            </span>
                          )}
                          {item.status === 'needs_review' && item.audit && (
                            <span className="text-[#93370d] dark:text-[#fec84b] font-medium">
                              Nhận dạng {item.audit.questions.length} câu · còn{' '}
                              <strong>{item.audit.errors.length} lỗi nghiêm trọng</strong> (
                              {item.audit.errors[0]?.title}). Bấm Kiểm duyệt để rà soát hoặc quét lại câu lỗi.
                            </span>
                          )}
                          {item.status === 'error' && (
                            <span className="text-[#912018] dark:text-[#fda29b]">
                              {item.errorMessage || 'Không xử lý được tệp này.'}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
                        {item.status === 'saved' && item.savedRecord && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleCopyLink(item.savedRecord!.code)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] transition-colors"
                            >
                              {copiedCode === item.savedRecord.code ? (
                                <Check className="w-3.5 h-3.5" />
                              ) : (
                                <Link2 className="w-3.5 h-3.5" />
                              )}
                              <span>Chép link</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onSelectExamForEdit(item.savedRecord!)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>Mở sửa</span>
                            </button>
                          </>
                        )}

                        {item.status === 'ready' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void saveSingleBatchItem(item)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] transition-colors"
                            >
                              <Save className="w-3.5 h-3.5" />
                              <span>Lưu đề này</span>
                            </button>
                            {item.summary && (
                              <button
                                type="button"
                                onClick={() =>
                                  onLoadBatchItemForReview(
                                    {
                                      code: '',
                                      name: item.examName,
                                      school: item.school,
                                      cls: item.cls,
                                      minutes: item.minutes,
                                      show: item.show,
                                      src: item.summary!.latex,
                                    },
                                    item.summary!,
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors"
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                <span>Kiểm duyệt</span>
                              </button>
                            )}
                          </>
                        )}

                        {item.status === 'needs_review' && item.summary && (
                          <button
                            type="button"
                            onClick={() =>
                              onLoadBatchItemForReview(
                                {
                                  code: '',
                                  name: item.examName,
                                  school: item.school,
                                  cls: item.cls,
                                  minutes: item.minutes,
                                  show: item.show,
                                  src: item.summary!.latex,
                                },
                                item.summary!,
                              )
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#b54708] text-white text-xs font-semibold hover:bg-[#93370d] transition-colors"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>Kiểm duyệt &amp; sửa lỗi</span>
                          </button>
                        )}

                        {item.status === 'error' && (
                          <button
                            type="button"
                            onClick={() => handleRetryItem(item.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-semibold hover:border-[#14503c] transition-colors"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Thử lại</span>
                          </button>
                        )}

                        {!isBusy && (
                          <button
                            type="button"
                            onClick={() =>
                              setQueue((prev) => prev.filter((qItem) => qItem.id !== item.id))
                            }
                            aria-label={`Bỏ ${item.fileName} khỏi hàng đợi`}
                            className="p-1.5 rounded-lg text-[#546960] dark:text-[#98aea3] hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Inline metadata adjustment before saving */}
                    {canEditMeta && (
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-1">
                        <input
                          type="text"
                          maxLength={FIELD_LIMITS.NAME_MAX}
                          value={item.examName}
                          onChange={(e) => updateQueueItem(item.id, { examName: e.target.value })}
                          placeholder="Tên kỳ thi"
                          className="sm:col-span-2 px-2.5 py-1.5 rounded-md border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-xs"
                        />
                        <input
                          type="text"
                          maxLength={FIELD_LIMITS.CLS_MAX}
                          value={item.cls}
                          onChange={(e) => updateQueueItem(item.id, { cls: e.target.value })}
                          placeholder="Lớp"
                          className="px-2.5 py-1.5 rounded-md border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-xs"
                        />
                        <input
                          type="text"
                          inputMode="numeric"
                          value={item.minutesText}
                          onChange={(e) => {
                            const digits = e.target.value.replace(/\D/g, '');
                            if (digits === '') {
                              updateQueueItem(item.id, { minutesText: '', minutes: 0 });
                              return;
                            }
                            const num = Math.min(FIELD_LIMITS.MINUTES_MAX, parseInt(digits, 10));
                            updateQueueItem(item.id, { minutesText: String(num), minutes: num });
                          }}
                          onBlur={() => {
                            if (item.minutesText === '') {
                              updateQueueItem(item.id, { minutesText: '0', minutes: 0 });
                            }
                          }}
                          placeholder="0 (Tự do)"
                          aria-label="Thời gian làm bài (phút)"
                          className="px-2.5 py-1.5 rounded-md border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-xs font-mono tabular-nums"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Bulk Student Result Display Options Panel (matching ExamInfoTab) */}
      {onBatchUpdateResultOptions && ownExams.length > 0 && (() => {
        const activePreset = detectResultPreset(batchResultOptions);
        const presets: Array<{ id: ExamResultPreset; label: string; hint: string }> = [
          { id: 'score_only', label: 'Chỉ biết điểm', hint: 'Chỉ hiện điểm /10' },
          { id: 'correct_wrong', label: 'Điểm & Đúng/sai', hint: 'Báo câu đúng/sai, ẩn đáp án' },
          { id: 'answer_key', label: 'Đúng/sai & Đáp án', hint: 'Hiện đáp án đúng từng câu' },
          { id: 'full_solution', label: 'Đầy đủ & Lời giải', hint: 'Kèm \\loigiai{...} chi tiết' },
          { id: 'hidden', label: 'Ẩn kết quả', hint: 'Giáo viên công bố sau' },
        ];
        const selectedTargets = ownExams.filter((ex) => selectedExamCodes.includes(ex.code));
        const allDropdownSelected =
          dropdownFilteredExams.length > 0 &&
          dropdownFilteredExams.every((ex) => selectedExamCodes.includes(ex.code));

        return (
          <section className="rounded-xl border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#131c18] p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-0.5">
                <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9] flex items-center gap-2">
                  <Eye className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
                  <span>Tùy chọn hiển thị cho học sinh sau khi làm bài xong</span>
                </h3>
                <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                  Chế độ đang chọn:{' '}
                  <strong className="text-[#14503c] dark:text-[#8fd3b6]">
                    {describeExamResultOptions(batchResultOptions)}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowResultPanel((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-semibold text-[#4a5d54] dark:text-[#a2b5ab] hover:border-[#14503c] dark:hover:border-[#8fd3b6] cursor-pointer"
              >
                <span>{showResultPanel ? 'Thu gọn' : 'Mở bảng tùy chọn'}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform ${showResultPanel ? 'rotate-180' : ''}`}
                />
              </button>
            </div>

            {showResultPanel && (
              <>
                {/* Quick preset buttons */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {presets.map((p) => {
                    const isActive = activePreset === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() =>
                          setBatchResultOptions(
                            getPresetResultOptions(p.id, batchResultOptions.requireLoginForResults),
                          )
                        }
                        className={`text-left px-3 py-2 rounded-lg border text-xs transition-colors cursor-pointer ${
                          isActive
                            ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6] font-bold'
                            : 'border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                        }`}
                      >
                        <div className="font-semibold leading-snug">{p.label}</div>
                        <div className="text-[11px] text-[#546960] dark:text-[#98aea3] font-normal mt-0.5 leading-tight">
                          {p.hint}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Granular checkboxes */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
                    <input
                      type="checkbox"
                      checked={batchResultOptions.showScore}
                      onChange={(e) =>
                        setBatchResultOptions((prev) => ({ ...prev, showScore: e.target.checked }))
                      }
                      className="mt-0.5 w-4 h-4 accent-[#14503c] rounded"
                    />
                    <span className="text-[#17231e] dark:text-[#e6eee9]">
                      <span className="font-medium">Hiển thị tổng điểm (/10)</span>
                      <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                        Học sinh biết ngay điểm bài làm sau khi nộp
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
                    <input
                      type="checkbox"
                      checked={batchResultOptions.showCorrectWrong}
                      onChange={(e) =>
                        setBatchResultOptions((prev) => ({
                          ...prev,
                          showCorrectWrong: e.target.checked,
                          ...(e.target.checked ? {} : { showAnswerKey: false }),
                        }))
                      }
                      className="mt-0.5 w-4 h-4 accent-[#14503c] rounded"
                    />
                    <span className="text-[#17231e] dark:text-[#e6eee9]">
                      <span className="font-medium">Hiển thị các câu đúng / sai</span>
                      <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                        Cho phép lọc xem câu đúng, câu sai (có thể ẩn đáp án đúng)
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
                    <input
                      type="checkbox"
                      checked={batchResultOptions.showAnswerKey}
                      onChange={(e) =>
                        setBatchResultOptions((prev) => ({
                          ...prev,
                          showAnswerKey: e.target.checked,
                          ...(e.target.checked ? { showCorrectWrong: true } : {}),
                        }))
                      }
                      className="mt-0.5 w-4 h-4 accent-[#14503c] rounded"
                    />
                    <span className="text-[#17231e] dark:text-[#e6eee9]">
                      <span className="font-medium">Hiển thị đáp án đúng từng câu</span>
                      <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                        So sánh trực tiếp bài làm với đáp án chuẩn
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
                    <input
                      type="checkbox"
                      checked={batchResultOptions.showSolutions}
                      onChange={(e) =>
                        setBatchResultOptions((prev) => ({
                          ...prev,
                          showSolutions: e.target.checked,
                        }))
                      }
                      className="mt-0.5 w-4 h-4 accent-[#14503c] rounded"
                    />
                    <span className="text-[#17231e] dark:text-[#e6eee9]">
                      <span className="font-medium">Hiển thị lời giải chi tiết</span>
                      <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                        Tự động trích từ <code className="font-mono">\loigiai&#123;...&#125;</code> trong từng đề
                      </span>
                    </span>
                  </label>
                </div>

                {/* Login gate toggle */}
                <div className="pt-2.5 border-t border-[#dde6e1] dark:border-[#2a3a33]">
                  <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
                    <input
                      type="checkbox"
                      checked={batchResultOptions.requireLoginForResults}
                      onChange={(e) =>
                        setBatchResultOptions((prev) => ({
                          ...prev,
                          requireLoginForResults: e.target.checked,
                        }))
                      }
                      className="mt-0.5 w-4 h-4 accent-[#14503c] rounded"
                    />
                    <span className="text-[#17231e] dark:text-[#e6eee9]">
                      <span className="font-semibold">
                        Chỉ hiển thị kết quả khi học sinh đã đăng nhập
                      </span>{' '}
                      <span className="text-xs text-[#546960] dark:text-[#98aea3]">
                        (bằng Mã lớp 6 ký tự hoặc tài khoản Google — nếu chưa đăng nhập, học sinh sẽ được yêu cầu đăng nhập để mở xem điểm, câu đúng/sai và lời giải)
                      </span>
                    </span>
                  </label>
                </div>

                {/* Apply Actions: All Exams or Dropdown Checklist of Selected Exams */}
                <div className="pt-3 border-t border-[#dde6e1] dark:border-[#2a3a33] flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={applyingBulkResult}
                      onClick={() => void handleApplyBulkResultOptions(ownExams)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-60 text-white text-xs font-bold transition-colors cursor-pointer"
                    >
                      {applyingBulkResult ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      <span>Áp dụng cho tất cả đề ({ownExams.length})</span>
                    </button>

                    {/* Dropdown Checklist Selector */}
                    <div ref={dropdownRef} className="relative">
                      <button
                        type="button"
                        disabled={applyingBulkResult}
                        onClick={() => setDropdownOpen((open) => !open)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#14503c]/60 dark:border-[#8fd3b6]/60 bg-white dark:bg-[#18221e] text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#edf6f1] dark:hover:bg-[#163026] disabled:opacity-60 text-xs font-bold transition-colors cursor-pointer"
                      >
                        <span>
                          Áp dụng cho đề đã đánh dấu
                          {selectedTargets.length > 0 ? ` (${selectedTargets.length})` : ''}
                        </span>
                        <ChevronDown
                          className={`w-3.5 h-3.5 transition-transform ${dropdownOpen ? 'rotate-180' : ''}`}
                        />
                      </button>

                      {dropdownOpen && (
                        <div className="absolute left-0 sm:left-auto z-40 mt-2 w-[320px] sm:w-[390px] max-w-[calc(100vw-2rem)] rounded-xl border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] shadow-xl overflow-hidden">
                          <div className="p-2.5 border-b border-[#e5ede8] dark:border-[#26352e] space-y-2">
                            <div className="relative">
                              <Search className="w-3.5 h-3.5 text-[#546960] dark:text-[#98aea3] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                              <input
                                type="text"
                                value={dropdownSearch}
                                onChange={(e) => setDropdownSearch(e.target.value)}
                                placeholder="Tìm nhanh đề thi trong danh sách..."
                                className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
                              />
                            </div>
                            <div className="flex items-center justify-between text-[11px]">
                              <button
                                type="button"
                                onClick={() => {
                                  if (allDropdownSelected) {
                                    const dropSet = new Set(dropdownFilteredExams.map((e) => e.code));
                                    setSelectedExamCodes((prev) => prev.filter((c) => !dropSet.has(c)));
                                  } else {
                                    setSelectedExamCodes((prev) =>
                                      Array.from(
                                        new Set([...prev, ...dropdownFilteredExams.map((e) => e.code)]),
                                      ),
                                    );
                                  }
                                }}
                                className="font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:underline cursor-pointer"
                              >
                                {allDropdownSelected ? 'Bỏ chọn danh sách đang lọc' : 'Chọn tất cả đang lọc'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setSelectedExamCodes([])}
                                className="text-[#546960] dark:text-[#98aea3] hover:text-[#b42318] cursor-pointer"
                              >
                                Xóa chọn ({selectedTargets.length})
                              </button>
                            </div>
                          </div>

                          <div className="max-h-64 overflow-y-auto divide-y divide-[#eef3f0] dark:divide-[#23312b]">
                            {dropdownFilteredExams.length === 0 ? (
                              <div className="p-4 text-center text-xs text-[#546960] dark:text-[#98aea3]">
                                Không có đề thi nào khớp từ khóa.
                              </div>
                            ) : (
                              dropdownFilteredExams.map((ex) => {
                                const checked = selectedExamCodes.includes(ex.code);
                                return (
                                  <label
                                    key={ex.code}
                                    className={`flex items-start gap-2.5 px-3 py-2 cursor-pointer transition-colors ${
                                      checked
                                        ? 'bg-[#edf6f1] dark:bg-[#163026]'
                                        : 'hover:bg-[#f6faf8] dark:hover:bg-[#1d2a25]'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => toggleSelectExam(ex.code)}
                                      className="mt-0.5 w-4 h-4 accent-[#14503c] rounded shrink-0"
                                    />
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5">
                                        <span className="text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] truncate">
                                          {ex.name}
                                        </span>
                                        <span className="text-[10px] font-mono text-[#14503c] dark:text-[#8fd3b6] shrink-0">
                                          {ex.code}
                                        </span>
                                      </div>
                                      <div className="text-[11px] text-[#546960] dark:text-[#98aea3] truncate">
                                        {ex.cls ? `Lớp ${ex.cls} · ` : ''}
                                        Hiện tại: {describeExamResultOptions(resolveExamResultOptions(ex))}
                                      </div>
                                    </div>
                                  </label>
                                );
                              })
                            )}
                          </div>

                          <div className="p-2.5 border-t border-[#e5ede8] dark:border-[#26352e] bg-[#f8faf9] dark:bg-[#131c18] flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => setDropdownOpen(false)}
                              className="px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#4a5d54] dark:text-[#a2b5ab] cursor-pointer"
                            >
                              Đóng
                            </button>
                            <button
                              type="button"
                              disabled={selectedTargets.length === 0 || applyingBulkResult}
                              onClick={() => void handleApplyBulkResultOptions(selectedTargets)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Áp dụng cho {selectedTargets.length} đề đã chọn</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {selectedTargets.length > 0 && (
                    <span className="text-xs text-[#14503c] dark:text-[#8fd3b6] font-semibold">
                      Đang đánh dấu {selectedTargets.length}/{ownExams.length} đề
                    </span>
                  )}
                </div>

                {bulkResultFeedback && (
                  <div
                    className={`rounded-lg px-3 py-2 text-xs ${
                      bulkResultFeedback.failed.length > 0
                        ? 'bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700/50 text-[#93370d] dark:text-[#fec84b]'
                        : 'bg-[#edf6f1] dark:bg-[#163026] border border-[#14503c]/30 text-[#14503c] dark:text-[#8fd3b6]'
                    }`}
                  >
                    <p className="font-semibold">
                      Đã áp dụng thành công cho {bulkResultFeedback.okCount} đề thi
                      {bulkResultFeedback.failed.length > 0
                        ? ` · ${bulkResultFeedback.failed.length} đề chưa cập nhật được`
                        : '.'}
                    </p>
                    {bulkResultFeedback.failed.map((f) => (
                      <p key={f.code} className="mt-0.5">
                        • {f.name} ({f.code}): {f.reason}
                      </p>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        );
      })()}

      {/* Own Cloud Exams List with Search & Filter */}
      <section className="space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-baseline gap-2.5">
            <h3 className="text-lg font-bold text-[#17231e] dark:text-[#e6eee9]">
              Danh sách đề thi của bạn
            </h3>
            <span className="text-xs font-mono text-[#546960] dark:text-[#98aea3] tabular-nums">
              {filteredExams.length}/{ownExams.length} đề
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:flex-none sm:w-64">
              <Search className="w-3.5 h-3.5 text-[#546960] dark:text-[#98aea3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Tìm theo tên đề, lớp, mã đề..."
                className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
              />
            </div>

            {uniqueClasses.length > 0 && (
              <select
                aria-label="Lọc theo lớp"
                value={classFilter}
                onChange={(e) => setClassFilter(e.target.value)}
                className="px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-medium"
              >
                <option value="__all__">Tất cả lớp</option>
                {uniqueClasses.map((cls) => (
                  <option key={cls} value={cls}>
                    Lớp {cls}
                  </option>
                ))}
              </select>
            )}

            <select
              aria-label="Sắp xếp"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'recent' | 'name' | 'questions')}
              className="px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-medium"
            >
              <option value="recent">Mới cập nhật</option>
              <option value="name">Tên A – Z</option>
              <option value="questions">Nhiều câu nhất</option>
            </select>
          </div>
        </div>

        {loadingExams ? (
          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center text-sm text-[#546960] dark:text-[#98aea3]">
            Đang tải kho đề riêng của tài khoản {user.email}...
          </div>
        ) : ownExams.length === 0 ? (
          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center space-y-2">
            <p className="text-sm font-semibold text-[#17231e] dark:text-[#e6eee9]">
              Tài khoản này chưa có đề thi nào được lưu.
            </p>
            <p className="text-xs text-[#546960] dark:text-[#98aea3]">
              Hãy kéo thả một hoặc nhiều tệp đề (.docx / .tex / .pdf) vào khung ở trên để tạo nhanh, hoặc bấm &ldquo;Soạn 1 đề mới&rdquo;.
            </p>
          </div>
        ) : filteredExams.length === 0 ? (
          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 text-center text-sm text-[#546960] dark:text-[#98aea3]">
            Không tìm thấy đề thi nào khớp với từ khóa &ldquo;{searchTerm}&rdquo;.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredExams.map((item) => {
              const link = buildOnlineExamUrl(item.code, baseUrl);
              const updatedLabel = item.updatedAt?.toDate
                ? item.updatedAt.toDate().toLocaleDateString('vi-VN')
                : 'Vừa lưu';
              const isChecked = selectedExamCodes.includes(item.code);
              const itemResultOpts = resolveExamResultOptions(item);
              return (
                <article
                  key={item.code}
                  className={`bg-white dark:bg-[#18221e] border rounded-xl p-5 space-y-3 transition-colors ${
                    isChecked
                      ? 'border-[#14503c] dark:border-[#8fd3b6] ring-1 ring-[#14503c]/25 dark:ring-[#8fd3b6]/25'
                      : 'border-[#cdd9d2] dark:border-[#34463d] hover:border-[#14503c]/60 dark:hover:border-[#8fd3b6]/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      {onBatchUpdateResultOptions && (
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelectExam(item.code)}
                          aria-label={`Đánh dấu đề ${item.name}`}
                          className="mt-1 w-4 h-4 accent-[#14503c] rounded shrink-0 cursor-pointer"
                        />
                      )}
                      <div className="min-w-0 space-y-1">
                        <h4 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
                          {item.name}
                        </h4>
                        <p className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                          {[
                            item.school || '',
                            item.cls ? `Lớp ${item.cls}` : '',
                            formatExamMinutes(item.minutes),
                            `${item.questionCount} câu`,
                            formatMaxAttempts(item.maxAttempts),
                            hasActiveStudentShuffle(item) ? 'Tự trộn cho HS' : '',
                            updatedLabel,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                          {item.locked && (
                            <span className="ml-1.5 font-semibold text-[#b42318] dark:text-[#fda29b]">
                              · Đã khóa link
                            </span>
                          )}
                          {getSafeSolutionVideoUrl(item.solutionVideoUrl) && (
                            <span className="ml-1.5 font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                              · Có video giải
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-[#546960] dark:text-[#98aea3]">
                          Sau nộp bài:{' '}
                          <span className="font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                            {describeExamResultOptions(itemResultOpts)}
                          </span>
                          {itemResultOpts.requireLoginForResults ? ' · Yêu cầu đăng nhập' : ''}
                        </p>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6] font-mono text-xs font-bold shrink-0">
                      {item.code}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleCopyLink(item.code)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] transition-colors whitespace-nowrap"
                    >
                      {copiedCode === item.code ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Link2 className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedCode === item.code ? 'Đã chép link' : 'Chép link web'}</span>
                    </button>

                    {onUpdateSolutionVideoUrl && (
                      <button
                        type="button"
                        onClick={() => setVideoModalExamCode(item.code)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                          getSafeSolutionVideoUrl(item.solutionVideoUrl)
                            ? 'border-[#14503c]/45 dark:border-[#8fd3b6]/45 bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                            : 'border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                        }`}
                      >
                        <Video className="w-3.5 h-3.5" />
                        <span>
                          {getSafeSolutionVideoUrl(item.solutionVideoUrl)
                            ? 'Video giải'
                            : 'Gắn video giải'}
                        </span>
                      </button>
                    )}

                    {onToggleLockExam && (
                      <button
                        type="button"
                        disabled={lockingCode === item.code}
                        onClick={async () => {
                          setLockingCode(item.code);
                          try {
                            await onToggleLockExam(item);
                          } finally {
                            setLockingCode(null);
                          }
                        }}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                          item.locked
                            ? 'border-[#b42318]/45 dark:border-[#f04438]/50 bg-[#fef3f2] dark:bg-[#2b1414] text-[#b42318] dark:text-[#fda29b] hover:bg-[#fee4e2] dark:hover:bg-[#3a1a1a]'
                            : 'border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#b42318] dark:hover:border-[#fda29b]'
                        }`}
                      >
                        {item.locked ? (
                          <Unlock className="w-3.5 h-3.5" />
                        ) : (
                          <Lock className="w-3.5 h-3.5" />
                        )}
                        <span>{item.locked ? 'Mở khóa link' : 'Khóa link'}</span>
                      </button>
                    )}

                    {onPreviewAsStudent && (
                      <button
                        type="button"
                        onClick={() => onPreviewAsStudent(item)}
                        title="Xem đề với giao diện làm bài của học sinh"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#14503c]/45 dark:border-[#8fd3b6]/45 bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6] text-xs font-semibold hover:brightness-95 transition-all whitespace-nowrap cursor-pointer"
                      >
                        <GraduationCap className="w-3.5 h-3.5" />
                        <span>Giao diện HS</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onOpenExamInApp(link)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Mở đề</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onSelectExamForEdit(item)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Sửa</span>
                    </button>

                    {onShuffleExam && (
                      <button
                        type="button"
                        onClick={() => onShuffleExam(item)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Shuffle className="w-3.5 h-3.5" />
                        <span>Trộn đề</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onGoToAuditExam(item)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Kiểm duyệt</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onGoToStatsForExam(item.code)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
                    >
                      <BarChart3 className="w-3.5 h-3.5" />
                      <span>Thống kê</span>
                    </button>

                    {confirmDeleteCode === item.code ? (
                      <button
                        type="button"
                        onClick={async () => {
                          await onDeleteCloudExam(item.code);
                          setConfirmDeleteCode(null);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#b42318] text-white text-xs font-semibold hover:bg-[#912018] transition-colors whitespace-nowrap"
                      >
                        <span>Xác nhận xóa</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteCode(item.code)}
                        aria-label={`Xóa đề ${item.name}`}
                        className="inline-flex items-center p-1.5 rounded-lg text-[#7a312c] dark:text-[#f09b95] hover:bg-[#fef2f2] dark:hover:bg-[#2c1918] transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {videoModalExamCode &&
        onUpdateSolutionVideoUrl &&
        (() => {
          const targetExam = ownExams.find((e) => e.code === videoModalExamCode);
          if (!targetExam) return null;
          return (
            <SolutionVideoModal
              exam={targetExam}
              onClose={() => setVideoModalExamCode(null)}
              onSave={onUpdateSolutionVideoUrl}
              onNotify={onNotify}
            />
          );
        })()}
    </div>
  );
}
