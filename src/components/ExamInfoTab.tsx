import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  Download,
  ExternalLink,
  FileCheck2,
  FileUp,
  GraduationCap,
  Link2,
  Loader2,
  PencilLine,
  Repeat,
  RotateCcw,
  ShieldCheck,
  Shuffle,
  Undo2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  FIELD_LIMITS,
  describeExamResultOptions,
  detectResultPreset,
  formatMaxAttempts,
  getPresetResultOptions,
  hasAnyStudentResult,
  normalizeMaxAttempts,
  resolveExamResultOptions,
  resolveExamShuffleConfig,
  validateSolutionVideoUrl,
  type ExamAuditReport,
  type ExamDraft,
  type ExamResultOptions,
  type ExamResultPreset,
  type ExamShuffleConfig,
  type FileImportSummary,
} from '../types/exam';
import {
  extractUploadedExamFile,
  importWordAnswerKeyFile,
  slugifyFilename,
} from '../lib/webExport';
import type { WordPipelineProgress } from '../lib/wordQuestionPipeline';
import {
  DEFAULT_EXAM_SRC,
  extractCleanLatexQuestionBlocks,
  extractLatexMetadata,
  hasLatexQuestionEnvironments,
  parseLatexExam,
  parsePlainTextExam,
} from '../lib/mathParser';
import { formatExamToExTestLatex } from '../lib/exTestConverter';
import {
  formatShuffleSummaryMessage,
  hasAnyShuffleOptionEnabled,
  shuffleExamLatex,
} from '../lib/examShuffle';
import { AntiCheatConfigPanel } from './AntiCheatConfigPanel';

interface ExamInfoTabProps {
  draft: ExamDraft;
  audit: ExamAuditReport;
  lastImport: FileImportSummary | null;
  saving: boolean;
  onUpdateDraft: (patch: Partial<ExamDraft>) => void;
  onImportComplete: (summary: FileImportSummary) => void;
  onResetDraft: () => void;
  onSaveAndExport: () => Promise<void>;
  onGoToEditor: () => void;
  onGoToAudit: () => void;
  onPreviewAsStudent?: () => void;
  onBatchUploadFiles?: (files: File[]) => void;
  onNotify: (msg: string) => void;
}

export function ExamInfoTab({
  draft,
  audit,
  lastImport,
  saving,
  onUpdateDraft,
  onImportComplete,
  onResetDraft,
  onSaveAndExport,
  onGoToEditor,
  onGoToAudit,
  onPreviewAsStudent,
  onBatchUploadFiles,
  onNotify,
}: ExamInfoTabProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const multiFileInputRef = useRef<HTMLInputElement>(null);
  const answerKeyInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [importProgress, setImportProgress] = useState<WordPipelineProgress | null>(null);
  const [mergingKey, setMergingKey] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [keyMergeReport, setKeyMergeReport] = useState<string | null>(null);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [minutesText, setMinutesText] = useState<string>(String(draft.minutes ?? 0));
  const [maxAttemptsText, setMaxAttemptsText] = useState<string>(
    String(normalizeMaxAttempts(draft.maxAttempts)),
  );
  const [preShuffleSrc, setPreShuffleSrc] = useState<string | null>(null);
  const [shuffleCount, setShuffleCount] = useState(0);
  const [videoQrDataUrl, setVideoQrDataUrl] = useState('');
  const shuffleCfg = resolveExamShuffleConfig(draft);
  const updateShuffleCfg = (patch: Partial<ExamShuffleConfig>) => {
    onUpdateDraft({ shuffleOptions: { ...shuffleCfg, ...patch } });
  };

  const videoValidation = validateSolutionVideoUrl(draft.solutionVideoUrl);
  const validVideoUrl = videoValidation.ok ? videoValidation.url : '';

  useEffect(() => {
    let cancelled = false;
    if (!validVideoUrl) {
      setVideoQrDataUrl('');
      return;
    }
    QRCode.toDataURL(validVideoUrl, {
      width: 200,
      margin: 2,
      color: { dark: '#14503c', light: '#ffffff' },
    })
      .then((dataUrl) => {
        if (!cancelled) setVideoQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setVideoQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [validVideoUrl]);

  useEffect(() => {
    setMinutesText((prev) => {
      if (prev === '' && draft.minutes === 0) return '';
      return String(draft.minutes ?? 0);
    });
  }, [draft.minutes]);

  useEffect(() => {
    const normalized = normalizeMaxAttempts(draft.maxAttempts);
    setMaxAttemptsText((prev) => {
      if (prev === '' && normalized === 0) return '';
      return String(normalized);
    });
  }, [draft.maxAttempts]);

  const questions = audit.questions;
  const mcCount = questions.filter((q) => q.type === 'mc').length;
  const tfCount = questions.filter((q) => q.type === 'tf').length;
  const saCount = questions.filter((q) => q.type === 'sa').length;
  const tlCount = questions.filter((q) => q.type === 'tl').length;
  const isDefaultSample = !lastImport && draft.src.trim() === DEFAULT_EXAM_SRC.trim();

  const handleQuickShuffle = () => {
    if (questions.length === 0) {
      onNotify('Chưa có câu hỏi nào để trộn.');
      return;
    }
    if (!hasAnyShuffleOptionEnabled(shuffleCfg)) {
      onNotify('Hãy chọn ít nhất một tùy chọn trộn.');
      return;
    }
    if (preShuffleSrc === null) {
      setPreShuffleSrc(draft.src);
    }
    const res = shuffleExamLatex(draft.src, shuffleCfg);
    if (res.totalQuestions === 0) {
      onNotify('Không tìm thấy câu hỏi hợp lệ để trộn.');
      return;
    }
    onUpdateDraft({ src: res.latex });
    setShuffleCount((c) => c + 1);
    onNotify(formatShuffleSummaryMessage(res));
  };

  const handleUndoQuickShuffle = () => {
    if (preShuffleSrc === null) return;
    onUpdateDraft({ src: preShuffleSrc });
    setPreShuffleSrc(null);
    setShuffleCount(0);
    onNotify('Đã hoàn tác về thứ tự đề trước khi trộn.');
  };

  const handleFile = async (file: File) => {
    setUploading(true);
    setImportProgress(null);
    setUploadError(null);
    setKeyMergeReport(null);
    try {
      const summary = await extractUploadedExamFile(file, (progress) => {
        setImportProgress(progress);
      });
      if (summary.questionCount === 0) {
        const msg = `Không nhận diện được câu hỏi nào từ tệp "${file.name}". Hãy kiểm tra định dạng (mỗi câu bắt đầu bằng "Câu 1.", "Bài 1." hoặc \\begin{ex}) hoặc thử dán trực tiếp nội dung văn bản vào khung bên dưới.`;
        setUploadError(msg);
        onNotify(msg);
        return;
      }
      onImportComplete(summary);
      setPreShuffleSrc(null);
      setShuffleCount(0);
      const rescanNote =
        summary.autoRescannedCount && summary.autoRescannedCount > 0
          ? ` · tự động quét lại ${summary.autoRescannedCount} câu chưa đầy đủ`
          : '';
      onNotify(
        `Đã đọc ${summary.fileName}: nhận diện ${summary.questionCount} câu hỏi (${summary.detectedAnswerCount} câu có sẵn đáp án${rescanNote}). Hãy rà soát chi tiết trước khi xuất.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Không đọc được tệp. Hãy dùng .tex, .docx hoặc .pdf.';
      setUploadError(msg);
      onNotify(msg);
    } finally {
      setUploading(false);
      setImportProgress(null);
    }
  };

  const handleAnswerKeyFile = async (file: File) => {
    setMergingKey(true);
    setUploadError(null);
    setKeyMergeReport(null);
    try {
      const res = await importWordAnswerKeyFile(file, draft.src);
      if (res.totalApplied === 0) {
        const msg = `Đã đọc ${res.totalParsedKeys} đáp án trong "${res.fileName}" nhưng chưa khớp được với câu hỏi nào trong đề hiện tại. Hãy tải tệp đề thi trước rồi ghép đáp án.`;
        setUploadError(msg);
        onNotify(msg);
        return;
      }
      onUpdateDraft({ src: res.latex });
      const parts = [
        res.appliedMc > 0 ? `${res.appliedMc} câu Phần I` : '',
        res.appliedTf > 0 ? `${res.appliedTf} câu Phần II` : '',
        res.appliedSa > 0 ? `${res.appliedSa} câu Phần III` : '',
      ].filter(Boolean);
      const summaryLine = `Đã ghép tự động ${res.totalApplied} đáp án từ "${res.fileName}" (${parts.join(' · ')}).`;
      setKeyMergeReport(summaryLine);
      onNotify(summaryLine);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không đọc được tệp đáp án Word (.docx).';
      setUploadError(msg);
      onNotify(msg);
    } finally {
      setMergingKey(false);
    }
  };

  const handleParsePasted = () => {
    const cleaned = pasteText.trim();
    if (!cleaned) {
      setUploadError('Vui lòng dán nội dung đề thi vào khung trước khi bấm nhận diện.');
      return;
    }
    setUploadError(null);

    let summary: FileImportSummary;
    const detectedMeta = extractLatexMetadata(cleaned);
    const metaOpt = Object.keys(detectedMeta).length > 0 ? detectedMeta : undefined;
    if (hasLatexQuestionEnvironments(cleaned)) {
      const { cleanedLatex, hadSurplus } = extractCleanLatexQuestionBlocks(cleaned);
      const parsed = parseLatexExam(cleanedLatex);
      summary = {
        fileName: 'Nội dung dán trực tiếp (LaTeX)',
        fileType: 'tex',
        latex: cleanedLatex,
        questionCount: parsed.length,
        detectedAnswerCount: parsed.filter((q) => Boolean(q.a)).length,
        extractedImages: 0,
        extractedTables: 0,
        notes: [
          hadSurplus
            ? `Đã tự động bỏ hết phần thừa ngoài ex/bt/vd — giữ lại chính xác ${parsed.length} câu hỏi.`
            : `Nhận diện chính xác ${parsed.length} câu hỏi trong môi trường ex/bt/vd.`,
        ],
        detectedMeta: metaOpt,
      };
    } else {
      const parsed = parsePlainTextExam(cleaned);
      const exTestLatex =
        parsed.questionCount > 0 ? formatExamToExTestLatex(parsed.latex) : parsed.latex;
      summary = {
        fileName: 'Nội dung dán trực tiếp',
        fileType: 'txt',
        latex: exTestLatex,
        questionCount: parsed.questionCount,
        detectedAnswerCount: parsed.detectedAnswerCount,
        extractedImages: 0,
        extractedTables: 0,
        notes: [
          ...(parsed.questionCount > 0
            ? [`Đã chuyển đổi sang mã LaTeX gói ex_test (${parsed.questionCount} câu) và đưa vào giao diện đề.`]
            : []),
          ...parsed.notes,
        ],
        convertedToExTest: parsed.questionCount > 0,
        detectedMeta: metaOpt,
      };
    }

    if (summary.questionCount === 0) {
      setUploadError(
        'Chưa nhận diện được câu hỏi nào từ đoạn văn bản vừa dán. Hãy đảm bảo mỗi câu có đánh số (ví dụ: Câu 1., Câu 2., Bài 1., hoặc 1., 2., ...).',
      );
      return;
    }

    onImportComplete(summary);
    setPreShuffleSrc(null);
    setShuffleCount(0);
    setPasteText('');
    setShowPasteBox(false);
    onNotify(
      `Đã nhận diện ${summary.questionCount} câu hỏi (${summary.detectedAnswerCount} câu có sẵn đáp án). Hãy kiểm duyệt chi tiết.`,
    );
  };

  const handleLoadSampleExam = async () => {
    setUploading(true);
    setUploadError(null);
    try {
      const res = await fetch('/assets/aistudio/De_Cum1_Bangoc_ab74443d.txt');
      if (!res.ok) throw new Error('Không tải được tệp đề mẫu.');
      const raw = await res.text();
      const parsed = parsePlainTextExam(raw);
      const detectedMeta = extractLatexMetadata(raw);
      const summary: FileImportSummary = {
        fileName: 'De_Cum1_Bangoc.tex (Đề mẫu 22 câu)',
        fileType: 'tex',
        latex: parsed.latex,
        questionCount: parsed.questionCount,
        detectedAnswerCount: parsed.detectedAnswerCount,
        extractedImages: 0,
        extractedTables: 0,
        notes: parsed.notes,
        detectedMeta: Object.keys(detectedMeta).length > 0 ? detectedMeta : undefined,
      };
      onImportComplete(summary);
      setPreShuffleSrc(null);
      setShuffleCount(0);
      onNotify(
        `Đã nhận dạng đề mẫu: ${summary.questionCount} câu hỏi (${summary.detectedAnswerCount} câu có sẵn đáp án), đã lọc sạch phần thừa ngoài ex/bt/vd.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không tải được đề mẫu.';
      setUploadError(msg);
      onNotify(msg);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
      {/* Main Form */}
      <section className="lg:col-span-2 bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 space-y-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#e5ede8] dark:border-[#26352e] pb-4">
          <h2 className="text-xl font-bold text-[#17231e] dark:text-[#e6eee9]">
            Thiết lập thông tin kỳ thi
          </h2>
          {draft.code && (
            <span className="text-xs font-mono text-[#14503c] dark:text-[#8fd3b6]">
              Đang sửa mã đề: {draft.code}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-semibold mb-1.5" htmlFor="exam-name">
              Tên kỳ thi
            </label>
            <input
              id="exam-name"
              type="text"
              maxLength={FIELD_LIMITS.NAME_MAX}
              value={draft.name}
              onChange={(e) => onUpdateDraft({ name: e.target.value })}
              placeholder="Ví dụ: Kiểm tra 15 phút Giải tích 12"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold mb-1.5" htmlFor="exam-minutes">
              Thời gian làm bài (phút){' '}
              <span className="text-xs font-normal text-[#546960] dark:text-[#98aea3]">
                — 0 = làm tự do
              </span>
            </label>
            <input
              id="exam-minutes"
              type="text"
              inputMode="numeric"
              value={minutesText}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, '');
                if (digits === '') {
                  setMinutesText('');
                  onUpdateDraft({ minutes: 0 });
                  return;
                }
                const num = Math.min(FIELD_LIMITS.MINUTES_MAX, parseInt(digits, 10));
                setMinutesText(String(num));
                onUpdateDraft({ minutes: num });
              }}
              onBlur={() => {
                if (minutesText === '') {
                  setMinutesText('0');
                  onUpdateDraft({ minutes: 0 });
                }
              }}
              placeholder="0 (Không giới hạn thời gian)"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold mb-1.5" htmlFor="exam-school">
              Trường
            </label>
            <input
              id="exam-school"
              type="text"
              maxLength={FIELD_LIMITS.SCHOOL_MAX}
              value={draft.school}
              onChange={(e) => onUpdateDraft({ school: e.target.value })}
              placeholder="Ví dụ: THPT Chi Lăng"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold mb-1.5" htmlFor="exam-cls">
              Lớp
            </label>
            <input
              id="exam-cls"
              type="text"
              maxLength={FIELD_LIMITS.CLS_MAX}
              value={draft.cls}
              onChange={(e) => onUpdateDraft({ cls: e.target.value })}
              placeholder="Ví dụ: 12A1"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          </div>
        </div>

        {/* Allowed Attempts Configuration */}
        {(() => {
          const currentAttempts = normalizeMaxAttempts(draft.maxAttempts);
          const attemptPresets: Array<{ value: number; label: string }> = [
            { value: 0, label: 'Nhiều lần (mặc định)' },
            { value: 1, label: '1 lần' },
            { value: 2, label: '2 lần' },
            { value: 3, label: '3 lần' },
            { value: 5, label: '5 lần' },
          ];
          return (
            <div className="rounded-xl border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#131c18] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="exam-max-attempts"
                  className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9] inline-flex items-center gap-1.5"
                >
                  <Repeat className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
                  <span>Số lần làm bài cho phép của học sinh</span>
                </label>
                <span className="text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] tabular-nums">
                  {formatMaxAttempts(currentAttempts, true)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {attemptPresets.map((preset) => {
                  const active = currentAttempts === preset.value;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => {
                        setMaxAttemptsText(String(preset.value));
                        onUpdateDraft({ maxAttempts: preset.value });
                      }}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                          : 'border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
                <div className="inline-flex items-center gap-1.5 ml-auto">
                  <span className="text-xs text-[#546960] dark:text-[#98aea3] whitespace-nowrap">
                    Tùy chỉnh (0–{FIELD_LIMITS.MAX_ATTEMPTS_MAX}):
                  </span>
                  <input
                    id="exam-max-attempts"
                    type="text"
                    inputMode="numeric"
                    value={maxAttemptsText}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, '');
                      if (digits === '') {
                        setMaxAttemptsText('');
                        onUpdateDraft({ maxAttempts: 0 });
                        return;
                      }
                      const num = Math.min(FIELD_LIMITS.MAX_ATTEMPTS_MAX, parseInt(digits, 10));
                      setMaxAttemptsText(String(num));
                      onUpdateDraft({ maxAttempts: num });
                    }}
                    onBlur={() => {
                      if (maxAttemptsText === '') {
                        setMaxAttemptsText('0');
                        onUpdateDraft({ maxAttempts: 0 });
                      }
                    }}
                    placeholder="0"
                    className="w-20 px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-xs font-mono tabular-nums text-center focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
                  />
                </div>
              </div>

              <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                Nhập <strong>0</strong> để cho phép học sinh làm nhiều lần (mặc định). Hệ thống tự động lưu lịch sử điểm mỗi lần làm, nhận xét kết quả và định hướng kiến thức cần rèn luyện cho học sinh.
              </p>
            </div>
          );
        })()}

        {/* File Import & Direct Paste */}
        <div className="rounded-xl border border-dashed border-[#a6bdb1] dark:border-[#3a5247] bg-[#f8faf9] dark:bg-[#131c18] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-[#17231e] dark:text-[#e6eee9]">
                Nhập đề thi (tex/PDF/docx)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
              <button
                type="button"
                disabled={uploading || mergingKey}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-[#14503c] dark:border-[#8fd3b6] text-[#14503c] dark:text-[#8fd3b6] text-sm font-semibold hover:bg-[#edf6f1] dark:hover:bg-[#163026] transition-colors whitespace-nowrap"
              >
                <FileUp className="w-4 h-4" />
                <span>{uploading ? 'Đang nhận diện sang ex_test...' : 'Chọn tệp đề thi'}</span>
              </button>
              {onBatchUploadFiles && (
                <button
                  type="button"
                  disabled={uploading || mergingKey}
                  onClick={() => multiFileInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <Upload className="w-4 h-4" />
                  <span>Upload nhiều đề</span>
                </button>
              )}
              <button
                type="button"
                disabled={uploading || mergingKey || questions.length === 0}
                onClick={() => answerKeyInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#14503c]/60 dark:border-[#8fd3b6]/60 text-sm font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#edf6f1] dark:hover:bg-[#163026] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <FileCheck2 className="w-4 h-4" />
                <span>{mergingKey ? 'Đang đọc bảng đáp án...' : 'Ghép đáp án (.docx/.pdf)'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowPasteBox((v) => !v);
                  setUploadError(null);
                }}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
              >
                <ClipboardPaste className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
                <span>{showPasteBox ? 'Ẩn khung dán' : 'Dán đề trực tiếp'}</span>
              </button>
              <button
                type="button"
                disabled={uploading || mergingKey}
                onClick={handleLoadSampleExam}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
              >
                <span>Nạp đề mẫu (22 câu)</span>
              </button>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".tex,.docx,.pdf,.png,.jpg,.jpeg,.webp,.txt,.doc"
              className="hidden"
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                if (files.length > 1 && onBatchUploadFiles) {
                  onBatchUploadFiles(files);
                } else if (files[0]) {
                  handleFile(files[0]);
                }
                e.target.value = '';
              }}
            />
            <input
              ref={multiFileInputRef}
              type="file"
              multiple
              accept=".tex,.docx,.pdf,.png,.jpg,.jpeg,.webp,.txt,.doc"
              className="hidden"
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                if (files.length > 0 && onBatchUploadFiles) {
                  onBatchUploadFiles(files);
                }
                e.target.value = '';
              }}
            />
            <input
              ref={answerKeyInputRef}
              type="file"
              accept=".docx,.pdf,.png,.jpg,.jpeg,.webp,.doc"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleAnswerKeyFile(f);
                e.target.value = '';
              }}
            />
          </div>

          {uploading && importProgress && (
            <div className="rounded-lg border border-[#14503c]/30 dark:border-[#8fd3b6]/35 bg-[#edf6f1] dark:bg-[#142b22] px-4 py-3 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{importProgress.label}</span>
                </span>
                <span className="font-mono tabular-nums shrink-0">
                  Bước {importProgress.step}/4
                </span>
              </div>
              {typeof importProgress.total === 'number' && importProgress.total > 0 && (
                <div className="h-1.5 w-full rounded-full bg-[#d3e6dc] dark:bg-[#234337] overflow-hidden">
                  <div
                    className="h-full bg-[#14503c] dark:bg-[#8fd3b6] transition-all duration-300"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(8, Math.round(((importProgress.done ?? 0) / importProgress.total) * 100)),
                      )}%`,
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {showPasteBox && (
            <div className="pt-3 border-t border-[#dde6e1] dark:border-[#2a3a33] space-y-2.5">
              <label
                htmlFor="quick-paste-exam"
                className="block text-xs font-semibold text-[#17231e] dark:text-[#e6eee9]"
              >
                Dán toàn bộ nội dung đề thi từ Word, PDF hoặc văn bản (kèm bảng đáp án cuối đề nếu có):
              </label>
              <textarea
                id="quick-paste-exam"
                rows={7}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={`Ví dụ:\nPHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn\nCâu 1. Cho hàm số ...\nA. ...  B. ...  C. ...  D. ...\nCâu 2. ...\n...\nBẢNG ĐÁP ÁN\n1A 2C ...`}
                className="w-full p-3 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-xs font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                  {pasteText.trim()
                    ? `${pasteText.split('\n').length} dòng · ${pasteText.length.toLocaleString('vi-VN')} ký tự`
                    : 'Hỗ trợ Câu 1., Bài 1., đánh số 1. 2. 3., hoặc mã LaTeX \\begin{ex}'}
                </span>
                <button
                  type="button"
                  onClick={handleParsePasted}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] transition-colors"
                >
                  <span>Nhận diện câu hỏi ngay</span>
                </button>
              </div>
            </div>
          )}

          {uploadError && (
            <div className="rounded-lg border border-[#f04438]/40 bg-[#fef3f2] dark:bg-[#2b1414] px-3.5 py-2.5 text-xs text-[#912018] dark:text-[#fda29b] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">Chưa thay thế nội dung đề hiện tại</p>
                <p>{uploadError}</p>
              </div>
            </div>
          )}

          {keyMergeReport && (
            <div className="rounded-lg border border-[#14503c]/40 bg-[#edf6f1] dark:bg-[#142b22] px-3.5 py-2.5 text-xs text-[#0f513b] dark:text-[#8fd3b6] flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <p className="font-medium">{keyMergeReport}</p>
            </div>
          )}

          {lastImport && (
            <div className="pt-3 border-t border-[#dde6e1] dark:border-[#2a3a33] text-xs space-y-1.5">
              <div className="font-semibold text-[#14503c] dark:text-[#8fd3b6] tabular-nums">
                Tệp vừa nhập: {lastImport.fileName} · {lastImport.questionCount} câu ·{' '}
                {lastImport.detectedAnswerCount} câu có đáp án
                {lastImport.extractedImages > 0 ? ` · ${lastImport.extractedImages} ảnh` : ''}
                {lastImport.extractedTables > 0 ? ` · ${lastImport.extractedTables} bảng` : ''}
              </div>
              {lastImport.notes.map((n, i) => (
                <p key={i} className="text-[#546960] dark:text-[#98aea3]">
                  • {n}
                </p>
              ))}
            </div>
          )}
        </div>

        {(() => {
          const resultOpts = resolveExamResultOptions(draft);
          const activePreset = detectResultPreset(resultOpts);
          const solutionCount = audit.questions.filter((q) => Boolean(q.sol?.trim())).length;
          const totalCount = audit.questions.length;

          const applyResultOptions = (next: ExamResultOptions) => {
            onUpdateDraft({
              resultOptions: next,
              show: hasAnyStudentResult(next),
            });
          };

          const presets: Array<{ id: ExamResultPreset; label: string; hint: string }> = [
            { id: 'score_only', label: 'Chỉ biết điểm', hint: 'Chỉ hiện điểm /10' },
            { id: 'correct_wrong', label: 'Điểm & Đúng/sai', hint: 'Báo câu đúng/sai, ẩn đáp án' },
            { id: 'answer_key', label: 'Đúng/sai & Đáp án', hint: 'Hiện đáp án đúng từng câu' },
            { id: 'full_solution', label: 'Đầy đủ & Lời giải', hint: 'Kèm \\loigiai{...} chi tiết' },
            { id: 'hidden', label: 'Ẩn kết quả', hint: 'Giáo viên công bố sau' },
          ];

          return (
            <div className="rounded-xl border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#131c18] p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                    Tùy chọn hiển thị cho học sinh sau khi làm bài xong
                  </h3>
                  <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                    Chế độ đang chọn:{' '}
                    <strong className="text-[#14503c] dark:text-[#8fd3b6]">
                      {describeExamResultOptions(resultOpts)}
                    </strong>
                  </p>
                </div>
                {totalCount > 0 && (
                  <span className="text-[11px] font-medium text-[#546960] dark:text-[#98aea3] tabular-nums">
                    Nhận diện sẵn lời giải: {solutionCount}/{totalCount} câu
                  </span>
                )}
              </div>

              {/* Quick preset buttons */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {presets.map((p) => {
                  const isActive = activePreset === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() =>
                        applyResultOptions(
                          getPresetResultOptions(p.id, resultOpts.requireLoginForResults),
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
                    checked={resultOpts.showScore}
                    onChange={(e) =>
                      applyResultOptions({ ...resultOpts, showScore: e.target.checked })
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
                    checked={resultOpts.showCorrectWrong}
                    onChange={(e) =>
                      applyResultOptions({
                        ...resultOpts,
                        showCorrectWrong: e.target.checked,
                        ...(e.target.checked ? {} : { showAnswerKey: false }),
                      })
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
                    checked={resultOpts.showAnswerKey}
                    onChange={(e) =>
                      applyResultOptions({
                        ...resultOpts,
                        showAnswerKey: e.target.checked,
                        ...(e.target.checked ? { showCorrectWrong: true } : {}),
                      })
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
                    checked={resultOpts.showSolutions}
                    onChange={(e) =>
                      applyResultOptions({ ...resultOpts, showSolutions: e.target.checked })
                    }
                    className="mt-0.5 w-4 h-4 accent-[#14503c] rounded"
                  />
                  <span className="text-[#17231e] dark:text-[#e6eee9]">
                    <span className="font-medium">Hiển thị lời giải chi tiết</span>
                    <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                      Tự động trích từ <code className="font-mono">\loigiai&#123;...&#125;</code> trong đề (hiện có {solutionCount}/{totalCount} câu)
                    </span>
                  </span>
                </label>
              </div>

              {/* Login gate toggle */}
              <div className="pt-2.5 border-t border-[#dde6e1] dark:border-[#2a3a33]">
                <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
                  <input
                    type="checkbox"
                    checked={resultOpts.requireLoginForResults}
                    onChange={(e) =>
                      applyResultOptions({
                        ...resultOpts,
                        requireLoginForResults: e.target.checked,
                      })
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

              {/* Solution Video Link & Live QR */}
              <div className="pt-3 border-t border-[#dde6e1] dark:border-[#2a3a33] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="exam-solution-video-url"
                    className="text-sm font-semibold text-[#17231e] dark:text-[#e6eee9] inline-flex items-center gap-1.5"
                  >
                    <Video className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
                    <span>Link video bài giải sau khi nộp bài (tùy chọn)</span>
                  </label>
                  {draft.solutionVideoUrl && (
                    <button
                      type="button"
                      onClick={() => onUpdateDraft({ solutionVideoUrl: '' })}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#546960] dark:text-[#98aea3] hover:text-[#b42318] dark:hover:text-[#fda29b] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Xóa link</span>
                    </button>
                  )}
                </div>

                <input
                  id="exam-solution-video-url"
                  type="text"
                  maxLength={FIELD_LIMITS.VIDEO_URL_MAX}
                  value={draft.solutionVideoUrl || ''}
                  onChange={(e) => onUpdateDraft({ solutionVideoUrl: e.target.value })}
                  placeholder="Dán link YouTube, Google Drive, Facebook video chữa đề (VD: https://youtu.be/...)"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-sm text-[#17231e] dark:text-[#e6eee9] focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
                />

                {!videoValidation.ok && (draft.solutionVideoUrl || '').trim() ? (
                  <p className="text-xs font-medium text-[#b42318] dark:text-[#fda29b]">
                    {videoValidation.error}
                  </p>
                ) : (
                  <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                    Khi học sinh làm bài xong và nộp bài, hệ thống sẽ tự động kèm link mở video và mã QR để học sinh xem bài giải.
                  </p>
                )}

                {validVideoUrl && videoQrDataUrl && (
                  <div className="rounded-lg border border-[#dde6e1] dark:border-[#2a3a33] bg-white dark:bg-[#18221e] p-3 flex flex-wrap items-center gap-4">
                    <img
                      src={videoQrDataUrl}
                      alt="Mã QR xem trước video bài giải"
                      className="w-20 h-20 rounded-md border border-[#dde6e1] bg-white p-1 shrink-0"
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <p className="text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                        Mã QR video bài giải sẽ hiển thị cho học sinh sau khi nộp bài
                      </p>
                      <p className="text-xs font-mono text-[#546960] dark:text-[#98aea3] truncate">
                        {validVideoUrl}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <a
                          href={validVideoUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Mở thử video</span>
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            const a = document.createElement('a');
                            a.href = videoQrDataUrl;
                            a.download = `qr-video-giai-${slugifyFilename(draft.name || draft.code || 'de-thi')}.png`;
                            document.body.appendChild(a);
                            a.click();
                            document.body.removeChild(a);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>Tải mã QR</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        <AntiCheatConfigPanel
          value={draft.antiCheat}
          onChange={(nextAntiCheat) => onUpdateDraft({ antiCheat: nextAntiCheat })}
        />

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[#e5ede8] dark:border-[#26352e]">
          <button
            type="button"
            onClick={onGoToAudit}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] transition-colors"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>Kiểm duyệt &amp; rà soát đề</span>
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={onSaveAndExport}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[#14503c] dark:border-[#8fd3b6] text-[#14503c] dark:text-[#8fd3b6] text-sm font-semibold hover:bg-[#edf6f1] dark:hover:bg-[#163026] disabled:opacity-60 transition-colors"
          >
            <Link2 className="w-4 h-4" />
            <span>{saving ? 'Đang lưu...' : 'Lưu & Xuất link web'}</span>
          </button>

          <button
            type="button"
            onClick={onGoToEditor}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors"
          >
            <PencilLine className="w-4 h-4" />
            <span>Soạn nội dung đề</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setPreShuffleSrc(null);
              setShuffleCount(0);
              onResetDraft();
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg text-sm font-medium text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9] transition-colors"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Tạo đề mới</span>
          </button>
        </div>
      </section>

      {/* Sidebar Summary */}
      <aside className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 space-y-5">
        <div className="space-y-1">
          <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
            Cấu trúc &amp; tình trạng kiểm duyệt
          </h3>
          <p className="text-xs text-[#546960] dark:text-[#98aea3]">
            Tự động chấm theo thang điểm chuẩn Toán THPT (0,25đ · 1,0đ · 0,5đ quy đổi thang 10).
          </p>
          {isDefaultSample && (
            <p className="text-xs text-[#b54708] dark:text-[#fec84b] pt-1">
              Đang hiển thị đề mẫu sẵn có (4 câu). Hãy chọn tệp đề thi hoặc bấm &ldquo;Dán đề trực tiếp&rdquo; để nạp đề của bạn.
            </p>
          )}
        </div>

        <dl className="divide-y divide-[#e5ede8] dark:divide-[#26352e] text-sm">
          <div className="py-2.5 flex justify-between">
            <dt className="text-[#546960] dark:text-[#98aea3]">Tổng số câu hỏi</dt>
            <dd className="font-mono font-semibold tabular-nums">{questions.length}</dd>
          </div>
          <div className="py-2.5 flex justify-between">
            <dt className="text-[#546960] dark:text-[#98aea3]">Trắc nghiệm 4 lựa chọn</dt>
            <dd className="font-mono tabular-nums">{mcCount}</dd>
          </div>
          <div className="py-2.5 flex justify-between">
            <dt className="text-[#546960] dark:text-[#98aea3]">Trắc nghiệm Đúng / Sai</dt>
            <dd className="font-mono tabular-nums">{tfCount}</dd>
          </div>
          <div className="py-2.5 flex justify-between">
            <dt className="text-[#546960] dark:text-[#98aea3]">Trả lời ngắn</dt>
            <dd className="font-mono tabular-nums">{saCount}</dd>
          </div>
          {tlCount > 0 && (
            <div className="py-2.5 flex justify-between">
              <dt className="text-[#546960] dark:text-[#98aea3]">Tự luận</dt>
              <dd className="font-mono tabular-nums">{tlCount}</dd>
            </div>
          )}
          <div className="py-2.5 flex justify-between">
            <dt className="text-[#546960] dark:text-[#98aea3]">Lỗi nghiêm trọng</dt>
            <dd
              className={`font-mono font-semibold tabular-nums ${
                audit.errors.length > 0
                  ? 'text-[#b42318] dark:text-[#fda29b]'
                  : 'text-[#0f6b4b] dark:text-[#7ee0b8]'
              }`}
            >
              {audit.errors.length}
            </dd>
          </div>
          <div className="py-2.5 flex justify-between">
            <dt className="text-[#546960] dark:text-[#98aea3]">Cảnh báo rà soát</dt>
            <dd
              className={`font-mono font-semibold tabular-nums ${
                audit.warnings.length > 0
                  ? 'text-[#b54708] dark:text-[#fec84b]'
                  : 'text-[#0f6b4b] dark:text-[#7ee0b8]'
              }`}
            >
              {audit.warnings.length}
            </dd>
          </div>
        </dl>

        {/* Quick Shuffle Questions & Options (preserving TN -> TF -> SA order) */}
        <div className="rounded-xl border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#131c18] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-bold text-[#17231e] dark:text-[#e6eee9]">
              Trộn câu &amp; phương án
            </h4>
            {shuffleCount > 0 && (
              <span className="text-[11px] font-semibold text-[#14503c] dark:text-[#8fd3b6] tabular-nums">
                Đã trộn {shuffleCount} lần
              </span>
            )}
          </div>
          <p className="text-[11px] text-[#546960] dark:text-[#98aea3] leading-relaxed">
            Giữ đúng thứ tự loại:{' '}
            <strong className="text-[#14503c] dark:text-[#8fd3b6]">
              TN → Đúng/Sai → Điền đáp số
            </strong>
            . Đáp án <code className="font-mono">\True</code> tự động dịch chuyển theo.
          </p>

          <div className="space-y-1.5 text-xs">
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={shuffleCfg.shuffleMcQuestions}
                onChange={(e) => updateShuffleCfg({ shuffleMcQuestions: e.target.checked })}
                className="w-3.5 h-3.5 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="tabular-nums">Trộn các câu Trắc nghiệm ({mcCount})</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={shuffleCfg.shuffleTfQuestions}
                onChange={(e) => updateShuffleCfg({ shuffleTfQuestions: e.target.checked })}
                className="w-3.5 h-3.5 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="tabular-nums">Trộn các câu Đúng / Sai ({tfCount})</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={shuffleCfg.shuffleSaQuestions}
                onChange={(e) => updateShuffleCfg({ shuffleSaQuestions: e.target.checked })}
                className="w-3.5 h-3.5 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="tabular-nums">Trộn các câu TLN / Điền đáp số ({saCount})</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={shuffleCfg.shuffleMcOptions}
                onChange={(e) => updateShuffleCfg({ shuffleMcOptions: e.target.checked })}
                className="w-3.5 h-3.5 accent-[#14503c] rounded cursor-pointer"
              />
              <span>Trộn phương án A, B, C, D (TN)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={shuffleCfg.shuffleTfOptions}
                onChange={(e) => updateShuffleCfg({ shuffleTfOptions: e.target.checked })}
                className="w-3.5 h-3.5 accent-[#14503c] rounded cursor-pointer"
              />
              <span>Trộn mệnh đề a, b, c, d (Đúng / Sai)</span>
            </label>
          </div>

          <div className="pt-2 border-t border-[#dde6e1] dark:border-[#2a3a33]">
            <label className="flex items-start gap-2 cursor-pointer select-none text-xs">
              <input
                type="checkbox"
                checked={shuffleCfg.enabled}
                onChange={(e) => updateShuffleCfg({ enabled: e.target.checked })}
                className="mt-0.5 w-3.5 h-3.5 accent-[#14503c] rounded cursor-pointer shrink-0"
              />
              <span className="leading-snug text-[#17231e] dark:text-[#e6eee9]">
                <strong className="text-[#14503c] dark:text-[#8fd3b6]">
                  Tự trộn đề theo từng phần khi học sinh vào làm bài
                </strong>{' '}
                (mặc định bật cho link online / HTML — bài nộp tự quy đổi về đáp án gốc).
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              disabled={questions.length === 0 || !hasAnyShuffleOptionEnabled(shuffleCfg)}
              onClick={handleQuickShuffle}
              className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#f2c14e] hover:bg-[#e5b33d] disabled:opacity-50 text-[#17231e] text-xs font-bold transition-colors cursor-pointer"
            >
              <Shuffle className="w-3.5 h-3.5" />
              <span>Trộn bản đề ngay</span>
            </button>
            {preShuffleSrc !== null && (
              <button
                type="button"
                onClick={handleUndoQuickShuffle}
                title="Hoàn tác về thứ tự ban đầu"
                className="inline-flex items-center justify-center gap-1 py-2 px-3 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
                <span>Hoàn tác</span>
              </button>
            )}
          </div>
        </div>

        {onPreviewAsStudent && (
          <button
            type="button"
            disabled={questions.length === 0}
            onClick={onPreviewAsStudent}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg border border-[#14503c]/45 dark:border-[#8fd3b6]/45 bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6] text-sm font-semibold hover:brightness-95 disabled:opacity-50 transition-all cursor-pointer"
          >
            <GraduationCap className="w-4 h-4" />
            <span>Xem với giao diện học sinh</span>
          </button>
        )}

        <button
          type="button"
          onClick={onGoToAudit}
          className="w-full py-2.5 px-4 rounded-lg border border-[#14503c] dark:border-[#8fd3b6] text-[#14503c] dark:text-[#8fd3b6] text-sm font-semibold hover:bg-[#edf6f1] dark:hover:bg-[#163026] transition-colors"
        >
          Mở kiểm duyệt chi tiết từng câu
        </button>
      </aside>
    </div>
  );
}
