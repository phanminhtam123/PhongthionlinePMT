import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import * as XLSX from 'xlsx';
import {
  Archive,
  ArchiveRestore,
  BarChart3,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  Edit3,
  Eye,
  FileImage,
  FileText,
  FolderArchive,
  Loader2,
  PenLine,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScanText,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  getEffectiveEssayScore,
  type EssayAnswerKeyRecord,
  type EssayExamRecord,
  type EssayOcrReport,
  type EssaySubmissionRecord,
} from '../types/essay';
import { decryptEssayPagesForTeacher, type DecryptedEssayImage } from '../lib/essayCrypto';
import {
  base64ToPdfBlobUrl,
  batchReturnAndNotifyEssaySubmissions,
  batchSetEssaySubmissionsArchived,
  buildReturnedEssayUrl,
  clearEssayManualGrading,
  clearEssaySubmissionOcrReport,
  deleteEssaySubmission,
  fetchEssayAnswerKey,
  fetchEssayExamsSubmissionSummaryMap,
  fetchEssayPromptPdfBase64,
  listEssaySubmissions,
  listTeacherEssayExams,
  quickSaveEssayScore,
  returnAndNotifyEssaySubmission,
  saveEssaySubmissionOcrReport,
  setEssayExamArchived,
  setEssaySubmissionArchived,
  summarizeEssaySubmissions,
  type EssayExamSubmissionSummary,
} from '../lib/essayFirebase';
import {
  exportEssayGradedImage,
  exportEssayGradedPdf,
  formatVnScore,
  summarizeComponentScores,
} from '../lib/essayPaperExport';
import { formatFirestoreErrorForUser } from '../lib/firebase';
import { EssayPaperGraderModal } from './EssayPaperGraderModal';
import { MathContent } from './MathContent';
import { PdfCanvasViewer } from './PdfCanvasViewer';

interface EssayGradingTabProps {
  user: User;
  initialExamCode?: string;
  onGoToComposer?: () => void;
  onNotify: (msg: string) => void;
}

type WorkspaceSubTab = 'grade' | 'stats' | 'archive';
type QueueFilter = 'all' | 'pending' | 'graded' | 'returned';

function stripDataUrlPrefix(dataUrl: string): { mimeType: string; dataBase64: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return { mimeType: 'image/jpeg', dataBase64: dataUrl };
  return { mimeType: match[1], dataBase64: match[2] };
}

function PercentBar({
  pct,
  barClassName = 'bg-[#14503c] dark:bg-[#8fd3b6]',
}: {
  pct: number;
  barClassName?: string;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (barRef.current) {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      barRef.current.style.width = `${clamped}%`;
    }
  }, [pct]);

  return (
    <div className="h-2.5 bg-[#eaf0ec] dark:bg-[#223029] rounded overflow-hidden">
      <div
        ref={barRef}
        className={`h-full rounded transition-[width] duration-200 ${barClassName}`}
      />
    </div>
  );
}

function normalizeScoreToTen(sub: EssaySubmissionRecord): number | null {
  const raw = getEffectiveEssayScore(sub);
  if (raw === null) return null;
  const maxScale = sub.manualGrading?.maxScore || 10;
  if (maxScale <= 0) return raw;
  return Math.max(0, Math.min(10, (raw / maxScale) * 10));
}

export function EssayGradingTab({
  user,
  initialExamCode = '',
  onGoToComposer,
  onNotify,
}: EssayGradingTabProps) {
  // Exams state
  const [exams, setExams] = useState<EssayExamRecord[]>([]);
  const [loadingExams, setLoadingExams] = useState(true);
  const [examSummaryMap, setExamSummaryMap] = useState<Record<string, EssayExamSubmissionSummary>>({});
  const [examArchiveFilter, setExamArchiveFilter] = useState<'active' | 'archived'>('active');
  const [examSearch, setExamSearch] = useState('');
  const [selectedExamCode, setSelectedExamCode] = useState(initialExamCode);

  // Selected exam context & submissions
  const [activeAnswerKey, setActiveAnswerKey] = useState<EssayAnswerKeyRecord | null>(null);
  const [promptPdfBase64, setPromptPdfBase64] = useState('');
  const [promptPdfUrl, setPromptPdfUrl] = useState('');
  const [showPromptPdf, setShowPromptPdf] = useState(false);

  const [submissions, setSubmissions] = useState<EssaySubmissionRecord[]>([]);
  const [loadingSubmissions, setLoadingSubmissions] = useState(false);

  // Workspace sub-tabs & queue filters
  const [subTab, setSubTab] = useState<WorkspaceSubTab>('grade');
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [classFilter, setClassFilter] = useState('all');
  const [studentSearch, setStudentSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Active inspected / paper-graded submission
  const [selectedSub, setSelectedSub] = useState<EssaySubmissionRecord | null>(null);
  const [decryptedPages, setDecryptedPages] = useState<DecryptedEssayImage[]>([]);
  const [decryptingSub, setDecryptingSub] = useState(false);
  const [decryptError, setDecryptError] = useState('');
  const [rotationMap, setRotationMap] = useState<Record<number, number>>({});
  const [zoomedImageUrl, setZoomedImageUrl] = useState('');
  const [showRawOcrLatex, setShowRawOcrLatex] = useState(false);
  const [paperGraderOpen, setPaperGraderOpen] = useState(false);

  // Quick Score Edit ("Sửa điểm") modal state
  const [quickEditSub, setQuickEditSub] = useState<EssaySubmissionRecord | null>(null);
  const [quickScoreInput, setQuickScoreInput] = useState('');
  const [quickMaxScoreInput, setQuickMaxScoreInput] = useState('10');
  const [quickNoteInput, setQuickNoteInput] = useState('');
  const [quickReturnFlag, setQuickReturnFlag] = useState(false);
  const [savingQuickEdit, setSavingQuickEdit] = useState(false);

  // Action busy flags
  const [runningOcrId, setRunningOcrId] = useState<string>('');
  const [batchProgress, setBatchProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  const [returningId, setReturningId] = useState<string>('');
  const [archivingExam, setArchivingExam] = useState(false);
  const [archivingSubId, setArchivingSubId] = useState<string>('');
  const [confirmDeleteSubId, setConfirmDeleteSubId] = useState<string | null>(null);
  const [confirmResetGradeId, setConfirmResetGradeId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportingImg, setExportingImg] = useState(false);
  const [copiedReturnId, setCopiedReturnId] = useState('');

  useEffect(() => {
    if (initialExamCode) {
      setSelectedExamCode(initialExamCode);
      setExamArchiveFilter('active');
    }
  }, [initialExamCode]);

  useEffect(() => {
    return () => {
      if (promptPdfUrl) URL.revokeObjectURL(promptPdfUrl);
    };
  }, [promptPdfUrl]);

  const loadExams = useCallback(async () => {
    setLoadingExams(true);
    try {
      const list = await listTeacherEssayExams(user.uid);
      setExams(list);
      setSelectedExamCode((prev) => {
        if (prev && list.some((e) => e.code === prev)) return prev;
        const firstActive = list.find((e) => !e.archived);
        return firstActive?.code || list[0]?.code || '';
      });
      if (list.length > 0) {
        void fetchEssayExamsSubmissionSummaryMap(list.map((e) => e.code))
          .then((map) => setExamSummaryMap(map))
          .catch(() => {});
      } else {
        setExamSummaryMap({});
      }
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách đề thi Tự luận.'));
    } finally {
      setLoadingExams(false);
    }
  }, [user.uid, onNotify]);

  useEffect(() => {
    void loadExams();
  }, [loadExams]);

  const filteredExams = useMemo(() => {
    const q = examSearch.trim().toLowerCase();
    return exams.filter((ex) => {
      const isArch = Boolean(ex.archived);
      if (examArchiveFilter === 'active' && isArch) return false;
      if (examArchiveFilter === 'archived' && !isArch) return false;
      if (!q) return true;
      return (
        ex.title.toLowerCase().includes(q) ||
        ex.code.toLowerCase().includes(q) ||
        (ex.cls || '').toLowerCase().includes(q)
      );
    });
  }, [exams, examArchiveFilter, examSearch]);

  const selectedExam = useMemo(
    () => exams.find((e) => e.code === selectedExamCode) || null,
    [exams, selectedExamCode],
  );

  const loadSelectedExamData = useCallback(
    async (exam: EssayExamRecord | null) => {
      setSelectedSub(null);
      setDecryptedPages([]);
      setDecryptError('');
      setSelectedIds([]);
      setActiveAnswerKey(null);
      setPromptPdfBase64('');
      setPromptPdfUrl('');
      setShowPromptPdf(false);
      setConfirmDeleteSubId(null);
      setConfirmResetGradeId(null);

      if (!exam) {
        setSubmissions([]);
        return;
      }

      setLoadingSubmissions(true);
      try {
        const [subs, ansKey, pdfB64] = await Promise.all([
          listEssaySubmissions(exam.code),
          fetchEssayAnswerKey(exam.code),
          exam.promptPdfChunkCount && exam.promptPdfChunkCount > 0
            ? fetchEssayPromptPdfBase64(exam.code, exam.promptPdfChunkCount).catch(() => '')
            : Promise.resolve(''),
        ]);
        setSubmissions(subs);
        setActiveAnswerKey(ansKey);
        if (pdfB64) {
          setPromptPdfBase64(pdfB64);
          setPromptPdfUrl(base64ToPdfBlobUrl(pdfB64));
        }
      } catch (err) {
        onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách bài nộp tự luận.'));
      } finally {
        setLoadingSubmissions(false);
      }
    },
    [onNotify],
  );

  useEffect(() => {
    void loadSelectedExamData(selectedExam);
  }, [selectedExam, loadSelectedExamData]);

  useEffect(() => {
    if (!selectedExam || loadingSubmissions) return;
    setExamSummaryMap((prev) => ({
      ...prev,
      [selectedExam.code]: summarizeEssaySubmissions(submissions),
    }));
  }, [selectedExam, submissions, loadingSubmissions]);

  const activeSubmissions = useMemo(
    () => submissions.filter((s) => !s.archived),
    [submissions],
  );

  const archivedSubmissions = useMemo(
    () => submissions.filter((s) => Boolean(s.archived)),
    [submissions],
  );

  const classOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of activeSubmissions) {
      if (s.studentClass?.trim()) set.add(s.studentClass.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [activeSubmissions]);

  const queueCounts = useMemo(() => {
    let pending = 0;
    let graded = 0;
    let returned = 0;
    for (const s of activeSubmissions) {
      const score = getEffectiveEssayScore(s);
      if (s.manualGrading?.returnedToStudent) {
        returned++;
      } else if (score !== null) {
        graded++;
      } else {
        pending++;
      }
    }
    return {
      all: activeSubmissions.length,
      pending,
      graded,
      returned,
      archived: archivedSubmissions.length,
    };
  }, [activeSubmissions, archivedSubmissions.length]);

  const filteredActiveSubmissions = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    return activeSubmissions.filter((s) => {
      if (classFilter !== 'all' && s.studentClass.trim() !== classFilter) return false;
      const score = getEffectiveEssayScore(s);
      const isReturned = Boolean(s.manualGrading?.returnedToStudent);
      if (queueFilter === 'pending' && (score !== null || isReturned)) return false;
      if (queueFilter === 'graded' && score === null) return false;
      if (queueFilter === 'returned' && !isReturned) return false;
      if (!q) return true;
      return (
        s.studentName.toLowerCase().includes(q) ||
        s.studentClass.toLowerCase().includes(q) ||
        (s.id || '').toLowerCase().includes(q)
      );
    });
  }, [activeSubmissions, classFilter, queueFilter, studentSearch]);

  // Decrypt submission photos
  const decryptSubmissionForInspection = useCallback(
    async (sub: EssaySubmissionRecord, openPaperAfter = false) => {
      setSelectedSub(sub);
      setDecryptedPages([]);
      setDecryptError('');
      setRotationMap({});
      setShowRawOcrLatex(false);
      if (openPaperAfter) {
        setPaperGraderOpen(true);
      }

      if (!activeAnswerKey?.privateKeyPkcs8B64) {
        setDecryptError('Không tìm thấy khóa bí mật RSA của đề này để giải mã ảnh.');
        return;
      }

      setDecryptingSub(true);
      try {
        const plain = await decryptEssayPagesForTeacher(
          sub.wrappedAesKeyB64,
          sub.pages,
          activeAnswerKey.privateKeyPkcs8B64,
        );
        setDecryptedPages(plain);
      } catch (err) {
        setDecryptError(
          err instanceof Error ? err.message : 'Không giải mã được ảnh bài làm của học sinh.',
        );
      } finally {
        setDecryptingSub(false);
      }
    },
    [activeAnswerKey],
  );

  const selectedQueueIdx = useMemo(
    () => (selectedSub?.id ? filteredActiveSubmissions.findIndex((s) => s.id === selectedSub.id) : -1),
    [selectedSub?.id, filteredActiveSubmissions],
  );

  // OCR helper
  const runOcrApiForSubmission = useCallback(
    async (sub: EssaySubmissionRecord, decrypted: DecryptedEssayImage[]): Promise<EssayOcrReport> => {
      if (!selectedExam) throw new Error('Chưa chọn đề tự luận.');
      const response = await fetch('/api/essay-ocr-grade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          examTitle: selectedExam.title,
          studentName: sub.studentName,
          studentClass: sub.studentClass,
          promptText: selectedExam.promptText,
          promptImages: (selectedExam.promptPages || []).map((p) => stripDataUrlPrefix(p.dataUrl)),
          promptPdf: promptPdfBase64
            ? { mimeType: 'application/pdf', dataBase64: promptPdfBase64 }
            : undefined,
          answerText: activeAnswerKey?.answerText || '',
          answerImages: (activeAnswerKey?.answerPages || []).map((p) => stripDataUrlPrefix(p.dataUrl)),
          studentImages: decrypted.map((p) => stripDataUrlPrefix(p.dataUrl)),
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        report?: EssayOcrReport;
        error?: string;
      };
      if (!response.ok || !data.report) {
        throw new Error(data.error || 'Không thể chuẩn hoá OCR bài làm này.');
      }
      return data.report;
    },
    [selectedExam, promptPdfBase64, activeAnswerKey],
  );

  const handleRunOcrSingle = async (sub: EssaySubmissionRecord) => {
    if (!selectedExam || !sub.id || !activeAnswerKey?.privateKeyPkcs8B64) {
      onNotify('Thiếu khóa giải mã RSA để chạy OCR.');
      return;
    }
    setRunningOcrId(sub.id);
    try {
      const plain =
        selectedSub?.id === sub.id && decryptedPages.length > 0
          ? decryptedPages
          : await decryptEssayPagesForTeacher(
              sub.wrappedAesKeyB64,
              sub.pages,
              activeAnswerKey.privateKeyPkcs8B64,
            );
      if (selectedSub?.id === sub.id && decryptedPages.length === 0) {
        setDecryptedPages(plain);
      }
      const report = await runOcrApiForSubmission(sub, plain);
      const mergedReport: EssayOcrReport = {
        ...report,
        teacherScore: report.suggestedTotalScore,
        teacherNote: report.matchedSummary,
      };
      await saveEssaySubmissionOcrReport(selectedExam.code, sub.id, mergedReport);
      const updated: EssaySubmissionRecord = { ...sub, ocrReport: mergedReport };
      setSubmissions((prev) => prev.map((s) => (s.id === sub.id ? updated : s)));
      if (selectedSub?.id === sub.id) setSelectedSub(updated);
      onNotify(
        `Đã ${sub.ocrReport ? 'chấm lại OCR' : 'chuẩn hoá OCR'} cho ${sub.studentName} (${formatVnScore(mergedReport.suggestedTotalScore, true)}/10).`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi khi chấm OCR.');
    } finally {
      setRunningOcrId('');
    }
  };

  const handleBatchOcr = async (targets: EssaySubmissionRecord[], label: string) => {
    if (!selectedExam || !activeAnswerKey?.privateKeyPkcs8B64) return;
    const valid = targets.filter((s) => Boolean(s.id));
    if (valid.length === 0) {
      onNotify('Không có bài nộp phù hợp để chạy OCR.');
      return;
    }
    setBatchProgress({ label, done: 0, total: valid.length });
    let ok = 0;
    for (let i = 0; i < valid.length; i++) {
      const sub = valid[i];
      try {
        const plain = await decryptEssayPagesForTeacher(
          sub.wrappedAesKeyB64,
          sub.pages,
          activeAnswerKey.privateKeyPkcs8B64,
        );
        const report = await runOcrApiForSubmission(sub, plain);
        const merged: EssayOcrReport = {
          ...report,
          teacherScore: report.suggestedTotalScore,
          teacherNote: report.matchedSummary,
        };
        await saveEssaySubmissionOcrReport(selectedExam.code, sub.id!, merged);
        const updated = { ...sub, ocrReport: merged };
        setSubmissions((prev) => prev.map((item) => (item.id === sub.id ? updated : item)));
        if (selectedSub?.id === sub.id) {
          setSelectedSub(updated);
          setDecryptedPages(plain);
        }
        ok++;
      } catch {
        // Continue remaining queue cleanly
      }
      setBatchProgress({ label, done: i + 1, total: valid.length });
    }
    setBatchProgress(null);
    onNotify(`Hoàn tất ${label}: ${ok}/${valid.length} bài thành công.`);
  };

  // "Sửa điểm" quick editor
  const openQuickEditScore = (sub: EssaySubmissionRecord) => {
    const effective = getEffectiveEssayScore(sub);
    setQuickEditSub(sub);
    setQuickScoreInput(effective !== null ? String(effective) : '');
    setQuickMaxScoreInput(String(sub.manualGrading?.maxScore || 10));
    setQuickNoteInput(
      sub.manualGrading?.teacherNote ||
        sub.ocrReport?.teacherNote ||
        sub.ocrReport?.matchedSummary ||
        '',
    );
    setQuickReturnFlag(Boolean(sub.manualGrading?.returnedToStudent));
  };

  const handleSaveQuickEditScore = async () => {
    if (!selectedExam || !quickEditSub) return;
    const score = Number(quickScoreInput.replace(',', '.'));
    const maxScore = Number(quickMaxScoreInput.replace(',', '.'));
    if (!Number.isFinite(maxScore) || maxScore < 1 || maxScore > 100) {
      onNotify('Thang điểm tối đa phải từ 1 đến 100.');
      return;
    }
    if (!Number.isFinite(score) || score < 0 || score > maxScore) {
      onNotify(`Điểm chấm phải nằm trong khoảng từ 0 đến ${maxScore}.`);
      return;
    }
    setSavingQuickEdit(true);
    try {
      const updated = await quickSaveEssayScore(selectedExam, quickEditSub, {
        totalScore: score,
        maxScore,
        teacherNote: quickNoteInput.trim(),
        returnToStudent: quickReturnFlag,
      });
      setSubmissions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      if (selectedSub?.id === updated.id) setSelectedSub(updated);
      setQuickEditSub(null);
      onNotify(
        quickReturnFlag
          ? `Đã lưu điểm (${formatVnScore(score, true)}/${formatVnScore(maxScore)}) và báo điểm cho ${updated.studentName}.`
          : `Đã cập nhật điểm (${formatVnScore(score, true)}/${formatVnScore(maxScore)}) cho ${updated.studentName}.`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không lưu được điểm sửa.'));
    } finally {
      setSavingQuickEdit(false);
    }
  };

  // "Chấm lại" (reset existing grades cleanly)
  const handleResetGradesForRegrade = async (sub: EssaySubmissionRecord) => {
    if (!selectedExam || !sub.id || busyAction) return;
    setBusyAction(true);
    try {
      await Promise.all([
        sub.manualGrading
          ? clearEssayManualGrading(selectedExam.code, sub.id, sub.submitterUid)
          : Promise.resolve(),
        sub.ocrReport ? clearEssaySubmissionOcrReport(selectedExam.code, sub.id) : Promise.resolve(),
      ]);
      const cleared: EssaySubmissionRecord = {
        ...sub,
        manualGrading: null,
        ocrReport: null,
      };
      setSubmissions((prev) => prev.map((s) => (s.id === sub.id ? cleared : s)));
      if (selectedSub?.id === sub.id) setSelectedSub(cleared);
      setConfirmResetGradeId(null);
      onNotify(`Đã đặt lại trạng thái Chờ chấm cho ${sub.studentName} để chấm lại.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được điểm cũ để chấm lại.'));
    } finally {
      setBusyAction(false);
    }
  };

  // "Trả bài (Báo điểm cho HS)" - Single & Batch
  const handleReturnSingleSubmission = async (sub: EssaySubmissionRecord) => {
    if (!selectedExam || !sub.id) return;
    if (getEffectiveEssayScore(sub) === null) {
      onNotify(`Bài của ${sub.studentName} chưa có điểm. Hãy chấm bài hoặc nhập điểm trước khi trả bài.`);
      return;
    }
    setReturningId(sub.id);
    try {
      const updated = await returnAndNotifyEssaySubmission(selectedExam, sub);
      setSubmissions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      if (selectedSub?.id === updated.id) setSelectedSub(updated);
      onNotify(
        `Đã trả bài & gửi báo điểm (${formatVnScore(updated.manualGrading?.totalScore || 0, true)}/${formatVnScore(updated.manualGrading?.maxScore || 10)}) cho ${updated.studentName}.`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không thể trả bài và báo điểm cho học sinh.'));
    } finally {
      setReturningId('');
    }
  };

  const handleBatchReturnSubmissions = async (targets: EssaySubmissionRecord[]) => {
    if (!selectedExam) return;
    const ready = targets.filter((s) => s.id && getEffectiveEssayScore(s) !== null);
    if (ready.length === 0) {
      onNotify('Chưa có bài đã chấm điểm nào trong nhóm được chọn để trả bài.');
      return;
    }
    setBusyAction(true);
    try {
      const updatedList = await batchReturnAndNotifyEssaySubmissions(selectedExam, ready);
      const map = new Map(updatedList.map((u) => [u.id, u]));
      setSubmissions((prev) => prev.map((s) => (s.id && map.get(s.id)) || s));
      if (selectedSub?.id && map.has(selectedSub.id)) {
        setSelectedSub(map.get(selectedSub.id)!);
      }
      setSelectedIds([]);
      onNotify(
        `Đã trả bài & gửi thông báo điểm đồng loạt cho ${updatedList.length} học sinh!`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không thể trả bài hàng loạt lúc này.'));
    } finally {
      setBusyAction(false);
    }
  };

  // "Lưu trữ" - Exam & Submissions
  const handleToggleExamArchive = async (exam: EssayExamRecord, archived: boolean) => {
    setArchivingExam(true);
    try {
      await setEssayExamArchived(exam.code, archived);
      setExams((prev) =>
        prev.map((e) =>
          e.code === exam.code
            ? { ...e, archived, archivedAtMs: archived ? Date.now() : 0 }
            : e,
        ),
      );
      if (archived && examArchiveFilter === 'active') {
        const nextActive = exams.find((e) => e.code !== exam.code && !e.archived);
        setSelectedExamCode(nextActive?.code || '');
      } else if (!archived && examArchiveFilter === 'archived') {
        setExamArchiveFilter('active');
        setSelectedExamCode(exam.code);
      }
      onNotify(
        archived
          ? `Đã chuyển đề "${exam.title}" vào Kho lưu trữ.`
          : `Đã khôi phục đề "${exam.title}" về danh sách Đang chấm.`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không cập nhật được trạng thái lưu trữ đề.'));
    } finally {
      setArchivingExam(false);
    }
  };

  const handleToggleSubmissionArchive = async (sub: EssaySubmissionRecord, archived: boolean) => {
    if (!selectedExam || !sub.id) return;
    setArchivingSubId(sub.id);
    try {
      await setEssaySubmissionArchived(selectedExam.code, sub.id, archived);
      const nowMs = archived ? Date.now() : 0;
      setSubmissions((prev) =>
        prev.map((s) =>
          s.id === sub.id ? { ...s, archived, archivedAtMs: nowMs } : s,
        ),
      );
      if (selectedSub?.id === sub.id && archived) {
        setSelectedSub(null);
      }
      onNotify(
        archived
          ? `Đã lưu trữ bài làm của ${sub.studentName}.`
          : `Đã khôi phục bài làm của ${sub.studentName} về danh sách chấm.`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không cập nhật được trạng thái lưu trữ bài nộp.'));
    } finally {
      setArchivingSubId('');
    }
  };

  const handleBatchArchiveSelected = async (archived: boolean) => {
    if (!selectedExam || selectedIds.length === 0) return;
    setBusyAction(true);
    try {
      await batchSetEssaySubmissionsArchived(selectedExam.code, selectedIds, archived);
      const idSet = new Set(selectedIds);
      const nowMs = archived ? Date.now() : 0;
      setSubmissions((prev) =>
        prev.map((s) =>
          s.id && idSet.has(s.id) ? { ...s, archived, archivedAtMs: nowMs } : s,
        ),
      );
      setSelectedIds([]);
      onNotify(
        archived
          ? `Đã chuyển ${idSet.size} bài làm vào Kho lưu trữ.`
          : `Đã khôi phục ${idSet.size} bài làm về danh sách chấm.`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không thể lưu trữ hàng loạt.'));
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteSubmission = async (sub: EssaySubmissionRecord) => {
    if (!selectedExam || !sub.id || busyAction) return;
    setBusyAction(true);
    try {
      await deleteEssaySubmission(selectedExam.code, sub.id, sub.submitterUid);
      setSubmissions((prev) => prev.filter((s) => s.id !== sub.id));
      if (selectedSub?.id === sub.id) {
        setSelectedSub(null);
        setDecryptedPages([]);
      }
      setConfirmDeleteSubId(null);
      onNotify(`Đã xóa bài nộp của ${sub.studentName}.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được bài nộp.'));
    } finally {
      setBusyAction(false);
    }
  };

  const handleCopyReturnLink = async (sub: EssaySubmissionRecord) => {
    if (!selectedExam || !sub.id) return;
    const url = buildReturnedEssayUrl(selectedExam.code, sub.id);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedReturnId(sub.id);
      setTimeout(() => setCopiedReturnId(''), 2200);
      onNotify(`Đã sao chép link phiếu trả bài cho ${sub.studentName}.`);
    } catch {
      onNotify(`Link trả bài: ${url}`);
    }
  };

  const handleQuickExportSlip = async (format: 'pdf' | 'image') => {
    if (!selectedExam || !selectedSub || decryptedPages.length === 0) {
      onNotify('Hãy mở chi tiết bài làm để giải mã ảnh trước khi xuất phiếu chấm.');
      return;
    }
    const mg = selectedSub.manualGrading;
    const payload = {
      exam: selectedExam,
      submission: selectedSub,
      decryptedPages,
      stamps: mg?.stamps || [],
      totalScore: mg?.totalScore ?? getEffectiveEssayScore(selectedSub) ?? 0,
      maxScore: mg?.maxScore || 10,
      teacherNote: mg?.teacherNote || selectedSub.ocrReport?.teacherNote || '',
      pageRotations: Object.fromEntries(
        Object.entries(mg?.pageRotations || {}).map(([k, v]) => [Number(k), Number(v) || 0]),
      ),
      gradedAtMs: mg?.gradedAtMs || Date.now(),
    };
    if (format === 'pdf') {
      setExportingPdf(true);
      try {
        const filename = await exportEssayGradedPdf(payload);
        onNotify(`Đã xuất PDF phiếu chấm & bài làm: ${filename}`);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Không xuất được PDF.');
      } finally {
        setExportingPdf(false);
      }
      return;
    }
    setExportingImg(true);
    try {
      await exportEssayGradedImage(payload, 'combined');
      onNotify(`Đã tải ảnh phiếu chấm cho ${selectedSub.studentName}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không xuất được ảnh phiếu chấm.');
    } finally {
      setExportingImg(false);
    }
  };

  const handleExportExcel = () => {
    if (!selectedExam || activeSubmissions.length === 0) return;
    const rows = activeSubmissions.map((s, idx) => {
      const score = getEffectiveEssayScore(s);
      const maxScale = s.manualGrading?.maxScore || 10;
      return {
        STT: idx + 1,
        'Họ và tên': s.studentName,
        Lớp: s.studentClass,
        'Số trang': s.pages.length,
        'Thời gian nộp': s.submittedAtMs ? new Date(s.submittedAtMs).toLocaleString('vi-VN') : '',
        'Điểm OCR gợi ý': s.ocrReport ? s.ocrReport.suggestedTotalScore : '',
        'Điểm chính thức': score !== null ? score : '',
        'Thang điểm': maxScale,
        'Trạng thái': s.manualGrading?.returnedToStudent
          ? 'Đã trả bài (Báo điểm HS)'
          : score !== null
            ? 'Đã chấm'
            : 'Chờ chấm',
        'Nhận xét giáo viên':
          s.manualGrading?.teacherNote ||
          s.ocrReport?.teacherNote ||
          s.ocrReport?.matchedSummary ||
          '',
      };
    });
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 6 },
      { wch: 24 },
      { wch: 12 },
      { wch: 10 },
      { wch: 20 },
      { wch: 16 },
      { wch: 16 },
      { wch: 12 },
      { wch: 24 },
      { wch: 44 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'Cham_Tu_Luan');
    XLSX.writeFile(wb, `BangDiem_TuLuan_${selectedExam.code}.xlsx`);
    onNotify(`Đã xuất bảng điểm "${selectedExam.title}" ra Excel.`);
  };

  // Statistics computations (on active non-archived submissions)
  const statsSummary = useMemo(() => {
    const scoredPairs = activeSubmissions
      .map((s) => ({ sub: s, raw: getEffectiveEssayScore(s), norm10: normalizeScoreToTen(s) }))
      .filter((x): x is { sub: EssaySubmissionRecord; raw: number; norm10: number } => x.norm10 !== null);

    const total = activeSubmissions.length;
    const gradedCount = scoredPairs.length;
    const pendingCount = total - gradedCount;
    const returnedCount = activeSubmissions.filter((s) => Boolean(s.manualGrading?.returnedToStudent)).length;

    const avg10 =
      gradedCount > 0 ? scoredPairs.reduce((acc, x) => acc + x.norm10, 0) / gradedCount : 0;
    const max10 = gradedCount > 0 ? Math.max(...scoredPairs.map((x) => x.norm10)) : 0;
    const min10 = gradedCount > 0 ? Math.min(...scoredPairs.map((x) => x.norm10)) : 0;
    const passCount = scoredPairs.filter((x) => x.norm10 >= 5).length;
    const passPct = gradedCount > 0 ? Math.round((passCount / gradedCount) * 100) : 0;

    const brackets = [
      { label: '8,0 – 10', count: 0, barClass: 'bg-[#0f6b4b] dark:bg-[#7ee0b8]' },
      { label: '6,5 – <8,0', count: 0, barClass: 'bg-[#14503c] dark:bg-[#8fd3b6]' },
      { label: '5,0 – <6,5', count: 0, barClass: 'bg-[#2f7d61] dark:bg-[#5fb996]' },
      { label: '3,5 – <5,0', count: 0, barClass: 'bg-[#b45309] dark:bg-[#f59e0b]' },
      { label: '< 3,5', count: 0, barClass: 'bg-[#b42318] dark:bg-[#f97066]' },
    ];
    for (const x of scoredPairs) {
      if (x.norm10 >= 8) brackets[0].count++;
      else if (x.norm10 >= 6.5) brackets[1].count++;
      else if (x.norm10 >= 5) brackets[2].count++;
      else if (x.norm10 >= 3.5) brackets[3].count++;
      else brackets[4].count++;
    }
    const maxBracket = Math.max(1, ...brackets.map((b) => b.count));

    // Per-class breakdown
    const classMap = new Map<
      string,
      { cls: string; total: number; graded: number; returned: number; sum10: number; max10: number; passed: number }
    >();
    for (const s of activeSubmissions) {
      const clsKey = s.studentClass.trim() || 'Chưa ghi lớp';
      const entry = classMap.get(clsKey) || {
        cls: clsKey,
        total: 0,
        graded: 0,
        returned: 0,
        sum10: 0,
        max10: 0,
        passed: 0,
      };
      entry.total++;
      if (s.manualGrading?.returnedToStudent) entry.returned++;
      const n10 = normalizeScoreToTen(s);
      if (n10 !== null) {
        entry.graded++;
        entry.sum10 += n10;
        if (n10 > entry.max10) entry.max10 = n10;
        if (n10 >= 5) entry.passed++;
      }
      classMap.set(clsKey, entry);
    }
    const classRows = Array.from(classMap.values()).sort((a, b) => a.cls.localeCompare(b.cls, 'vi'));

    // Per-component / question average breakdown (from manual stamps OR OCR questionChecks)
    const compMap = new Map<string, { label: string; sum: number; count: number; maxObserved: number }>();
    for (const s of activeSubmissions) {
      if (s.manualGrading && s.manualGrading.stamps.length > 0) {
        const comps = summarizeComponentScores(s.manualGrading.stamps);
        for (const c of comps) {
          const cur = compMap.get(c.key) || { label: c.label, sum: 0, count: 0, maxObserved: 0 };
          cur.sum += c.score;
          cur.count++;
          if (c.score > cur.maxObserved) cur.maxObserved = c.score;
          compMap.set(c.key, cur);
        }
      } else if (s.ocrReport && Array.isArray(s.ocrReport.questionChecks)) {
        for (const qc of s.ocrReport.questionChecks) {
          const lbl = String(qc.questionLabel || '').trim();
          if (!lbl) continue;
          const key = lbl.toLowerCase();
          const cur = compMap.get(key) || { label: lbl, sum: 0, count: 0, maxObserved: 0 };
          cur.sum += Number(qc.suggestedScore) || 0;
          cur.count++;
          cur.maxObserved = Math.max(cur.maxObserved, Number(qc.maxScore) || Number(qc.suggestedScore) || 0);
          compMap.set(key, cur);
        }
      }
    }
    const componentStats = Array.from(compMap.values());

    return {
      total,
      gradedCount,
      pendingCount,
      returnedCount,
      avg10,
      max10,
      min10,
      passCount,
      passPct,
      brackets,
      maxBracket,
      classRows,
      componentStats,
      belowFiveList: scoredPairs.filter((x) => x.norm10 < 5).sort((a, b) => a.norm10 - b.norm10),
    };
  }, [activeSubmissions]);

  const toggleSelectAllVisible = () => {
    const visibleIds = filteredActiveSubmissions.map((s) => s.id).filter((id): id is string => Boolean(id));
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setSelectedIds(Array.from(new Set([...selectedIds, ...visibleIds])));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const activeExamCount = exams.filter((e) => !e.archived).length;
  const archivedExamCount = exams.filter((e) => Boolean(e.archived)).length;
  const selectedSubsObjects = filteredActiveSubmissions.filter((s) => s.id && selectedIds.includes(s.id));

  return (
    <div className="space-y-5">
      {/* Header & Exam Selector ("Chọn bài chấm") */}
      <section className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-[var(--ink)] flex items-center gap-2">
              <PenLine className="w-5 h-5 text-[var(--accent)]" />
              <span>Chấm bài Tự luận</span>
            </h1>
            <p className="text-xs sm:text-sm text-[var(--muted)] mt-1">
              Chọn đề tự luận, chấm trên giấy học sinh hoặc chuẩn hoá OCR, sửa điểm, xem thống kê, lưu trữ và trả bài báo điểm cho học sinh.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onGoToComposer && (
              <button
                type="button"
                onClick={onGoToComposer}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] hover:bg-black/5 text-xs font-semibold text-[var(--ink)] whitespace-nowrap cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>Soạn / Giao đề tự luận</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadExams()}
              disabled={loadingExams}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] hover:bg-black/5 text-xs font-semibold text-[var(--ink)] whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingExams ? 'animate-spin' : ''}`} />
              <span>Tải lại đề</span>
            </button>
          </div>
        </div>

        {/* Exam Archive Filter + Search + Selector */}
        <div className="pt-3 border-t border-[var(--card-border)] flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-lg border border-[var(--card-border)] p-0.5 bg-black/[0.02] dark:bg-white/[0.03]">
            <button
              type="button"
              onClick={() => {
                setExamArchiveFilter('active');
                const first = exams.find((e) => !e.archived);
                if (first) setSelectedExamCode(first.code);
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                examArchiveFilter === 'active'
                  ? 'bg-[#14503c] text-white'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              Đang chấm ({activeExamCount})
            </button>
            <button
              type="button"
              onClick={() => {
                setExamArchiveFilter('archived');
                const first = exams.find((e) => Boolean(e.archived));
                if (first) setSelectedExamCode(first.code);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                examArchiveFilter === 'archived'
                  ? 'bg-[#14503c] text-white'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              <FolderArchive className="w-3.5 h-3.5" />
              <span>Đề đã lưu trữ ({archivedExamCount})</span>
            </button>
          </div>

          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-3.5 h-3.5 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={examSearch}
              onChange={(e) => setExamSearch(e.target.value)}
              placeholder="Tìm tên đề tự luận hoặc mã đề..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs text-[var(--ink)]"
            />
          </div>
        </div>

        {/* Horizontal Exam Picker Cards */}
        {loadingExams ? (
          <div className="py-6 text-center text-xs text-[var(--muted)]">
            <Loader2 className="w-5 h-5 animate-spin mx-auto mb-1.5 text-[var(--accent)]" />
            Đang tải danh sách bài thi Tự luận...
          </div>
        ) : filteredExams.length === 0 ? (
          <div className="py-8 text-center rounded-xl border border-dashed border-[var(--card-border)] text-xs text-[var(--muted)] space-y-2">
            <p>
              {examArchiveFilter === 'archived'
                ? 'Chưa có đề tự luận nào trong kho lưu trữ.'
                : 'Chưa có đề tự luận nào đang hoạt động.'}
            </p>
            {examArchiveFilter === 'active' && onGoToComposer && (
              <button
                type="button"
                onClick={onGoToComposer}
                className="px-3.5 py-1.5 rounded-lg bg-[var(--accent)] text-white font-bold cursor-pointer"
              >
                Tạo &amp; giao đề Tự luận ngay
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-56 overflow-y-auto pr-0.5">
            {filteredExams.map((ex) => {
              const active = ex.code === selectedExam?.code;
              const sum = examSummaryMap[ex.code];
              return (
                <button
                  key={ex.code}
                  type="button"
                  onClick={() => setSelectedExamCode(ex.code)}
                  className={`text-left rounded-xl p-3 border transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#edf6f1] dark:bg-[#162d24] border-[#14503c] dark:border-[#8fd3b6] ring-1 ring-inset ring-[#14503c]/25'
                      : 'bg-[var(--card-bg)] border-[var(--card-border)] hover:bg-black/[0.025] dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-bold text-sm text-[var(--ink)] line-clamp-1">
                      {ex.title}
                    </div>
                    <span className="font-mono text-[11px] text-[var(--muted)] shrink-0">
                      {ex.code}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--muted)] mt-1 truncate">
                    {ex.cls ? `Lớp ${ex.cls} · ` : ''}
                    {ex.hasAnswerKey ? 'Có đáp án OCR' : 'Chưa có đáp án'} ·{' '}
                    <span
                      className={
                        ex.status === 'open'
                          ? 'text-[#0f6b4b] dark:text-[#7ee0b8] font-semibold'
                          : 'text-[#b42318] dark:text-[#fda29b] font-semibold'
                      }
                    >
                      {ex.status === 'open' ? 'Đang mở' : 'Đã khóa'}
                    </span>
                  </div>
                  {sum && (
                    <div className="text-[11px] mt-1 tabular-nums truncate">
                      <strong className="text-[var(--ink)]">{sum.total} bài nộp</strong>
                      <span className="text-[var(--muted)]"> · </span>
                      <span className="text-[#0f6b4b] dark:text-[#7ee0b8] font-semibold">
                        Đã chấm: {sum.graded}
                      </span>
                      <span className="text-[var(--muted)]"> · </span>
                      <span
                        className={
                          sum.ungraded > 0
                            ? 'text-[#b45309] dark:text-[#fcd34d] font-semibold'
                            : 'text-[var(--muted)] font-semibold'
                        }
                      >
                        Chưa chấm: {sum.ungraded}
                      </span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Selected Exam Grading Workspace */}
      {selectedExam && (
        <>
          {/* Selected Exam Action Banner + Mode Switcher */}
          <section className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-semibold text-[var(--accent)]">
                  Đang chọn bài chấm · Mã đề <span className="font-mono">{selectedExam.code}</span>
                  {selectedExam.archived ? ' · Đã lưu trữ' : ''}
                </div>
                <h2 className="text-lg font-bold text-[var(--ink)] truncate">{selectedExam.title}</h2>
                <p className="text-xs text-[var(--muted)] tabular-nums">
                  {queueCounts.all} bài nộp đang chấm · {queueCounts.pending} chờ chấm ·{' '}
                  {queueCounts.graded + queueCounts.returned} đã chấm ({queueCounts.returned} đã báo điểm HS)
                  {queueCounts.archived > 0 ? ` · ${queueCounts.archived} đã lưu trữ` : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {promptPdfUrl && (
                  <button
                    type="button"
                    onClick={() => setShowPromptPdf((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 whitespace-nowrap cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>{showPromptPdf ? 'Ẩn đề PDF' : 'Xem đề PDF gốc'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void loadSelectedExamData(selectedExam)}
                  disabled={loadingSubmissions}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingSubmissions ? 'animate-spin' : ''}`} />
                  <span>Làm mới bài nộp</span>
                </button>

                <button
                  type="button"
                  onClick={handleExportExcel}
                  disabled={activeSubmissions.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-bold text-[var(--ink)] hover:bg-black/5 disabled:opacity-45 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Xuất Excel</span>
                </button>

                <button
                  type="button"
                  disabled={archivingExam}
                  onClick={() => void handleToggleExamArchive(selectedExam, !selectedExam.archived)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                >
                  {selectedExam.archived ? (
                    <>
                      <ArchiveRestore className="w-3.5 h-3.5 text-[#0f6b4b]" />
                      <span>Khôi phục đề</span>
                    </>
                  ) : (
                    <>
                      <Archive className="w-3.5 h-3.5" />
                      <span>Lưu trữ đề</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {showPromptPdf && promptPdfUrl && (
              <div className="rounded-xl border border-[var(--card-border)] p-3 bg-black/[0.02] dark:bg-white/[0.02] space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[var(--ink)]">
                    Đề gốc: {selectedExam.promptFileName || `${selectedExam.code}.pdf`}
                  </span>
                  <a
                    href={promptPdfUrl}
                    download={selectedExam.promptFileName || `${selectedExam.code}.pdf`}
                    className="font-bold text-[var(--accent)] hover:underline"
                  >
                    Tải PDF gốc
                  </a>
                </div>
                <PdfCanvasViewer
                  srcUrl={promptPdfUrl}
                  fileName={selectedExam.promptFileName || `${selectedExam.code}.pdf`}
                  title={selectedExam.title}
                  className="w-full h-[460px] rounded-lg border border-[var(--card-border)]"
                />
              </div>
            )}

            {/* Sub-tab navigation */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--card-border)]">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSubTab('grade')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                    subTab === 'grade'
                      ? 'bg-[#14503c] text-white'
                      : 'border border-[var(--card-border)] text-[var(--ink)] hover:bg-black/5'
                  }`}
                >
                  <ClipboardCheck className="w-3.5 h-3.5" />
                  <span>Chọn bài &amp; Chấm điểm ({queueCounts.all})</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSubTab('stats')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                    subTab === 'stats'
                      ? 'bg-[#14503c] text-white'
                      : 'border border-[var(--card-border)] text-[var(--ink)] hover:bg-black/5'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span>Thống kê bài tự luận</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSubTab('archive')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer transition-colors ${
                    subTab === 'archive'
                      ? 'bg-[#14503c] text-white'
                      : 'border border-[var(--card-border)] text-[var(--ink)] hover:bg-black/5'
                  }`}
                >
                  <FolderArchive className="w-3.5 h-3.5" />
                  <span>Kho lưu trữ ({queueCounts.archived})</span>
                </button>
              </div>

              {subTab === 'grade' && activeSubmissions.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  {batchProgress ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c]/10 text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] tabular-nums">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>
                        {batchProgress.label}: {batchProgress.done}/{batchProgress.total}
                      </span>
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={queueCounts.pending === 0}
                        onClick={() =>
                          void handleBatchOcr(
                            activeSubmissions.filter((s) => getEffectiveEssayScore(s) === null),
                            'Chấm OCR bài chờ',
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-bold text-[var(--ink)] hover:bg-black/5 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>Chấm OCR tất cả bài chờ</span>
                      </button>

                      <button
                        type="button"
                        disabled={busyAction || queueCounts.graded === 0}
                        onClick={() =>
                          void handleBatchReturnSubmissions(
                            activeSubmissions.filter(
                              (s) =>
                                getEffectiveEssayScore(s) !== null &&
                                !s.manualGrading?.returnedToStudent,
                            ),
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#c81e1e] hover:bg-[#a61717] disabled:opacity-40 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Trả bài &amp; Báo điểm HS ({queueCounts.graded})</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* SUB-TAB 1: Chọn bài & Chấm điểm / Chấm lại / Sửa điểm / Trả bài */}
          {subTab === 'grade' && (
            <section className="space-y-4">
              {/* Filter Bar + Search + Batch Selection Toolbar */}
              <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {(
                      [
                        { id: 'all', label: `Tất cả (${queueCounts.all})` },
                        { id: 'pending', label: `Chờ chấm (${queueCounts.pending})` },
                        {
                          id: 'graded',
                          label: `Đã chấm chưa trả (${queueCounts.graded})`,
                        },
                        { id: 'returned', label: `Đã trả & báo điểm (${queueCounts.returned})` },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setQueueFilter(f.id)}
                        className={`px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                          queueFilter === f.id
                            ? 'bg-[#14503c]/12 text-[#14503c] dark:bg-[#8fd3b6]/20 dark:text-[#8fd3b6] ring-1 ring-inset ring-[#14503c]/30'
                            : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-black/5'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {classOptions.length > 1 && (
                      <select
                        value={classFilter}
                        onChange={(e) => setClassFilter(e.target.value)}
                        aria-label="Lọc theo lớp"
                        className="px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-semibold text-[var(--ink)]"
                      >
                        <option value="all">Tất cả lớp</option>
                        {classOptions.map((c) => (
                          <option key={c} value={c}>
                            Lớp {c}
                          </option>
                        ))}
                      </select>
                    )}
                    <div className="relative min-w-[200px]">
                      <Search className="w-3.5 h-3.5 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={studentSearch}
                        onChange={(e) => setStudentSearch(e.target.value)}
                        placeholder="Tìm học sinh hoặc lớp..."
                        className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs text-[var(--ink)]"
                      />
                    </div>
                  </div>
                </div>

                {/* Selected Batch Toolbar */}
                {selectedIds.length > 0 && (
                  <div className="pt-3 border-t border-[var(--card-border)] flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--ink)] tabular-nums">
                      Đã chọn {selectedIds.length} bài làm
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={Boolean(batchProgress)}
                        onClick={() => void handleBatchOcr(selectedSubsObjects, 'Chấm lại OCR các bài chọn')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-bold text-[var(--ink)] hover:bg-black/5 whitespace-nowrap cursor-pointer"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                        <span>Chấm / Chấm lại OCR đã chọn</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => void handleBatchReturnSubmissions(selectedSubsObjects)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#c81e1e] hover:bg-[#a61717] text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Trả bài &amp; Báo điểm đã chọn</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => void handleBatchArchiveSelected(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 whitespace-nowrap cursor-pointer"
                      >
                        <Archive className="w-3.5 h-3.5" />
                        <span>Lưu trữ đã chọn</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedIds([])}
                        className="px-2.5 py-1.5 text-xs font-semibold text-[var(--muted)] hover:underline cursor-pointer"
                      >
                        Bỏ chọn
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Submissions Table */}
              <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl overflow-hidden">
                {loadingSubmissions ? (
                  <div className="py-12 text-center text-xs text-[var(--muted)]">
                    <Loader2 className="w-5 h-5 animate-spin mx-auto mb-1.5 text-[var(--accent)]" />
                    Đang tải danh sách bài nộp...
                  </div>
                ) : filteredActiveSubmissions.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[var(--muted)]">
                    {activeSubmissions.length === 0
                      ? 'Chưa có học sinh nào nộp bài tự luận này.'
                      : 'Không có bài nộp nào khớp bộ lọc hiện tại.'}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs sm:text-sm">
                      <thead>
                        <tr className="border-b border-[var(--card-border)] bg-black/[0.025] dark:bg-white/[0.03] text-[var(--muted)] text-xs">
                          <th className="py-2.5 px-3 text-left w-8">
                            <input
                              type="checkbox"
                              aria-label="Chọn tất cả"
                              checked={
                                filteredActiveSubmissions.length > 0 &&
                                filteredActiveSubmissions.every(
                                  (s) => s.id && selectedIds.includes(s.id),
                                )
                              }
                              onChange={toggleSelectAllVisible}
                              className="cursor-pointer accent-[#14503c]"
                            />
                          </th>
                          <th className="py-2.5 px-2 text-left whitespace-nowrap">#</th>
                          <th className="py-2.5 px-3 text-left whitespace-nowrap">Họ và tên</th>
                          <th className="py-2.5 px-3 text-left whitespace-nowrap">Lớp</th>
                          <th className="py-2.5 px-3 text-left whitespace-nowrap">Nộp lúc</th>
                          <th className="py-2.5 px-3 text-right whitespace-nowrap">Điểm</th>
                          <th className="py-2.5 px-3 text-left whitespace-nowrap">Trạng thái</th>
                          <th className="py-2.5 px-3 text-right whitespace-nowrap">Thao tác</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--card-border)]">
                        {filteredActiveSubmissions.map((sub, idx) => {
                          const subId = sub.id || '';
                          const isSelectedRow = selectedSub?.id === subId;
                          const isChecked = Boolean(subId && selectedIds.includes(subId));
                          const effectiveScore = getEffectiveEssayScore(sub);
                          const maxScale = sub.manualGrading?.maxScore || 10;
                          const isReturned = Boolean(sub.manualGrading?.returnedToStudent);
                          const hasPaperStamps = Boolean(
                            sub.manualGrading && sub.manualGrading.stamps.length > 0,
                          );

                          return (
                            <tr
                              key={subId || idx}
                              className={`transition-colors ${
                                isSelectedRow
                                  ? 'bg-[#edf6f1]/70 dark:bg-[#162d24]/70'
                                  : 'hover:bg-black/[0.015] dark:hover:bg-white/[0.02]'
                              }`}
                            >
                              <td className="py-2.5 px-3">
                                <input
                                  type="checkbox"
                                  aria-label={`Chọn bài của ${sub.studentName}`}
                                  checked={isChecked}
                                  onChange={() => subId && toggleSelectOne(subId)}
                                  className="cursor-pointer accent-[#14503c]"
                                />
                              </td>
                              <td className="py-2.5 px-2 text-xs text-[var(--muted)] tabular-nums">
                                {idx + 1}
                              </td>
                              <td className="py-2.5 px-3">
                                <button
                                  type="button"
                                  onClick={() => void decryptSubmissionForInspection(sub, false)}
                                  className="text-left font-bold text-[var(--ink)] hover:text-[var(--accent)] cursor-pointer"
                                >
                                  {sub.studentName}
                                </button>
                                <div className="text-[11px] text-[var(--muted)] tabular-nums">
                                  {sub.pages.length} trang ảnh
                                  {hasPaperStamps
                                    ? ` · ${sub.manualGrading!.stamps.length} dấu chấm`
                                    : sub.ocrReport
                                      ? ' · Có OCR'
                                      : ''}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-xs font-medium text-[var(--ink)] whitespace-nowrap">
                                {sub.studentClass}
                              </td>
                              <td className="py-2.5 px-3 text-xs text-[var(--muted)] tabular-nums whitespace-nowrap">
                                {sub.submittedAtMs
                                  ? new Date(sub.submittedAtMs).toLocaleString('vi-VN')
                                  : '—'}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap tabular-nums">
                                {effectiveScore !== null ? (
                                  <span
                                    className={`font-extrabold ${
                                      sub.manualGrading
                                        ? 'text-[#c81e1e] dark:text-[#fda29b]'
                                        : 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                                    }`}
                                  >
                                    {formatVnScore(effectiveScore, true)}/{formatVnScore(maxScale)}
                                  </span>
                                ) : (
                                  <span className="text-xs text-[var(--muted)]">—</span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap text-xs">
                                {isReturned ? (
                                  <span className="font-bold text-[#0f6b4b] dark:text-[#7ee0b8]">
                                    Đã trả &amp; báo điểm
                                  </span>
                                ) : effectiveScore !== null ? (
                                  <span className="font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                                    Đã chấm · Chờ trả bài
                                  </span>
                                ) : (
                                  <span className="font-semibold text-[#b45309] dark:text-[#fcd34d]">
                                    Chờ chấm
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void decryptSubmissionForInspection(sub, true)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#c81e1e] hover:bg-[#a61717] text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                                    title="Mở giao diện chấm trực tiếp trên giấy bài làm"
                                  >
                                    <PenLine className="w-3.5 h-3.5" />
                                    <span>{sub.manualGrading ? 'Chấm lại' : 'Chấm bài'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => openQuickEditScore(sub)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] hover:bg-black/5 text-xs font-semibold text-[var(--ink)] whitespace-nowrap cursor-pointer"
                                    title="Sửa nhanh tổng điểm và nhận xét"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                    <span>Sửa điểm</span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={runningOcrId === subId}
                                    onClick={() => void handleRunOcrSingle(sub)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] hover:bg-black/5 disabled:opacity-50 text-xs font-semibold text-[var(--ink)] whitespace-nowrap cursor-pointer"
                                    title={sub.ocrReport ? 'Chấm lại bằng OCR' : 'Chấm gợi ý bằng OCR'}
                                  >
                                    {runningOcrId === subId ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <ScanText className="w-3.5 h-3.5 text-[var(--accent)]" />
                                    )}
                                    <span>{sub.ocrReport ? 'OCR lại' : 'OCR'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={returningId === subId || effectiveScore === null}
                                    onClick={() => void handleReturnSingleSubmission(sub)}
                                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer disabled:opacity-40 ${
                                      isReturned
                                        ? 'border border-[#0f6b4b]/35 text-[#0f6b4b] dark:text-[#7ee0b8] hover:bg-[#0f6b4b]/10'
                                        : 'bg-[#14503c] hover:bg-[#0f3f2f] text-white'
                                    }`}
                                    title="Trả bài & gửi thông báo điểm cho học sinh"
                                  >
                                    {returningId === subId ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Send className="w-3.5 h-3.5" />
                                    )}
                                    <span>{isReturned ? 'Báo lại điểm' : 'Trả bài'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => void decryptSubmissionForInspection(sub, false)}
                                    className="p-1.5 rounded-lg border border-[var(--card-border)] hover:bg-black/5 text-[var(--ink)] cursor-pointer"
                                    title="Xem chi tiết bài làm & kết quả chấm"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                  </button>

                                  <button
                                    type="button"
                                    disabled={archivingSubId === subId}
                                    onClick={() => void handleToggleSubmissionArchive(sub, true)}
                                    className="p-1.5 rounded-lg border border-[var(--card-border)] hover:bg-black/5 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                                    title="Chuyển bài này vào Kho lưu trữ"
                                  >
                                    <Archive className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Detailed Inspection Drawer when a student row is opened */}
              {selectedSub && (
                <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[var(--card-border)]">
                    <div>
                      <div className="text-xs font-semibold text-[var(--accent)]">
                        Chi tiết bài làm đang chọn
                      </div>
                      <h3 className="text-lg font-bold text-[var(--ink)]">
                        {selectedSub.studentName} · Lớp {selectedSub.studentClass}
                      </h3>
                      <p className="text-xs text-[var(--muted)] tabular-nums">
                        Mã nộp: <span className="font-mono">{selectedSub.id}</span> · Nộp lúc{' '}
                        {selectedSub.submittedAtMs
                          ? new Date(selectedSub.submittedAtMs).toLocaleString('vi-VN')
                          : '—'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setPaperGraderOpen(true)}
                        disabled={decryptingSub || decryptedPages.length === 0}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#c81e1e] hover:bg-[#a61717] disabled:opacity-45 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                      >
                        <PenLine className="w-3.5 h-3.5" />
                        <span>
                          {selectedSub.manualGrading ? 'Chấm lại trên giấy' : 'Chấm trên giấy'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openQuickEditScore(selectedSub)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--card-border)] text-xs font-bold text-[var(--ink)] hover:bg-black/5 whitespace-nowrap cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Sửa điểm</span>
                      </button>

                      <button
                        type="button"
                        disabled={exportingPdf || decryptingSub || decryptedPages.length === 0}
                        onClick={() => void handleQuickExportSlip('pdf')}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 disabled:opacity-45 whitespace-nowrap cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>{exportingPdf ? 'Đang xuất...' : 'Xuất PDF trả bài'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={exportingImg || decryptingSub || decryptedPages.length === 0}
                        onClick={() => void handleQuickExportSlip('image')}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 disabled:opacity-45 whitespace-nowrap cursor-pointer"
                      >
                        <FileImage className="w-3.5 h-3.5" />
                        <span>{exportingImg ? 'Đang xuất...' : 'Xuất Ảnh phiếu chấm'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleCopyReturnLink(selectedSub)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 whitespace-nowrap cursor-pointer"
                      >
                        {copiedReturnId === selectedSub.id ? (
                          <Check className="w-3.5 h-3.5 text-[#0f6b4b]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>Copy link trả bài</span>
                      </button>

                      {(selectedSub.manualGrading || selectedSub.ocrReport) && (
                        confirmResetGradeId === selectedSub.id ? (
                          <div className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-[#b45309]/40 bg-amber-50 dark:bg-amber-950/30 text-xs">
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => void handleResetGradesForRegrade(selectedSub)}
                              className="font-bold text-[#b45309] dark:text-[#fcd34d] hover:underline cursor-pointer"
                            >
                              Xác nhận xóa điểm chấm lại
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmResetGradeId(null)}
                              className="text-[var(--muted)] hover:underline cursor-pointer"
                            >
                              Hủy
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmResetGradeId(selectedSub.id || null)}
                            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[#b45309] dark:text-[#fcd34d] hover:bg-amber-50 dark:hover:bg-amber-950/20 whitespace-nowrap cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Đặt lại chấm mới</span>
                          </button>
                        )
                      )}

                      {confirmDeleteSubId === selectedSub.id ? (
                        <div className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-[#b42318]/40 bg-[#fee4e2] dark:bg-[#3a1616] text-xs">
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void handleDeleteSubmission(selectedSub)}
                            className="font-bold text-[#b42318] dark:text-[#fda29b] hover:underline cursor-pointer"
                          >
                            Xác nhận xóa bài nộp
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSubId(null)}
                            className="text-[var(--muted)] hover:underline cursor-pointer"
                          >
                            Hủy
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSubId(selectedSub.id || null)}
                          className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fee4e2]/50 whitespace-nowrap cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Cho làm lại</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setSelectedSub(null)}
                        aria-label="Đóng chi tiết bài làm"
                        className="p-2 rounded-lg text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Manual Grading Summary + Component Breakdown */}
                  {selectedSub.manualGrading && (
                    <div className="rounded-xl border border-[#f2b3b3] dark:border-[#6e2c2c] bg-[#fff8f8] dark:bg-[#241515] p-4 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-bold text-[#c81e1e] dark:text-[#fda29b]">
                          Phiếu chấm hiện tại · {selectedSub.manualGrading.stamps.length} dấu điểm trên giấy
                          {selectedSub.manualGrading.returnedToStudent
                            ? ` · Đã trả & báo điểm (${new Date(selectedSub.manualGrading.returnedAtMs || selectedSub.manualGrading.gradedAtMs).toLocaleString('vi-VN')})`
                            : ' · Chưa trả cho học sinh'}
                        </div>
                        <div className="text-lg font-extrabold text-[#c81e1e] dark:text-[#fda29b] tabular-nums">
                          {formatVnScore(selectedSub.manualGrading.totalScore, true)}/
                          {formatVnScore(selectedSub.manualGrading.maxScore)} điểm
                        </div>
                      </div>

                      {summarizeComponentScores(selectedSub.manualGrading.stamps).length > 0 && (
                        <div className="text-xs text-[var(--ink)]">
                          Điểm thành phần:{' '}
                          {summarizeComponentScores(selectedSub.manualGrading.stamps)
                            .map((c) => `${c.label}: +${formatVnScore(c.score)}`)
                            .join(' · ')}
                        </div>
                      )}

                      {selectedSub.manualGrading.teacherNote && (
                        <div className="text-xs text-[var(--muted)]">
                          Nhận xét: <span className="text-[var(--ink)]">{selectedSub.manualGrading.teacherNote}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Decrypted Student Photos */}
                  {decryptingSub ? (
                    <div className="py-10 text-center text-xs text-[var(--muted)]">
                      <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-[var(--accent)]" />
                      Đang giải mã ảnh bài làm AES-256-GCM...
                    </div>
                  ) : decryptError ? (
                    <div className="p-4 rounded-lg bg-[#fee4e2] dark:bg-[#3a1616] text-xs font-semibold text-[#b42318] dark:text-[#fda29b]">
                      {decryptError}
                    </div>
                  ) : decryptedPages.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                      {decryptedPages.map((pg) => {
                        const deg = rotationMap[pg.pageIndex] || 0;
                        return (
                          <div
                            key={pg.pageIndex}
                            className="rounded-lg border border-[var(--card-border)] overflow-hidden bg-black/[0.02] dark:bg-white/[0.02]"
                          >
                            <div className="px-3 py-1.5 border-b border-[var(--card-border)] flex items-center justify-between text-xs">
                              <span className="font-bold text-[var(--ink)]">Trang {pg.pageIndex + 1}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setRotationMap((prev) => ({
                                    ...prev,
                                    [pg.pageIndex]: ((prev[pg.pageIndex] || 0) + 90) % 360,
                                  }))
                                }
                                className="inline-flex items-center gap-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                                <span>Xoay</span>
                              </button>
                            </div>
                            <div className="bg-white dark:bg-[#101714] h-64 flex items-center justify-center overflow-hidden p-2">
                              <img
                                src={pg.dataUrl}
                                alt={`Bài làm trang ${pg.pageIndex + 1}`}
                                onClick={() => setZoomedImageUrl(pg.dataUrl)}
                                className={`max-w-full max-h-full object-contain cursor-zoom-in transition-transform ${
                                  deg === 90
                                    ? 'rotate-90'
                                    : deg === 180
                                      ? 'rotate-180'
                                      : deg === 270
                                        ? '-rotate-90'
                                        : ''
                                }`}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  {/* OCR Report Comparison */}
                  {selectedSub.ocrReport && (
                    <div className="rounded-xl border border-[var(--card-border)] p-4 space-y-3 bg-black/[0.015] dark:bg-white/[0.02]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-bold text-[#0f6b4b] dark:text-[#7ee0b8] flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4" />
                          <span>
                            Kết quả chuẩn hoá OCR · Gợi ý {formatVnScore(selectedSub.ocrReport.suggestedTotalScore, true)}/10 điểm
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowRawOcrLatex((v) => !v)}
                          className="text-xs font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          {showRawOcrLatex ? 'Ẩn văn bản LaTeX OCR' : 'Xem toàn văn bản LaTeX OCR'}
                        </button>
                      </div>

                      {selectedSub.ocrReport.matchedSummary && (
                        <p className="text-xs text-[var(--ink)]">{selectedSub.ocrReport.matchedSummary}</p>
                      )}

                      {selectedSub.ocrReport.questionChecks.length > 0 && (
                        <div className="overflow-x-auto rounded-lg border border-[var(--card-border)]">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="border-b border-[var(--card-border)] bg-black/[0.03] dark:bg-white/[0.03] text-[var(--muted)]">
                                <th className="py-2 px-3 text-left">Câu / Ý</th>
                                <th className="py-2 px-3 text-left">Bài làm nhận diện</th>
                                <th className="py-2 px-3 text-left">Nhận xét OCR</th>
                                <th className="py-2 px-3 text-right whitespace-nowrap">Điểm gợi ý</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--card-border)]">
                              {selectedSub.ocrReport.questionChecks.map((qc, idx) => (
                                <tr key={idx}>
                                  <td className="py-2 px-3 font-bold text-[var(--ink)] whitespace-nowrap">
                                    {qc.questionLabel}
                                  </td>
                                  <td className="py-2 px-3 text-[var(--ink)]">
                                    <MathContent source={qc.recognizedWork} />
                                  </td>
                                  <td className="py-2 px-3 text-[var(--muted)]">{qc.comment}</td>
                                  <td className="py-2 px-3 text-right font-bold text-[var(--ink)] tabular-nums whitespace-nowrap">
                                    {qc.suggestedScore}/{qc.maxScore}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {showRawOcrLatex && selectedSub.ocrReport.standardizedLatex && (
                        <div className="rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] p-3">
                          <MathContent
                            source={selectedSub.ocrReport.standardizedLatex}
                            className="text-xs text-[var(--ink)]"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* SUB-TAB 2: Thống kê bài tự luận */}
          {subTab === 'stats' && (
            <section className="space-y-5">
              {/* KPI Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                {[
                  { label: 'Tổng bài nộp', value: String(statsSummary.total) },
                  {
                    label: 'Đã chấm điểm',
                    value: `${statsSummary.gradedCount}/${statsSummary.total}`,
                  },
                  {
                    label: 'Điểm trung bình',
                    value: statsSummary.gradedCount > 0 ? formatVnScore(statsSummary.avg10, true) : '—',
                  },
                  {
                    label: 'Cao nhất / Thấp nhất',
                    value:
                      statsSummary.gradedCount > 0
                        ? `${formatVnScore(statsSummary.max10, true)} / ${formatVnScore(statsSummary.min10, true)}`
                        : '—',
                  },
                  {
                    label: 'Tỉ lệ đạt (≥ 5,0)',
                    value: statsSummary.gradedCount > 0 ? `${statsSummary.passPct}%` : '—',
                  },
                  {
                    label: 'Đã trả & báo điểm',
                    value: `${statsSummary.returnedCount}/${statsSummary.total}`,
                  },
                ].map((kpi) => (
                  <div
                    key={kpi.label}
                    className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-4"
                  >
                    <div className="text-xs font-semibold text-[var(--muted)]">{kpi.label}</div>
                    <div className="text-xl sm:text-2xl font-extrabold text-[var(--ink)] tabular-nums mt-1">
                      {kpi.value}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* Score Distribution */}
                <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[var(--ink)]">
                      Phổ điểm (quy đổi thang 10)
                    </h3>
                    <span className="text-xs text-[var(--muted)] tabular-nums">
                      {statsSummary.gradedCount} bài đã chấm
                    </span>
                  </div>
                  <div className="space-y-3">
                    {statsSummary.brackets.map((b) => (
                      <div
                        key={b.label}
                        className="grid grid-cols-[76px_1fr_44px] items-center gap-3 text-xs"
                      >
                        <span className="font-mono text-[var(--muted)] tabular-nums">{b.label}</span>
                        <PercentBar
                          pct={(b.count / statsSummary.maxBracket) * 100}
                          barClassName={b.barClass}
                        />
                        <span className="text-right font-bold text-[var(--ink)] tabular-nums">
                          {b.count} bài
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Per-component / question average breakdown */}
                <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[var(--ink)]">
                    Thống kê điểm thành phần từng Câu / Ý
                  </h3>
                  {statsSummary.componentStats.length === 0 ? (
                    <p className="text-xs text-[var(--muted)] py-6 text-center">
                      Khi giáo viên gắn nhãn Câu (Câu 1, Câu 2...) khi chấm trên giấy hoặc chạy OCR, điểm trung bình từng câu sẽ hiển thị tại đây.
                    </p>
                  ) : (
                    <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                      {statsSummary.componentStats.map((comp) => {
                        const avg = comp.count > 0 ? comp.sum / comp.count : 0;
                        const pct = comp.maxObserved > 0 ? (avg / comp.maxObserved) * 100 : 0;
                        return (
                          <div
                            key={comp.label}
                            className="grid grid-cols-[88px_1fr_84px] items-center gap-3 text-xs"
                          >
                            <span className="font-bold text-[var(--ink)] truncate">{comp.label}</span>
                            <PercentBar pct={pct} />
                            <span className="text-right font-semibold text-[var(--ink)] tabular-nums">
                              TB {formatVnScore(avg, true)} ({comp.count})
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Per-class Breakdown */}
              <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[var(--card-border)] flex items-center justify-between">
                  <h3 className="text-sm font-bold text-[var(--ink)]">Thống kê theo lớp</h3>
                  <button
                    type="button"
                    onClick={handleExportExcel}
                    disabled={activeSubmissions.length === 0}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--accent)] hover:underline disabled:opacity-40 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Xuất bảng điểm Excel</span>
                  </button>
                </div>
                {statsSummary.classRows.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[var(--muted)]">
                    Chưa có dữ liệu nộp bài.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs sm:text-sm">
                      <thead>
                        <tr className="border-b border-[var(--card-border)] bg-black/[0.025] dark:bg-white/[0.03] text-[var(--muted)] text-xs">
                          <th className="py-2.5 px-4 text-left">Lớp</th>
                          <th className="py-2.5 px-3 text-right">Đã nộp</th>
                          <th className="py-2.5 px-3 text-right">Đã chấm</th>
                          <th className="py-2.5 px-3 text-right">Điểm TB (/10)</th>
                          <th className="py-2.5 px-3 text-right">Cao nhất</th>
                          <th className="py-2.5 px-3 text-right">Đạt (≥ 5,0)</th>
                          <th className="py-2.5 px-4 text-right">Đã báo điểm</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--card-border)] tabular-nums">
                        {statsSummary.classRows.map((row) => (
                          <tr key={row.cls}>
                            <td className="py-2.5 px-4 font-bold text-[var(--ink)]">{row.cls}</td>
                            <td className="py-2.5 px-3 text-right text-[var(--ink)]">{row.total}</td>
                            <td className="py-2.5 px-3 text-right text-[var(--ink)]">{row.graded}</td>
                            <td className="py-2.5 px-3 text-right font-bold text-[var(--ink)]">
                              {row.graded > 0 ? formatVnScore(row.sum10 / row.graded, true) : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-right text-[#0f6b4b] dark:text-[#7ee0b8] font-bold">
                              {row.graded > 0 ? formatVnScore(row.max10, true) : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-right text-[var(--ink)]">
                              {row.graded > 0
                                ? `${Math.round((row.passed / row.graded) * 100)}%`
                                : '—'}
                            </td>
                            <td className="py-2.5 px-4 text-right text-[var(--muted)]">
                              {row.returned}/{row.total}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {statsSummary.belowFiveList.length > 0 && (
                <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 space-y-2.5">
                  <h3 className="text-sm font-bold text-[#b42318] dark:text-[#fda29b]">
                    Học sinh dưới trung bình (&lt; 5,0 điểm): {statsSummary.belowFiveList.length} bài
                  </h3>
                  <div className="flex flex-wrap gap-2 text-xs">
                    {statsSummary.belowFiveList.map(({ sub, norm10 }) => (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => {
                          setSubTab('grade');
                          void decryptSubmissionForInspection(sub, true);
                        }}
                        className="px-3 py-1.5 rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] bg-[#fee4e2]/40 dark:bg-[#3a1616] text-[var(--ink)] font-semibold hover:brightness-95 cursor-pointer tabular-nums"
                      >
                        {sub.studentName} ({sub.studentClass}):{' '}
                        <strong className="text-[#b42318] dark:text-[#fda29b]">
                          {formatVnScore(norm10, true)}
                        </strong>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* SUB-TAB 3: Kho lưu trữ bài làm & đề */}
          {subTab === 'archive' && (
            <section className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--card-border)] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[var(--ink)]">
                    Bài làm đã lưu trữ trong đề "{selectedExam.title}" ({archivedSubmissions.length})
                  </h3>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    Các bài lưu trữ được ẩn khỏi danh sách chấm chính nhưng vẫn giữ nguyên điểm, ảnh bài làm và dữ liệu báo điểm.
                  </p>
                </div>
              </div>

              {archivedSubmissions.length === 0 ? (
                <div className="py-10 text-center text-xs text-[var(--muted)]">
                  Chưa có bài làm nào được chuyển vào kho lưu trữ cho đề này.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs sm:text-sm">
                    <thead>
                      <tr className="border-b border-[var(--card-border)] bg-black/[0.025] dark:bg-white/[0.03] text-[var(--muted)] text-xs">
                        <th className="py-2.5 px-4 text-left">Họ và tên</th>
                        <th className="py-2.5 px-3 text-left">Lớp</th>
                        <th className="py-2.5 px-3 text-right">Điểm</th>
                        <th className="py-2.5 px-3 text-left">Ngày lưu trữ</th>
                        <th className="py-2.5 px-4 text-right">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--card-border)]">
                      {archivedSubmissions.map((sub) => {
                        const score = getEffectiveEssayScore(sub);
                        const maxScale = sub.manualGrading?.maxScore || 10;
                        return (
                          <tr key={sub.id}>
                            <td className="py-2.5 px-4 font-bold text-[var(--ink)]">
                              {sub.studentName}
                            </td>
                            <td className="py-2.5 px-3 text-xs text-[var(--ink)]">
                              {sub.studentClass}
                            </td>
                            <td className="py-2.5 px-3 text-right font-bold tabular-nums text-[var(--ink)]">
                              {score !== null
                                ? `${formatVnScore(score, true)}/${formatVnScore(maxScale)}`
                                : 'Chờ chấm'}
                            </td>
                            <td className="py-2.5 px-3 text-xs text-[var(--muted)] tabular-nums">
                              {sub.archivedAtMs
                                ? new Date(sub.archivedAtMs).toLocaleString('vi-VN')
                                : '—'}
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={archivingSubId === sub.id}
                                  onClick={() => void handleToggleSubmissionArchive(sub, false)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-bold cursor-pointer"
                                >
                                  <ArchiveRestore className="w-3.5 h-3.5" />
                                  <span>Khôi phục</span>
                                </button>
                                {confirmDeleteSubId === sub.id ? (
                                  <div className="inline-flex items-center gap-2 text-xs">
                                    <button
                                      type="button"
                                      disabled={busyAction}
                                      onClick={() => void handleDeleteSubmission(sub)}
                                      className="font-bold text-[#b42318] hover:underline cursor-pointer"
                                    >
                                      Xác nhận xóa
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteSubId(null)}
                                      className="text-[var(--muted)] hover:underline cursor-pointer"
                                    >
                                      Hủy
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteSubId(sub.id || null)}
                                    className="p-1.5 rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] text-[#b42318] hover:bg-[#fee4e2]/50 cursor-pointer"
                                    title="Xóa vĩnh viễn bài nộp"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}

      {/* Quick Score Edit Modal ("Sửa điểm") */}
      {quickEditSub && (
        <div
          onClick={() => !savingQuickEdit && setQuickEditSub(null)}
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl max-w-md w-full p-5 space-y-4 shadow-lg"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[var(--ink)]">
                  Sửa điểm bài làm: {quickEditSub.studentName}
                </h3>
                <p className="text-xs text-[var(--muted)]">
                  Lớp {quickEditSub.studentClass}
                  {quickEditSub.manualGrading && quickEditSub.manualGrading.stamps.length > 0
                    ? ` · Đang giữ ${quickEditSub.manualGrading.stamps.length} dấu chấm trên giấy`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                disabled={savingQuickEdit}
                onClick={() => setQuickEditSub(null)}
                className="p-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="quick-edit-score"
                  className="block text-xs font-semibold text-[var(--ink)] mb-1"
                >
                  Điểm chính thức
                </label>
                <input
                  id="quick-edit-score"
                  type="text"
                  value={quickScoreInput}
                  onChange={(e) => setQuickScoreInput(e.target.value)}
                  placeholder="Ví dụ: 8.5"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm font-bold text-[#c81e1e] dark:text-[#fda29b] tabular-nums"
                />
              </div>
              <div>
                <label
                  htmlFor="quick-edit-max"
                  className="block text-xs font-semibold text-[var(--ink)] mb-1"
                >
                  Thang điểm tối đa
                </label>
                <input
                  id="quick-edit-max"
                  type="text"
                  value={quickMaxScoreInput}
                  onChange={(e) => setQuickMaxScoreInput(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm font-semibold text-[var(--ink)] tabular-nums"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="quick-edit-note"
                className="block text-xs font-semibold text-[var(--ink)] mb-1"
              >
                Nhận xét gửi học sinh
              </label>
              <textarea
                id="quick-edit-note"
                rows={3}
                value={quickNoteInput}
                onChange={(e) => setQuickNoteInput(e.target.value)}
                placeholder="Nhận xét bài làm, lỗi cần khắc phục..."
                className="w-full px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs text-[var(--ink)]"
              />
            </div>

            <label className="flex items-center gap-2 text-xs font-semibold text-[var(--ink)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={quickReturnFlag}
                onChange={(e) => setQuickReturnFlag(e.target.checked)}
                className="accent-[#14503c] cursor-pointer"
              />
              <span>Trả bài &amp; gửi thông báo điểm cho học sinh ngay khi lưu</span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--card-border)]">
              <button
                type="button"
                disabled={savingQuickEdit}
                onClick={() => setQuickEditSub(null)}
                className="px-3.5 py-2 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={savingQuickEdit}
                onClick={() => void handleSaveQuickEditScore()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
              >
                {savingQuickEdit && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{quickReturnFlag ? 'Lưu & Báo điểm HS' : 'Lưu điểm'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full On-Paper Grading Studio Modal */}
      {paperGraderOpen && selectedExam && selectedSub && (
        <EssayPaperGraderModal
          exam={selectedExam}
          submission={selectedSub}
          decryptedPages={decryptedPages}
          decrypting={decryptingSub}
          decryptError={decryptError}
          hasPrevSubmission={selectedQueueIdx > 0}
          hasNextSubmission={
            selectedQueueIdx >= 0 && selectedQueueIdx < filteredActiveSubmissions.length - 1
          }
          onPrevSubmission={() => {
            if (selectedQueueIdx > 0) {
              void decryptSubmissionForInspection(
                filteredActiveSubmissions[selectedQueueIdx - 1],
                false,
              );
            }
          }}
          onNextSubmission={() => {
            if (
              selectedQueueIdx >= 0 &&
              selectedQueueIdx < filteredActiveSubmissions.length - 1
            ) {
              void decryptSubmissionForInspection(
                filteredActiveSubmissions[selectedQueueIdx + 1],
                false,
              );
            }
          }}
          onUpdatedSubmission={(updated) => {
            setSelectedSub(updated);
            setSubmissions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
          }}
          onClose={() => setPaperGraderOpen(false)}
          onNotify={onNotify}
        />
      )}

      {/* Zoom Photo Lightbox */}
      {zoomedImageUrl && (
        <div
          onClick={() => setZoomedImageUrl('')}
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 cursor-zoom-out"
        >
          <button
            type="button"
            onClick={() => setZoomedImageUrl('')}
            className="fixed top-4 right-4 p-2 rounded-lg bg-white/15 text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={zoomedImageUrl}
            alt="Phóng to bài làm"
            className="max-w-full max-h-[92vh] object-contain rounded-lg"
          />
        </div>
      )}
    </div>
  );
}
