import { useEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, Link2, Plus, Save, ShieldCheck, Wand2 } from 'lucide-react';
import type { ExamAuditReport, ExamDraft } from '../types/exam';
import {
  extractCleanLatexQuestionBlocks,
  hasLatexQuestionEnvironments,
  parsePlainTextExam,
} from '../lib/mathParser';
import { QuestionCard } from './QuestionCard';

interface ExamEditorTabProps {
  draft: ExamDraft;
  audit: ExamAuditReport;
  focusLine: { line: number; seq: number } | null;
  saving: boolean;
  onChangeSrc: (src: string) => void;
  onSave: () => Promise<void>;
  onGoToAudit: () => void;
  onGoToExport: () => void;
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
  focusLine,
  saving,
  onChangeSrc,
  onSave,
  onGoToAudit,
  onGoToExport,
  onNotify,
}: ExamEditorTabProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [insertingImg, setInsertingImg] = useState(false);
  const questions = audit.questions;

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
    onChangeSrc(parsed.latex);
    onNotify(
      `Đã chuẩn hóa ${parsed.questionCount} câu hỏi sang khung \\begin{ex}...\\end{ex} (${parsed.detectedAnswerCount} câu có sẵn đáp án).`,
    );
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
    if (!focusLine || !textareaRef.current) return;
    const el = textareaRef.current;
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
  }, [focusLine]);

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
        </div>

        <div className="flex flex-wrap items-center gap-2">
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

      {/* Split Editor + Live Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[#546960] dark:text-[#98aea3]">
            <label htmlFor="latex-editor" className="font-semibold">
              Mã LaTeX đề thi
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

        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[#546960] dark:text-[#98aea3]">
            <span className="font-semibold">Xem trước bản in &amp; MathJax</span>
            <span className="tabular-nums">{questions.length} câu hỏi</span>
          </div>
          <div className="h-[68vh] min-h-[420px] overflow-y-auto pr-1 space-y-3">
            {questions.length === 0 ? (
              <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 text-sm text-[#546960] dark:text-[#98aea3]">
                Chưa có câu hỏi nào. Mỗi câu hỏi trong file .tex cần đặt trong môi trường{' '}
                <code className="font-mono">\begin&#123;ex&#125;…\end&#123;ex&#125;</code>,{' '}
                <code className="font-mono">\begin&#123;bt&#125;…\end&#123;bt&#125;</code> hoặc{' '}
                <code className="font-mono">\begin&#123;vd&#125;…\end&#123;vd&#125;</code>.
              </div>
            ) : (
              questions.map((q, idx) => (
                <QuestionCard
                  key={idx}
                  question={q}
                  index={idx}
                  mode="preview"
                  answerKey={q.a}
                />
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

