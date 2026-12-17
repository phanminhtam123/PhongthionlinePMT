import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCheck,
  FileWarning,
  GraduationCap,
  ImagePlus,
  Pencil,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { ExamAuditReport, ExamDraft } from '../types/exam';
import {
  hasVisualFigure,
  promptExplicitlyReferencesFigure,
} from '../lib/wordQuestionPipeline';
import { QuestionCard } from './QuestionCard';
import { QuestionImageRecreateModal } from './QuestionImageRecreateModal';

interface ExamAuditTabProps {
  draft: ExamDraft;
  audit: ExamAuditReport;
  verifiedMap: Record<number, string>;
  hasWordSource?: boolean;
  rescanningIndices?: number[];
  rescanningAll?: boolean;
  onToggleVerifyQuestion: (index: number, fingerprint: string) => void;
  onVerifyAllClean: () => void;
  onJumpToLine: (line: number) => void;
  onProceedToExport: () => void;
  onPreviewAsStudent?: () => void;
  onRescanQuestion?: (questionIndex: number) => Promise<void>;
  onRescanAllIncomplete?: (indices: number[]) => Promise<void>;
  onRecreateQuestionFromImage?: (
    questionIndex: number,
    imageDataUrl: string,
    attachImageAsFigure: boolean,
  ) => Promise<void>;
}

type AuditFilter = 'all' | 'issues' | 'unverified' | 'verified';

export function questionFingerprint(rawBlock: string | undefined, index: number): string {
  return `${index}:${rawBlock ?? ''}`;
}

export function ExamAuditTab({
  draft,
  audit,
  verifiedMap,
  hasWordSource = false,
  rescanningIndices = [],
  rescanningAll = false,
  onToggleVerifyQuestion,
  onVerifyAllClean,
  onJumpToLine,
  onProceedToExport,
  onPreviewAsStudent,
  onRescanQuestion,
  onRescanAllIncomplete,
  onRecreateQuestionFromImage,
}: ExamAuditTabProps) {
  const [filter, setFilter] = useState<AuditFilter>('all');
  const [imageModalIndex, setImageModalIndex] = useState<number | null>(null);

  const verifiedCount = useMemo(
    () =>
      audit.questions.filter((q, idx) => verifiedMap[idx] === questionFingerprint(q.rawBlock, idx))
        .length,
    [audit.questions, verifiedMap],
  );

  const allQuestionsVerified =
    audit.questions.length > 0 && verifiedCount === audit.questions.length;

  const incompleteQuestionIndices = useMemo(() => {
    const withErrors: number[] = [];
    const withWarningsOnly: number[] = [];
    audit.questions.forEach((_, idx) => {
      const qIssues = audit.issuesByQuestion[idx] || [];
      if (qIssues.length === 0) return;
      if (qIssues.some((i) => i.severity === 'error')) {
        withErrors.push(idx);
      } else {
        withWarningsOnly.push(idx);
      }
    });
    return [...withErrors, ...withWarningsOnly];
  }, [audit.questions, audit.issuesByQuestion]);

  const filteredQuestions = useMemo(() => {
    return audit.questions
      .map((q, idx) => ({
        q,
        idx,
        issues: audit.issuesByQuestion[idx] || [],
        isVerified: verifiedMap[idx] === questionFingerprint(q.rawBlock, idx),
      }))
      .filter((item) => {
        if (filter === 'issues') return item.issues.length > 0;
        if (filter === 'unverified') return !item.isVerified;
        if (filter === 'verified') return item.isVerified;
        return true;
      });
  }, [audit.questions, audit.issuesByQuestion, verifiedMap, filter]);

  const docLevelIssues = useMemo(
    () => audit.issues.filter((i) => i.questionIndex === null),
    [audit.issues],
  );

  return (
    <div className="space-y-6">
      {/* Header & Status Banner */}
      <section className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-[#e5ede8] dark:border-[#26352e] pb-5">
          <div className="space-y-1">
            <h2 className="text-xl font-bold text-[#17231e] dark:text-[#e6eee9]">
              Kiểm duyệt &amp; rà soát chi tiết trước khi xuất đề
            </h2>
            <p className="text-sm text-[#546960] dark:text-[#98aea3]">
              Đối chiếu nguyên văn từng câu giữa mã gốc nhập vào và bản hiển thị MathJax, kiểm tra đầy đủ câu dẫn, phương án, hình vẽ và quét lại ngay những câu còn thiếu.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {onRescanAllIncomplete && incompleteQuestionIndices.length > 0 && (
              <button
                type="button"
                disabled={rescanningAll || rescanningIndices.length > 0}
                onClick={() => onRescanAllIncomplete(incompleteQuestionIndices)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#b54708] dark:border-[#fec84b] bg-amber-50 dark:bg-amber-950/30 text-[#93370d] dark:text-[#fec84b] text-xs font-semibold hover:bg-amber-100/80 dark:hover:bg-amber-950/50 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`w-4 h-4 ${rescanningAll ? 'animate-spin' : ''}`} />
                <span>
                  {rescanningAll
                    ? 'Đang quét lại các câu chưa đầy đủ...'
                    : `Quét lại câu chưa đầy đủ (${incompleteQuestionIndices.length} câu)`}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={audit.questions.length === 0 || rescanningAll}
              onClick={onVerifyAllClean}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <CheckCheck className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
              <span>Xác nhận tất cả câu không lỗi</span>
            </button>

            {onPreviewAsStudent && (
              <button
                type="button"
                disabled={audit.questions.length === 0 || rescanningAll}
                onClick={onPreviewAsStudent}
                title="Xem trước bài thi với giao diện học sinh làm bài"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#edf6f1] dark:bg-[#163026] text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#e1efe7] dark:hover:bg-[#1b3a2e] disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
              >
                <GraduationCap className="w-4 h-4" />
                <span>Xem giao diện HS</span>
              </button>
            )}

            <button
              type="button"
              disabled={!audit.canExport || rescanningAll}
              onClick={onProceedToExport}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <span>Tiến hành xuất link web</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 4-KPI Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-lg border border-[#e5ede8] dark:border-[#26352e] p-4">
            <div className="text-xs text-[#546960] dark:text-[#98aea3]">Câu hỏi nhận diện</div>
            <div className="text-2xl font-bold font-mono tabular-nums mt-1">
              {audit.questions.length}
            </div>
          </div>

          <div className="rounded-lg border border-[#e5ede8] dark:border-[#26352e] p-4">
            <div className="text-xs text-[#546960] dark:text-[#98aea3]">Lỗi nghiêm trọng</div>
            <div
              className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
                audit.errors.length > 0
                  ? 'text-[#b42318] dark:text-[#fda29b]'
                  : 'text-[#0f6b4b] dark:text-[#7ee0b8]'
              }`}
            >
              {audit.errors.length}
            </div>
          </div>

          <div className="rounded-lg border border-[#e5ede8] dark:border-[#26352e] p-4">
            <div className="text-xs text-[#546960] dark:text-[#98aea3]">Cảnh báo cần rà soát</div>
            <div
              className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
                audit.warnings.length > 0
                  ? 'text-[#b54708] dark:text-[#fec84b]'
                  : 'text-[#0f6b4b] dark:text-[#7ee0b8]'
              }`}
            >
              {audit.warnings.length}
            </div>
          </div>

          <div className="rounded-lg border border-[#e5ede8] dark:border-[#26352e] p-4">
            <div className="text-xs text-[#546960] dark:text-[#98aea3]">Đã đối chiếu thủ công</div>
            <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#14503c] dark:text-[#8fd3b6]">
              {verifiedCount}/{audit.questions.length}
            </div>
          </div>
        </div>

        {/* Verdict Banner */}
        <div
          className={`rounded-lg border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm ${
            !audit.canExport
              ? 'border-[#f04438]/40 bg-[#fef3f2] dark:bg-[#2b1414] text-[#912018] dark:text-[#fda29b]'
              : allQuestionsVerified && audit.warnings.length === 0
                ? 'border-[#14503c]/35 bg-[#edf6f1] dark:bg-[#142c23] text-[#14503c] dark:text-[#8fd3b6]'
                : 'border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {!audit.canExport ? (
              <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            ) : allQuestionsVerified && audit.warnings.length === 0 ? (
              <ShieldCheck className="w-5 h-5 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            )}
            <div>
              {!audit.canExport ? (
                <p>
                  <strong>Chưa đủ điều kiện xuất đề:</strong> Còn{' '}
                  <strong className="tabular-nums">{audit.errors.length}</strong> lỗi nghiêm trọng cần sửa trước khi xuất link web.
                </p>
              ) : allQuestionsVerified && audit.warnings.length === 0 ? (
                <p>
                  <strong>Đạt chuẩn kiểm duyệt:</strong> Đề “{draft.name}” không có lỗi, không bỏ sót nội dung và đã được xác nhận đầy đủ{' '}
                  <strong className="tabular-nums">{audit.questions.length}</strong> câu hỏi.
                </p>
              ) : (
                <p>
                  <strong>Không có lỗi chặn xuất đề</strong>, nhưng còn{' '}
                  <strong className="tabular-nums">{audit.warnings.length}</strong> cảnh báo và{' '}
                  <strong className="tabular-nums">{audit.questions.length - verifiedCount}</strong> câu chưa tích xác nhận đối chiếu.
                </p>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Diagnostic List (Errors + Warnings + Unparsed Segments) */}
      {(audit.issues.length > 0 || audit.unparsedSegments.length > 0) && (
        <section className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
              Danh sách lỗi &amp; cảnh báo chi tiết
            </h3>
            <span className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
              {audit.errors.length} lỗi · {audit.warnings.length} cảnh báo
            </span>
          </div>

          <div className="divide-y divide-[#e5ede8] dark:divide-[#26352e] border-t border-[#e5ede8] dark:border-[#26352e]">
            {audit.issues.map((iss) => {
              const qIdx = iss.questionIndex;
              const isRowRescanning = qIdx !== null && rescanningIndices.includes(qIdx);
              return (
                <div
                  key={iss.id}
                  className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                      <span
                        className={
                          iss.severity === 'error'
                            ? 'text-[#b42318] dark:text-[#fda29b]'
                            : 'text-[#b54708] dark:text-[#fec84b]'
                        }
                      >
                        {iss.severity === 'error' ? '[Lỗi nghiêm trọng]' : '[Cảnh báo]'}
                      </span>
                      <span className="text-[#17231e] dark:text-[#e6eee9]">{iss.title}</span>
                      <span className="text-xs font-mono font-normal text-[#546960] dark:text-[#98aea3]">
                        · Dòng {iss.line}
                        {iss.endLine && iss.endLine > iss.line ? `–${iss.endLine}` : ''}
                      </span>
                    </div>
                    <p className="text-xs text-[#546960] dark:text-[#98aea3]">{iss.detail}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {qIdx !== null && onRescanQuestion && (
                      <button
                        type="button"
                        disabled={isRowRescanning || rescanningAll}
                        onClick={() => onRescanQuestion(qIdx)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#b54708] dark:border-[#fec84b] bg-amber-50 dark:bg-amber-950/30 text-[#93370d] dark:text-[#fec84b] text-xs font-semibold hover:bg-amber-100/80 dark:hover:bg-amber-950/50 disabled:opacity-50 transition-colors whitespace-nowrap"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isRowRescanning ? 'animate-spin' : ''}`} />
                        <span>{isRowRescanning ? 'Đang quét lại...' : 'Quét lại câu'}</span>
                      </button>
                    )}

                    {qIdx !== null && onRecreateQuestionFromImage && (
                      <button
                        type="button"
                        disabled={isRowRescanning || rescanningAll}
                        onClick={() => setImageModalIndex(qIdx)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#14503c] dark:border-[#8fd3b6] text-[#14503c] dark:text-[#8fd3b6] text-xs font-semibold hover:bg-[#edf6f1] dark:hover:bg-[#163026] disabled:opacity-50 transition-colors whitespace-nowrap"
                      >
                        <ImagePlus className="w-3.5 h-3.5" />
                        <span>Dán ảnh tạo lại</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onJumpToLine(iss.line)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Sửa dòng {iss.line}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {audit.unparsedSegments.length > 0 && (
            <div className="pt-3 border-t border-[#e5ede8] dark:border-[#26352e] space-y-2">
              <div className="flex items-center gap-2 text-sm font-bold text-[#b54708] dark:text-[#fec84b]">
                <FileWarning className="w-4 h-4" />
                <span>Nội dung nhập vào đang nằm ngoài khung câu hỏi (chưa xuất hiện trong đề)</span>
              </div>
              {audit.unparsedSegments.map((seg, idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-amber-300/70 dark:border-amber-700/50 bg-[#fafcfb] dark:bg-[#121a17] p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-xs text-[#546960] dark:text-[#98aea3]">
                    <span className="font-mono">
                      Dòng {seg.startLine}–{seg.endLine}
                    </span>
                    <button
                      type="button"
                      onClick={() => onJumpToLine(seg.startLine)}
                      className="font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:underline"
                    >
                      Mở tại trình soạn thảo
                    </button>
                  </div>
                  <pre className="text-xs font-mono whitespace-pre-wrap break-words text-[#17231e] dark:text-[#e6eee9] max-h-32 overflow-y-auto">
                    {seg.content}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Compact Answer Key Cross-Check Matrix */}
      {audit.questions.length > 0 && (
        <section className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
              Bảng đối chiếu nhanh đáp án toàn đề
            </h3>
            <span className="text-xs text-[#546960] dark:text-[#98aea3]">
              Rà nhanh đáp án nhận diện so với đáp án gốc
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2">
            {audit.questions.map((q, idx) => {
              const qIssues = audit.issuesByQuestion[idx] || [];
              const hasErr = qIssues.some((i) => i.severity === 'error');
              const displayAns =
                q.type === 'tf'
                  ? q.a.replace(/D/g, 'Đ') || '—'
                  : q.type === 'tl'
                    ? 'Tự luận'
                    : q.a || 'Thiếu';
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onJumpToLine(q.startLine ?? 1)}
                  className={`text-left px-3 py-2 rounded-lg border text-xs transition-colors ${
                    hasErr
                      ? 'border-[#f04438]/60 bg-[#fef3f2] dark:bg-[#2b1414]'
                      : 'border-[#dde6e1] dark:border-[#2a3a33] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                  }`}
                >
                  <div className="text-[#546960] dark:text-[#98aea3] tabular-nums">
                    Câu {idx + 1}
                  </div>
                  <div
                    className={`font-mono font-bold mt-0.5 truncate ${
                      hasErr
                        ? 'text-[#b42318] dark:text-[#fda29b]'
                        : 'text-[#14503c] dark:text-[#8fd3b6]'
                    }`}
                  >
                    {displayAns}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Question-by-Question Side-by-Side Comparison: Raw Input vs Rendered Preview */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-[#17231e] dark:text-[#e6eee9]">
              Đối chiếu nguyên văn từng câu hỏi ({filteredQuestions.length})
            </h3>
            <p className="text-xs text-[#546960] dark:text-[#98aea3]">
              Cột trái: mã nguồn gốc nhận vào · Cột phải: bản hiển thị chính xác tới học sinh
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#eef3f0] dark:bg-[#121a17] rounded-lg w-fit">
            {(
              [
                ['all', `Tất cả (${audit.questions.length})`],
                [
                  'issues',
                  `Có lỗi/cảnh báo (${
                    audit.questions.filter((_, i) => (audit.issuesByQuestion[i]?.length ?? 0) > 0)
                      .length
                  })`,
                ],
                ['unverified', `Chưa duyệt (${audit.questions.length - verifiedCount})`],
                ['verified', `Đã duyệt (${verifiedCount})`],
              ] as Array<[AuditFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  filter === key
                    ? 'bg-white dark:bg-[#1d2b25] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                    : 'text-[#4a5d54] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredQuestions.length === 0 ? (
          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 text-sm text-[#546960] dark:text-[#98aea3]">
            Không có câu hỏi nào khớp với bộ lọc hiện tại.
          </div>
        ) : (
          <div className="space-y-5">
            {filteredQuestions.map(({ q, idx, issues, isVerified }) => {
              const fp = questionFingerprint(q.rawBlock, idx);
              const hasErr = issues.some((i) => i.severity === 'error');
              const lines = (q.rawBlock || '').split('\n');
              const startLn = q.startLine ?? 1;
              const isRescanning = rescanningIndices.includes(idx);

              const stemTextOnly = q.t
                .replace(/\\hinh\{[^}]*\}/g, '')
                .replace(/\\begin\{(?:tikzpicture|tabular)\}[\s\S]*?\\end\{(?:tikzpicture|tabular)\}/g, '')
                .trim();
              const stemOk = stemTextOnly.length >= 4;
              const filledOptions =
                q.type === 'mc' || q.type === 'tf'
                  ? q.o.filter((opt) => opt.trim().length > 0).length
                  : 0;
              const combinedVisualSource = `${q.t}\n${q.o.join('\n')}`;
              const hasFigure = hasVisualFigure(combinedVisualSource);
              const needsFigure = promptExplicitlyReferencesFigure(q.t);
              const figureMissing = needsFigure && !hasFigure;

              return (
                <div
                  key={idx}
                  className={`bg-white dark:bg-[#18221e] border rounded-xl overflow-hidden ${
                    hasErr
                      ? 'border-[#f04438]/60'
                      : isVerified
                        ? 'border-[#14503c]/50 dark:border-[#8fd3b6]/50'
                        : 'border-[#cdd9d2] dark:border-[#34463d]'
                  }`}
                >
                  {/* Card Bar */}
                  <div className="px-5 py-3 bg-[#f8faf9] dark:bg-[#131c18] border-b border-[#e5ede8] dark:border-[#26352e] flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-bold text-sm text-[#17231e] dark:text-[#e6eee9] tabular-nums">
                          Câu {idx + 1}
                        </span>
                        <span className="text-[#546960] dark:text-[#98aea3] font-mono">
                          · Dòng {startLn}–{q.endLine ?? startLn}
                        </span>
                        <span className="text-[#546960] dark:text-[#98aea3]">
                          · Đáp án nhận diện:{' '}
                          <strong className="font-mono text-[#14503c] dark:text-[#8fd3b6]">
                            {q.type === 'tf'
                              ? q.a.replace(/D/g, 'Đ') || '(thiếu)'
                              : q.type === 'tl'
                                ? 'Tự luận'
                                : q.a || '(thiếu)'}
                          </strong>
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#546960] dark:text-[#98aea3]">
                        <span
                          className={
                            stemOk
                              ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                              : 'text-[#b42318] dark:text-[#fda29b] font-semibold'
                          }
                        >
                          Câu dẫn: {stemOk ? 'Đầy đủ' : 'Thiếu'}
                        </span>
                        {(q.type === 'mc' || q.type === 'tf') && (
                          <span
                            className={
                              filledOptions === 4
                                ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                                : 'text-[#b42318] dark:text-[#fda29b] font-semibold'
                            }
                          >
                            Phương án: {filledOptions}/4
                          </span>
                        )}
                        {(hasFigure || needsFigure) && (
                          <span
                            className={
                              figureMissing
                                ? 'text-[#b42318] dark:text-[#fda29b] font-semibold'
                                : 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                            }
                          >
                            Hình/Bảng: {figureMissing ? 'Đang thiếu' : 'Có kèm theo'}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {onRescanQuestion && (
                        <button
                          type="button"
                          disabled={isRescanning || rescanningAll}
                          onClick={() => onRescanQuestion(idx)}
                          title={
                            hasWordSource
                              ? 'Quét lại chuyên sâu câu này từ dữ liệu & hình ảnh gốc của file Word'
                              : 'Quét lại chuyên sâu câu này để chuẩn hóa câu dẫn, phương án và công thức'
                          }
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${
                            hasErr || issues.length > 0
                              ? 'border border-[#b54708] dark:border-[#fec84b] bg-amber-50 dark:bg-amber-950/30 text-[#93370d] dark:text-[#fec84b] hover:bg-amber-100/80 dark:hover:bg-amber-950/50'
                              : 'border border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                          }`}
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${isRescanning ? 'animate-spin' : ''}`}
                          />
                          <span>{isRescanning ? 'Đang quét lại...' : 'Quét lại câu này'}</span>
                        </button>
                      )}

                      {onRecreateQuestionFromImage && (
                        <button
                          type="button"
                          disabled={isRescanning || rescanningAll}
                          onClick={() => setImageModalIndex(idx)}
                          title="Dán ảnh chụp câu này (Ctrl+V) hoặc chọn tệp ảnh để tạo lại chuẩn xác"
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${
                            hasErr || issues.length > 0
                              ? 'border border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#142b22] text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#dfeee6] dark:hover:bg-[#1b3a2e]'
                              : 'border border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                          }`}
                        >
                          <ImagePlus className="w-3.5 h-3.5" />
                          <span>Dán ảnh tạo lại</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isRescanning || rescanningAll}
                        onClick={() => onJumpToLine(startLn)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] disabled:opacity-50 transition-colors whitespace-nowrap"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Sửa câu này</span>
                      </button>

                      <button
                        type="button"
                        disabled={hasErr || isRescanning || rescanningAll}
                        onClick={() => onToggleVerifyQuestion(idx, fp)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-45 ${
                          isVerified
                            ? 'bg-[#14503c] text-white'
                            : 'border border-[#14503c] dark:border-[#8fd3b6] text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#edf6f1] dark:hover:bg-[#163026]'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{isVerified ? 'Đã xác nhận đúng' : 'Xác nhận đúng nội dung'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Per-question inline diagnostics */}
                  {issues.length > 0 && (
                    <div className="px-5 py-2.5 bg-[#fef9f8] dark:bg-[#241616] border-b border-[#e5ede8] dark:border-[#26352e] space-y-1">
                      {issues.map((iss) => (
                        <div key={iss.id} className="text-xs flex items-start gap-2">
                          <span
                            className={`font-semibold shrink-0 ${
                              iss.severity === 'error'
                                ? 'text-[#b42318] dark:text-[#fda29b]'
                                : 'text-[#b54708] dark:text-[#fec84b]'
                            }`}
                          >
                            {iss.severity === 'error' ? 'Lỗi:' : 'Cảnh báo:'}
                          </span>
                          <span className="text-[#17231e] dark:text-[#e6eee9]">
                            {iss.title} — {iss.detail}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* 2-Column Exact Diff View */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#e5ede8] dark:divide-[#26352e]">
                    <div className="p-4 bg-[#fafcfb] dark:bg-[#121a17] overflow-x-auto">
                      <div className="text-[11px] font-semibold text-[#546960] dark:text-[#98aea3] mb-2">
                        Nội dung gốc nhập vào (nguyên văn)
                      </div>
                      <div className="font-mono text-xs leading-relaxed">
                        {lines.map((ln, lineOffset) => (
                          <div key={lineOffset} className="flex gap-3">
                            <span className="select-none text-[#8aa095] dark:text-[#5d7368] w-7 text-right shrink-0 tabular-nums">
                              {startLn + lineOffset}
                            </span>
                            <span className="whitespace-pre-wrap break-all text-[#17231e] dark:text-[#d8e6de]">
                              {ln || ' '}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="p-4">
                      <div className="text-[11px] font-semibold text-[#546960] dark:text-[#98aea3] mb-2">
                        Bản hiển thị thực tế khi xuất đề
                      </div>
                      <QuestionCard
                        question={q}
                        index={idx}
                        mode="preview"
                        answerKey={q.a}
                        solution={q.sol}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {docLevelIssues.length > 0 && audit.questions.length === 0 && (
        <div className="text-xs text-[#546960] dark:text-[#98aea3]">
          Hãy kiểm tra mã nguồn ở tab Nội dung đề để bổ sung thẻ câu hỏi hợp lệ.
        </div>
      )}

      {onRecreateQuestionFromImage && (
        <QuestionImageRecreateModal
          open={imageModalIndex !== null}
          questionIndex={imageModalIndex ?? 0}
          issues={imageModalIndex !== null ? audit.issuesByQuestion[imageModalIndex] || [] : []}
          busy={imageModalIndex !== null && rescanningIndices.includes(imageModalIndex)}
          onClose={() => setImageModalIndex(null)}
          onSubmitImage={async (imageDataUrl, attachImageAsFigure) => {
            if (imageModalIndex === null) return;
            await onRecreateQuestionFromImage(
              imageModalIndex,
              imageDataUrl,
              attachImageAsFigure,
            );
          }}
        />
      )}
    </div>
  );
}
