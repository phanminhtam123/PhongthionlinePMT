import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  QrCode,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import {
  FIELD_LIMITS,
  validateSolutionVideoUrl,
  type ExamKeyRecord,
} from '../types/exam';
import { slugifyFilename } from '../lib/webExport';

interface SolutionVideoModalProps {
  exam: ExamKeyRecord;
  onClose: () => void;
  onSave: (exam: ExamKeyRecord, videoUrl: string) => Promise<void>;
  onNotify?: (msg: string) => void;
}

export function SolutionVideoModal({
  exam,
  onClose,
  onSave,
  onNotify,
}: SolutionVideoModalProps) {
  const [urlInput, setUrlInput] = useState(exam.solutionVideoUrl || '');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const validation = validateSolutionVideoUrl(urlInput);
  const validPreviewUrl = validation.ok ? validation.url : '';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving]);

  useEffect(() => {
    let cancelled = false;
    if (!validPreviewUrl) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(validPreviewUrl, {
      width: 240,
      margin: 2,
      color: { dark: '#14503c', light: '#ffffff' },
    })
      .then((dataUrl) => {
        if (!cancelled) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [validPreviewUrl]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!validation.ok) {
      setErrorMsg(validation.error);
      return;
    }
    setErrorMsg(null);
    setSaving(true);
    try {
      await onSave(exam, validation.url);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể lưu link video bài giải.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    if (saving) return;
    setErrorMsg(null);
    setSaving(true);
    try {
      await onSave(exam, '');
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể gỡ link video bài giải.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!validPreviewUrl) return;
    try {
      await navigator.clipboard.writeText(validPreviewUrl);
      setCopied(true);
      onNotify?.('Đã sao chép link video bài giải.');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify?.('Không sao chép được tự động, hãy chọn và copy thủ công.');
    }
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `qr-video-giai-${slugifyFilename(exam.name || exam.code)}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/55 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Link video bài giải cho đề ${exam.name}`}
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        className="w-full max-w-xl bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-5 py-4 border-b border-[#dde6e1] dark:border-[#2a3a33] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9] flex items-center gap-2">
              <Video className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
              <span>Link &amp; mã QR video bài giải</span>
            </h2>
            <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-0.5 truncate tabular-nums">
              {exam.name} · Mã đề <strong className="font-mono">{exam.code}</strong>
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Đóng"
            className="p-1.5 rounded-lg text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9] hover:bg-[#eef3f0] dark:hover:bg-[#223029] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="modal-solution-video-url"
              className="block text-sm font-semibold text-[#17231e] dark:text-[#e6eee9]"
            >
              Đường dẫn video bài giải (YouTube, Google Drive, Facebook...)
            </label>
            <input
              id="modal-solution-video-url"
              type="text"
              maxLength={FIELD_LIMITS.VIDEO_URL_MAX}
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                setErrorMsg(null);
              }}
              placeholder="Ví dụ: https://youtu.be/... hoặc https://drive.google.com/..."
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm text-[#17231e] dark:text-[#e6eee9] focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
            <p className="text-xs text-[#546960] dark:text-[#98aea3]">
              Sau khi học sinh nộp bài, hệ thống sẽ tự động hiển thị nút mở video và mã QR để học sinh quét xem lời giải.
            </p>
            {(errorMsg || (!validation.ok && urlInput.trim())) && (
              <p className="text-xs font-medium text-[#b42318] dark:text-[#fda29b]">
                {errorMsg || (!validation.ok ? validation.error : '')}
              </p>
            )}
          </div>

          {validPreviewUrl && (
            <div className="rounded-xl border border-[#dde6e1] dark:border-[#2a3a33] bg-[#f8faf9] dark:bg-[#131c18] p-4 flex flex-col sm:flex-row items-center gap-4">
              <div className="shrink-0 flex flex-col items-center gap-1.5">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`Mã QR video bài giải đề ${exam.name}`}
                    className="w-32 h-32 rounded-lg border border-[#dde6e1] bg-white p-1.5"
                  />
                ) : (
                  <div className="w-32 h-32 rounded-lg border border-dashed border-[#cdd9d2] dark:border-[#34463d] flex items-center justify-center text-[#546960] dark:text-[#98aea3]">
                    <QrCode className="w-8 h-8" />
                  </div>
                )}
                <span className="text-[11px] text-[#546960] dark:text-[#98aea3]">
                  Xem trước mã QR
                </span>
              </div>

              <div className="min-w-0 flex-1 space-y-2.5 w-full text-center sm:text-left">
                <div className="text-xs font-semibold text-[#17231e] dark:text-[#e6eee9]">
                  Đường dẫn hợp lệ — sẵn sàng gửi học sinh
                </div>
                <p className="text-xs font-mono text-[#546960] dark:text-[#98aea3] break-all line-clamp-2">
                  {validPreviewUrl}
                </p>
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                  <a
                    href={validPreviewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-white dark:bg-[#18221e] text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#edf6f1] dark:hover:bg-[#163026] transition-colors whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Mở thử video</span>
                  </a>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? 'Đã chép' : 'Chép link'}</span>
                  </button>
                  {qrDataUrl && (
                    <button
                      type="button"
                      onClick={handleDownloadQr}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Tải mã QR</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="pt-2 border-t border-[#e5ede8] dark:border-[#26352e] flex flex-wrap items-center justify-between gap-2">
            <div>
              {exam.solutionVideoUrl && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleRemove}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef3f2] dark:hover:bg-[#2b1414] transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Gỡ link video</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={saving || !validation.ok}
                className="px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                {saving ? 'Đang lưu...' : 'Lưu link video'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
