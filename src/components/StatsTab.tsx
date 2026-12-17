import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowLeft,
  ClipboardCheck,
  Download,
  ExternalLink,
  Eye,
  FileText,
  GraduationCap,
  Link2,
  Lock,
  MoreVertical,
  Pencil,
  RefreshCw,
  Repeat,
  RotateCcw,
  Search,
  Shuffle,
  Trash2,
  Unlock,
  Video,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  formatExamMinutes,
  formatMaxAttempts,
  getSafeSolutionVideoUrl,
  getSubmissionAttemptCount,
  getSubmissionAttempts,
  normalizeMaxAttempts,
  type ExamKeyRecord,
  type ParsedQuestion,
  type SubmissionRecord,
} from '../types/exam';
import {
  countExamsSubmissionsBatch,
  deleteAllExamSubmissions,
  deleteSubmission,
  deleteSubmissionAttempt,
  formatFirestoreErrorForUser,
  listExamSubmissions,
} from '../lib/firebase';
import { calculateExamScore, gradeQuestionPart, parseLatexExam } from '../lib/mathParser';
import { triggerFileDownload } from '../lib/webExport';
import { StudentSubmissionDetailModal } from './StudentSubmissionDetailModal';
import { ExamContentPreviewModal } from './ExamContentPreviewModal';
import { SolutionVideoModal } from './SolutionVideoModal';
import { ClassRosterStatsPanel } from './ClassRosterStatsPanel';

interface StatsTabProps {
  user: User | null;
  cloudExams: ExamKeyRecord[];
  initialSelectedCode?: string;
  initialMode?: 'exam' | 'class';
  initialClassCode?: string;
  onSignIn: () => Promise<void>;
  onEditExam?: (exam: ExamKeyRecord) => void;
  onShuffleExam?: (exam: ExamKeyRecord) => void;
  onAuditExam?: (exam: ExamKeyRecord) => void;
  onOpenExamInApp?: (url: string) => void;
  onPreviewAsStudent?: (exam: ExamKeyRecord, questions?: ParsedQuestion[]) => void;
  onToggleLockExam?: (exam: ExamKeyRecord) => Promise<void>;
  onUpdateSolutionVideoUrl?: (exam: ExamKeyRecord, videoUrl: string) => Promise<void>;
  onUpdateMaxAttempts?: (exam: ExamKeyRecord, maxAttempts: number) => Promise<void>;
  onDeleteExam?: (code: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

interface ExamContextMenuState {
  exam: ExamKeyRecord;
  x: number;
  y: number;
}

export function StatsTab({
  user,
  cloudExams,
  initialSelectedCode,
  initialMode = 'exam',
  initialClassCode,
  onSignIn,
  onEditExam,
  onShuffleExam,
  onAuditExam,
  onOpenExamInApp,
  onPreviewAsStudent,
  onToggleLockExam,
  onUpdateSolutionVideoUrl,
  onUpdateMaxAttempts,
  onDeleteExam,
  onNotify,
}: StatsTabProps) {
  const [viewMode, setViewMode] = useState<'exam' | 'class'>(initialMode);
  const [classTargetCode, setClassTargetCode] = useState<string>(initialClassCode || '');
  const [savingMaxAttemptsCode, setSavingMaxAttemptsCode] = useState<string | null>(null);

  useEffect(() => {
    setViewMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (initialClassCode) {
      setClassTargetCode(initialClassCode);
      setViewMode('class');
    }
  }, [initialClassCode]);

  const ownExams = useMemo(
    () => (user ? cloudExams.filter((e) => e.ownerId === user.uid) : []),
    [cloudExams, user],
  );
  const [selectedCode, setSelectedCode] = useState<string>(
    initialSelectedCode || ownExams[0]?.code || '',
  );
  const [mobileDetailOpen, setMobileDetailOpen] = useState<boolean>(Boolean(initialSelectedCode));
  const [examSearch, setExamSearch] = useState('');
  const [examFilter, setExamFilter] = useState<'all' | 'submitted'>('all');
  const [studentSearch, setStudentSearch] = useState('');

  const [submissionCounts, setSubmissionCounts] = useState<Record<string, number>>({});
  const [loadingCounts, setLoadingCounts] = useState(false);

  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [loadedCode, setLoadedCode] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [confirmDeleteUid, setConfirmDeleteUid] = useState<string | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [resettingAll, setResettingAll] = useState(false);
  const [viewingStudentUid, setViewingStudentUid] = useState<string | null>(null);
  const [previewingExamCode, setPreviewingExamCode] = useState<string | null>(null);
  const [videoModalExamCode, setVideoModalExamCode] = useState<string | null>(null);
  const [lockingCode, setLockingCode] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ExamContextMenuState | null>(null);
  const [confirmDeleteExamCode, setConfirmDeleteExamCode] = useState<string | null>(null);

  const previewingExam = useMemo(
    () => (previewingExamCode ? ownExams.find((e) => e.code === previewingExamCode) || null : null),
    [previewingExamCode, ownExams],
  );

  const videoModalExam = useMemo(
    () => (videoModalExamCode ? ownExams.find((e) => e.code === videoModalExamCode) || null : null),
    [videoModalExamCode, ownExams],
  );

  const handleToggleLock = useCallback(
    async (exam: ExamKeyRecord) => {
      if (!onToggleLockExam || lockingCode) return;
      setLockingCode(exam.code);
      try {
        await onToggleLockExam(exam);
      } finally {
        setLockingCode(null);
      }
    },
    [onToggleLockExam, lockingCode],
  );

  const handleChangeMaxAttempts = useCallback(
    async (exam: ExamKeyRecord, nextMax: number) => {
      if (!onUpdateMaxAttempts || savingMaxAttemptsCode) return;
      const normalized = normalizeMaxAttempts(nextMax);
      if (normalized === normalizeMaxAttempts(exam.maxAttempts)) return;
      setSavingMaxAttemptsCode(exam.code);
      try {
        await onUpdateMaxAttempts(exam, normalized);
      } finally {
        setSavingMaxAttemptsCode(null);
      }
    },
    [onUpdateMaxAttempts, savingMaxAttemptsCode],
  );

  const detailRef = useRef<HTMLElement | null>(null);
  const loadSeqRef = useRef(0);

  // Close context menu on outside click, Escape, scroll, or resize
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => {
      setContextMenu(null);
      setConfirmDeleteExamCode(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', close);
    };
  }, [contextMenu]);

  const openExamMenuAt = useCallback((exam: ExamKeyRecord, clientX: number, clientY: number) => {
    const menuWidth = 232;
    const menuHeight = 320;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const x = Math.max(8, Math.min(clientX, vw - menuWidth - 8));
    const y = Math.max(8, Math.min(clientY, vh - menuHeight - 8));
    setConfirmDeleteExamCode(null);
    setContextMenu({ exam, x, y });
  }, []);

  const handleExamContextMenu = (e: MouseEvent, exam: ExamKeyRecord) => {
    e.preventDefault();
    e.stopPropagation();
    openExamMenuAt(exam, e.clientX, e.clientY);
  };

  const handleExamMenuButtonClick = (e: MouseEvent<HTMLButtonElement>, exam: ExamKeyRecord) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    openExamMenuAt(exam, rect.right - 220, rect.bottom + 4);
  };

  const buildExamLink = (code: string) =>
    typeof window !== 'undefined' ? `${window.location.origin}/?exam=${code}` : `?exam=${code}`;

  const handleCopyExamLink = async (exam: ExamKeyRecord) => {
    const url = buildExamLink(exam.code);
    try {
      await navigator.clipboard.writeText(url);
      onNotify(`Đã sao chép link thi của "${exam.name}" (${exam.code}).`);
    } catch {
      onNotify(`Link thi: ${url}`);
    }
  };

  useEffect(() => {
    if (initialSelectedCode && ownExams.some((e) => e.code === initialSelectedCode)) {
      setSelectedCode(initialSelectedCode);
      setMobileDetailOpen(true);
    }
  }, [initialSelectedCode, ownExams]);

  useEffect(() => {
    if (ownExams.length === 0) {
      setSelectedCode('');
      setSubmissions([]);
      setLoadedCode('');
      setMobileDetailOpen(false);
    } else if (!selectedCode || !ownExams.some((e) => e.code === selectedCode)) {
      setSelectedCode(ownExams[0].code);
    }
  }, [ownExams, selectedCode]);

  const activeExam = useMemo(
    () => ownExams.find((e) => e.code === selectedCode) || ownExams[0] || null,
    [ownExams, selectedCode],
  );

  const ownExamCodesKey = useMemo(
    () => ownExams.map((e) => e.code).join(','),
    [ownExams],
  );

  const loadAllCounts = useCallback(async () => {
    if (!user || ownExams.length === 0) {
      setSubmissionCounts({});
      return;
    }
    setLoadingCounts(true);
    try {
      const counts = await countExamsSubmissionsBatch(ownExams.map((e) => e.code));
      setSubmissionCounts(counts);
    } catch {
      // Keep previous counts on transient network issues
    } finally {
      setLoadingCounts(false);
    }
  }, [user, ownExamCodesKey]);

  useEffect(() => {
    loadAllCounts();
  }, [loadAllCounts]);

  const loadSubs = useCallback(
    async (code: string) => {
      if (!user || !code) return;
      const reqId = ++loadSeqRef.current;
      setLoading(true);
      setConfirmDeleteUid(null);
      try {
        const list = await listExamSubmissions(code);
        if (loadSeqRef.current !== reqId) return;
        setSubmissions(list);
        setLoadedCode(code);
        setSubmissionCounts((prev) => ({ ...prev, [code]: list.length }));
      } catch (err) {
        if (loadSeqRef.current !== reqId) return;
        onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách bài nộp.'));
      } finally {
        if (loadSeqRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    [user, onNotify],
  );

  useEffect(() => {
    if (user && activeExam?.code) {
      loadSubs(activeExam.code);
    } else {
      setSubmissions([]);
      setLoadedCode('');
    }
  }, [user?.uid, activeExam?.code, loadSubs]);

  const handleSelectExam = (code: string) => {
    setSelectedCode(code);
    setStudentSearch('');
    setConfirmDeleteUid(null);
    setConfirmResetAll(false);
    setViewingStudentUid(null);
    setMobileDetailOpen(true);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      window.setTimeout(() => {
        detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  };

  const handleRefreshAll = async () => {
    if (!activeExam) return;
    await Promise.all([loadSubs(activeExam.code), loadAllCounts()]);
  };

  const handleResetSingleStudent = async (studentUid: string, studentName: string) => {
    if (!activeExam) return;
    try {
      await deleteSubmission(activeExam.code, studentUid);
      setConfirmDeleteUid(null);
      if (viewingStudentUid === studentUid) {
        setViewingStudentUid(null);
      }
      onNotify(`Đã xóa điểm & bài nộp của ${studentName} để học sinh làm lại.`);
      await loadSubs(activeExam.code);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được bài nộp.'));
    }
  };

  const handleDeleteStudentAttempt = async (
    row: { studentUid: string; studentName: string },
    attemptNumber: number,
  ) => {
    if (!activeExam) return;
    try {
      const updated = await deleteSubmissionAttempt(activeExam.code, row.studentUid, attemptNumber);
      if (!updated && viewingStudentUid === row.studentUid) {
        setViewingStudentUid(null);
      }
      onNotify(
        updated
          ? `Đã xóa lần làm thứ ${attemptNumber} của ${row.studentName}.`
          : `Đã xóa toàn bộ bài nộp của ${row.studentName}.`,
      );
      await loadSubs(activeExam.code);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được lần làm bài này.'));
    }
  };

  const handleResetAllExamSubmissions = async () => {
    if (!activeExam || resettingAll) return;
    setResettingAll(true);
    try {
      const count = await deleteAllExamSubmissions(activeExam.code);
      setConfirmResetAll(false);
      setConfirmDeleteUid(null);
      setViewingStudentUid(null);
      setSubmissions([]);
      setSubmissionCounts((prev) => ({ ...prev, [activeExam.code]: 0 }));
      onNotify(
        `Đã xóa ${count} bài nộp của đề "${activeExam.name}" để học sinh làm lại từ đầu.`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được danh sách bài nộp.'));
    } finally {
      setResettingAll(false);
    }
  };

  const filteredExams = useMemo(() => {
    const q = examSearch.trim().toLowerCase();
    return ownExams.filter((ex) => {
      if (examFilter === 'submitted' && (submissionCounts[ex.code] ?? 0) === 0) {
        return false;
      }
      if (!q) return true;
      return (
        ex.name.toLowerCase().includes(q) ||
        ex.code.toLowerCase().includes(q) ||
        (ex.school || '').toLowerCase().includes(q)
      );
    });
  }, [ownExams, examSearch, examFilter, submissionCounts]);

  const totalSubmissionsAllExams = useMemo(
    () => ownExams.reduce((sum, ex) => sum + (submissionCounts[ex.code] ?? 0), 0),
    [ownExams, submissionCounts],
  );

  const parsedQs = useMemo(
    () => (activeExam ? parseLatexExam(activeExam.src) : []),
    [activeExam],
  );
  const answerKeys = useMemo(() => parsedQs.map((q) => q.a), [parsedQs]);

  const isSwitchingExam = Boolean(activeExam && loading && loadedCode !== activeExam.code);
  const effectiveSubmissions = isSwitchingExam ? [] : submissions;

  const gradedRows = useMemo(() => {
    return effectiveSubmissions
      .map((sub) => {
        const attempts = getSubmissionAttempts(sub);
        const attemptScores = attempts.map((att) =>
          calculateExamScore(parsedQs, answerKeys, att.answers || []),
        );
        const bestScore = attemptScores.reduce((mx, s) => Math.max(mx, s), 0);
        const latestScore =
          attemptScores.length > 0
            ? attemptScores[attemptScores.length - 1]
            : calculateExamScore(parsedQs, answerKeys, sub.answers || []);
        const attemptCount = Math.max(getSubmissionAttemptCount(sub), attemptScores.length);
        return {
          ...sub,
          score: bestScore,
          bestScore,
          latestScore,
          attemptCount,
          attemptScores,
        };
      })
      .sort((a, b) => b.score - a.score);
  }, [effectiveSubmissions, parsedQs, answerKeys]);

  const filteredRows = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    if (!q) return gradedRows;
    return gradedRows.filter(
      (r) =>
        (r.studentName || '').toLowerCase().includes(q) ||
        (r.studentClass || '').toLowerCase().includes(q),
    );
  }, [gradedRows, studentSearch]);

  const totalCount = gradedRows.length;
  const avgScore = totalCount
    ? (gradedRows.reduce((acc, r) => acc + r.score, 0) / totalCount).toFixed(2)
    : '–';
  const maxScore = totalCount ? gradedRows[0].score.toFixed(2) : '–';
  const passRate = totalCount
    ? `${Math.round((gradedRows.filter((r) => r.score >= 5).length / totalCount) * 100)}%`
    : '–';

  const scoreDist = useMemo(() => {
    const buckets: Array<[string, number, number]> = [
      ['0 – 3,5', 0, 3.5],
      ['3,5 – 5', 3.5, 5],
      ['5 – 6,5', 5, 6.5],
      ['6,5 – 8', 6.5, 8],
      ['8 – 10', 8, 10.1],
    ];
    return buckets.map(([label, lo, hi]) => ({
      label,
      count: gradedRows.filter((r) => r.score >= lo && r.score < hi).length,
    }));
  }, [gradedRows]);

  const handleExportCsv = () => {
    if (!activeExam) return;
    const csvCell = (val: unknown) =>
      `"${String(val ?? '')
        .replace(/^[=+\-@]/, "'$&")
        .replace(/"/g, '""')}"`;
    const header =
      '\ufeffHọ tên,Lớp,Số lần làm,Điểm cao nhất,Điểm gần nhất,Lịch sử điểm,Số vi phạm,Chụp màn hình,Tự thu bài,Nộp gần nhất\n';
    const body = gradedRows
      .map((r) => {
        const dt = r.submittedAt?.toDate ? r.submittedAt.toDate().toLocaleString('vi-VN') : '';
        const historyStr = r.attemptScores
          .map((s, idx) => `L${idx + 1}: ${s.toFixed(2)}`)
          .join(' | ');
        const rep = r.antiCheatReport;
        return [
          r.studentName,
          r.studentClass,
          r.attemptCount,
          r.bestScore.toFixed(2),
          r.latestScore.toFixed(2),
          historyStr,
          rep ? rep.violationCount : 0,
          rep ? rep.screenshotAttempts : 0,
          rep?.autoSubmitted ? 'Có' : '',
          dt,
        ]
          .map(csvCell)
          .join(',');
      })
      .join('\n');
    triggerFileDownload(`ket-qua-${activeExam.code}.csv`, header + body, 'text/csv;charset=utf-8');
    onNotify(`Đã tải file kết quả ket-qua-${activeExam.code}.csv`);
  };

  if (!user) {
    return (
      <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center space-y-4">
        <h2 className="text-lg font-bold text-[#17231e] dark:text-[#e6eee9]">
          Thống kê kết quả làm bài
        </h2>
        <p className="text-sm text-[#546960] dark:text-[#98aea3] max-w-md mx-auto">
          Đăng nhập Google để xem bài nộp, phổ điểm và xuất bảng điểm CSV từ các link thi trực tuyến.
        </p>
        <button
          type="button"
          onClick={onSignIn}
          className="px-5 py-2.5 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] transition-colors cursor-pointer"
        >
          Đăng nhập Google
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Top Mode Switcher: By Exam vs By Created Class */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl px-4 py-3">
        <div
          className="inline-flex p-1 rounded-lg bg-[#f1f5f3] dark:bg-[#121a17]"
          role="tablist"
          aria-label="Chế độ xem thống kê"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'exam'}
            onClick={() => setViewMode('exam')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
              viewMode === 'exam'
                ? 'bg-white dark:bg-[#1e2c26] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Theo đề thi ({ownExams.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'class'}
            onClick={() => setViewMode('class')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
              viewMode === 'class'
                ? 'bg-white dark:bg-[#1e2c26] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
            }`}
          >
            <GraduationCap className="w-3.5 h-3.5" />
            <span>Theo lớp đã tạo</span>
          </button>
        </div>

        <p className="text-xs text-[#546960] dark:text-[#98aea3]">
          {viewMode === 'exam'
            ? 'Thống kê tất cả bài nộp theo từng đề thi và lịch sử nhiều lần làm bài.'
            : 'Theo dõi danh sách học sinh trong lớp của bạn: ai đã nộp, ai chưa làm và sổ điểm tổng hợp.'}
        </p>
      </div>

      {viewMode === 'class' ? (
        <ClassRosterStatsPanel
          user={user}
          ownExams={ownExams}
          initialClassCode={classTargetCode}
          onNotify={onNotify}
        />
      ) : !activeExam ? (
        <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center text-sm text-[#546960] dark:text-[#98aea3]">
          Chưa có kỳ thi nào được lưu trực tuyến. Hãy tạo kỳ thi ở tab Thông tin đề hoặc Xuất link web.
        </div>
      ) : (
    <div className="grid grid-cols-1 lg:grid-cols-[276px_minmax(0,1fr)] gap-5 items-start">
      {/* Left Sidebar: Exam List with Submission Counts */}
      <aside
        className={`${
          mobileDetailOpen ? 'hidden lg:flex' : 'flex'
        } flex-col bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl overflow-hidden lg:sticky lg:top-4`}
      >
        <div className="p-4 border-b border-[#e5ede8] dark:border-[#26352e] space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                Danh sách đề thi
              </h2>
              <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-0.5 tabular-nums">
                {ownExams.length} đề · {totalSubmissionsAllExams} lượt làm bài
              </p>
            </div>
            <button
              type="button"
              disabled={loadingCounts || loading}
              onClick={handleRefreshAll}
              title="Cập nhật lại số lượt làm bài"
              aria-label="Cập nhật lại số lượt làm bài"
              className="p-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-[#546960] dark:text-[#98aea3] hover:text-[#14503c] dark:hover:text-[#8fd3b6] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors cursor-pointer shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingCounts ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Search input */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#546960] dark:text-[#98aea3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={examSearch}
              onChange={(e) => setExamSearch(e.target.value)}
              placeholder="Tìm tên đề hoặc mã đề..."
              aria-label="Tìm tên đề hoặc mã đề"
              className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs text-[#17231e] dark:text-[#e6eee9] placeholder:text-[#788e84] focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          </div>

          {/* Segmented filter */}
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#f1f5f3] dark:bg-[#121a17]">
            <button
              type="button"
              onClick={() => setExamFilter('all')}
              className={`py-1.5 px-2 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                examFilter === 'all'
                  ? 'bg-white dark:bg-[#1e2c26] text-[#17231e] dark:text-[#e6eee9] shadow-xs'
                  : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
              }`}
            >
              Tất cả ({ownExams.length})
            </button>
            <button
              type="button"
              onClick={() => setExamFilter('submitted')}
              className={`py-1.5 px-2 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                examFilter === 'submitted'
                  ? 'bg-white dark:bg-[#1e2c26] text-[#17231e] dark:text-[#e6eee9] shadow-xs'
                  : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
              }`}
            >
              Có bài nộp (
              {ownExams.filter((ex) => (submissionCounts[ex.code] ?? 0) > 0).length})
            </button>
          </div>
        </div>

        {/* Scrollable Exam List */}
        <div
          className="divide-y divide-[#e5ede8] dark:divide-[#26352e] max-h-[68vh] lg:max-h-[calc(100vh-250px)] overflow-y-auto"
          onScroll={() => contextMenu && setContextMenu(null)}
        >
          {filteredExams.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#546960] dark:text-[#98aea3]">
              Không tìm thấy đề thi phù hợp.
            </div>
          ) : (
            filteredExams.map((ex) => {
              const isSelected = ex.code === activeExam.code;
              const count = submissionCounts[ex.code];
              const hasSubmissions = typeof count === 'number' && count > 0;
              return (
                <div
                  key={ex.code}
                  onContextMenu={(e) => handleExamContextMenu(e, ex)}
                  className={`transition-colors ${
                    isSelected
                      ? 'bg-[#edf5f0] dark:bg-[#1b2d25]'
                      : 'hover:bg-[#f7faf8] dark:hover:bg-[#1c2823]'
                  }`}
                >
                  <div className="px-4 py-3 flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => handleSelectExam(ex.code)}
                      aria-current={isSelected ? 'true' : undefined}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div
                        className={`text-sm leading-snug line-clamp-2 ${
                          isSelected
                            ? 'font-bold text-[#14503c] dark:text-[#8fd3b6]'
                            : 'font-semibold text-[#17231e] dark:text-[#e6eee9]'
                        }`}
                      >
                        {ex.name}
                      </div>
                      <div className="mt-1 flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                        <span className="font-mono font-medium">{ex.code}</span>
                        <span aria-hidden="true">·</span>
                        <span>{ex.questionCount} câu</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatExamMinutes(ex.minutes)}</span>
                        {normalizeMaxAttempts(ex.maxAttempts) > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                              {formatMaxAttempts(ex.maxAttempts)}
                            </span>
                          </>
                        )}
                        {ex.locked && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-0.5 font-semibold text-[#b42318] dark:text-[#fda29b]">
                              <Lock className="w-3 h-3" />
                              <span>Đã khóa</span>
                            </span>
                          </>
                        )}
                        {getSafeSolutionVideoUrl(ex.solutionVideoUrl) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-0.5 font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                              <Video className="w-3 h-3" />
                              <span>Video giải</span>
                            </span>
                          </>
                        )}
                      </div>
                    </button>

                    <div className="flex items-center gap-1 shrink-0 pt-0.5">
                      <button
                        type="button"
                        onClick={() => handleSelectExam(ex.code)}
                        className="text-right pr-1 cursor-pointer"
                        aria-label={`Xem thống kê đề ${ex.name}`}
                      >
                        <div
                          className={`font-mono text-sm font-bold tabular-nums leading-none ${
                            hasSubmissions
                              ? 'text-[#14503c] dark:text-[#8fd3b6]'
                              : 'text-[#788e84] dark:text-[#6f857b]'
                          }`}
                        >
                          {typeof count === 'number' ? count : loadingCounts ? '…' : 0}
                        </div>
                        <div className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5 whitespace-nowrap">
                          lượt làm
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => handleExamMenuButtonClick(e, ex)}
                        aria-label={`Tùy chọn đề ${ex.name}`}
                        title="Xem nội dung đề, sửa đề, khóa link... (hoặc chuột phải)"
                        className="p-1.5 rounded-md text-[#546960] dark:text-[#98aea3] hover:text-[#14503c] dark:hover:text-[#8fd3b6] hover:bg-white/80 dark:hover:bg-[#121a17]/70 transition-colors cursor-pointer"
                      >
                        <MoreVertical className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Quick inline actions right inside the clicked/selected exam */}
                  {isSelected && (
                    <div className="px-4 pb-3 pt-0.5 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPreviewingExamCode(ex.code)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#14503c]/30 dark:border-[#8fd3b6]/30 bg-white dark:bg-[#14221c] text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#14503c] hover:text-white dark:hover:bg-[#8fd3b6] dark:hover:text-[#101714] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <FileText className="w-3 h-3" />
                        <span>Xem đề</span>
                      </button>

                      {onEditExam && (
                        <button
                          type="button"
                          onClick={() => onEditExam(ex)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#14221c] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Sửa đề</span>
                        </button>
                      )}

                      {onUpdateSolutionVideoUrl && (
                        <button
                          type="button"
                          onClick={() => setVideoModalExamCode(ex.code)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                            getSafeSolutionVideoUrl(ex.solutionVideoUrl)
                              ? 'border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                              : 'border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#14221c] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                          }`}
                        >
                          <Video className="w-3 h-3" />
                          <span>Video giải</span>
                        </button>
                      )}

                      {onToggleLockExam && (
                        <button
                          type="button"
                          disabled={lockingCode === ex.code}
                          onClick={() => handleToggleLock(ex)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                            ex.locked
                              ? 'border-[#b42318]/40 dark:border-[#f04438]/40 bg-[#fef3f2] dark:bg-[#2b1414] text-[#b42318] dark:text-[#fda29b] hover:bg-[#fee4e2] dark:hover:bg-[#3a1a1a]'
                              : 'border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#14221c] text-[#17231e] dark:text-[#e6eee9] hover:border-[#b42318] dark:hover:border-[#fda29b]'
                          }`}
                        >
                          {ex.locked ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                          <span>{ex.locked ? 'Mở khóa' : 'Khóa link'}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Main Area: Detailed Statistics for Selected Exam */}
      <section
        ref={detailRef}
        className={`${mobileDetailOpen ? 'block' : 'hidden lg:block'} space-y-6 min-w-0`}
      >
        {/* Mobile Back Button */}
        <button
          type="button"
          onClick={() => setMobileDetailOpen(false)}
          className="lg:hidden inline-flex items-center gap-1.5 text-sm font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:underline cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Quay lại danh sách đề ({ownExams.length})</span>
        </button>

        {/* Active Exam Header & Actions */}
        <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4 sm:p-5 space-y-3.5 min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="text-base sm:text-lg font-bold text-[#17231e] dark:text-[#e6eee9] break-words">
                {activeExam.name}
              </h2>
              <div className="mt-1 flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                <span>
                  Mã đề: <strong className="font-mono text-[#17231e] dark:text-[#e6eee9]">{activeExam.code}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>{parsedQs.length || activeExam.questionCount} câu hỏi</span>
                <span aria-hidden="true">·</span>
                <span>{formatExamMinutes(activeExam.minutes)}</span>
                <span aria-hidden="true">·</span>
                <span>{formatMaxAttempts(activeExam.maxAttempts)}</span>
                {activeExam.school && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{activeExam.school}</span>
                  </>
                )}
                {activeExam.locked && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 font-semibold text-[#b42318] dark:text-[#fda29b]">
                      <Lock className="w-3 h-3" />
                      <span>Link đang khóa</span>
                    </span>
                  </>
                )}
                {getSafeSolutionVideoUrl(activeExam.solutionVideoUrl) && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                      <Video className="w-3 h-3" />
                      <span>Có video giải</span>
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={loading}
                onClick={handleRefreshAll}
                title="Làm mới dữ liệu bài nộp"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Làm mới</span>
              </button>

              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Tải bảng điểm CSV</span>
              </button>
            </div>
          </div>

          <div className="pt-3 border-t border-[#e5ede8] dark:border-[#26352e] w-full min-w-0 flex flex-wrap items-center gap-2">
            {onUpdateMaxAttempts && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17]">
                <Repeat className="w-3.5 h-3.5 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
                <select
                  aria-label="Số lần làm bài cho phép"
                  disabled={savingMaxAttemptsCode === activeExam.code}
                  value={normalizeMaxAttempts(activeExam.maxAttempts)}
                  onChange={(e) => handleChangeMaxAttempts(activeExam, Number(e.target.value))}
                  className="bg-transparent text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] focus:outline-none cursor-pointer disabled:opacity-50"
                >
                  <option value={0}>Làm nhiều lần</option>
                  <option value={1}>Tối đa 1 lần</option>
                  <option value={2}>Tối đa 2 lần</option>
                  <option value={3}>Tối đa 3 lần</option>
                  <option value={5}>Tối đa 5 lần</option>
                  <option value={10}>Tối đa 10 lần</option>
                  {![0, 1, 2, 3, 5, 10].includes(normalizeMaxAttempts(activeExam.maxAttempts)) && (
                    <option value={normalizeMaxAttempts(activeExam.maxAttempts)}>
                      Tối đa {normalizeMaxAttempts(activeExam.maxAttempts)} lần
                    </option>
                  )}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={() => setPreviewingExamCode(activeExam.code)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Xem đề</span>
            </button>

            {onPreviewAsStudent && (
              <button
                type="button"
                onClick={() => onPreviewAsStudent(activeExam, parsedQs)}
                title="Xem trước bài thi đúng như giao diện học sinh làm bài"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#edf6f1] dark:bg-[#163026] text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#e1efe7] dark:hover:bg-[#1b3a2e] transition-colors whitespace-nowrap cursor-pointer"
              >
                <GraduationCap className="w-3.5 h-3.5" />
                <span>Giao diện HS</span>
              </button>
            )}

            {onEditExam && (
              <button
                type="button"
                onClick={() => onEditExam(activeExam)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Sửa đề</span>
              </button>
            )}

            {onUpdateSolutionVideoUrl && (
              <button
                type="button"
                onClick={() => setVideoModalExamCode(activeExam.code)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  getSafeSolutionVideoUrl(activeExam.solutionVideoUrl)
                    ? 'border-[#14503c]/45 dark:border-[#8fd3b6]/45 bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                    : 'border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                }`}
              >
                <Video className="w-3.5 h-3.5" />
                <span>
                  {getSafeSolutionVideoUrl(activeExam.solutionVideoUrl)
                    ? 'Video giải'
                    : 'Gắn video giải'}
                </span>
              </button>
            )}

            {onToggleLockExam && (
              <button
                type="button"
                disabled={lockingCode === activeExam.code}
                onClick={() => handleToggleLock(activeExam)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                  activeExam.locked
                    ? 'border-[#b42318]/45 dark:border-[#f04438]/50 bg-[#fef3f2] dark:bg-[#2b1414] text-[#b42318] dark:text-[#fda29b] hover:bg-[#fee4e2] dark:hover:bg-[#3a1a1a]'
                    : 'border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#b42318] dark:hover:border-[#fda29b]'
                }`}
              >
                {activeExam.locked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                <span>{activeExam.locked ? 'Mở khóa link' : 'Khóa link'}</span>
              </button>
            )}
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
          {[
            { label: 'Số bài đã nộp', value: String(totalCount) },
            { label: 'Điểm trung bình', value: avgScore },
            { label: 'Điểm cao nhất', value: maxScore },
            { label: 'Tỉ lệ đạt từ 5,0', value: passRate },
          ].map((kpi) => (
            <div
              key={kpi.label}
              className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4"
            >
              <div className="text-xs text-[#546960] dark:text-[#98aea3]">{kpi.label}</div>
              {isSwitchingExam ? (
                <div className="h-8 w-16 mt-1.5 rounded bg-[#eaf0ec] dark:bg-[#223029] animate-pulse" />
              ) : (
                <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#17231e] dark:text-[#e6eee9]">
                  {kpi.value}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Charts */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-3">
            <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">Phổ điểm</h3>
            <div className="space-y-2.5">
              {scoreDist.map((b) => (
                <div
                  key={b.label}
                  className="grid grid-cols-[76px_1fr_44px] items-center gap-3 text-sm"
                >
                  <span className="font-mono text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                    {b.label}
                  </span>
                  <div className="h-3.5 bg-[#eaf0ec] dark:bg-[#223029] rounded overflow-hidden">
                    <div
                      className="h-full bg-[#14503c] dark:bg-[#8fd3b6] rounded transition-[width] duration-200"
                      style={{ width: `${totalCount ? (b.count / totalCount) * 100 : 0}%` }}
                    />
                  </div>
                  <span className="font-mono text-xs font-semibold text-right tabular-nums text-[#17231e] dark:text-[#e6eee9]">
                    {b.count}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-3">
            <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
              Tỉ lệ đạt trọn điểm từng câu (%)
            </h3>
            <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
              {parsedQs.map((q, i) => {
                const pct = totalCount
                  ? Math.round(
                      (gradedRows.filter((r) => {
                        const [g, m] = gradeQuestionPart(q, q.a, r.answers?.[i] ?? '');
                        return m > 0 && g === m;
                      }).length /
                        totalCount) *
                        100,
                    )
                  : 0;
                return (
                  <div
                    key={i}
                    className="grid grid-cols-[76px_1fr_44px] items-center gap-3 text-sm"
                  >
                    <span className="text-xs font-medium text-[#546960] dark:text-[#98aea3] tabular-nums">
                      Câu {i + 1}
                    </span>
                    <div className="h-3.5 bg-[#eaf0ec] dark:bg-[#223029] rounded overflow-hidden">
                      <div
                        className="h-full bg-[#14503c] dark:bg-[#8fd3b6] rounded transition-[width] duration-200"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="font-mono text-xs font-semibold text-right tabular-nums text-[#17231e] dark:text-[#e6eee9]">
                      {pct}%
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Submissions Table */}
        <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl overflow-hidden min-w-0">
          <div className="px-4 py-3.5 border-b border-[#dde6e1] dark:border-[#2a3a33] flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                Danh sách bài nộp
              </h3>
              <p className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                {filteredRows.length === gradedRows.length
                  ? `${gradedRows.length} bài nộp · Bấm vào học sinh để xem chi tiết bài làm`
                  : `Hiển thị ${filteredRows.length} / ${gradedRows.length} bài nộp · Bấm vào học sinh để xem chi tiết`}
              </p>
            </div>

            {gradedRows.length > 0 && (
              <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto justify-end">
                <div className="relative flex-1 sm:w-56 sm:flex-initial">
                  <Search className="w-3.5 h-3.5 text-[#546960] dark:text-[#98aea3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="Tìm học sinh hoặc lớp..."
                    aria-label="Tìm học sinh hoặc lớp"
                    className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs text-[#17231e] dark:text-[#e6eee9] placeholder:text-[#788e84] focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
                  />
                </div>

                {confirmResetAll ? (
                  <div className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-[#b42318]/40 bg-[#fef2f2] dark:bg-[#2b1414]">
                    <button
                      type="button"
                      disabled={resettingAll}
                      onClick={() => void handleResetAllExamSubmissions()}
                      className="text-xs font-bold text-[#b42318] dark:text-[#fda29b] hover:underline disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {resettingAll
                        ? 'Đang xóa...'
                        : `Xác nhận xóa tất cả (${gradedRows.length})`}
                    </button>
                    <button
                      type="button"
                      disabled={resettingAll}
                      onClick={() => setConfirmResetAll(false)}
                      className="text-xs font-semibold text-[#546960] dark:text-[#98aea3] hover:underline cursor-pointer"
                    >
                      Hủy
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmResetAll(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef2f2] dark:hover:bg-[#2b1414] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Cho cả đề làm lại</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="w-full overflow-x-auto">
            <table className="w-full text-[13px] text-left border-collapse">
              <thead>
                <tr className="border-b border-[#dde6e1] dark:border-[#2a3a33] bg-[#f8faf9] dark:bg-[#131c18] text-xs font-semibold text-[#546960] dark:text-[#98aea3] whitespace-nowrap">
                  <th className="py-2.5 px-3 w-10 text-center">#</th>
                  <th className="py-2.5 px-3 min-w-[160px]">Họ và tên</th>
                  <th className="py-2.5 px-2.5">Lớp</th>
                  <th className="py-2.5 px-2.5 text-center">Lần</th>
                  <th className="py-2.5 px-2.5 text-center">Giám sát</th>
                  <th className="py-2.5 px-2.5 text-right">Điểm</th>
                  <th className="py-2.5 px-2.5">Nộp gần nhất</th>
                  <th className="py-2.5 px-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e5ede8] dark:divide-[#26352e]">
                {isSwitchingExam ? (
                  Array.from({ length: 4 }).map((_, idx) => (
                    <tr key={idx}>
                      <td className="py-2.5 px-3">
                        <div className="h-4 w-5 mx-auto rounded bg-[#eaf0ec] dark:bg-[#223029] animate-pulse" />
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="h-4 w-36 rounded bg-[#eaf0ec] dark:bg-[#223029] animate-pulse" />
                      </td>
                      <td className="py-2.5 px-2.5">
                        <div className="h-4 w-12 rounded bg-[#eaf0ec] dark:bg-[#223029] animate-pulse" />
                      </td>
                      <td className="py-2.5 px-2.5">
                        <div className="h-4 w-8 mx-auto rounded bg-[#eaf0ec] dark:bg-[#223029] animate-pulse" />
                      </td>
                      <td className="py-2.5 px-2.5">
                        <div className="h-4 w-10 mx-auto rounded bg-[#eaf0ec] dark:bg-[#223029] animate-pulse" />
                      </td>
                      <td className="py-2.5 px-2.5">
                        <div className="h-4 w-12 ml-auto rounded bg-[#eaf0ec] dark:bg-[#223029] animate-pulse" />
                      </td>
                      <td className="py-2.5 px-2.5">
                        <div className="h-4 w-20 rounded bg-[#eaf0ec] dark:bg-[#223029] animate-pulse" />
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="h-4 w-24 ml-auto rounded bg-[#eaf0ec] dark:bg-[#223029] animate-pulse" />
                      </td>
                    </tr>
                  ))
                ) : filteredRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={8}
                      className="py-8 px-4 text-center text-[#546960] dark:text-[#98aea3]"
                    >
                      {gradedRows.length === 0
                        ? 'Chưa có học sinh nào nộp bài cho kỳ thi này.'
                        : 'Không tìm thấy học sinh nào khớp với từ khóa tìm kiếm.'}
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row, idx) => {
                    const rep = row.antiCheatReport;
                    const hasFlag = Boolean(
                      rep && (rep.violationCount > 0 || rep.screenshotAttempts > 0 || rep.autoSubmitted),
                    );
                    const dt = row.submittedAt?.toDate ? row.submittedAt.toDate() : null;
                    return (
                    <tr
                      key={row.studentUid}
                      onClick={() => setViewingStudentUid(row.studentUid)}
                      className="hover:bg-[#f1f7f3] dark:hover:bg-[#1c2b24] transition-colors cursor-pointer group"
                    >
                      <td className="py-2.5 px-3 text-center font-mono text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-[#17231e] dark:text-[#e6eee9] group-hover:text-[#14503c] dark:group-hover:text-[#8fd3b6] transition-colors whitespace-nowrap">
                        {row.studentName}
                      </td>
                      <td className="py-2.5 px-2.5 text-[#546960] dark:text-[#98aea3] whitespace-nowrap">
                        {row.studentClass || '–'}
                      </td>
                      <td className="py-2.5 px-2.5 text-center font-mono text-xs font-semibold tabular-nums text-[#546960] dark:text-[#98aea3] whitespace-nowrap">
                        {row.attemptCount}
                      </td>
                      <td className="py-2.5 px-2.5 text-center font-mono text-xs tabular-nums whitespace-nowrap">
                        {hasFlag && rep ? (
                          <span
                            className="font-semibold text-[#b42318] dark:text-[#fda29b]"
                            title={`Chi tiết giám sát: ${rep.violationCount} vi phạm${rep.screenshotAttempts > 0 ? `, ${rep.screenshotAttempts} lần chụp màn hình` : ''}${rep.autoSubmitted ? ' (Tự động thu bài)' : ''}`}
                          >
                            {rep.violationCount} VP
                            {rep.screenshotAttempts > 0 ? ` · ${rep.screenshotAttempts} chụp` : ''}
                            {rep.autoSubmitted ? ' · Thu' : ''}
                          </span>
                        ) : rep ? (
                          <span className="text-[#0f6b4b] dark:text-[#7ee0b8]">Tốt</span>
                        ) : (
                          <span className="text-[#546960] dark:text-[#98aea3]">–</span>
                        )}
                      </td>
                      <td className="py-2.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="font-bold text-[#14503c] dark:text-[#8fd3b6]">
                          {row.bestScore.toFixed(2)}
                        </div>
                        {row.attemptCount > 1 && row.latestScore !== row.bestScore && (
                          <div className="text-[11px] font-medium text-[#546960] dark:text-[#98aea3]">
                            Gần nhất: {row.latestScore.toFixed(2)}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2.5 font-mono text-xs text-[#546960] dark:text-[#98aea3] tabular-nums whitespace-nowrap">
                        {dt ? (
                          <div className="leading-tight">
                            <div>{dt.toLocaleDateString('vi-VN')}</div>
                            <div className="text-[11px] text-[#788e84] dark:text-[#7c9489]">
                              {dt.toLocaleTimeString('vi-VN', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </div>
                          </div>
                        ) : (
                          'Vừa nộp'
                        )}
                      </td>
                      <td
                        className="py-2.5 px-3 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setViewingStudentUid(row.studentUid)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#edf6f1] dark:hover:bg-[#163026] transition-colors whitespace-nowrap cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Xem bài</span>
                          </button>

                          {confirmDeleteUid === row.studentUid ? (
                            <span className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleResetSingleStudent(row.studentUid, row.studentName)}
                                className="text-xs font-bold text-[#b42318] dark:text-[#fda29b] hover:underline cursor-pointer"
                              >
                                Xác nhận
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteUid(null)}
                                className="text-xs text-[#546960] dark:text-[#98aea3] hover:underline cursor-pointer"
                              >
                                Hủy
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteUid(row.studentUid)}
                              title={`Xóa điểm & bài nộp của ${row.studentName} để cho làm lại`}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#f5c2c0] dark:border-[#5b2523] text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef2f2] dark:hover:bg-[#2b1414] transition-colors whitespace-nowrap cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Làm lại</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {viewingStudentUid && activeExam && (
        <StudentSubmissionDetailModal
          exam={activeExam}
          parsedQs={parsedQs}
          answerKeys={answerKeys}
          rows={filteredRows.some((r) => r.studentUid === viewingStudentUid) ? filteredRows : gradedRows}
          selectedStudentUid={viewingStudentUid}
          onSelectStudentUid={setViewingStudentUid}
          onDeleteSubmission={(row) => handleResetSingleStudent(row.studentUid, row.studentName)}
          onDeleteAttempt={(row, attemptNumber) => handleDeleteStudentAttempt(row, attemptNumber)}
          onClose={() => setViewingStudentUid(null)}
        />
      )}

      {previewingExam && (
        <ExamContentPreviewModal
          exam={previewingExam}
          parsedQs={previewingExam.code === activeExam?.code ? parsedQs : undefined}
          onClose={() => setPreviewingExamCode(null)}
          onEditExam={onEditExam}
          onShuffleExam={onShuffleExam}
          onAuditExam={onAuditExam}
          onCopyLink={handleCopyExamLink}
          onOpenExamInApp={
            onOpenExamInApp ? (ex) => onOpenExamInApp(buildExamLink(ex.code)) : undefined
          }
          onPreviewAsStudent={
            onPreviewAsStudent
              ? (ex) =>
                  onPreviewAsStudent(ex, ex.code === activeExam?.code ? parsedQs : undefined)
              : undefined
          }
          onToggleLockExam={onToggleLockExam ? handleToggleLock : undefined}
          onEditSolutionVideo={
            onUpdateSolutionVideoUrl
              ? (ex) => setVideoModalExamCode(ex.code)
              : undefined
          }
        />
      )}

      {videoModalExam && onUpdateSolutionVideoUrl && (
        <SolutionVideoModal
          exam={videoModalExam}
          onClose={() => setVideoModalExamCode(null)}
          onSave={onUpdateSolutionVideoUrl}
          onNotify={onNotify}
        />
      )}

      {/* Right-click / Overflow Context Menu for Exam List */}
      {contextMenu && (
        <div
          role="menu"
          aria-label={`Tùy chọn cho ${contextMenu.exam.name}`}
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-58 bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl shadow-xl py-1.5 text-sm"
        >
          <div className="px-3 py-1.5 border-b border-[#e5ede8] dark:border-[#26352e]">
            <div className="text-xs font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
              {contextMenu.exam.name}
            </div>
            <div className="text-[11px] font-mono text-[#546960] dark:text-[#98aea3]">
              Mã: {contextMenu.exam.code} · {contextMenu.exam.questionCount} câu
              {contextMenu.exam.locked ? ' · Đã khóa' : ''}
            </div>
          </div>

          <div className="py-1">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const targetCode = contextMenu.exam.code;
                setContextMenu(null);
                setPreviewingExamCode(targetCode);
              }}
              className="w-full px-3 py-2 text-left text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#edf5f0] dark:hover:bg-[#1e2f27] flex items-center gap-2.5 whitespace-nowrap cursor-pointer"
            >
              <FileText className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
              <span>Xem nội dung đề</span>
            </button>

            {onEditExam && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = contextMenu.exam;
                  setContextMenu(null);
                  onEditExam(target);
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#edf5f0] dark:hover:bg-[#1e2f27] flex items-center gap-2.5 whitespace-nowrap cursor-pointer"
              >
                <Pencil className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
                <span>Sửa đề thi</span>
              </button>
            )}

            {onShuffleExam && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = contextMenu.exam;
                  setContextMenu(null);
                  onShuffleExam(target);
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#edf5f0] dark:hover:bg-[#1e2f27] flex items-center gap-2.5 whitespace-nowrap cursor-pointer"
              >
                <Shuffle className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
                <span>Trộn câu &amp; phương án</span>
              </button>
            )}

            {onAuditExam && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = contextMenu.exam;
                  setContextMenu(null);
                  onAuditExam(target);
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#edf5f0] dark:hover:bg-[#1e2f27] flex items-center gap-2.5 whitespace-nowrap cursor-pointer"
              >
                <ClipboardCheck className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
                <span>Kiểm duyệt đề</span>
              </button>
            )}
          </div>

          <div className="border-t border-[#e5ede8] dark:border-[#26352e] py-1">
            {onUpdateSolutionVideoUrl && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const targetCode = contextMenu.exam.code;
                  setContextMenu(null);
                  setVideoModalExamCode(targetCode);
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#edf5f0] dark:hover:bg-[#1e2f27] flex items-center gap-2.5 whitespace-nowrap cursor-pointer"
              >
                <Video className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
                <span>
                  {getSafeSolutionVideoUrl(contextMenu.exam.solutionVideoUrl)
                    ? 'Sửa link video bài giải'
                    : 'Gắn link video bài giải'}
                </span>
              </button>
            )}

            {onToggleLockExam && (
              <button
                type="button"
                role="menuitem"
                disabled={lockingCode === contextMenu.exam.code}
                onClick={async () => {
                  const target = contextMenu.exam;
                  setContextMenu(null);
                  await handleToggleLock(target);
                }}
                className={`w-full px-3 py-2 text-left text-xs font-semibold flex items-center gap-2.5 whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                  contextMenu.exam.locked
                    ? 'text-[#0f6b4b] dark:text-[#7ee0b8] hover:bg-[#edf5f0] dark:hover:bg-[#1e2f27]'
                    : 'text-[#b45309] dark:text-[#fbbf24] hover:bg-[#fffbeb] dark:hover:bg-[#2a2110]'
                }`}
              >
                {contextMenu.exam.locked ? (
                  <Unlock className="w-4 h-4 shrink-0" />
                ) : (
                  <Lock className="w-4 h-4 shrink-0" />
                )}
                <span>
                  {contextMenu.exam.locked ? 'Mở khóa link làm bài' : 'Khóa link làm bài'}
                </span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = contextMenu.exam;
                setContextMenu(null);
                handleCopyExamLink(target);
              }}
              className="w-full px-3 py-2 text-left text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#edf5f0] dark:hover:bg-[#1e2f27] flex items-center gap-2.5 whitespace-nowrap cursor-pointer"
            >
              <Link2 className="w-4 h-4 text-[#546960] dark:text-[#98aea3] shrink-0" />
              <span>Sao chép link thi</span>
            </button>

            {onPreviewAsStudent && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = contextMenu.exam;
                  setContextMenu(null);
                  onPreviewAsStudent(
                    target,
                    target.code === activeExam?.code ? parsedQs : undefined,
                  );
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#edf5f0] dark:hover:bg-[#1e2f27] flex items-center gap-2.5 whitespace-nowrap cursor-pointer"
              >
                <GraduationCap className="w-4 h-4 shrink-0" />
                <span>Xem với giao diện học sinh</span>
              </button>
            )}

            {onOpenExamInApp && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = contextMenu.exam;
                  setContextMenu(null);
                  onOpenExamInApp(buildExamLink(target.code));
                }}
                className="w-full px-3 py-2 text-left text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#edf5f0] dark:hover:bg-[#1e2f27] flex items-center gap-2.5 whitespace-nowrap cursor-pointer"
              >
                <ExternalLink className="w-4 h-4 text-[#546960] dark:text-[#98aea3] shrink-0" />
                <span>Thi thử như học sinh</span>
              </button>
            )}
          </div>

          {onDeleteExam && (
            <div className="border-t border-[#e5ede8] dark:border-[#26352e] pt-1">
              {confirmDeleteExamCode === contextMenu.exam.code ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={async () => {
                    const targetCode = contextMenu.exam.code;
                    setContextMenu(null);
                    setConfirmDeleteExamCode(null);
                    await onDeleteExam(targetCode);
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-bold text-white bg-[#b42318] hover:bg-[#912018] flex items-center gap-2.5 whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-4 h-4 shrink-0" />
                  <span>Bấm lại để xác nhận xóa</span>
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => setConfirmDeleteExamCode(contextMenu.exam.code)}
                  className="w-full px-3 py-2 text-left text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef3f2] dark:hover:bg-[#2b1414] flex items-center gap-2.5 whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-4 h-4 shrink-0" />
                  <span>Xóa đề thi</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
      )}
    </div>
  );
}
