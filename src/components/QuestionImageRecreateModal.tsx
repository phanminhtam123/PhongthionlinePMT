import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  AlertTriangle,
  ClipboardPaste,
  ImagePlus,
  Loader2,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { AuditIssue } from '../types/exam';

interface QuestionImageRecreateModalProps {
  open: boolean;
  questionIndex: number;
  issues: AuditIssue[];
  busy: boolean;
  onClose: () => void;
  onSubmitImage: (imageDataUrl: string, attachImageAsFigure: boolean) => Promise<void>;
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Không đọc được dữ liệu ảnh.'));
    reader.readAsDataURL(blob);
  });
}

export function QuestionImageRecreateModal({
  open,
  questionIndex,
  issues,
  busy,
  onClose,
  onSubmitImage,
}: QuestionImageRecreateModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [attachAsFigure, setAttachAsFigure] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Reset modal state whenever opened for a question; auto-suggest attaching figure if figure is reported missing
  useEffect(() => {
    if (!open) return;
    setImageDataUrl(null);
    setLocalError(null);
    const hasMissingFigure = issues.some(
      (iss) =>
        iss.title.toLowerCase().includes('hình') ||
        iss.detail.toLowerCase().includes('hình vẽ'),
    );
    setAttachAsFigure(hasMissingFigure);
  }, [open, questionIndex, issues]);

  // Listen to Ctrl+V / Cmd+V anywhere while modal is open
  useEffect(() => {
    if (!open) return;

    const handleWindowPaste = async (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          e.preventDefault();
          const file = item.getAsFile();
          if (!file) continue;
          try {
            const url = await readBlobAsDataUrl(file);
            setImageDataUrl(url);
            setLocalError(null);
          } catch {
            setLocalError('Không đọc được ảnh từ bộ nhớ tạm. Hãy thử dán lại.');
          }
          return;
        }
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };

    window.addEventListener('paste', handleWindowPaste);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('paste', handleWindowPaste);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, busy, onClose]);

  if (!open) return null;

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setLocalError('Vui lòng chọn tệp ảnh định dạng PNG, JPG hoặc WebP.');
      return;
    }
    try {
      const url = await readBlobAsDataUrl(file);
      setImageDataUrl(url);
      setLocalError(null);
    } catch {
      setLocalError('Không đọc được tệp ảnh vừa chọn.');
    }
  };

  const handleReadClipboardButton = async () => {
    setLocalError(null);
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
        setLocalError('Trình duyệt không hỗ trợ nút dán trực tiếp — hãy nhấn phím Ctrl+V (hoặc Cmd+V) ngay tại đây.');
        return;
      }
      const clipboardItems = await navigator.clipboard.read();
      for (const item of clipboardItems) {
        const imageType = item.types.find((t) => t.startsWith('image/'));
        if (imageType) {
          const blob = await item.getType(imageType);
          const url = await readBlobAsDataUrl(blob);
          setImageDataUrl(url);
          return;
        }
      }
      setLocalError('Chưa thấy ảnh nào trong bộ nhớ tạm. Hãy chụp ảnh câu hỏi trước rồi dán (Ctrl+V).');
    } catch {
      setLocalError('Hãy nhấn tổ hợp phím Ctrl+V (hoặc Cmd+V trên Mac) để dán ảnh trực tiếp vào khung.');
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    await handleFileSelected(file);
  };

  const handleConfirm = async () => {
    if (!imageDataUrl || busy) return;
    setLocalError(null);
    try {
      await onSubmitImage(imageDataUrl, attachAsFigure);
      onClose();
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Không thể tạo lại câu hỏi từ ảnh lúc này.',
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recreate-image-modal-title"
    >
      <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl w-full max-w-xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#e5ede8] dark:border-[#26352e] flex items-center justify-between gap-3">
          <div>
            <h3
              id="recreate-image-modal-title"
              className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]"
            >
              Dán ảnh để tạo lại Câu {questionIndex + 1}
            </h3>
            <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-0.5">
              Chụp ảnh câu hỏi từ Word/PDF rồi nhấn <kbd className="font-mono font-semibold">Ctrl+V</kbd> để hệ thống nhận diện lại chuẩn LaTeX ex_test.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Đóng"
            className="p-1.5 rounded-lg text-[#546960] hover:text-[#17231e] dark:text-[#98aea3] dark:hover:text-[#e6eee9] hover:bg-[#eef3f0] dark:hover:bg-[#23322b] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto">
          {issues.length > 0 && (
            <div className="rounded-lg border border-amber-300/70 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs space-y-1">
              <div className="font-semibold text-[#93370d] dark:text-[#fec84b]">
                Lỗi đang gặp ở Câu {questionIndex + 1}:
              </div>
              {issues.slice(0, 3).map((iss) => (
                <p key={iss.id} className="text-[#546960] dark:text-[#d8c9a8]">
                  • {iss.title}
                </p>
              ))}
            </div>
          )}

          {!imageDataUrl ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              className={`rounded-xl border-2 border-dashed p-6 text-center space-y-3 transition-colors ${
                dragActive
                  ? 'border-[#14503c] bg-[#edf6f1] dark:border-[#8fd3b6] dark:bg-[#142b22]'
                  : 'border-[#a6bdb1] dark:border-[#3a5247] bg-[#f8faf9] dark:bg-[#131c18]'
              }`}
            >
              <div className="mx-auto w-11 h-11 rounded-full bg-[#edf6f1] dark:bg-[#163026] flex items-center justify-center text-[#14503c] dark:text-[#8fd3b6]">
                <ClipboardPaste className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[#17231e] dark:text-[#e6eee9]">
                  Nhấn Ctrl+V (hoặc Cmd+V) để dán ảnh chụp câu hỏi vào đây
                </p>
                <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                  Hoặc kéo thả / chọn tệp ảnh (.png, .jpg, .webp) từ máy tính
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleReadClipboardButton}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] transition-colors"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  <span>Dán từ bộ nhớ tạm</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors"
                >
                  <ImagePlus className="w-3.5 h-3.5 text-[#14503c] dark:text-[#8fd3b6]" />
                  <span>Chọn ảnh từ máy</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                  Ảnh đã dán cho Câu {questionIndex + 1} (có thể nhấn Ctrl+V để thay ảnh khác)
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setImageDataUrl(null);
                    setLocalError(null);
                  }}
                  className="inline-flex items-center gap-1 text-[#b42318] dark:text-[#fda29b] font-semibold hover:underline disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Xóa ảnh</span>
                </button>
              </div>
              <div className="rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] p-2 flex justify-center max-h-64 overflow-auto">
                <img
                  src={imageDataUrl}
                  alt={`Ảnh chụp Câu ${questionIndex + 1}`}
                  className="max-w-full max-h-60 object-contain rounded"
                />
              </div>
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              handleFileSelected(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          <label className="flex items-start gap-2.5 cursor-pointer select-none text-xs text-[#17231e] dark:text-[#e6eee9]">
            <input
              type="checkbox"
              checked={attachAsFigure}
              disabled={busy}
              onChange={(e) => setAttachAsFigure(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#14503c] rounded"
            />
            <span>
              Đính kèm ảnh này làm hình vẽ minh họa trong câu{' '}
              <span className="text-[#546960] dark:text-[#98aea3]">
                (bật nếu ảnh chứa đồ thị, hình không gian hoặc hình vẽ cần hiển thị cho học sinh; tắt nếu chỉ cần chuyển chữ, công thức và bảng biến thiên sang LaTeX)
              </span>
            </span>
          </label>

          {localError && (
            <div className="rounded-lg border border-[#f04438]/40 bg-[#fef3f2] dark:bg-[#2b1414] px-3.5 py-2.5 text-xs text-[#912018] dark:text-[#fda29b] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <p>{localError}</p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-[#f8faf9] dark:bg-[#131c18] border-t border-[#e5ede8] dark:border-[#26352e] flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] disabled:opacity-50"
          >
            Hủy
          </button>
          <button
            type="button"
            disabled={!imageDataUrl || busy}
            onClick={handleConfirm}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] disabled:opacity-50 transition-colors"
          >
            {busy ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Đang nhận diện &amp; tạo lại Câu {questionIndex + 1}...</span>
              </>
            ) : (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Tạo lại Câu {questionIndex + 1} từ ảnh</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
