import {
  AlarmClock,
  AlertTriangle,
  Clock,
  Flag,
  Infinity as InfinityIcon,
  Send,
  SlidersHorizontal,
} from 'lucide-react';
import type { ExamTimerStyle } from '../lib/uiPreferences';

export interface ExamCountdownProps {
  totalMinutes: number;
  secondsLeft: number;
  elapsedSeconds: number;
  answeredCount: number;
  totalQuestions: number;
  examName: string;
  attemptNumber?: number;
  variantCode?: string;
  timerStyle?: ExamTimerStyle;
  onOpenAppearance?: () => void;
}

export type TimerUrgency = 'untimed' | 'normal' | 'warning' | 'critical';

export function getTimerUrgency(totalMinutes: number, secondsLeft: number): TimerUrgency {
  if (totalMinutes <= 0) return 'untimed';
  const totalSeconds = totalMinutes * 60;
  if (secondsLeft <= 120) return 'critical';
  const warningThreshold = Math.min(300, Math.max(120, Math.floor(totalSeconds * 0.2)));
  if (secondsLeft <= warningThreshold) return 'warning';
  return 'normal';
}

export function splitClockParts(totalSeconds: number): {
  hours: number;
  minutes: number;
  seconds: number;
  hasHours: boolean;
  formatted: string;
} {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const hasHours = hours > 0;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  const formatted = hasHours ? `${String(hours).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
  return { hours, minutes, seconds, hasHours, formatted };
}

const URGENCY_STYLES: Record<
  TimerUrgency,
  {
    text: string;
    ringStroke: string;
    barFill: string;
    tileBg: string;
    surfaceBg: string;
    surfaceBorder: string;
    label: string;
    shortLabel: string;
  }
> = {
  untimed: {
    text: 'text-[var(--accent)]',
    ringStroke: 'stroke-[var(--accent)]',
    barFill: 'bg-[var(--accent)]',
    tileBg: 'bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)]',
    surfaceBg: 'bg-[var(--card-bg)]',
    surfaceBorder: 'border-[var(--card-border)]',
    label: 'Làm tự do · Không giới hạn',
    shortLabel: 'Làm tự do',
  },
  normal: {
    text: 'text-[var(--accent)]',
    ringStroke: 'stroke-[var(--accent)]',
    barFill: 'bg-[var(--accent)]',
    tileBg: 'bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)]',
    surfaceBg: 'bg-[var(--card-bg)]',
    surfaceBorder: 'border-[var(--card-border)]',
    label: 'Đang tính giờ làm bài',
    shortLabel: 'Còn thời gian',
  },
  warning: {
    text: 'text-[#b45309] dark:text-[#fbbf24]',
    ringStroke: 'stroke-[#d97706] dark:stroke-[#fbbf24]',
    barFill: 'bg-[#d97706] dark:bg-[#fbbf24]',
    tileBg: 'bg-[#fef3c7] dark:bg-[#362912]',
    surfaceBg: 'bg-[#fffbeb] dark:bg-[#231c10]',
    surfaceBorder: 'border-[#f59e0b]/60 dark:border-[#b45309]',
    label: 'Còn ít thời gian · Chú ý soát bài',
    shortLabel: 'Sắp hết giờ',
  },
  critical: {
    text: 'text-[#b42318] dark:text-[#fda29b]',
    ringStroke: 'stroke-[#dc2626] dark:stroke-[#f87171]',
    barFill: 'bg-[#dc2626] dark:bg-[#f87171]',
    tileBg: 'bg-[#fee4e2] dark:bg-[#3c1919]',
    surfaceBg: 'bg-[#fef2f2] dark:bg-[#2a1414]',
    surfaceBorder: 'border-[#f04438]/60 dark:border-[#912018]',
    label: 'Khẩn cấp · Sắp tự động nộp bài',
    shortLabel: 'Khẩn cấp',
  },
};

function UrgencyIcon({ urgency, className }: { urgency: TimerUrgency; className?: string }) {
  if (urgency === 'critical') return <AlarmClock className={className} />;
  if (urgency === 'warning') return <AlertTriangle className={className} />;
  if (urgency === 'untimed') return <InfinityIcon className={className} />;
  return <Clock className={className} />;
}

/**
 * Compact sticky countdown bar for mobile/tablet (strictly <= 15% mobile viewport height)
 */
export function StickyExamCountdownBar({
  totalMinutes,
  secondsLeft,
  elapsedSeconds,
  answeredCount,
  totalQuestions,
  examName,
  attemptNumber = 1,
  variantCode,
  timerStyle = 'dial',
  onOpenAppearance,
}: ExamCountdownProps) {
  const isUntimed = totalMinutes <= 0;
  const urgency = getTimerUrgency(totalMinutes, secondsLeft);
  const style = URGENCY_STYLES[urgency];
  const totalSeconds = Math.max(1, totalMinutes * 60);
  const remainingRatio = isUntimed ? 1 : Math.max(0, Math.min(1, secondsLeft / totalSeconds));
  const clock = splitClockParts(isUntimed ? elapsedSeconds : secondsLeft);

  return (
    <div
      className={`sticky top-0 z-20 -mx-3 sm:-mx-4 px-3 sm:px-4 pt-2.5 pb-2 border-b backdrop-blur-xs transition-colors ${
        urgency === 'critical'
          ? 'bg-[#fef2f2]/95 dark:bg-[#2a1414]/95 border-[#f04438]/45 dark:border-[#912018]'
          : urgency === 'warning'
            ? 'bg-[#fffbeb]/95 dark:bg-[#231c10]/95 border-[#f59e0b]/45 dark:border-[#b45309]'
            : 'bg-[var(--canvas-bg)]/95 border-[var(--card-border)]'
      }`}
    >
      <div className="flex items-center justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm sm:text-base font-bold text-[var(--ink)] truncate">
            {examName}
          </h2>
          <p className="text-xs text-[var(--muted)] tabular-nums truncate">
            Đã làm <strong className="text-[var(--ink)]">{answeredCount}/{totalQuestions}</strong> câu
            {attemptNumber > 1 ? ` · Lần ${attemptNumber}` : ''}
            {variantCode ? ` · Mã ${variantCode}` : ''}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div
            className={`flex items-center gap-1.5 ${style.text}`}
            role="timer"
            aria-live={urgency === 'critical' ? 'assertive' : 'off'}
            aria-label={
              isUntimed
                ? `Chế độ làm tự do, đã làm ${clock.formatted}`
                : `Thời gian còn lại ${clock.formatted}`
            }
          >
            <UrgencyIcon urgency={urgency} className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
            <div className="text-right leading-none">
              <div
                className={`font-mono font-extrabold tabular-nums tracking-tight ${
                  timerStyle === 'minimal' ? 'text-lg sm:text-xl' : 'text-2xl sm:text-[28px]'
                }`}
              >
                {clock.formatted}
              </div>
              {timerStyle !== 'minimal' && (
                <div className="text-[11px] font-semibold mt-0.5 whitespace-nowrap">
                  {isUntimed ? 'Làm tự do' : style.shortLabel}
                </div>
              )}
            </div>
          </div>

          {onOpenAppearance && (
            <button
              type="button"
              onClick={onOpenAppearance}
              title="Tùy chỉnh giao diện làm bài"
              aria-label="Tùy chỉnh giao diện làm bài"
              className="p-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-[var(--muted)] hover:text-[var(--accent)] transition-colors shrink-0 cursor-pointer"
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {!isUntimed && (
        <div
          className="mt-2 h-1.5 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden"
          aria-hidden="true"
        >
          <div
            className={`h-full w-full origin-left rounded-full transition-transform duration-500 ease-out ${style.barFill}`}
            style={{ transform: `scaleX(${remainingRatio})` }}
          />
        </div>
      )}
    </div>
  );
}

interface LargeVisualCountdownCardProps extends ExamCountdownProps {
  answeredFlags: boolean[];
  flaggedQuestions?: boolean[];
  activeQuestionIndex?: number | null;
  onJumpToQuestion?: (idx: number) => void;
  onSubmitClick?: () => void;
  confirmSubmit?: boolean;
  submitting?: boolean;
  compact?: boolean;
}

/**
 * Large visual countdown card supporting 3 styles ('dial' | 'digital' | 'minimal'),
 * flagged-question tracking, quick question navigator, and submit CTA.
 */
export function LargeVisualCountdownCard({
  totalMinutes,
  secondsLeft,
  elapsedSeconds,
  answeredCount,
  totalQuestions,
  answeredFlags,
  flaggedQuestions = [],
  activeQuestionIndex = null,
  timerStyle = 'dial',
  onJumpToQuestion,
  onSubmitClick,
  confirmSubmit = false,
  submitting = false,
  compact = false,
}: LargeVisualCountdownCardProps) {
  const isUntimed = totalMinutes <= 0;
  const urgency = getTimerUrgency(totalMinutes, secondsLeft);
  const style = URGENCY_STYLES[urgency];
  const totalSeconds = Math.max(1, totalMinutes * 60);
  const remainingRatio = isUntimed ? 1 : Math.max(0, Math.min(1, secondsLeft / totalSeconds));
  const remainingPercent = Math.round(remainingRatio * 100);
  const answeredPercent = totalQuestions > 0 ? Math.round((answeredCount / totalQuestions) * 100) : 0;
  const flaggedCount = flaggedQuestions.filter(Boolean).length;

  const clock = splitClockParts(isUntimed ? elapsedSeconds : secondsLeft);

  const dialSize = compact ? 116 : 164;
  const center = dialSize / 2;
  const strokeWidth = compact ? 8 : 10;
  const radius = center - strokeWidth - 6;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = isUntimed ? 0 : circumference * (1 - remainingRatio);

  const tickMarks = Array.from({ length: 12 }, (_, idx) => {
    const angle = (idx * 30 - 90) * (Math.PI / 180);
    const outerR = radius - strokeWidth / 2 - 4;
    const innerR = outerR - (idx % 3 === 0 ? 6 : 3.5);
    return {
      x1: center + innerR * Math.cos(angle),
      y1: center + innerR * Math.sin(angle),
      x2: center + outerR * Math.cos(angle),
      y2: center + outerR * Math.sin(angle),
      major: idx % 3 === 0,
    };
  });

  // Compact mobile/tablet hero overview card (hidden when user picks 'minimal' since sticky bar is enough)
  if (compact) {
    if (timerStyle === 'minimal') return null;

    if (timerStyle === 'digital') {
      const units = clock.hasHours
        ? [
            { val: String(clock.hours).padStart(2, '0'), lbl: 'Giờ' },
            { val: String(clock.minutes).padStart(2, '0'), lbl: 'Phút' },
            { val: String(clock.seconds).padStart(2, '0'), lbl: 'Giây' },
          ]
        : [
            { val: String(clock.minutes).padStart(2, '0'), lbl: 'Phút' },
            { val: String(clock.seconds).padStart(2, '0'), lbl: 'Giây' },
          ];
      return (
        <div className={`rounded-xl border p-4 space-y-3 transition-colors ${style.surfaceBg} ${style.surfaceBorder}`}>
          <div className="flex items-center justify-between gap-2">
            <span className={`inline-flex items-center gap-1.5 text-xs font-bold ${style.text}`}>
              <UrgencyIcon urgency={urgency} className="w-4 h-4 shrink-0" />
              <span>{style.label}</span>
            </span>
            <span className="text-xs font-mono font-semibold text-[var(--muted)] tabular-nums">
              {isUntimed ? 'Tự do' : `${remainingPercent}%`}
            </span>
          </div>
          <div className={`grid gap-2 ${clock.hasHours ? 'grid-cols-3' : 'grid-cols-2'}`}>
            {units.map((u) => (
              <div key={u.lbl} className={`rounded-lg py-2.5 text-center ${style.tileBg}`}>
                <div className={`font-mono text-3xl font-extrabold tabular-nums leading-none ${style.text}`}>
                  {u.val}
                </div>
                <div className="text-[11px] font-semibold text-[var(--muted)] mt-1">{u.lbl}</div>
              </div>
            ))}
          </div>
        </div>
      );
    }

    return (
      <div
        className={`rounded-xl border p-4 transition-colors ${style.surfaceBg} ${style.surfaceBorder}`}
      >
        <div className="flex items-center gap-4">
          <div className="relative shrink-0" style={{ width: dialSize, height: dialSize }}>
            <svg
              width={dialSize}
              height={dialSize}
              viewBox={`0 0 ${dialSize} ${dialSize}`}
              aria-hidden="true"
              className="block"
            >
              <circle
                cx={center}
                cy={center}
                r={radius}
                fill="none"
                strokeWidth={strokeWidth}
                className="stroke-black/10 dark:stroke-white/10"
              />
              {tickMarks.map((t, i) => (
                <line
                  key={i}
                  x1={t.x1}
                  y1={t.y1}
                  x2={t.x2}
                  y2={t.y2}
                  strokeWidth={t.major ? 1.8 : 1}
                  strokeLinecap="round"
                  className="stroke-black/20 dark:stroke-white/20"
                />
              ))}
              <circle
                cx={center}
                cy={center}
                r={radius}
                fill="none"
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
                transform={`rotate(-90 ${center} ${center})`}
                className={`${style.ringStroke} transition-[stroke-dashoffset] duration-500 ease-out`}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-2">
              <span className={`font-mono text-lg font-extrabold tabular-nums leading-none ${style.text}`}>
                {isUntimed ? 'Tự do' : `${remainingPercent}%`}
              </span>
              <span className="text-[10px] font-medium text-[var(--muted)] mt-1">
                {isUntimed ? 'không giới hạn' : 'thời gian'}
              </span>
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className={`inline-flex items-center gap-1.5 text-xs font-bold ${style.text}`}>
              <UrgencyIcon urgency={urgency} className="w-4 h-4 shrink-0" />
              <span>{style.label}</span>
            </div>

            <div className={`font-mono text-3xl sm:text-4xl font-extrabold tabular-nums tracking-tight leading-none ${style.text}`}>
              {clock.formatted}
            </div>

            <div className="text-xs text-[var(--muted)] tabular-nums">
              {isUntimed
                ? 'Thời gian đã làm bài'
                : `Tổng thời gian ${totalMinutes} phút · Đã làm ${answeredCount}/${totalQuestions} câu`}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Desktop sticky examination panel
  const digitalUnits = clock.hasHours
    ? [
        { val: String(clock.hours).padStart(2, '0'), lbl: 'Giờ' },
        { val: String(clock.minutes).padStart(2, '0'), lbl: 'Phút' },
        { val: String(clock.seconds).padStart(2, '0'), lbl: 'Giây' },
      ]
    : [
        { val: String(clock.minutes).padStart(2, '0'), lbl: 'Phút' },
        { val: String(clock.seconds).padStart(2, '0'), lbl: 'Giây' },
      ];

  return (
    <div className="space-y-4">
      {/* Primary Countdown Clock Card */}
      <div
        className={`rounded-xl border p-4 sm:p-5 space-y-4 transition-colors ${style.surfaceBg} ${style.surfaceBorder}`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-[var(--muted)]">
            {isUntimed ? 'Thời gian đã làm' : 'Thời gian còn lại'}
          </span>
          <span className={`inline-flex items-center gap-1 text-xs font-bold ${style.text}`}>
            <UrgencyIcon urgency={urgency} className="w-3.5 h-3.5 shrink-0" />
            <span>{isUntimed ? 'Tự do' : `${remainingPercent}%`}</span>
          </span>
        </div>

        {timerStyle === 'minimal' ? (
          <div
            className="space-y-2.5"
            role="timer"
            aria-live={urgency === 'critical' ? 'assertive' : 'off'}
          >
            <div className={`font-mono text-3xl font-extrabold tabular-nums tracking-tight leading-none ${style.text}`}>
              {clock.formatted}
            </div>
            {!isUntimed && (
              <div className="h-1.5 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden" aria-hidden="true">
                <div
                  className={`h-full w-full origin-left rounded-full transition-transform duration-500 ease-out ${style.barFill}`}
                  style={{ transform: `scaleX(${remainingRatio})` }}
                />
              </div>
            )}
            <div className={`text-xs font-semibold ${style.text}`}>{style.label}</div>
          </div>
        ) : timerStyle === 'digital' ? (
          <div className="space-y-3" role="timer" aria-live={urgency === 'critical' ? 'assertive' : 'off'}>
            <div className={`grid gap-2 ${clock.hasHours ? 'grid-cols-3' : 'grid-cols-2'}`}>
              {digitalUnits.map((u) => (
                <div key={u.lbl} className={`rounded-xl py-3 text-center ${style.tileBg}`}>
                  <div className={`font-mono text-3xl font-extrabold tabular-nums leading-none ${style.text}`}>
                    {u.val}
                  </div>
                  <div className="text-[11px] font-semibold text-[var(--muted)] mt-1.5">
                    {u.lbl}
                  </div>
                </div>
              ))}
            </div>
            {!isUntimed && (
              <div className="h-2 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden" aria-hidden="true">
                <div
                  className={`h-full w-full origin-left rounded-full transition-transform duration-500 ease-out ${style.barFill}`}
                  style={{ transform: `scaleX(${remainingRatio})` }}
                />
              </div>
            )}
            <div className={`text-xs font-semibold text-center ${style.text}`}>{style.label}</div>
            {!isUntimed && (
              <div className="text-[11px] text-center text-[var(--muted)] tabular-nums">
                Tổng thời gian làm bài: {totalMinutes} phút
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Dial Style */}
            <div className="flex flex-col items-center">
              <div className="relative" style={{ width: dialSize, height: dialSize }}>
                <svg
                  width={dialSize}
                  height={dialSize}
                  viewBox={`0 0 ${dialSize} ${dialSize}`}
                  aria-hidden="true"
                  className="block"
                >
                  <circle
                    cx={center}
                    cy={center}
                    r={radius}
                    fill="none"
                    strokeWidth={strokeWidth}
                    className="stroke-black/10 dark:stroke-white/10"
                  />
                  {tickMarks.map((t, i) => (
                    <line
                      key={i}
                      x1={t.x1}
                      y1={t.y1}
                      x2={t.x2}
                      y2={t.y2}
                      strokeWidth={t.major ? 2 : 1.1}
                      strokeLinecap="round"
                      className="stroke-black/20 dark:stroke-white/20"
                    />
                  ))}
                  <circle
                    cx={center}
                    cy={center}
                    r={radius}
                    fill="none"
                    strokeWidth={strokeWidth}
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={dashOffset}
                    transform={`rotate(-90 ${center} ${center})`}
                    className={`${style.ringStroke} transition-[stroke-dashoffset] duration-500 ease-out`}
                  />
                </svg>

                <div
                  className="absolute inset-0 flex flex-col items-center justify-center text-center px-3"
                  role="timer"
                  aria-live={urgency === 'critical' ? 'assertive' : 'off'}
                  aria-label={
                    isUntimed
                      ? `Thời gian đã làm ${clock.formatted}`
                      : `Thời gian còn lại ${clock.formatted}`
                  }
                >
                  <span
                    className={`font-mono font-extrabold tabular-nums tracking-tight leading-none ${
                      clock.hasHours ? 'text-[26px]' : 'text-[34px]'
                    } ${style.text}`}
                  >
                    {clock.formatted}
                  </span>
                  <span className="text-[11px] font-semibold text-[var(--muted)] mt-1.5 tabular-nums">
                    {clock.hasHours ? 'Giờ : Phút : Giây' : 'Phút : Giây'}
                  </span>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              {!isUntimed && (
                <div
                  className="h-2 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden"
                  aria-hidden="true"
                >
                  <div
                    className={`h-full w-full origin-left rounded-full transition-transform duration-500 ease-out ${style.barFill}`}
                    style={{ transform: `scaleX(${remainingRatio})` }}
                  />
                </div>
              )}
              <div className={`text-xs font-semibold text-center ${style.text}`}>
                {style.label}
              </div>
              {!isUntimed && (
                <div className="text-[11px] text-center text-[var(--muted)] tabular-nums">
                  Tổng thời gian làm bài: {totalMinutes} phút
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Question Progress & Quick Jump Card */}
      <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-4 space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs font-bold text-[var(--ink)]">
            Tiến độ làm bài
          </span>
          <span className="font-mono text-xs font-bold tabular-nums text-[var(--accent)]">
            {answeredCount}/{totalQuestions} ({answeredPercent}%)
          </span>
        </div>

        <div
          className="h-1.5 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden"
          aria-hidden="true"
        >
          <div
            className="h-full w-full origin-left rounded-full bg-[var(--accent)] transition-transform duration-300 ease-out"
            style={{ transform: `scaleX(${totalQuestions > 0 ? answeredCount / totalQuestions : 0})` }}
          />
        </div>

        {flaggedCount > 0 && (
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#b45309] dark:text-[#fbbf24] tabular-nums">
            <Flag className="w-3 h-3 shrink-0" />
            <span>Đã đánh dấu xem lại: {flaggedCount} câu</span>
          </div>
        )}

        {answeredFlags.length > 0 && onJumpToQuestion && (
          <div className="grid grid-cols-5 gap-1.5 max-h-52 overflow-y-auto pr-0.5 pt-1">
            {answeredFlags.map((done, idx) => {
              const isFlagged = Boolean(flaggedQuestions[idx]);
              const isActive = activeQuestionIndex === idx;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onJumpToQuestion(idx)}
                  title={`Câu ${idx + 1}: ${done ? 'Đã trả lời' : 'Chưa làm'}${isFlagged ? ' · Đánh dấu xem lại' : ''}`}
                  className={`relative h-8 rounded-md border font-mono text-xs font-bold tabular-nums transition-colors cursor-pointer ${
                    isActive ? 'ring-2 ring-[var(--chalk)] ring-offset-1 dark:ring-offset-[#18221e]' : ''
                  } ${
                    done
                      ? 'bg-[var(--board)] text-white border-[var(--board)]'
                      : isFlagged
                        ? 'bg-[#fffbeb] dark:bg-[#2a2110] text-[#b45309] dark:text-[#fbbf24] border-[#f59e0b]'
                        : 'bg-[var(--canvas-bg)] text-[var(--muted)] border-[var(--card-border)] hover:border-[var(--accent)]'
                  }`}
                >
                  {idx + 1}
                  {isFlagged && (
                    <span
                      aria-hidden="true"
                      className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-[#f59e0b]"
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {onSubmitClick && (
          <button
            type="button"
            disabled={submitting}
            onClick={onSubmitClick}
            className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
              confirmSubmit
                ? 'bg-[#f2c14e] text-[#17231e] hover:bg-[#e5b33d]'
                : 'bg-[var(--board)] text-white hover:bg-[var(--board-hover)]'
            }`}
          >
            <Send className="w-4 h-4 shrink-0" />
            <span>
              {submitting
                ? 'Đang nộp bài...'
                : confirmSubmit
                  ? 'Bấm lại để xác nhận'
                  : 'Nộp bài'}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
