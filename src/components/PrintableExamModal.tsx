import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Columns2,
  FileText,
  Printer,
  Rows2,
  X,
} from 'lucide-react';
import {
  formatExamMinutes,
  type StudentQuestion,
} from '../types/exam';
import { CHOICE_LETTERS, gradeQuestionPart } from '../lib/mathParser';
import { MathContent } from './MathContent';

export type PrintLayoutMode =
  | 'exam_only'
  | 'exam_with_key'
  | 'full_solutions'
  | 'student_graded';

export type PrintFontScale = 'compact' | 'standard' | 'large';

export interface PrintableExamModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  school?: string;
  cls?: string;
  code?: string;
  minutes?: number;
  questions: StudentQuestion[];
  answerKeys?: string[];
  solutions?: string[];
  /** Optional student submission data (for Student review or Teacher graded detail view) */
  studentAnswers?: string[];
  studentName?: string;
  studentClass?: string;
  score?: number | null;
  submittedAtLabel?: string;
  attemptLabel?: string;
  /** Permission flags (e.g. hide answers/solutions when printing from restricted student review) */
  allowAnswers?: boolean;
  allowSolutions?: boolean;
  allowCorrectWrong?: boolean;
  defaultMode?: PrintLayoutMode;
}

const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV'] as const;

const SECTION_TITLES: Record<'mc' | 'tf' | 'sa' | 'tl', string> = {
  mc: 'CÂU TRẮC NGHIỆM NHIỀU PHƯƠNG ÁN LỰA CHỌN',
  tf: 'CÂU TRẮC NGHIỆM ĐÚNG SAI',
  sa: 'CÂU TRẮC NGHIỆM TRẢ LỜI NGẮN',
  tl: 'TỰ LUẬN',
};

const SECTION_HINTS: Record<'mc' | 'tf' | 'sa' | 'tl', string> = {
  mc: 'Mỗi câu hỏi thí sinh chỉ chọn một phương án.',
  tf: 'Trong mỗi ý a), b), c), d) ở mỗi câu, thí sinh chọn đúng hoặc sai.',
  sa: 'Thí sinh điền đáp số vào phiếu trả lời.',
  tl: 'Thí sinh trình bày lời giải chi tiết.',
};

export function PrintableExamModal({
  open,
  onClose,
  title,
  school = '',
  cls = '',
  code = '',
  minutes = 0,
  questions,
  answerKeys = [],
  solutions = [],
  studentAnswers,
  studentName = '',
  studentClass = '',
  score = null,
  submittedAtLabel = '',
  attemptLabel = '',
  allowAnswers = true,
  allowSolutions = true,
  allowCorrectWrong = true,
  defaultMode,
}: PrintableExamModalProps) {
  const hasStudentData = Boolean(studentAnswers && studentAnswers.length > 0);
  const hasAnyAnswerKeys = useMemo(
    () => answerKeys.some((a) => String(a || '').trim().length > 0),
    [answerKeys],
  );
  const hasAnySolutions = useMemo(
    () => solutions.some((s) => String(s || '').trim().length > 0),
    [solutions],
  );

  const initialMode: PrintLayoutMode =
    defaultMode ||
    (hasStudentData
      ? 'student_graded'
      : allowAnswers && hasAnyAnswerKeys
        ? 'exam_only'
        : 'exam_only');

  const [printMode, setPrintMode] = useState<PrintLayoutMode>(initialMode);
  const [mcColumns, setMcColumns] = useState<1 | 2>(2);
  const [fontScale, setFontScale] = useState<PrintFontScale>('standard');
  const [showStudentBox, setShowStudentBox] = useState(true);
  const [pageBreakBeforeKey, setPageBreakBeforeKey] = useState(true);
  const [showWritingLines, setShowWritingLines] = useState(true);

  useEffect(() => {
    if (!open) return;
    setPrintMode(
      defaultMode || (hasStudentData ? 'student_graded' : 'exam_only'),
    );
  }, [open, defaultMode, hasStudentData]);

  // Toggle body class so @media print hides #root cleanly and prints ONLY the portal A4 sheet
  useEffect(() => {
    if (!open) return;
    document.body.classList.add('has-print-sheet');
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.classList.remove('has-print-sheet');
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  const sections = useMemo(() => {
    const out: Array<{
      type: 'mc' | 'tf' | 'sa' | 'tl';
      roman: string;
      items: Array<{ q: StudentQuestion; idx: number }>;
    }> = [];
    for (const type of ['mc', 'tf', 'sa', 'tl'] as const) {
      const items = questions
        .map((q, idx) => ({ q, idx }))
        .filter((entry) => entry.q.type === type);
      if (items.length > 0) {
        out.push({
          type,
          roman: ROMAN_NUMERALS[out.length] || String(out.length + 1),
          items,
        });
      }
    }
    return out;
  }, [questions]);

  if (!open || typeof document === 'undefined') return null;

  const isGradedMode = printMode === 'student_graded' && hasStudentData;
  const showInlineKey =
    (printMode === 'full_solutions' && allowAnswers && hasAnyAnswerKeys) ||
    (isGradedMode && allowAnswers && hasAnyAnswerKeys);
  const showSolutionsInline =
    ((printMode === 'full_solutions' && allowSolutions) ||
      (isGradedMode && allowSolutions)) &&
    hasAnySolutions;
  const showKeyTableAtEnd =
    printMode === 'exam_with_key' && allowAnswers && hasAnyAnswerKeys;

  const fontSizeClass =
    fontScale === 'compact'
      ? 'text-[10.5pt] leading-[1.45]'
      : fontScale === 'large'
        ? 'text-[13pt] leading-[1.55]'
        : 'text-[11.5pt] leading-[1.5]';

  const handlePrint = () => {
    window.print();
  };

  return createPortal(
    <div
      className="print-sheet-portal fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Định dạng in ấn: ${title}`}
      onClick={onClose}
    >
      <div
        className="print-sheet-frame w-full max-w-5xl max-h-[94vh] bg-[#e9eeeb] dark:bg-[#141d19] border border-[var(--card-border)] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Toolbar (completely hidden when printing) */}
        <div className="no-print bg-[var(--card-bg)] border-b border-[var(--card-border)] px-4 sm:px-6 py-3.5 space-y-3 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)] text-[var(--accent)] flex items-center justify-center shrink-0">
                <Printer className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-bold text-[var(--ink)] truncate">
                  Xem trước bản in chuẩn giấy A4 / Xuất PDF
                </h2>
                <p className="text-xs text-[var(--muted)] truncate">
                  Ẩn toàn bộ thanh công cụ · Nền trắng chữ đen sắc nét · Trong hộp thoại in hãy chọn &ldquo;Lưu dưới dạng PDF&rdquo;
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handlePrint}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--board)] hover:bg-[var(--board-hover)] text-white text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>In ngay / Lưu PDF</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Đóng bản xem trước in"
                className="p-2 rounded-lg border border-[var(--card-border)] text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--canvas-bg)] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Paper Layout Options */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[var(--card-border)]/70 text-xs">
            {/* Print Content Mode */}
            <div
              className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--canvas-bg)] border border-[var(--card-border)]"
              role="group"
              aria-label="Nội dung trang in"
            >
              {hasStudentData && (
                <button
                  type="button"
                  onClick={() => setPrintMode('student_graded')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    printMode === 'student_graded'
                      ? 'bg-[var(--board)] text-white'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Bài làm học sinh
                </button>
              )}
              <button
                type="button"
                onClick={() => setPrintMode('exam_only')}
                className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  printMode === 'exam_only'
                    ? 'bg-[var(--board)] text-white'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                Đề thi (phát HS)
              </button>
              {allowAnswers && hasAnyAnswerKeys && (
                <button
                  type="button"
                  onClick={() => setPrintMode('exam_with_key')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    printMode === 'exam_with_key'
                      ? 'bg-[var(--board)] text-white'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Đề + Bảng đáp án
                </button>
              )}
              {allowAnswers && hasAnyAnswerKeys && (
                <button
                  type="button"
                  onClick={() => setPrintMode('full_solutions')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    printMode === 'full_solutions'
                      ? 'bg-[var(--board)] text-white'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  Đáp án &amp; Lời giải
                </button>
              )}
            </div>

            {/* Paper Typography & Columns */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] p-0.5">
                <button
                  type="button"
                  onClick={() => setMcColumns(1)}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-semibold cursor-pointer ${
                    mcColumns === 1
                      ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                      : 'text-[var(--muted)]'
                  }`}
                >
                  <Rows2 className="w-3.5 h-3.5" />
                  <span>1 cột</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMcColumns(2)}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-semibold cursor-pointer ${
                    mcColumns === 2
                      ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                      : 'text-[var(--muted)]'
                  }`}
                >
                  <Columns2 className="w-3.5 h-3.5" />
                  <span>2 cột</span>
                </button>
              </div>

              <div className="inline-flex items-center rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] p-0.5">
                {(
                  [
                    { id: 'compact', label: 'Tiết kiệm' },
                    { id: 'standard', label: 'Chuẩn A4' },
                    { id: 'large', label: 'Chữ lớn' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFontScale(opt.id)}
                    className={`px-2 py-1 rounded-md font-semibold whitespace-nowrap cursor-pointer ${
                      fontScale === opt.id
                        ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                        : 'text-[var(--muted)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Paper Checkboxes */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[var(--ink)]">
            {!isGradedMode && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showStudentBox}
                  onChange={(e) => setShowStudentBox(e.target.checked)}
                  className="w-3.5 h-3.5 accent-[var(--board)] rounded cursor-pointer"
                />
                <span>Hiện khung Họ tên / Lớp / SBD / Điểm</span>
              </label>
            )}
            {printMode === 'exam_with_key' && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={pageBreakBeforeKey}
                  onChange={(e) => setPageBreakBeforeKey(e.target.checked)}
                  className="w-3.5 h-3.5 accent-[var(--board)] rounded cursor-pointer"
                />
                <span>Tách Bảng đáp án sang trang riêng</span>
              </label>
            )}
            {printMode === 'exam_only' && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showWritingLines}
                  onChange={(e) => setShowWritingLines(e.target.checked)}
                  className="w-3.5 h-3.5 accent-[var(--board)] rounded cursor-pointer"
                />
                <span>Chừa ô / dòng kẻ cho câu Trả lời ngắn &amp; Tự luận</span>
              </label>
            )}
          </div>
        </div>

        {/* Scrollable A4 Paper Preview */}
        <div className="print-sheet-scroll flex-1 overflow-y-auto p-3 sm:p-6">
          <div
            className={`print-paper-page max-w-[210mm] mx-auto bg-white text-[#111111] border border-[#d4dbd7] shadow-lg rounded-sm px-6 py-7 sm:px-[16mm] sm:py-[14mm] ${fontSizeClass}`}
          >
            {/* Formal Vietnamese Exam Paper Header */}
            <header className="border-b-2 border-[#111111] pb-3.5 mb-5">
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_1.15fr] gap-3 items-start">
                <div className="text-center space-y-0.5">
                  <div className="text-[0.88em] font-bold uppercase tracking-wide">
                    {school.trim() || 'TRƯỜNG THPT · PHÒNG THI TOÁN ONLINE'}
                  </div>
                  <div className="text-[0.82em] text-[#4b5563]">
                    {cls.trim() ? `Khối / Lớp: ${cls.trim()}` : 'Đề kiểm tra kiến thức Toán'}
                  </div>
                  <div className="w-24 h-px bg-[#111111] mx-auto mt-1.5" />
                </div>

                <div className="text-center space-y-0.5">
                  <div className="text-[0.95em] font-extrabold uppercase">
                    {title || 'ĐỀ THI MÔN TOÁN'}
                  </div>
                  <div className="text-[0.85em] font-semibold">
                    Môn: Toán · {minutes > 0 ? `Thời gian làm bài: ${minutes} phút` : formatExamMinutes(0)}
                  </div>
                  <div className="flex items-center justify-center gap-3 text-[0.8em] font-mono pt-0.5">
                    {code && (
                      <span className="border border-[#111111] px-2 py-0.5 font-bold">
                        MÃ ĐỀ: {code.toUpperCase()}
                      </span>
                    )}
                    <span>Tổng số: {questions.length} câu</span>
                  </div>
                </div>
              </div>

              {/* Student Identity Strip on Blank Exam Paper */}
              {!isGradedMode && showStudentBox && (
                <div className="mt-3.5 pt-2.5 border-t border-dashed border-[#9ca3af] grid grid-cols-1 sm:grid-cols-[1.6fr_0.8fr_0.9fr_0.7fr] gap-2 text-[0.86em]">
                  <div>Họ và tên: ..................................................</div>
                  <div>Lớp: ................</div>
                  <div>SBD: ................</div>
                  <div>Điểm: ............</div>
                </div>
              )}

              {/* Graded Student Summary Strip */}
              {isGradedMode && (
                <div className="mt-3.5 pt-2.5 border-t border-[#9ca3af] flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[0.88em]">
                  <div className="space-x-3">
                    <span>
                      Họ và tên: <strong>{studentName || 'Học sinh'}</strong>
                    </span>
                    {studentClass && (
                      <span>
                        Lớp: <strong>{studentClass}</strong>
                      </span>
                    )}
                    {attemptLabel && <span>{attemptLabel}</span>}
                    {submittedAtLabel && (
                      <span className="text-[#4b5563]">({submittedAtLabel})</span>
                    )}
                  </div>
                  {score !== null && typeof score === 'number' && (
                    <div className="font-mono font-bold border border-[#111111] px-2.5 py-0.5">
                      ĐIỂM: {score.toFixed(2)} / 10
                    </div>
                  )}
                </div>
              )}
            </header>

            {/* Questions Body */}
            <div className="space-y-5">
              {questions.length === 0 ? (
                <div className="py-12 text-center text-[#4b5563]">
                  <FileText className="w-8 h-8 mx-auto mb-2 opacity-50" />
                  <p>Chưa có câu hỏi nào để định dạng trang in.</p>
                </div>
              ) : (
                sections.map((sec) => (
                  <section key={sec.type} className="space-y-3">
                    <div className="print-section-head border-b border-[#9ca3af] pb-1">
                      <h3 className="font-bold text-[0.95em] uppercase tracking-tight">
                        PHẦN {sec.roman}. {SECTION_TITLES[sec.type]}
                      </h3>
                      <p className="text-[0.8em] italic text-[#4b5563]">
                        {SECTION_HINTS[sec.type]}
                      </p>
                    </div>

                    <div className="space-y-3.5">
                      {sec.items.map(({ q, idx }) => {
                        const keyVal = answerKeys[idx] ?? '';
                        const stuVal = studentAnswers?.[idx] ?? '';
                        const solText = (solutions[idx] ?? '').trim();
                        const [earned, maxPts] = isGradedMode
                          ? gradeQuestionPart(q, keyVal, stuVal)
                          : [0, 0];

                        return (
                          <article
                            key={idx}
                            className="print-avoid-break pb-2.5 border-b border-dotted border-[#e5e7eb] last:border-b-0 space-y-2"
                          >
                            {/* Question Stem */}
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex-1 min-w-0">
                                <span className="font-bold mr-1.5">Câu {idx + 1}.</span>
                                <span className="inline">
                                  <MathContent source={q.t} className="inline [&>p]:inline" />
                                </span>
                              </div>
                              {isGradedMode && allowCorrectWrong && maxPts > 0 && (
                                <span className="shrink-0 font-mono text-[0.82em] font-bold border border-[#9ca3af] px-1.5 py-0.5 rounded-xs tabular-nums">
                                  {earned === maxPts ? '✓ ' : '✗ '}
                                  {earned}/{maxPts}đ
                                </span>
                              )}
                            </div>

                            {/* Multiple Choice Options */}
                            {q.type === 'mc' && (
                              <div
                                className={
                                  mcColumns === 2
                                    ? 'grid grid-cols-2 gap-x-5 gap-y-1.5 pl-3'
                                    : 'space-y-1 pl-3'
                                }
                              >
                                {q.o.map((opt, k) => {
                                  const letter = CHOICE_LETTERS[k];
                                  const isKey = Boolean(keyVal) && keyVal === letter;
                                  const isPicked = isGradedMode && stuVal === letter;
                                  const highlightKey = showInlineKey && isKey;

                                  return (
                                    <div
                                      key={letter}
                                      className={`flex items-start gap-1.5 px-1.5 py-0.5 rounded-xs ${
                                        highlightKey
                                          ? 'font-bold underline decoration-2 underline-offset-2 bg-[#f3f4f6]'
                                          : isPicked
                                            ? 'bg-[#f3f4f6]'
                                            : ''
                                      }`}
                                    >
                                      <span className="font-bold shrink-0">
                                        {isPicked ? `[${letter}]` : `${letter}.`}
                                      </span>
                                      <div className="min-w-0 flex-1">
                                        <MathContent source={opt} className="[&>p]:inline" />
                                      </div>
                                      {highlightKey && (
                                        <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {/* True / False Statements */}
                            {q.type === 'tf' && (
                              <div className="space-y-1.5 pl-3">
                                {q.o.map((opt, k) => {
                                  const subLetter = 'abcd'[k];
                                  const keyChar =
                                    keyVal[k] === 'D' || keyVal[k] === 'S' ? keyVal[k] : '';
                                  const stuChar =
                                    stuVal[k] === 'D' || stuVal[k] === 'S' ? stuVal[k] : '';

                                  return (
                                    <div
                                      key={subLetter}
                                      className="flex items-start justify-between gap-3"
                                    >
                                      <div className="flex items-start gap-1.5 min-w-0 flex-1">
                                        <span className="font-semibold shrink-0">
                                          {subLetter})
                                        </span>
                                        <div className="min-w-0 flex-1">
                                          <MathContent source={opt} className="[&>p]:inline" />
                                        </div>
                                      </div>
                                      <div className="shrink-0 text-[0.85em] font-mono whitespace-nowrap">
                                        {isGradedMode ? (
                                          <span>
                                            Chọn:{' '}
                                            <strong>
                                              {stuChar === 'D'
                                                ? 'Đúng'
                                                : stuChar === 'S'
                                                  ? 'Sai'
                                                  : '—'}
                                            </strong>
                                            {showInlineKey && keyChar && (
                                              <span className="ml-1.5 text-[#4b5563]">
                                                (ĐA: {keyChar === 'D' ? 'Đ' : 'S'})
                                              </span>
                                            )}
                                          </span>
                                        ) : showInlineKey && keyChar ? (
                                          <span className="font-bold border border-[#111111] px-1.5 py-0.5">
                                            {keyChar === 'D' ? 'Đúng' : 'Sai'}
                                          </span>
                                        ) : (
                                          <span className="text-[#4b5563]">[ ] Đ · [ ] S</span>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {/* Short Answer */}
                            {q.type === 'sa' && (
                              <div className="pl-3 pt-0.5 text-[0.9em]">
                                {isGradedMode ? (
                                  <div className="flex flex-wrap gap-x-5">
                                    <span>
                                      Bài làm:{' '}
                                      <strong className="font-mono">
                                        {stuVal || '(bỏ trống)'}
                                      </strong>
                                    </span>
                                    {showInlineKey && keyVal && (
                                      <span>
                                        Đáp án đúng:{' '}
                                        <strong className="font-mono">{keyVal}</strong>
                                      </span>
                                    )}
                                  </div>
                                ) : showInlineKey && keyVal ? (
                                  <div>
                                    Đáp số đúng:{' '}
                                    <strong className="font-mono border border-[#111111] px-2 py-0.5">
                                      {keyVal}
                                    </strong>
                                  </div>
                                ) : showWritingLines ? (
                                  <div className="text-[#4b5563] pt-0.5">
                                    Đáp số: ....................................................
                                  </div>
                                ) : null}
                              </div>
                            )}

                            {/* Essay writing space on paper */}
                            {q.type === 'tl' && !isGradedMode && !showSolutionsInline && showWritingLines && (
                              <div className="pl-3 pt-1 space-y-3 text-[#9ca3af]">
                                <div className="border-b border-dotted border-[#9ca3af] h-5" />
                                <div className="border-b border-dotted border-[#9ca3af] h-5" />
                                <div className="border-b border-dotted border-[#9ca3af] h-5" />
                              </div>
                            )}

                            {/* Detailed Solution Box */}
                            {showSolutionsInline && solText && (
                              <div className="ml-3 mt-1.5 pl-3 border-l-2 border-[#111111] bg-[#f9fafb] py-1.5 pr-2 text-[0.92em]">
                                <span className="font-bold mr-1.5">Lời giải:</span>
                                <MathContent source={solText} className="[&>p]:inline" />
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  </section>
                ))
              )}
            </div>

            {/* Paper End Mark */}
            {questions.length > 0 && (
              <div className="mt-6 pt-3 border-t border-[#d1d5db] text-center text-[0.82em] font-semibold tracking-widest uppercase text-[#4b5563]">
                — HẾT —
              </div>
            )}

            {/* Compact Answer Key Table at End (when exam_with_key is chosen) */}
            {showKeyTableAtEnd && questions.length > 0 && (
              <section
                className={
                  pageBreakBeforeKey
                    ? 'print-page-break pt-2 space-y-4'
                    : 'mt-8 pt-5 border-t-2 border-[#111111] space-y-4'
                }
              >
                <div className="text-center border-b border-[#111111] pb-2">
                  <h3 className="font-bold text-[1em] uppercase">
                    BẢNG ĐÁP ÁN — {title}
                    {code ? ` (Mã đề ${code.toUpperCase()})` : ''}
                  </h3>
                </div>

                {sections.map((sec) => {
                  const hasKeysInSection = sec.items.some(({ idx }) =>
                    Boolean(String(answerKeys[idx] || '').trim()),
                  );
                  if (!hasKeysInSection) return null;

                  return (
                    <div key={`key-${sec.type}`} className="print-avoid-break space-y-1.5">
                      <h4 className="font-bold text-[0.88em]">
                        PHẦN {sec.roman}. {SECTION_TITLES[sec.type]}
                      </h4>
                      <div className="grid grid-cols-5 sm:grid-cols-6 gap-1.5 text-[0.84em] font-mono">
                        {sec.items.map(({ q, idx }) => {
                          const raw = String(answerKeys[idx] || '').trim();
                          const displayKey =
                            q.type === 'tf' && raw
                              ? raw
                                  .slice(0, 4)
                                  .split('')
                                  .map((c, i) => `${'abcd'[i]}:${c}`)
                                  .join(' ')
                              : raw || '—';

                          return (
                            <div
                              key={idx}
                              className="border border-[#9ca3af] px-2 py-1 flex items-center justify-between gap-1"
                            >
                              <span className="font-bold">C{idx + 1}</span>
                              <span className="truncate">{displayKey}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </section>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
