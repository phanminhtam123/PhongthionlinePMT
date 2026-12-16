import { useEffect } from 'react';
import { AlertTriangle, Loader2, LogOut, X } from 'lucide-react';

export interface LogoutConfirmModalProps {
  open: boolean;
  mode: 'google' | 'classroom';
  accountLabel: string;
  accountSubLabel?: string;
  isTakingExam?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function LogoutConfirmModal({
  open,
  mode,
  accountLabel,
  accountSubLabel,
  isTakingExam = false,
  busy = false,
  onCancel,
  onConfirm,
}: LogoutConfirmModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const isClassroom = mode === 'classroom';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => {
        if (!busy) onCancel();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="logout-confirm-title"
    >
      <div
        className="w-full max-w-md bg-[var(--card-bg)] border border-[var(--card-border)] rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--card-border)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#fef3f2] dark:bg-[#2b1414] border border-[#f5c2c0] dark:border-[#5b2523] text-[#b42318] dark:text-[#fda29b] flex items-center justify-center shrink-0">
              <LogOut className="w-4 h-4" />
            </div>
            <h2
              id="logout-confirm-title"
              className="text-base font-bold text-[var(--ink)] truncate"
            >
              {isClassroom ? 'Xác nhận rời lớp & đăng xuất' : 'Xác nhận đăng xuất'}
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Đóng hộp thoại xác nhận"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--canvas-bg)] transition-colors disabled:opacity-40 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          <p className="text-sm text-[var(--ink)] leading-relaxed">
            {isClassroom
              ? 'Bạn có chắc muốn rời khỏi phiên lớp học hiện tại không? Bạn sẽ cần nhập lại mã lớp và mật khẩu nếu muốn vào lại.'
              : 'Bạn có chắc muốn đăng xuất khỏi tài khoản hiện tại không?'}
          </p>

          {(accountLabel || accountSubLabel) && (
            <div className="rounded-xl border border-[var(--card-border)] bg-[var(--canvas-bg)] px-3.5 py-2.5 space-y-0.5">
              {accountLabel && (
                <div className="text-sm font-semibold text-[var(--ink)] truncate">
                  {accountLabel}
                </div>
              )}
              {accountSubLabel && (
                <div className="text-xs text-[var(--muted)] truncate">{accountSubLabel}</div>
              )}
            </div>
          )}

          {isTakingExam && (
            <div className="rounded-xl border border-[#f59e0b]/50 bg-[#fffbeb] dark:bg-[#2a210a] px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-[#92400e] dark:text-[#fcd34d]">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                <strong>Đang trong bài thi:</strong> Nếu đăng xuất ngay lúc này, bài làm chưa nộp sẽ không gửi được về bảng điểm của giáo viên.
              </span>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 border-t border-[var(--card-border)] bg-[var(--canvas-bg)]/60 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm font-semibold text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            Hủy bỏ
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#b42318] hover:bg-[#912018] text-white text-sm font-semibold transition-colors disabled:opacity-60 whitespace-nowrap cursor-pointer"
          >
            {busy ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <LogOut className="w-4 h-4" />
            )}
            <span>
              {busy
                ? 'Đang đăng xuất...'
                : isClassroom
                  ? 'Rời lớp & đăng xuất'
                  : 'Đăng xuất'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
