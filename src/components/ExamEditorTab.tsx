import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Code2,
  Copy,
  Download,
  EyeOff,
  FileCheck2,
  GraduationCap,
  ImagePlus,
  Link2,
  Plus,
  Printer,
  RefreshCw,
  Save,
  ShieldCheck,
  Shuffle,
  Undo2,
  Wand2,
} from 'lucide-react';
import {
  resolveExamShuffleConfig,
  type ExamAuditReport,
  type ExamDraft,
  type ExamShuffleConfig,
  type FileImportSummary,
} from '../types/exam';
import {
  extractCleanLatexQuestionBlocks,
  hasLatexQuestionEnvironments,
  parsePlainTextExam,
} from '../lib/mathParser';
import {
  formatShuffleSummaryMessage,
  hasAnyShuffleOptionEnabled,
  shuffleExamLatex,
} from '../lib/examShuffle';
import {
  buildCompleteExTestDocument,
  formatExamToExTestLatex,
} from '../lib/exTestConverter';
import {
  importWordAnswerKeyFile,
  slugifyFilename,
  triggerFileDownload,
} from '../lib/webExport';
import { QuestionCard } from './QuestionCard';
import { QuestionImageRecreateModal } from './QuestionImageRecreateModal';
import { PrintableExamModal } from './PrintableExamModal';

interface ExamEditorTabProps {
  draft: ExamDraft;
  audit: ExamAuditReport;
  lastImport: FileImportSummary | null;
  focusLine: { line: number; seq: number } | null;
  openShuffleSignal?: number;
  saving: boolean;
  rescanningIndices?: number[];
  rescanningAll?: boolean;
  onChangeSrc: (src: string) => void;
  onUpdateShuffleOptions?: (next: ExamShuffleConfig) => void;
  onSave: () => Promise<void>;
  onGoToAudit: () => void;
  onGoToExport: () => void;
  onPreviewAsStudent?: () => void;
  onRescanQuestion?: (questionIndex: number) => Promise<void>;
  onRecreateQuestionFromImage?: (
    questionIndex: number,
    imageDataUrl: string,
    attachImageAsFigure: boolean,
  ) => Promise<void>;
  onNotify: (msg: string) => void;
}

const SNIPPETS: Array<{ label: string; code: string }> = [
  {
    label: 'Trắc nghiệm',
    code: `\n\\begin{ex}\nCâu hỏi trắc nghiệm $x^2 + 1 = 0$?\n\\choice{\\True Đáp án A}{Đáp án B}{Đáp án C}{Đáp án D}\n\\end{ex}\n`,
  },
  {
    label: 'Đúng / Sai',
    code: `\n\\begin{ex}\nXét tính đúng sai của các mệnh đề sau:\n\\choiceTF{\\True Mệnh đề a}{Mệnh đề b}{\\True Mệnh đề c}{Mệnh đề d}\n\\end{ex}\n`,
  },
  {
    label: 'Trả lời ngắn',
    code: `\n\\begin{ex}\nTính giá trị của biểu thức $P = 3 + 4$.\n\\shortans{7}\n\\end{ex}\n`,
  },
  {
    label: 'Bảng biến thiên',
    code: `\n\\begin{tikzpicture}\n\\tkzTabInit{$x$/1,$y'$/1,$y$/2}{$-\\infty$,$0$,$+\\infty$}\n\\tkzTabLine{,-,z,+,}\n\\tkzTabVar{+/$+\\infty$,-/$0$,+/$+\\infty$}\n\\end{tikzpicture}\n`,
  },
  {
    label: 'Đồ thị hàm số',
    code: `\n\\dothi{x^2-2x}{-2}{4}\n`,
  },
];

async function compressImageToDataUrl(file: File): Promise<string> {
  if (file.type === 'image/svg+xml') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Không đọc được ảnh SVG.'));
      reader.readAsDataURL(file);
    });
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const maxDim = 900;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Không xử lý được ảnh.'));
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Không đọc được tệp ảnh.'));
    };
    img.src = objectUrl;
  });
}

export function ExamEditorTab({
  draft,
  audit,
  lastImport,
  focusLine,
  openShuffleSignal = 0,
  saving,
  rescanningIndices = [],
  rescanningAll = false,
  onChangeSrc,
  onUpdateShuffleOptions,
  onSave,
  onGoToAudit,
  onGoToExport,
  onPreviewAsStudent,
  onRescanQuestion,
  onRecreateQuestionFromImage,
  onNotify,
}: ExamEditorTabProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const answerKeyInputRef = useRef<HTMLInputElement>(null);
  const lastFocusedSeqRef = useRef<number | null>(null);
  const lastShuffleSignalRef = useRef<number>(openShuffleSignal);
  const [showLatex, setShowLatex] = useState(false);
  const [insertingImg, setInsertingImg] = useState(false);
  const [mergingKey, setMergingKey] = useState(false);
  const [imageModalIndex, setImageModalIndex] = useState<number | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [showShufflePanel, setShowShufflePanel] = useState(() => openShuffleSignal > 0);
  const [preShuffleSrc, setPreShuffleSrc] = useState<string | null>(null);
  const [shuffleCount, setShuffleCount] = useState(0);
  const questions = audit.questions;
  const mcCount = useMemo(() => questions.filter((q) => q.type === 'mc').length, [questions]);
  const tfCount = useMemo(() => questions.filter((q) => q.type === 'tf').length, [questions]);
  const saCount = useMemo(() => questions.filter((q) => q.type === 'sa').length, [questions]);
  const tlCount = useMemo(() => questions.filter((q) => q.type === 'tl').length, [questions]);

  const shuffleCfg = resolveExamShuffleConfig(draft);
  const updateShuffleCfg = (patch: Partial<ExamShuffleConfig>) => {
    onUpdateShuffleOptions?.({ ...shuffleCfg, ...patch });
  };

  useEffect(() => {
    if (openShuffleSignal > 0 && openShuffleSignal !== lastShuffleSignalRef.current) {
      lastShuffleSignalRef.current = openShuffleSignal;
      setShowShufflePanel(true);
    }
  }, [openShuffleSignal]);

  const handleShuffleExam = () => {
    if (questions.length === 0) {
      onNotify('Chưa có câu hỏi nào để trộn.');
      return;
    }
    if (!hasAnyShuffleOptionEnabled(shuffleCfg)) {
      onNotify('Hãy chọn ít nhất một tùy chọn trộn (câu hỏi hoặc phương án).');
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
    onChangeSrc(res.latex);
    setShuffleCount((c) => c + 1);
    onNotify(formatShuffleSummaryMessage(res));
  };

  const handleUndoShuffle = () => {
    if (preShuffleSrc === null) return;
    onChangeSrc(preShuffleSrc);
    setPreShuffleSrc(null);
    setShuffleCount(0);
    onNotify('Đã hoàn tác về thứ tự câu hỏi và phương án trước khi trộn.');
  };

  const hasEnvs = useMemo(() => hasLatexQuestionEnvironments(draft.src), [draft.src]);
  const isPlainTextMode = !hasEnvs && questions.length > 0;

  const texCleanup = useMemo(() => {
    if (!hasEnvs) return null;
    const res = extractCleanLatexQuestionBlocks(draft.src);
    return res.hadSurplus && res.count > 0 ? res : null;
  }, [hasEnvs, draft.src]);

  const handleNormalizePlainText = () => {
    const parsed = parsePlainTextExam(draft.src);
    if (parsed.questionCount === 0) {
      onNotify('Không tìm thấy câu hỏi nào để chuẩn hóa.');
      return;
    }
    onChangeSrc(formatExamToExTestLatex(parsed.latex));
    onNotify(
      `Đã chuyển ${parsed.questionCount} câu hỏi sang mã LaTeX chuẩn gói ex_test (${parsed.detectedAnswerCount} câu có sẵn đáp án).`,
    );
  };

  const handleDownloadExTestTex = () => {
    if (questions.length === 0) {
      onNotify('Chưa có câu hỏi nào để xuất tệp .tex.');
      return;
    }
    const texDoc = buildCompleteExTestDocument(draft);
    const filename = `${slugifyFilename(draft.name || 'de-thi-toan')}-extest.tex`;
    triggerFileDownload(filename, texDoc, 'application/x-tex;charset=utf-8');
    onNotify(`Đã tải tệp LaTeX chuẩn gói ex_test: ${filename}`);
  };

  const handleCopyExTestTex = async () => {
    if (questions.length === 0) {
      onNotify('Chưa có câu hỏi nào để sao chép.');
      return;
    }
    const texDoc = buildCompleteExTestDocument(draft);
    try {
      await navigator.clipboard.writeText(texDoc);
      onNotify('Đã sao chép toàn bộ mã LaTeX gói ex_test vào bộ nhớ tạm.');
    } catch {
      onNotify('Không sao chép tự động được — hãy bấm Tải .tex (ex_test).');
    }
  };

  const handleMergeAnswerKey = async (file: File) => {
    setMergingKey(true);
    try {
      const res = await importWordAnswerKeyFile(file, draft.src);
      if (res.totalApplied === 0) {
        onNotify(`Đã đọc ${res.totalParsedKeys} đáp án nhưng chưa khớp câu hỏi nào trong đề hiện tại.`);
        return;
      }
      onChangeSrc(res.latex);
      const parts = [
        res.appliedMc > 0 ? `${res.appliedMc} câu Phần I` : '',
        res.appliedTf > 0 ? `${res.appliedTf} câu Phần II` : '',
        res.appliedSa > 0 ? `${res.appliedSa} câu Phần III` : '',
      ].filter(Boolean);
      onNotify(`Đã ghép ${res.totalApplied} đáp án từ "${res.fileName}" (${parts.join(' · ')}).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không đọc được tệp đáp án Word (.docx).');
    } finally {
      setMergingKey(false);
    }
  };

  const handleStripTexSurplus = () => {
    if (!texCleanup) return;
    onChangeSrc(texCleanup.cleanedLatex);
    onNotify(
      `Đã bỏ hết phần thừa ngoài môi trường ex/bt/vd — giữ lại chính xác ${texCleanup.count} câu hỏi.`,
    );
  };

  // Jump directly to a specific line when requested from Kiểm duyệt đề
  useEffect(() => {
    if (!focusLine || focusLine.seq === lastFocusedSeqRef.current) return;
    if (!showLatex) {
      setShowLatex(true);
      return;
    }
    const el = textareaRef.current;
    if (!el) return;
    lastFocusedSeqRef.current = focusLine.seq;
    const lines = draft.src.split('\n');
    const targetIdx = Math.max(0, Math.min(lines.length - 1, focusLine.line - 1));
    let startOffset = 0;
    for (let i = 0; i < targetIdx; i++) {
      startOffset += lines[i].length + 1;
    }
    const endOffset = startOffset + (lines[targetIdx]?.length ?? 0);
    el.focus();
    el.setSelectionRange(startOffset, endOffset);
    const approxLineHeight = 21;
    el.scrollTop = Math.max(0, targetIdx * approxLineHeight - el.clientHeight / 3);
  }, [focusLine, showLatex, draft.src]);

  const insertAtCursor = (snippet: string) => {
    const el = textareaRef.current;
    if (!el) {
      onChangeSrc(draft.src + snippet);
      return;
    }
    const start = el.selectionStart ?? draft.src.length;
    const end = el.selectionEnd ?? draft.src.length;
    const next = draft.src.slice(0, start) + snippet + draft.src.slice(end);
    onChangeSrc(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + snippet.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const handleImageUpload = async (file: File) => {
    setInsertingImg(true);
    try {
      const dataUrl = await compressImageToDataUrl(file);
      insertAtCursor(`\n\\hinh{${dataUrl}}\n`);
      onNotify('Đã chèn hình ảnh vào vị trí con trỏ.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không chèn được ảnh.');
    } finally {
      setInsertingImg(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 3-Step Pipeline Status Bar when converted from Word/PDF */}
      {lastImport?.convertedToExTest && (
        <div className="rounded-xl border border-[#14503c]/30 dark:border-[#8fd3b6]/30 bg-[#edf6f1] dark:bg-[#142b22] px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6]">
            <span>
              1. {lastImport.fileType === 'docx' ? 'Word' : lastImport.fileType === 'pdf' ? 'PDF' : 'Văn bản'} ({lastImport.fileName})
            </span>
            <ArrowRight className="w-3.5 h-3.5 shrink-0 opacity-75" />
            <span>2. LaTeX gói ex_test ({questions.length} câu)</span>
            <ArrowRight className="w-3.5 h-3.5 shrink-0 opacity-75" />
            <span>3. Đã đưa vào giao diện đề</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={mergingKey || questions.length === 0}
              onClick={() => answerKeyInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#14503c] dark:border-[#8fd3b6] bg-white dark:bg-[#18221e] text-[#14503c] dark:text-[#8fd3b6] text-xs font-semibold hover:bg-[#f4faf7] dark:hover:bg-[#1a3329] transition-colors whitespace-nowrap"
            >
              <FileCheck2 className="w-3.5 h-3.5" />
              <span>{mergingKey ? 'Đang ghép...' : 'Ghép đáp án (.docx/.pdf)'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadExTestTex}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Tải .tex (ex_test)</span>
            </button>
          </div>
        </div>
      )}

      {/* Toolbar */}
      <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {SNIPPETS.map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => insertAtCursor(s.code)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-[#14503c] dark:text-[#8fd3b6]" />
              <span>{s.label}</span>
            </button>
          ))}

          <button
            type="button"
            disabled={insertingImg}
            onClick={() => imageInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
          >
            <ImagePlus className="w-3.5 h-3.5 text-[#14503c] dark:text-[#8fd3b6]" />
            <span>{insertingImg ? 'Đang chèn...' : 'Chèn ảnh'}</span>
          </button>
          <input
            ref={imageInputRef}
            type="file"
            accept=".svg,.png,.jpg,.jpeg,.webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleImageUpload(f);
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
              if (f) handleMergeAnswerKey(f);
              e.target.value = '';
            }}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={questions.length === 0}
            onClick={() => setShowShufflePanel((prev) => !prev)}
            aria-expanded={showShufflePanel}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer ${
              showShufflePanel
                ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                : 'border-[#f2c14e] bg-[#fff9eb] hover:bg-[#fef2cf] dark:bg-[#2a2414] dark:border-[#b88c24] dark:hover:bg-[#382f18] text-[#8a6108] dark:text-[#f7d277]'
            }`}
          >
            <Shuffle className="w-3.5 h-3.5" />
            <span>Trộn câu &amp; phương án</span>
          </button>

          <button
            type="button"
            onClick={() => setShowLatex((prev) => !prev)}
            aria-pressed={showLatex}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap ${
              showLatex
                ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                : 'border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
            }`}
          >
            {showLatex ? <EyeOff className="w-3.5 h-3.5" /> : <Code2 className="w-3.5 h-3.5" />}
            <span>{showLatex ? 'Ẩn mã LaTeX' : 'Hiện mã LaTeX'}</span>
          </button>

          <button
            type="button"
            onClick={handleCopyExTestTex}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Chép mã ex_test</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadExTestTex}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Tải .tex</span>
          </button>

          <button
            type="button"
            disabled={questions.length === 0}
            onClick={() => setPrintOpen(true)}
            title="Xuất bản in trang giấy A4 / Lưu PDF sạch sẽ"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>In / Xuất PDF</span>
          </button>

          {onPreviewAsStudent && (
            <button
              type="button"
              disabled={questions.length === 0}
              onClick={onPreviewAsStudent}
              title="Xem trước toàn bộ bài thi đúng như giao diện học sinh làm bài"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#edf6f1] dark:bg-[#163026] text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#e1efe7] dark:hover:bg-[#1b3a2e] disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              <GraduationCap className="w-3.5 h-3.5" />
              <span>Giao diện HS</span>
            </button>
          )}

          <button
            type="button"
            disabled={saving}
            onClick={onSave}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] disabled:opacity-60 transition-colors whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Đang lưu...' : 'Lưu đề'}</span>
          </button>

          <button
            type="button"
            onClick={onGoToAudit}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#14503c] dark:border-[#8fd3b6] text-[#14503c] dark:text-[#8fd3b6] text-xs font-semibold hover:bg-[#edf6f1] dark:hover:bg-[#163026] transition-colors whitespace-nowrap"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Kiểm duyệt đề</span>
          </button>

          <button
            type="button"
            onClick={onGoToExport}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Xuất link web</span>
          </button>
        </div>
      </div>

      {/* Expandable Shuffle Questions & Options Panel */}
      {showShufflePanel && (
        <div className="bg-white dark:bg-[#18221e] border border-[#14503c]/40 dark:border-[#8fd3b6]/40 rounded-xl p-4 sm:p-5 space-y-3.5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                Trộn câu hỏi &amp; phương án (giữ nguyên thứ tự loại)
              </h3>
              <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-0.5 tabular-nums">
                Thứ tự sau trộn:{' '}
                <strong className="text-[#14503c] dark:text-[#8fd3b6]">
                  Trắc nghiệm ({mcCount}) → Đúng / Sai ({tfCount}) → Điền đáp số ({saCount})
                  {tlCount > 0 ? ` → Tự luận (${tlCount})` : ''}
                </strong>
              </p>
            </div>
            {shuffleCount > 0 && (
              <span className="text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] tabular-nums">
                Đã trộn {shuffleCount} lần
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-2.5 text-xs sm:text-sm">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={shuffleCfg.shuffleMcQuestions}
                onChange={(e) => updateShuffleCfg({ shuffleMcQuestions: e.target.checked })}
                className="w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="font-medium text-[#17231e] dark:text-[#e6eee9] tabular-nums">
                Trộn các câu Trắc nghiệm ({mcCount})
              </span>
            </label>

            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={shuffleCfg.shuffleTfQuestions}
                onChange={(e) => updateShuffleCfg({ shuffleTfQuestions: e.target.checked })}
                className="w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="font-medium text-[#17231e] dark:text-[#e6eee9] tabular-nums">
                Trộn các câu Đúng / Sai ({tfCount})
              </span>
            </label>

            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={shuffleCfg.shuffleSaQuestions}
                onChange={(e) => updateShuffleCfg({ shuffleSaQuestions: e.target.checked })}
                className="w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="font-medium text-[#17231e] dark:text-[#e6eee9] tabular-nums">
                Trộn các câu TLN / Điền đáp số ({saCount})
              </span>
            </label>

            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={shuffleCfg.shuffleMcOptions}
                onChange={(e) => updateShuffleCfg({ shuffleMcOptions: e.target.checked })}
                className="w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="font-medium text-[#17231e] dark:text-[#e6eee9]">
                Trộn phương án A, B, C, D (TN)
              </span>
            </label>

            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={shuffleCfg.shuffleTfOptions}
                onChange={(e) => updateShuffleCfg({ shuffleTfOptions: e.target.checked })}
                className="w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="font-medium text-[#17231e] dark:text-[#e6eee9]">
                Trộn mệnh đề a, b, c, d (Đúng / Sai)
              </span>
            </label>
          </div>

          {onUpdateShuffleOptions && (
            <div className="rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#131c18] px-3.5 py-2.5">
              <label className="flex items-start gap-2.5 cursor-pointer select-none text-xs sm:text-sm">
                <input
                  type="checkbox"
                  checked={shuffleCfg.enabled}
                  onChange={(e) => updateShuffleCfg({ enabled: e.target.checked })}
                  className="mt-0.5 w-4 h-4 accent-[#14503c] rounded cursor-pointer shrink-0"
                />
                <span className="text-[#17231e] dark:text-[#e6eee9]">
                  <strong className="text-[#14503c] dark:text-[#8fd3b6]">
                    Tự động trộn đề theo từng phần khi học sinh vào làm bài (mặc định bật)
                  </strong>{' '}
                  <span className="text-xs text-[#546960] dark:text-[#98aea3]">
                    (mỗi học sinh nhận 1 mã đề trộn riêng từng phần TN → Đúng/Sai → TLN, bài nộp tự quy đổi về đáp án gốc để chấm và thống kê chuẩn xác)
                  </span>
                </span>
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#e5ede8] dark:border-[#26352e]">
            <p className="text-xs text-[#546960] dark:text-[#98aea3]">
              Tự động giữ chuẩn đáp án <code className="font-mono">\True</code>, đồng bộ lời giải{' '}
              <code className="font-mono">\loigiai</code> (kể cả <code className="font-mono">\itemch</code> Đúng/Sai) và không đảo câu có &ldquo;Cả A và B / Tất cả&rdquo;.
            </p>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {preShuffleSrc !== null && (
                <button
                  type="button"
                  onClick={handleUndoShuffle}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>Hoàn tác trộn</span>
                </button>
              )}
              <button
                type="button"
                disabled={questions.length === 0 || !hasAnyShuffleOptionEnabled(shuffleCfg)}
                onClick={handleShuffleExam}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-50 text-white text-xs font-bold transition-colors cursor-pointer"
              >
                <Shuffle className="w-3.5 h-3.5" />
                <span>Trộn đề ngay</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Smart Format Conversion & Recovery Banners */}
      {isPlainTextMode && (
        <div className="rounded-lg border border-[#14503c]/35 dark:border-[#8fd3b6]/35 bg-[#edf6f1] dark:bg-[#142b22] px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm text-[#14503c] dark:text-[#8fd3b6]">
          <div className="tabular-nums">
            Đang nhận diện trực tiếp <strong>{questions.length} câu hỏi</strong> từ văn bản thường. Nên chuẩn hóa sang khung{' '}
            <code className="font-mono">\begin&#123;ex&#125;</code> để đánh dấu đáp án{' '}
            <code className="font-mono">\True</code> chính xác.
          </div>
          <button
            type="button"
            onClick={handleNormalizePlainText}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] transition-colors whitespace-nowrap shrink-0"
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>Chuẩn hóa sang khung \begin&#123;ex&#125;</span>
          </button>
        </div>
      )}

      {texCleanup && (
        <div className="rounded-lg border border-[#14503c]/35 dark:border-[#8fd3b6]/35 bg-[#edf6f1] dark:bg-[#142b22] px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm text-[#14503c] dark:text-[#8fd3b6]">
          <div className="tabular-nums">
            Có phần thừa nằm ngoài môi trường <code className="font-mono">ex / bt / vd</code> (hệ thống đã tự bỏ qua khi đọc{' '}
            <strong>{texCleanup.count} câu hỏi</strong>).
          </div>
          <button
            type="button"
            onClick={handleStripTexSurplus}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] transition-colors whitespace-nowrap shrink-0"
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>Xóa gọn phần thừa ngoài ex/bt/vd</span>
          </button>
        </div>
      )}

      {/* Live Audit Summary Bar */}
      {(audit.errors.length > 0 || audit.warnings.length > 0) && (
        <div
          className={`rounded-lg border px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm ${
            audit.errors.length > 0
              ? 'border-[#f04438]/40 bg-[#fef3f2] dark:bg-[#2b1414] text-[#912018] dark:text-[#fda29b]'
              : 'border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
          }`}
        >
          <div className="tabular-nums">
            Phát hiện <strong>{audit.errors.length} lỗi nghiêm trọng</strong> và{' '}
            <strong>{audit.warnings.length} cảnh báo</strong>
            {audit.issues[0] ? ` — Đầu tiên: ${audit.issues[0].title} (dòng ${audit.issues[0].line})` : ''}.
          </div>
          <button
            type="button"
            onClick={onGoToAudit}
            className="text-xs font-bold underline underline-offset-2 whitespace-nowrap shrink-0"
          >
            Xem chi tiết kiểm duyệt
          </button>
        </div>
      )}

      {/* Split Editor (optional) + Live Preview */}
      <div
        className={
          showLatex
            ? 'grid grid-cols-1 lg:grid-cols-2 gap-6 items-start'
            : 'grid grid-cols-1 gap-6 items-start'
        }
      >
        {showLatex && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-[#546960] dark:text-[#98aea3]">
              <label htmlFor="latex-editor" className="font-semibold">
                Mã LaTeX gói ex_test
              </label>
              <span className="font-mono tabular-nums">
                {draft.src.split('\n').length} dòng · {draft.src.length.toLocaleString('vi-VN')} ký tự
              </span>
            </div>
            <textarea
              id="latex-editor"
              ref={textareaRef}
              value={draft.src}
              onChange={(e) => onChangeSrc(e.target.value)}
              spellCheck={false}
              className="w-full h-[68vh] min-h-[420px] p-4 rounded-xl border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#141c19] text-[#17231e] dark:text-[#e6eee9] font-mono text-[13px] leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6] resize-y"
            />
          </div>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[#546960] dark:text-[#98aea3]">
            <span className="font-semibold">Giao diện đề thi (MathJax)</span>
            <span className="tabular-nums">{questions.length} câu hỏi</span>
          </div>
          <div
            className={
              showLatex
                ? 'h-[68vh] min-h-[420px] overflow-y-auto pr-1 space-y-3'
                : 'space-y-3'
            }
          >
            {questions.length === 0 ? (
              <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 text-sm text-[#546960] dark:text-[#98aea3]">
                Chưa có câu hỏi nào. Mỗi câu hỏi trong file .tex cần đặt trong môi trường{' '}
                <code className="font-mono">\begin&#123;ex&#125;…\end&#123;ex&#125;</code>,{' '}
                <code className="font-mono">\begin&#123;bt&#125;…\end&#123;bt&#125;</code> hoặc{' '}
                <code className="font-mono">\begin&#123;vd&#125;…\end&#123;vd&#125;</code>.
              </div>
            ) : (
              questions.map((q, idx) => {
                const qIssues = audit.issuesByQuestion[idx] || [];
                const hasIssue = qIssues.length > 0;
                const hasErr = qIssues.some((i) => i.severity === 'error');
                const isRescanning = rescanningIndices.includes(idx);

                return (
                  <div key={idx} className="space-y-1.5">
                    {hasIssue && (
                      <div
                        className={`rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs ${
                          hasErr
                            ? 'border-[#f04438]/50 bg-[#fef3f2] dark:bg-[#2b1414] text-[#912018] dark:text-[#fda29b]'
                            : 'border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 text-[#93370d] dark:text-[#fec84b]'
                        }`}
                      >
                        <span className="font-semibold">
                          Câu {idx + 1}: {qIssues[0].title}
                          {qIssues.length > 1 ? ` (+${qIssues.length - 1})` : ''}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {onRescanQuestion && (
                            <button
                              type="button"
                              disabled={isRescanning || rescanningAll}
                              onClick={() => onRescanQuestion(idx)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-current/40 bg-white/80 dark:bg-black/20 font-semibold hover:bg-white dark:hover:bg-black/35 disabled:opacity-50 transition-colors whitespace-nowrap"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${isRescanning ? 'animate-spin' : ''}`}
                              />
                              <span>{isRescanning ? 'Đang quét...' : 'Quét lại câu'}</span>
                            </button>
                          )}
                          {onRecreateQuestionFromImage && (
                            <button
                              type="button"
                              disabled={isRescanning || rescanningAll}
                              onClick={() => setImageModalIndex(idx)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#14503c] dark:border-[#8fd3b6] bg-white dark:bg-[#142b22] text-[#14503c] dark:text-[#8fd3b6] font-semibold hover:bg-[#edf6f1] dark:hover:bg-[#1b3a2e] disabled:opacity-50 transition-colors whitespace-nowrap"
                            >
                              <ImagePlus className="w-3 h-3" />
                              <span>Dán ảnh tạo lại</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                    <QuestionCard
                      question={q}
                      index={idx}
                      mode="preview"
                      answerKey={q.a}
                      solution={q.sol}
                    />
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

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

      <PrintableExamModal
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title={draft.name}
        school={draft.school}
        cls={draft.cls}
        code={draft.code}
        minutes={draft.minutes}
        questions={questions}
        answerKeys={questions.map((q) => q.a)}
        solutions={questions.map((q) => q.sol || '')}
        solutionVideoUrl={draft.solutionVideoUrl}
      />
    </div>
  );
}

