import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  History,
  MinusCircle,
  Paperclip,
  Printer,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  getSubmissionAttempts,
  type ExamKeyRecord,
  type ParsedQuestion,
  type QuestionSubmissionAttachment,
  type QuestionType,
  type SubmissionRecord,
} from '../types/exam';
import { listSubmissionQuestionAttachments } from '../lib/firebase';
import { calculateExamScore, gradeQuestionPart } from '../lib/mathParser';
import { QuestionCard } from './QuestionCard';
import { PrintableExamModal } from './PrintableExamModal';
import { VIOLATION_TYPE_LABELS } from './ExamAntiCheatOverlay';

export type SubmissionRowWithScore = SubmissionRecord & {
  score: number;
  bestScore?: number;
  latestScore?: number;
  attemptCount?: number;
};

type ResultFilter = 'all' | 'correct' | 'wrong' | 'partial' | 'unanswered';
type TypeFilter = 'all' | QuestionType;

interface GradedQuestionItem {
  index: number;
  question: ParsedQuestion;
  answerKey: string;
  studentAnswer: string;
  earned: number;
  maxPts: number;
  status: 'correct' | 'partial' | 'wrong' | 'unanswered' | 'ungraded';
}

interface StudentSubmissionDetailModalProps {
  exam: ExamKeyRecord;
  parsedQs: ParsedQuestion[];
  answerKeys: string[];
  rows: SubmissionRowWithScore[];
  selectedStudentUid: string;
  onSelectStudentUid: (uid: string) => void;
  onDeleteSubmission?: (row: SubmissionRowWithScore) => Promise<void> | void;
  onDeleteAttempt?: (row: SubmissionRowWithScore, attemptNumber: number) => Promise<void> | void;
  onClose: () => void;
}

function isAnswerBlank(type: QuestionType, rawAnswer: string): boolean {
  const trimmed = (rawAnswer || '').trim();
  if (!trimmed) return true;
  if (type === 'tf') {
    return trimmed.replace(/-/g, '').trim().length === 0;
  }
  return false;
}

export function StudentSubmissionDetailModal({
  exam,
  parsedQs,
  answerKeys,
  rows,
  selectedStudentUid,
  onSelectStudentUid,
  onDeleteSubmission,
  onDeleteAttempt,
  onClose,
}: StudentSubmissionDetailModalProps) {
  const [resultFilter, setResultFilter] = useState<ResultFilter>('all');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [showSolutions, setShowSolutions] = useState(false);
  const [selectedAttemptNumber, setSelectedAttemptNumber] = useState<number | null>(null);
  const [showViolationEvents, setShowViolationEvents] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [confirmResetStudent, setConfirmResetStudent] = useState(false);
  const [confirmDeleteAttemptNum, setConfirmDeleteAttemptNum] = useState<number | null>(null);
  const [busyResetAction, setBusyResetAction] = useState(false);
  const [attachments, setAttachments] = useState<QuestionSubmissionAttachment[]>([]);

  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const questionRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const currentIdx = useMemo(
    () => rows.findIndex((r) => r.studentUid === selectedStudentUid),
    [rows, selectedStudentUid],
  );
  const currentRow = currentIdx >= 0 ? rows[currentIdx] : null;

  const prevRow = currentIdx > 0 ? rows[currentIdx - 1] : null;
  const nextRow = currentIdx >= 0 && currentIdx < rows.length - 1 ? rows[currentIdx + 1] : null;

  const attemptItems = useMemo(() => {
    if (!currentRow) return [];
    return getSubmissionAttempts(currentRow).map((att) => ({
      ...att,
      recomputedScore: calculateExamScore(parsedQs, answerKeys, att.answers || []),
    }));
  }, [currentRow, parsedQs, answerKeys]);

  const latestAttemptNumber =
    attemptItems.length > 0 ? attemptItems[attemptItems.length - 1].attemptNumber : 1;

  // Reset attempt selection to latest & scroll to top when switching student
  useEffect(() => {
    setSelectedAttemptNumber(latestAttemptNumber);
    setShowViolationEvents(false);
    setConfirmResetStudent(false);
    setConfirmDeleteAttemptNum(null);
    scrollBodyRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [selectedStudentUid, latestAttemptNumber]);

  // Fetch per-question image/PDF attachments for the selected student
  useEffect(() => {
    let cancelled = false;
    if (!exam.code || !selectedStudentUid) {
      setAttachments([]);
      return;
    }
    listSubmissionQuestionAttachments(exam.code, selectedStudentUid, { isTeacher: true })
      .then((items) => {
        if (!cancelled) setAttachments(items);
      })
      .catch(() => {
        if (!cancelled) setAttachments([]);
      });
    return () => {
      cancelled = true;
    };
  }, [exam.code, selectedStudentUid]);

  const activeAttempt = useMemo(() => {
    if (attemptItems.length === 0) return null;
    if (selectedAttemptNumber !== null) {
      const found = attemptItems.find((a) => a.attemptNumber === selectedAttemptNumber);
      if (found) return found;
    }
    return attemptItems[attemptItems.length - 1];
  }, [attemptItems, selectedAttemptNumber]);

  const attachmentsByQuestionIdx = useMemo(() => {
    const targetAttempt = activeAttempt?.attemptNumber ?? 1;
    const map: Record<number, QuestionSubmissionAttachment> = {};
    for (const att of attachments) {
      if (att.attemptNumber === targetAttempt) {
        map[att.questionIndex] = att;
      }
    }
    return map;
  }, [attachments, activeAttempt?.attemptNumber]);

  const activeAttachmentCount = Object.keys(attachmentsByQuestionIdx).length;

  const bestAttemptScore = useMemo(
    () =>
      attemptItems.length > 0
        ? attemptItems.reduce((mx, a) => Math.max(mx, a.recomputedScore), 0)
        : currentRow?.score ?? 0,
    [attemptItems, currentRow],
  );

  // Close on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const gradedItems = useMemo<GradedQuestionItem[]>(() => {
    if (!currentRow) return [];
    const answers = activeAttempt?.answers || currentRow.answers || [];
    return parsedQs.map((question, index) => {
      const answerKey = answerKeys[index] ?? '';
      const studentAnswer = answers[index] ?? '';
      const [earned, maxPts] = gradeQuestionPart(question, answerKey, studentAnswer);
      const blank = isAnswerBlank(question.type, studentAnswer);

      let status: GradedQuestionItem['status'];
      if (maxPts <= 0) {
        status = 'ungraded';
      } else if (earned === maxPts) {
        status = 'correct';
      } else if (earned > 0) {
        status = 'partial';
      } else if (blank) {
        status = 'unanswered';
      } else {
        status = 'wrong';
      }

      return {
        index,
        question,
        answerKey,
        studentAnswer,
        earned,
        maxPts,
        status,
      };
    });
  }, [currentRow, activeAttempt, parsedQs, answerKeys]);

  const counts = useMemo(() => {
    let correct = 0;
    let partial = 0;
    let wrong = 0;
    let unanswered = 0;
    for (const item of gradedItems) {
      if (item.status === 'correct') correct += 1;
      else if (item.status === 'partial') partial += 1;
      else if (item.status === 'wrong') wrong += 1;
      else if (item.status === 'unanswered') unanswered += 1;
    }
    return {
      all: gradedItems.length,
      correct,
      partial,
      wrong,
      unanswered,
    };
  }, [gradedItems]);

  const presentTypes = useMemo(() => {
    const order: QuestionType[] = ['mc', 'tf', 'sa', 'tl'];
    const set = new Set(parsedQs.map((q) => q.type));
    return order.filter((t) => set.has(t));
  }, [parsedQs]);

  const hasAnySolutions = useMemo(
    () => parsedQs.some((q) => Boolean(q.sol && q.sol.trim())),
    [parsedQs],
  );

  const filteredItems = useMemo(() => {
    return gradedItems.filter((item) => {
      if (typeFilter !== 'all' && item.question.type !== typeFilter) {
        return false;
      }
      if (resultFilter === 'all') return true;
      return item.status === resultFilter;
    });
  }, [gradedItems, resultFilter, typeFilter]);

  const jumpToQuestion = (qIndex: number) => {
    const targetItem = gradedItems[qIndex];
    if (!targetItem) return;
    // If the clicked question is hidden by current filters, switch back to "all" first
    const matchesResult = resultFilter === 'all' || targetItem.status === resultFilter;
    const matchesType = typeFilter === 'all' || targetItem.question.type === typeFilter;
    if (!matchesResult) setResultFilter('all');
    if (!matchesType) setTypeFilter('all');

    window.setTimeout(() => {
      questionRefs.current[qIndex]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 40);
  };

  if (!currentRow) return null;

  const activeScore = activeAttempt ? activeAttempt.recomputedScore : currentRow.score;
  const activeAntiCheatReport =
    activeAttempt?.antiCheatReport ??
    (activeAttempt?.attemptNumber === latestAttemptNumber
      ? currentRow.antiCheatReport
      : undefined);
  const submittedTimeLabel =
    activeAttempt && activeAttempt.submittedAtMs > 0
      ? new Date(activeAttempt.submittedAtMs).toLocaleString('vi-VN')
      : currentRow.submittedAt?.toDate
        ? currentRow.submittedAt.toDate().toLocaleString('vi-VN')
        : 'Vừa nộp';

  const typeLabelMap: Record<QuestionType, string> = {
    mc: 'Trắc nghiệm',
    tf: 'Đúng / Sai',
    sa: 'Trả lời ngắn',
    tl: 'Tự luận',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/55 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Chi tiết bài làm của ${currentRow.studentName}`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl max-h-[92vh] bg-[#f4f7f5] dark:bg-[#101714] border border-[#cdd9d2] dark:border-[#34463d] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <header className="bg-white dark:bg-[#18221e] border-b border-[#dde6e1] dark:border-[#2a3a33] px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline flex-wrap gap-x-3 gap-y-1">
              <h2 className="text-base sm:text-lg font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
                {currentRow.studentName}
              </h2>
              <span className="font-mono text-base sm:text-lg font-bold tabular-nums text-[#14503c] dark:text-[#8fd3b6]">
                {activeScore.toFixed(2)} / 10 điểm
              </span>
              {attemptItems.length > 1 && (
                <span className="text-xs font-medium text-[#546960] dark:text-[#98aea3] tabular-nums">
                  Lần {activeAttempt?.attemptNumber ?? attemptItems.length}/{attemptItems.length} · Cao nhất{' '}
                  <strong className="font-mono text-[#17231e] dark:text-[#e6eee9]">
                    {bestAttemptScore.toFixed(2)}
                  </strong>
                </span>
              )}
            </div>
            <div className="mt-1 flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
              {currentRow.studentClass && (
                <>
                  <span>Lớp {currentRow.studentClass}</span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span>Nộp lúc {submittedTimeLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="truncate max-w-[260px] sm:max-w-md">{exam.name}</span>
              {activeAttachmentCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                    <Paperclip className="w-3 h-3" />
                    <span>{activeAttachmentCount} câu nộp Ảnh/PDF</span>
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {rows.length > 1 && (
              <div className="inline-flex items-center rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] overflow-hidden">
                <button
                  type="button"
                  disabled={!prevRow}
                  onClick={() => prevRow && onSelectStudentUid(prevRow.studentUid)}
                  title={prevRow ? `Bài trước: ${prevRow.studentName}` : 'Đang ở học sinh đầu tiên'}
                  aria-label="Học sinh trước"
                  className="px-2.5 py-2 text-[#17231e] dark:text-[#e6eee9] hover:bg-[#edf5f0] dark:hover:bg-[#1c2b24] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-2 text-xs font-mono font-semibold tabular-nums text-[#546960] dark:text-[#98aea3] border-x border-[#dde6e1] dark:border-[#2a3a33]">
                  {currentIdx + 1}/{rows.length}
                </span>
                <button
                  type="button"
                  disabled={!nextRow}
                  onClick={() => nextRow && onSelectStudentUid(nextRow.studentUid)}
                  title={nextRow ? `Bài sau: ${nextRow.studentName}` : 'Đang ở học sinh cuối cùng'}
                  aria-label="Học sinh sau"
                  className="px-2.5 py-2 text-[#17231e] dark:text-[#e6eee9] hover:bg-[#edf5f0] dark:hover:bg-[#1c2b24] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            {onDeleteSubmission && (
              confirmResetStudent ? (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#b42318]/40 bg-[#fef2f2] dark:bg-[#2b1414]">
                  <button
                    type="button"
                    disabled={busyResetAction}
                    onClick={async () => {
                      setBusyResetAction(true);
                      try {
                        await onDeleteSubmission(currentRow);
                        setConfirmResetStudent(false);
                      } finally {
                        setBusyResetAction(false);
                      }
                    }}
                    className="text-xs font-bold text-[#b42318] dark:text-[#fda29b] hover:underline disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {busyResetAction ? 'Đang xóa...' : 'Xác nhận xóa & cho làm lại'}
                  </button>
                  <button
                    type="button"
                    disabled={busyResetAction}
                    onClick={() => setConfirmResetStudent(false)}
                    className="text-xs font-semibold text-[#546960] dark:text-[#98aea3] hover:underline cursor-pointer"
                  >
                    Hủy
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmResetStudent(true)}
                  title="Xóa điểm và bài nộp để học sinh làm lại từ đầu"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef2f2] dark:hover:bg-[#2b1414] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Cho làm lại</span>
                </button>
              )
            )}

            <button
              type="button"
              onClick={() => setPrintOpen(true)}
              title="In bài làm của học sinh / Lưu PDF"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">In bài làm (PDF)</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng chi tiết bài làm"
              className="p-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9] hover:bg-[#f3f6f4] dark:hover:bg-[#223029] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Attempt History Switcher (shown when student attempted multiple times) */}
        {attemptItems.length > 1 && (
          <div className="bg-[#f8faf9] dark:bg-[#131c18] border-b border-[#dde6e1] dark:border-[#2a3a33] px-4 sm:px-6 py-2.5 flex items-center gap-2 overflow-x-auto shrink-0">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#546960] dark:text-[#98aea3] shrink-0 pr-1">
              <History className="w-3.5 h-3.5 text-[#14503c] dark:text-[#8fd3b6]" />
              <span>Lịch sử ({attemptItems.length} lần):</span>
            </div>
            {attemptItems.map((att) => {
              const isSelected = activeAttempt?.attemptNumber === att.attemptNumber;
              const isBest = att.recomputedScore === bestAttemptScore && bestAttemptScore > 0;
              return (
                <button
                  key={att.attemptNumber}
                  type="button"
                  onClick={() => {
                    setSelectedAttemptNumber(att.attemptNumber);
                    setConfirmDeleteAttemptNum(null);
                    scrollBodyRef.current?.scrollTo({ top: 0, behavior: 'auto' });
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold tabular-nums whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#14503c] dark:bg-[#8fd3b6] text-white dark:text-[#101714] border-[#14503c] dark:border-[#8fd3b6]'
                      : 'bg-white dark:bg-[#18221e] text-[#17231e] dark:text-[#e6eee9] border-[#cdd9d2] dark:border-[#34463d] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                  }`}
                >
                  <span>Lần {att.attemptNumber}</span>
                  <span className="font-mono font-bold">{att.recomputedScore.toFixed(2)}đ</span>
                  {isBest && (
                    <span
                      className={`text-[10px] font-bold uppercase ${
                        isSelected
                          ? 'text-[#f2c14e] dark:text-[#14503c]'
                          : 'text-[#14503c] dark:text-[#8fd3b6]'
                      }`}
                    >
                      · Cao nhất
                    </span>
                  )}
                </button>
              );
            })}

            {onDeleteAttempt && activeAttempt && (
              <div className="ml-auto shrink-0 pl-2">
                {confirmDeleteAttemptNum === activeAttempt.attemptNumber ? (
                  <span className="inline-flex items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      disabled={busyResetAction}
                      onClick={async () => {
                        setBusyResetAction(true);
                        try {
                          await onDeleteAttempt(currentRow, activeAttempt.attemptNumber);
                          setConfirmDeleteAttemptNum(null);
                        } finally {
                          setBusyResetAction(false);
                        }
                      }}
                      className="font-bold text-[#b42318] dark:text-[#fda29b] hover:underline disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {busyResetAction ? 'Đang xóa...' : `Xác nhận xóa lần ${activeAttempt.attemptNumber}`}
                    </button>
                    <button
                      type="button"
                      disabled={busyResetAction}
                      onClick={() => setConfirmDeleteAttemptNum(null)}
                      className="font-semibold text-[#546960] dark:text-[#98aea3] hover:underline cursor-pointer"
                    >
                      Hủy
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteAttemptNum(activeAttempt.attemptNumber)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#f5c2c0] dark:border-[#5b2523] text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef2f2] dark:hover:bg-[#2b1414] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Xóa lần {activeAttempt.attemptNumber}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Anti-Cheat Proctoring Report Banner (when exam used anti-cheat) */}
        {activeAntiCheatReport && (
          <div
            className={`border-b px-4 sm:px-6 py-2.5 text-xs shrink-0 ${
              activeAntiCheatReport.violationCount > 0 ||
              activeAntiCheatReport.screenshotAttempts > 0 ||
              activeAntiCheatReport.autoSubmitted
                ? 'bg-[#fef2f2] dark:bg-[#2a1716] border-[#f5c2c0] dark:border-[#5b2523] text-[#912018] dark:text-[#fda29b]'
                : 'bg-[#edf6f1] dark:bg-[#142b22] border-[#cde0d6] dark:border-[#244336] text-[#0f513b] dark:text-[#8fd3b6]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-medium">
                <strong>
                  Giám sát thi:{' '}
                  {activeAntiCheatReport.violationCount === 0 &&
                  activeAntiCheatReport.screenshotAttempts === 0
                    ? 'Không phát hiện vi phạm'
                    : `${activeAntiCheatReport.violationCount} lần vi phạm`}
                </strong>
                {activeAntiCheatReport.screenshotAttempts > 0 && (
                  <span>· Chụp màn hình: {activeAntiCheatReport.screenshotAttempts}</span>
                )}
                {activeAntiCheatReport.tabSwitchCount > 0 && (
                  <span>· Rời tab/cửa sổ: {activeAntiCheatReport.tabSwitchCount}</span>
                )}
                {activeAntiCheatReport.fullscreenExitCount > 0 && (
                  <span>· Thoát toàn màn hình: {activeAntiCheatReport.fullscreenExitCount}</span>
                )}
                {activeAntiCheatReport.blurSeconds > 0 && (
                  <span>· Thời gian rời màn hình: {activeAntiCheatReport.blurSeconds}s</span>
                )}
                {activeAntiCheatReport.webcamActive && <span>· Camera hoạt động</span>}
                {activeAntiCheatReport.autoSubmitted && (
                  <strong className="uppercase text-[11px]">· Tự động thu bài</strong>
                )}
              </div>

              {activeAntiCheatReport.events.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowViolationEvents((v) => !v)}
                  className="font-bold underline cursor-pointer shrink-0"
                >
                  {showViolationEvents
                    ? 'Ẩn nhật ký'
                    : `Xem nhật ký (${activeAntiCheatReport.events.length})`}
                </button>
              )}
            </div>

            {showViolationEvents && activeAntiCheatReport.events.length > 0 && (
              <ul className="mt-2 pt-2 border-t border-current/15 space-y-1 max-h-36 overflow-y-auto tabular-nums">
                {activeAntiCheatReport.events.map((ev, idx) => (
                  <li key={`${ev.timestampMs}-${idx}`} className="flex items-baseline gap-2">
                    <span className="font-mono text-[11px] opacity-80 shrink-0">
                      {new Date(ev.timestampMs).toLocaleTimeString('vi-VN', { hour12: false })}
                    </span>
                    <span className="font-semibold">
                      {VIOLATION_TYPE_LABELS[ev.type] || ev.type}
                    </span>
                    {ev.label && ev.label !== VIOLATION_TYPE_LABELS[ev.type] && (
                      <span className="opacity-85">— {ev.label}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Filter Bar & Question Matrix */}
        <div className="bg-white dark:bg-[#18221e] border-b border-[#dde6e1] dark:border-[#2a3a33] px-4 sm:px-6 py-3 space-y-3 shrink-0">
          {/* Row 1: Result Filters + Solution Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div
              className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#f1f5f3] dark:bg-[#121a17]"
              role="group"
              aria-label="Lọc câu theo kết quả"
            >
              {(
                [
                  { id: 'all', label: 'Tất cả', count: counts.all },
                  { id: 'correct', label: 'Đúng', count: counts.correct },
                  { id: 'wrong', label: 'Sai', count: counts.wrong },
                  ...(counts.partial > 0 || presentTypes.includes('tf')
                    ? [{ id: 'partial' as const, label: 'Đúng 1 phần', count: counts.partial }]
                    : []),
                  { id: 'unanswered', label: 'Bỏ trống', count: counts.unanswered },
                ] as Array<{ id: ResultFilter; label: string; count: number }>
              ).map((tab) => {
                const active = resultFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setResultFilter(tab.id)}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold tabular-nums transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-white dark:bg-[#1e2c26] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                        : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                    }`}
                  >
                    {tab.label} ({tab.count})
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {presentTypes.length > 1 && (
                <select
                  aria-label="Lọc theo dạng câu hỏi"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
                  className="px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6] cursor-pointer"
                >
                  <option value="all">Mọi dạng câu ({parsedQs.length})</option>
                  {presentTypes.map((t) => (
                    <option key={t} value={t}>
                      {typeLabelMap[t]} ({parsedQs.filter((q) => q.type === t).length})
                    </option>
                  ))}
                </select>
              )}

              {hasAnySolutions && (
                <button
                  type="button"
                  onClick={() => setShowSolutions((v) => !v)}
                  aria-pressed={showSolutions}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                    showSolutions
                      ? 'bg-[#14503c] dark:bg-[#8fd3b6] text-white dark:text-[#101714] border-[#14503c] dark:border-[#8fd3b6]'
                      : 'border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>{showSolutions ? 'Đang hiện lời giải' : 'Hiện lời giải'}</span>
                </button>
              )}
            </div>
          </div>

          {/* Row 2: Quick Question Jump Strip */}
          {gradedItems.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {gradedItems.map((item) => {
                const isVisible =
                  (resultFilter === 'all' || item.status === resultFilter) &&
                  (typeFilter === 'all' || item.question.type === typeFilter);
                let toneClass =
                  'border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#131c18] text-[#546960] dark:text-[#98aea3]';
                let statusText = 'Chưa chấm';
                if (item.status === 'correct') {
                  toneClass =
                    'border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#edf6f1] dark:bg-[#163026] text-[#0f6b4b] dark:text-[#7ee0b8]';
                  statusText = 'Đúng';
                } else if (item.status === 'partial') {
                  toneClass =
                    'border-[#d97706]/50 dark:border-[#fbbf24]/50 bg-[#fef3c7] dark:bg-[#2d2110] text-[#92400e] dark:text-[#fcd34d]';
                  statusText = 'Đúng 1 phần';
                } else if (item.status === 'wrong') {
                  toneClass =
                    'border-[#b42318]/45 dark:border-[#f04438]/45 bg-[#fef3f2] dark:bg-[#2b1414] text-[#b42318] dark:text-[#fda29b]';
                  statusText = 'Sai';
                } else if (item.status === 'unanswered') {
                  statusText = 'Bỏ trống';
                }

                return (
                  <button
                    key={item.index}
                    type="button"
                    onClick={() => jumpToQuestion(item.index)}
                    title={`Câu ${item.index + 1}: ${statusText} (${item.earned}/${item.maxPts})`}
                    className={`w-7 h-7 rounded-md border text-xs font-mono font-bold tabular-nums shrink-0 transition-opacity cursor-pointer hover:ring-2 hover:ring-[#14503c]/40 ${toneClass} ${
                      isVisible ? 'opacity-100' : 'opacity-35'
                    }`}
                  >
                    {item.index + 1}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Scrollable Question Review List */}
        <div
          ref={scrollBodyRef}
          className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4"
        >
          {filteredItems.length === 0 ? (
            <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center space-y-3">
              <div className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-[#edf5f0] dark:bg-[#1c2b24] text-[#14503c] dark:text-[#8fd3b6]">
                {resultFilter === 'wrong' || resultFilter === 'unanswered' ? (
                  <Check className="w-5 h-5" />
                ) : (
                  <MinusCircle className="w-5 h-5" />
                )}
              </div>
              <p className="text-sm text-[#546960] dark:text-[#98aea3]">
                Không có câu hỏi nào thuộc mục lọc đang chọn.
              </p>
              <button
                type="button"
                onClick={() => {
                  setResultFilter('all');
                  setTypeFilter('all');
                }}
                className="px-4 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors cursor-pointer"
              >
                Xem tất cả câu ({counts.all})
              </button>
            </div>
          ) : (
            filteredItems.map((item) => (
              <div
                key={item.index}
                ref={(el) => {
                  questionRefs.current[item.index] = el;
                }}
                className="scroll-mt-4"
              >
                <QuestionCard
                  question={item.question}
                  index={item.index}
                  mode="review"
                  answerKey={item.answerKey}
                  studentAnswer={item.studentAnswer}
                  showCorrectWrong={true}
                  showAnswerKey={true}
                  solution={item.question.sol || ''}
                  showSolution={showSolutions}
                  attachment={attachmentsByQuestionIdx[item.index] || null}
                />
              </div>
            ))
          )}
        </div>
      </div>

      <PrintableExamModal
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title={exam.name}
        school={exam.school}
        cls={exam.cls}
        code={exam.code}
        minutes={exam.minutes}
        questions={parsedQs}
        answerKeys={answerKeys}
        solutions={parsedQs.map((q) => q.sol || '')}
        solutionVideoUrl={exam.solutionVideoUrl}
        studentAnswers={activeAttempt?.answers || currentRow.answers || []}
        studentName={currentRow.studentName}
        studentClass={currentRow.studentClass}
        score={activeScore}
        submittedAtLabel={submittedTimeLabel}
        attemptLabel={
          attemptItems.length > 1
            ? `Lần ${activeAttempt?.attemptNumber ?? attemptItems.length}/${attemptItems.length}`
            : undefined
        }
        allowAnswers={true}
        allowSolutions={true}
        allowCorrectWrong={true}
        defaultMode="student_graded"
      />
    </div>
  );
}
