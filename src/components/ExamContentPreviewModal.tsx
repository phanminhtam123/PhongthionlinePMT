import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  GraduationCap,
  Link2,
  Lock,
  Pencil,
  Printer,
  Shuffle,
  Unlock,
  Video,
  X,
} from 'lucide-react';
import {
  formatExamMinutes,
  formatMaxAttempts,
  getSafeSolutionVideoUrl,
  type ExamKeyRecord,
  type ParsedQuestion,
  type QuestionType,
} from '../types/exam';
import { parseLatexExam } from '../lib/mathParser';
import { QuestionCard } from './QuestionCard';
import { PrintableExamModal } from './PrintableExamModal';

interface ExamContentPreviewModalProps {
  exam: ExamKeyRecord;
  parsedQs?: ParsedQuestion[];
  onClose: () => void;
  onEditExam?: (exam: ExamKeyRecord) => void;
  onShuffleExam?: (exam: ExamKeyRecord) => void;
  onAuditExam?: (exam: ExamKeyRecord) => void;
  onCopyLink?: (exam: ExamKeyRecord) => void;
  onOpenExamInApp?: (exam: ExamKeyRecord) => void;
  onPreviewAsStudent?: (exam: ExamKeyRecord) => void;
  onToggleLockExam?: (exam: ExamKeyRecord) => Promise<void> | void;
  onEditSolutionVideo?: (exam: ExamKeyRecord) => void;
}

export function ExamContentPreviewModal({
  exam,
  parsedQs: providedQs,
  onClose,
  onEditExam,
  onShuffleExam,
  onAuditExam,
  onCopyLink,
  onOpenExamInApp,
  onPreviewAsStudent,
  onToggleLockExam,
  onEditSolutionVideo,
}: ExamContentPreviewModalProps) {
  const [showAnswers, setShowAnswers] = useState(true);
  const [showAllSolutions, setShowAllSolutions] = useState(false);
  const [typeFilter, setTypeFilter] = useState<'all' | QuestionType>('all');
  const [printOpen, setPrintOpen] = useState(false);

  const parsedQs = useMemo(
    () => (providedQs && providedQs.length > 0 ? providedQs : parseLatexExam(exam.src)),
    [providedQs, exam.src],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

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
    return parsedQs
      .map((question, index) => ({ question, index }))
      .filter((item) => typeFilter === 'all' || item.question.type === typeFilter);
  }, [parsedQs, typeFilter]);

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
      aria-label={`Nội dung đề thi ${exam.name}`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl max-h-[92vh] bg-[#f4f7f5] dark:bg-[#101714] border border-[#cdd9d2] dark:border-[#34463d] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="bg-white dark:bg-[#18221e] border-b border-[#dde6e1] dark:border-[#2a3a33] px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <h2 className="text-base sm:text-lg font-bold text-[#17231e] dark:text-[#e6eee9] break-words">
              {exam.name}
            </h2>
            <div className="mt-1 flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
              <span>
                Mã đề: <strong className="font-mono text-[#17231e] dark:text-[#e6eee9]">{exam.code}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>{parsedQs.length} câu hỏi</span>
              <span aria-hidden="true">·</span>
              <span>{formatExamMinutes(exam.minutes)}</span>
              <span aria-hidden="true">·</span>
              <span>{formatMaxAttempts(exam.maxAttempts)}</span>
              {exam.school && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{exam.school}</span>
                </>
              )}
              {exam.locked && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-[#b42318] dark:text-[#fda29b]">
                    Link đang khóa
                  </span>
                </>
              )}
              {getSafeSolutionVideoUrl(exam.solutionVideoUrl) && (
                <>
                  <span aria-hidden="true">·</span>
                  <a
                    href={getSafeSolutionVideoUrl(exam.solutionVideoUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:underline"
                  >
                    Có video bài giải
                  </a>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onEditSolutionVideo && (
              <button
                type="button"
                onClick={() => onEditSolutionVideo(exam)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  getSafeSolutionVideoUrl(exam.solutionVideoUrl)
                    ? 'border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                    : 'border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                }`}
              >
                <Video className="w-3.5 h-3.5" />
                <span>
                  {getSafeSolutionVideoUrl(exam.solutionVideoUrl) ? 'Video giải' : 'Gắn video giải'}
                </span>
              </button>
            )}

            {onToggleLockExam && (
              <button
                type="button"
                onClick={() => onToggleLockExam(exam)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  exam.locked
                    ? 'border-[#b42318]/40 dark:border-[#f04438]/50 bg-[#fef3f2] dark:bg-[#2b1414] text-[#b42318] dark:text-[#fda29b] hover:bg-[#fee4e2] dark:hover:bg-[#3a1a1a]'
                    : 'border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#b42318] dark:hover:border-[#fda29b]'
                }`}
              >
                {exam.locked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                <span>{exam.locked ? 'Mở khóa link' : 'Khóa link'}</span>
              </button>
            )}

            {onEditExam && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEditExam(exam);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Sửa đề thi</span>
              </button>
            )}

            {onShuffleExam && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onShuffleExam(exam);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Shuffle className="w-3.5 h-3.5" />
                <span>Trộn đề</span>
              </button>
            )}

            {onAuditExam && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onAuditExam(exam);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ClipboardCheck className="w-3.5 h-3.5" />
                <span>Kiểm duyệt</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng xem trước đề thi"
              className="p-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9] hover:bg-[#f3f6f4] dark:hover:bg-[#223029] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Sub-toolbar: Filter & Display toggles */}
        <div className="bg-white dark:bg-[#18221e] border-b border-[#dde6e1] dark:border-[#2a3a33] px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            {presentTypes.length > 1 && (
              <div
                className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#f1f5f3] dark:bg-[#121a17]"
                role="group"
                aria-label="Lọc theo dạng câu hỏi"
              >
                <button
                  type="button"
                  onClick={() => setTypeFilter('all')}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold tabular-nums transition-colors whitespace-nowrap cursor-pointer ${
                    typeFilter === 'all'
                      ? 'bg-white dark:bg-[#1e2c26] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                      : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                  }`}
                >
                  Tất cả ({parsedQs.length})
                </button>
                {presentTypes.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTypeFilter(t)}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold tabular-nums transition-colors whitespace-nowrap cursor-pointer ${
                      typeFilter === t
                        ? 'bg-white dark:bg-[#1e2c26] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                        : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                    }`}
                  >
                    {typeLabelMap[t]} ({parsedQs.filter((q) => q.type === t).length})
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAnswers((v) => !v)}
              aria-pressed={showAnswers}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                showAnswers
                  ? 'bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6] border-[#14503c]/40 dark:border-[#8fd3b6]/40'
                  : 'border-[#cdd9d2] dark:border-[#34463d] text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{showAnswers ? 'Đang hiện đáp án' : 'Hiện đáp án'}</span>
            </button>

            {hasAnySolutions && (
              <button
                type="button"
                onClick={() => setShowAllSolutions((v) => !v)}
                aria-pressed={showAllSolutions}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  showAllSolutions
                    ? 'bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6] border-[#14503c]/40 dark:border-[#8fd3b6]/40'
                    : 'border-[#cdd9d2] dark:border-[#34463d] text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>{showAllSolutions ? 'Đang mở lời giải' : 'Mở tất cả lời giải'}</span>
              </button>
            )}

            {onCopyLink && (
              <button
                type="button"
                onClick={() => onCopyLink(exam)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>Copy link thi</span>
              </button>
            )}

            {onPreviewAsStudent && (
              <button
                type="button"
                disabled={parsedQs.length === 0}
                onClick={() => {
                  onClose();
                  onPreviewAsStudent(exam);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#edf6f1] dark:bg-[#163026] text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#e1efe7] dark:hover:bg-[#1b3a2e] disabled:opacity-45 transition-colors whitespace-nowrap cursor-pointer"
              >
                <GraduationCap className="w-3.5 h-3.5" />
                <span>Giao diện học sinh</span>
              </button>
            )}

            {onOpenExamInApp && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenExamInApp(exam);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Thi thử</span>
              </button>
            )}

            <button
              type="button"
              disabled={parsedQs.length === 0}
              onClick={() => setPrintOpen(true)}
              title="Xuất định dạng in trang giấy A4 / Lưu PDF"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] disabled:opacity-45 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>In / Xuất PDF</span>
            </button>
          </div>
        </div>

        {/* Questions list */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {filteredItems.length === 0 ? (
            <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center text-sm text-[#546960] dark:text-[#98aea3]">
              Không có câu hỏi nào trong đề thi này.
            </div>
          ) : (
            filteredItems.map(({ question, index }) => (
              <QuestionCard
                key={index}
                question={question}
                index={index}
                mode="preview"
                answerKey={question.a}
                showAnswerKey={showAnswers}
                solution={question.sol || ''}
                showSolution={showAllSolutions}
              />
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
        answerKeys={parsedQs.map((q) => q.a)}
        solutions={parsedQs.map((q) => q.sol || '')}
        solutionVideoUrl={exam.solutionVideoUrl}
        defaultMode={
          showAllSolutions ? 'full_solutions' : showAnswers ? 'exam_with_key' : 'exam_only'
        }
      />
    </div>
  );
}
