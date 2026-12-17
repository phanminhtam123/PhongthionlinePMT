import { useMemo, useState } from 'react';
import { GraduationCap, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import {
  formatExamMinutes,
  getSafeSolutionVideoUrl,
  hasAnyStudentResult,
  normalizeExamMinutes,
  normalizeMaxAttempts,
  resolveExamAntiCheatConfig,
  resolveExamResultOptions,
  resolveExamShuffleConfig,
  type ExamDraft,
  type ParsedQuestion,
  type PortableExamPayload,
} from '../types/exam';
import { parseLatexExam } from '../lib/mathParser';
import type { UiPreferences } from '../lib/uiPreferences';
import { StudentExamView } from './StudentExamView';

interface StudentViewPreviewModalProps {
  open: boolean;
  exam: ExamDraft | null;
  questions?: ParsedQuestion[];
  uiPrefs?: UiPreferences;
  onUpdateUiPrefs?: (patch: Partial<UiPreferences>) => void;
  onOpenAppearance?: () => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function StudentViewPreviewModal({
  open,
  exam,
  questions: providedQuestions,
  uiPrefs,
  onUpdateUiPrefs,
  onOpenAppearance,
  onClose,
  onNotify,
}: StudentViewPreviewModalProps) {
  const [sessionSeed, setSessionSeed] = useState(1);

  const parsedQuestions = useMemo(() => {
    if (!open || !exam) return [];
    if (providedQuestions && providedQuestions.length > 0) {
      return providedQuestions;
    }
    return parseLatexExam(exam.src || '');
  }, [open, exam, providedQuestions]);

  const portablePayload = useMemo<PortableExamPayload | null>(() => {
    if (!open || !exam || parsedQuestions.length === 0) return null;
    const resultOptions = resolveExamResultOptions(exam);
    const shuffleOptions = resolveExamShuffleConfig(exam);
    const antiCheat = resolveExamAntiCheatConfig(exam);
    const safeVideoUrl = getSafeSolutionVideoUrl(exam.solutionVideoUrl);

    return {
      v: 1,
      code: exam.code || 'preview-draft',
      name: exam.name.trim() || 'Đề thi xem thử',
      school: exam.school.trim(),
      cls: exam.cls.trim(),
      minutes: normalizeExamMinutes(exam.minutes),
      maxAttempts: normalizeMaxAttempts(exam.maxAttempts),
      show: hasAnyStudentResult(resultOptions),
      resultOptions,
      shuffleOptions,
      antiCheat,
      ...(safeVideoUrl ? { solutionVideoUrl: safeVideoUrl } : {}),
      qs: parsedQuestions.map((q) => ({
        type: q.type,
        t: q.t,
        o: q.o,
      })),
      ans: parsedQuestions.map((q) => q.a || ''),
      sols: parsedQuestions.map((q) => q.sol || ''),
    };
  }, [open, exam, parsedQuestions]);

  if (!open || !exam) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex flex-col bg-[var(--canvas-bg)] text-[var(--ink)]"
      role="dialog"
      aria-modal="true"
      aria-label={`Xem đề ${exam.name} với giao diện làm bài học sinh`}
    >
      {/* Teacher Simulation Top Bar */}
      <header className="no-print bg-[var(--board)] text-white border-b-4 border-[var(--chalk)] px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <GraduationCap className="w-5 h-5 text-[var(--chalk)] shrink-0" />
          <div className="min-w-0">
            <div className="text-sm font-bold text-white truncate">
              Xem với giao diện làm bài học sinh · {exam.name || 'Đề thi mới'}
            </div>
            <div className="text-[11px] text-white/80 tabular-nums truncate">
              {[
                exam.code ? `Mã đề ${exam.code}` : 'Bản nháp hiện tại',
                `${parsedQuestions.length} câu`,
                formatExamMinutes(exam.minutes),
                'Chế độ xem thử (không ghi điểm lên hệ thống)',
              ].join(' · ')}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          {onOpenAppearance && (
            <button
              type="button"
              onClick={onOpenAppearance}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/25 bg-white/10 hover:bg-white/20 text-xs font-semibold text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Tùy chỉnh giao diện</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setSessionSeed((s) => s + 1);
              onNotify('Đã đặt lại phiên xem thử về màn hình vào thi ban đầu.');
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/25 bg-white/10 hover:bg-white/20 text-xs font-semibold text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Làm lại thử</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--chalk)] text-[#10261d] hover:brightness-95 text-xs font-bold transition-all whitespace-nowrap cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Đóng xem thử</span>
          </button>
        </div>
      </header>

      {/* Scrollable Student Exam Stage */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-5 sm:py-7">
          {portablePayload ? (
            <StudentExamView
              key={`${exam.code || 'draft'}-${sessionSeed}`}
              mode="portable"
              previewSimulation
              portableExam={portablePayload}
              user={null}
              uiPrefs={uiPrefs}
              onUpdateUiPrefs={onUpdateUiPrefs}
              onOpenAppearance={onOpenAppearance}
              onSignIn={async () => {
                onNotify('Đang ở chế độ xem thử giao diện học sinh.');
              }}
              onNotify={onNotify}
            />
          ) : (
            <div className="max-w-lg mx-auto bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-6 text-center space-y-3">
              <p className="text-sm font-semibold text-[var(--ink)]">
                Đề thi chưa có câu hỏi hợp lệ nào để hiển thị giao diện học sinh.
              </p>
              <p className="text-xs text-[var(--muted)]">
                Hãy nhập hoặc tải lên đề thi có ít nhất 1 câu hỏi trước khi xem thử.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg bg-[var(--accent)] text-white text-xs font-bold cursor-pointer"
              >
                Quay lại chỉnh sửa đề
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
