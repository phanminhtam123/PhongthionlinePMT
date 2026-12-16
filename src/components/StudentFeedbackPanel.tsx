import {
  Award,
  CheckCircle2,
  Compass,
  History,
  Repeat,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { StudentPerformanceFeedback } from '../lib/studentFeedback';

interface StudentFeedbackPanelProps {
  feedback: StudentPerformanceFeedback;
  maxAttempts: number;
  attemptCount: number;
  canRetake: boolean;
  isLocked: boolean;
  showScore: boolean;
  onSelectAttempt: (attemptNumber: number) => void;
  onStartRetake?: () => void;
  onJumpToWrongQuestions?: () => void;
}

function formatShortTime(ms: number): string {
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
    });
  } catch {
    return '';
  }
}

export function StudentFeedbackPanel({
  feedback,
  maxAttempts,
  attemptCount,
  canRetake,
  isLocked,
  showScore,
  onSelectAttempt,
  onStartRetake,
  onJumpToWrongQuestions,
}: StudentFeedbackPanelProps) {
  const hasMultipleAttempts = feedback.attemptSeries.length > 1;
  const remainingAttempts = maxAttempts > 0 ? Math.max(0, maxAttempts - attemptCount) : null;

  const tierTone =
    feedback.tier === 'excellent' || feedback.tier === 'good'
      ? 'text-[#0f6b4b] dark:text-[#7ee0b8] bg-[#edf6f1] dark:bg-[#142b22] border-[#14503c]/25 dark:border-[#8fd3b6]/30'
      : feedback.tier === 'fair'
        ? 'text-[#14503c] dark:text-[#8fd3b6] bg-[#f4f8f6] dark:bg-[#162721] border-[#cdd9d2] dark:border-[#34463d]'
        : feedback.tier === 'average'
          ? 'text-[#8a6108] dark:text-[#f7d277] bg-[#fff9eb] dark:bg-[#2a2414] border-[#f2c14e]/50'
          : 'text-[#b42318] dark:text-[#fda29b] bg-[#fef3f2] dark:bg-[#2b1414] border-[#f04438]/35';

  const wrongTotal = feedback.wrongCount + feedback.partialCount + feedback.blankCount;

  return (
    <div className="space-y-5">
      {/* Attempt History & Retake Bar */}
      <section className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9] inline-flex items-center gap-2">
              <History className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
              <span>Lịch sử các lần làm bài</span>
            </h3>
            <p className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
              Đã hoàn thành {attemptCount} lượt
              {maxAttempts > 0
                ? ` / tối đa ${maxAttempts} lượt (${remainingAttempts === 0 ? 'đã hết lượt' : `còn ${remainingAttempts} lượt`})`
                : ' · Không giới hạn số lần làm'}
              {showScore && feedback.hasFeedback
                ? ` · Điểm cao nhất: ${feedback.bestScore.toFixed(2)}/10`
                : ''}
            </p>
          </div>

          {canRetake && onStartRetake ? (
            <button
              type="button"
              onClick={onStartRetake}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Repeat className="w-4 h-4" />
              <span>Làm lại bài thi (Lần {attemptCount + 1})</span>
            </button>
          ) : (
            <span className="text-xs font-semibold text-[#546960] dark:text-[#98aea3] whitespace-nowrap">
              {isLocked
                ? 'Link đề thi đang khóa'
                : maxAttempts > 0 && attemptCount >= maxAttempts
                  ? `Đã dùng hết ${maxAttempts}/${maxAttempts} lượt làm bài`
                  : ''}
            </span>
          )}
        </div>

        {/* Attempt switcher + progression visual */}
        {feedback.attemptSeries.length > 0 && (
          <div className="space-y-3">
            <div
              className="flex flex-wrap items-center gap-2"
              role="group"
              aria-label="Chọn lần làm bài để xem lại"
            >
              {feedback.attemptSeries.map((pt, i) => {
                const isSelected = pt.attemptNumber === feedback.selectedAttemptNumber;
                const prevPt = i > 0 ? feedback.attemptSeries[i - 1] : null;
                const diff =
                  showScore && prevPt ? Math.round((pt.score - prevPt.score) * 100) / 100 : null;
                const isBest =
                  showScore && hasMultipleAttempts && pt.score === feedback.bestScore;
                return (
                  <button
                    key={pt.attemptNumber}
                    type="button"
                    onClick={() => onSelectAttempt(pt.attemptNumber)}
                    className={`px-3 py-2 rounded-lg border text-left transition-colors cursor-pointer tabular-nums ${
                      isSelected
                        ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                        : 'border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#131c18] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold whitespace-nowrap">
                      <span>Lần {pt.attemptNumber}</span>
                      {showScore && (
                        <span className="font-mono">{pt.score.toFixed(2)}đ</span>
                      )}
                      {diff !== null && diff !== 0 && (
                        <span
                          className={`text-[11px] font-mono ${
                            diff > 0
                              ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                              : 'text-[#b42318] dark:text-[#fda29b]'
                          }`}
                        >
                          {diff > 0 ? `+${diff.toFixed(2)}` : diff.toFixed(2)}
                        </span>
                      )}
                      {isBest && (
                        <Award
                          className="w-3.5 h-3.5 text-[#c58c17] dark:text-[#f2c14e]"
                          aria-label="Điểm cao nhất"
                        />
                      )}
                    </div>
                    {pt.submittedAtMs > 0 && (
                      <div className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5">
                        {formatShortTime(pt.submittedAtMs)}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Compact Score Progression Bars when >= 2 attempts */}
            {hasMultipleAttempts && showScore && (
              <div className="pt-2 border-t border-[#e5ede8] dark:border-[#26352e] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#4a5d54] dark:text-[#a2b5ab]">
                    Biểu đồ tiến bộ qua {feedback.attemptSeries.length} lần làm
                  </span>
                  {feedback.scoreDeltaFirst !== null && (
                    <span
                      className={`inline-flex items-center gap-1 font-semibold tabular-nums ${
                        feedback.scoreDeltaFirst > 0
                          ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                          : feedback.scoreDeltaFirst < 0
                            ? 'text-[#b42318] dark:text-[#fda29b]'
                            : 'text-[#546960] dark:text-[#98aea3]'
                      }`}
                    >
                      {feedback.scoreDeltaFirst >= 0 ? (
                        <TrendingUp className="w-3.5 h-3.5" />
                      ) : (
                        <TrendingDown className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {feedback.scoreDeltaFirst > 0
                          ? `Tiến bộ +${feedback.scoreDeltaFirst.toFixed(2)} điểm so với lần đầu`
                          : feedback.scoreDeltaFirst < 0
                            ? `Thấp hơn ${Math.abs(feedback.scoreDeltaFirst).toFixed(2)} điểm so với lần đầu`
                            : 'Giữ nguyên điểm so với lần đầu'}
                      </span>
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5">
                  {feedback.attemptSeries.map((pt) => {
                    const pct = Math.max(2, Math.min(100, Math.round((pt.score / 10) * 100)));
                    const isSelected = pt.attemptNumber === feedback.selectedAttemptNumber;
                    return (
                      <div key={pt.attemptNumber} className="flex items-center gap-2.5 text-xs tabular-nums">
                        <span
                          className={`w-12 shrink-0 font-mono ${
                            isSelected
                              ? 'font-bold text-[#14503c] dark:text-[#8fd3b6]'
                              : 'text-[#546960] dark:text-[#98aea3]'
                          }`}
                        >
                          Lần {pt.attemptNumber}
                        </span>
                        <div className="flex-1 h-2 rounded-full bg-[#e6eeea] dark:bg-[#23322b] overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              pt.score >= 8
                                ? 'bg-[#14503c] dark:bg-[#7ee0b8]'
                                : pt.score >= 5
                                  ? 'bg-[#2c7a5b] dark:bg-[#5ec29b]'
                                  : 'bg-[#d97706] dark:bg-[#f2c14e]'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="w-11 text-right font-mono font-semibold text-[#17231e] dark:text-[#e6eee9] shrink-0">
                          {pt.score.toFixed(2)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Personalized Assessment & Knowledge Orientation */}
      {feedback.hasFeedback && (
        <section className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e5ede8] dark:border-[#26352e] pb-4">
            <div className="space-y-1">
              <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9] inline-flex items-center gap-2">
                <Compass className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
                <span>
                  Nhận xét &amp; Định hướng kiến thức cần rèn luyện (Lần {feedback.selectedAttemptNumber})
                </span>
              </h3>
              <p className="text-sm font-medium text-[#17231e] dark:text-[#e6eee9]">
                {feedback.headline}
              </p>
              <p className="text-xs text-[#546960] dark:text-[#98aea3]">{feedback.summaryText}</p>
            </div>
            <div className={`px-3 py-1.5 rounded-lg border text-xs font-bold shrink-0 ${tierTone}`}>
              Xếp loại: {feedback.tierLabel}
            </div>
          </div>

          {/* Section Breakdown */}
          {feedback.canShowDetailedBreakdown && feedback.sections.length > 0 && (
            <div className="space-y-2.5">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#546960] dark:text-[#98aea3]">
                Phân tích theo cấu trúc đề
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {feedback.sections.map((sec) => (
                  <div
                    key={sec.type}
                    className="rounded-lg border border-[#dde6e1] dark:border-[#2a3a33] bg-[#fafcfb] dark:bg-[#131c18] p-3.5 space-y-2"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-bold text-[#17231e] dark:text-[#e6eee9]">
                        {sec.shortLabel}
                      </span>
                      <span className="text-xs font-mono font-bold text-[#14503c] dark:text-[#8fd3b6] tabular-nums">
                        {sec.percent}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[#e6eeea] dark:bg-[#23322b] overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          sec.percent >= 80
                            ? 'bg-[#14503c] dark:bg-[#7ee0b8]'
                            : sec.percent >= 50
                              ? 'bg-[#d97706] dark:bg-[#f2c14e]'
                              : 'bg-[#b42318] dark:bg-[#fda29b]'
                        }`}
                        style={{ width: `${Math.max(4, sec.percent)}%` }}
                      />
                    </div>
                    <p className="text-[11px] text-[#546960] dark:text-[#98aea3] tabular-nums">
                      Đúng trọn vẹn {sec.fullCorrect}/{sec.total} câu
                      {sec.partial > 0 ? ` · ${sec.partial} đúng 1 phần` : ''}
                      {sec.blank > 0 ? ` · ${sec.blank} bỏ trống` : ''}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Strengths vs Weak Topics */}
          {feedback.canShowDetailedBreakdown &&
            (feedback.strongTopics.length > 0 || feedback.weakTopics.length > 0) && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-lg border border-[#dde6e1] dark:border-[#2a3a33] bg-[#fafcfb] dark:bg-[#131c18] p-4 space-y-2.5">
                  <h4 className="text-xs font-bold text-[#0f6b4b] dark:text-[#7ee0b8] inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Điểm mạnh nổi bật</span>
                  </h4>
                  {feedback.strongTopics.length === 0 ? (
                    <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                      Chưa có chuyên đề nào đạt trên 80%. Hãy tập trung củng cố từng chuyên đề cốt lõi bên cạnh.
                    </p>
                  ) : (
                    <ul className="space-y-1.5 text-xs">
                      {feedback.strongTopics.map((t) => (
                        <li
                          key={t.id}
                          className="flex items-baseline justify-between gap-2 text-[#17231e] dark:text-[#e6eee9]"
                        >
                          <span className="font-medium">{t.name}</span>
                          <span className="font-mono text-[#0f6b4b] dark:text-[#7ee0b8] font-semibold tabular-nums shrink-0">
                            {t.percent}% ({t.fullCorrect}/{t.total})
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-lg border border-[#dde6e1] dark:border-[#2a3a33] bg-[#fafcfb] dark:bg-[#131c18] p-4 space-y-2.5">
                  <h4 className="text-xs font-bold text-[#b42318] dark:text-[#fda29b] inline-flex items-center gap-1.5">
                    <Target className="w-3.5 h-3.5" />
                    <span>Mảng kiến thức cần ưu tiên rèn luyện</span>
                  </h4>
                  {feedback.weakTopics.length === 0 ? (
                    <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                      Không có chuyên đề nào dưới 70%. Kiến thức các mảng tương đối đồng đều.
                    </p>
                  ) : (
                    <ul className="space-y-2 text-xs">
                      {feedback.weakTopics.map((t) => (
                        <li key={t.id} className="space-y-0.5">
                          <div className="flex items-baseline justify-between gap-2 text-[#17231e] dark:text-[#e6eee9]">
                            <span className="font-semibold">{t.name}</span>
                            <span className="font-mono text-[#b42318] dark:text-[#fda29b] font-semibold tabular-nums shrink-0">
                              {t.percent}% ({t.fullCorrect}/{t.total})
                            </span>
                          </div>
                          <p className="text-[11px] text-[#546960] dark:text-[#98aea3]">
                            Cần xem lại:{' '}
                            {t.wrongDisplayNumbers
                              .slice(0, 6)
                              .map((n) => `Câu ${n}`)
                              .join(', ')}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}

          {/* Prioritized Study Roadmap */}
          {feedback.recommendations.length > 0 && (
            <div className="rounded-lg border border-[#14503c]/25 dark:border-[#8fd3b6]/30 bg-[#f6faf8] dark:bg-[#14251e] p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#14503c] dark:text-[#8fd3b6]">
                  Định hướng ôn tập cho lần làm tiếp theo
                </h4>
                {feedback.canShowDetailedBreakdown &&
                  wrongTotal > 0 &&
                  onJumpToWrongQuestions && (
                    <button
                      type="button"
                      onClick={onJumpToWrongQuestions}
                      className="text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] hover:underline cursor-pointer whitespace-nowrap"
                    >
                      Lọc xem ngay {wrongTotal} câu chưa trọn điểm →
                    </button>
                  )}
              </div>
              <ol className="space-y-2 text-xs sm:text-sm text-[#17231e] dark:text-[#e6eee9] list-decimal pl-5 leading-relaxed">
                {feedback.recommendations.map((rec, i) => (
                  <li key={i}>{rec}</li>
                ))}
              </ol>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
