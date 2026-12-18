import { useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  MonitorDown,
  MoreVertical,
  PlusSquare,
  Share,
  Smartphone,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'footer';
  onNotify?: (message: string) => void;
}

export function PWAInstallButton({
  variant = 'header',
  onNotify,
}: PWAInstallButtonProps) {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isAndroid,
    isMobile,
    isInAppBrowser,
    install,
  } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [installing, setInstalling] = useState(false);

  // Automatically hide when already running as an installed standalone PWA
  if (isInstalled) {
    return null;
  }

  const labelShort = 'Cài app';
  const labelFull = isMobile ? 'Cài vào màn hình chính' : 'Cài app vào máy';

  const handleClick = async () => {
    if (isInstallable) {
      setInstalling(true);
      try {
        const outcome = await install();
        if (outcome === 'accepted') {
          onNotify?.(
            isMobile
              ? 'Đã thêm ứng dụng "Thi Toán" vào màn hình chính!'
              : 'Đã cài đặt ứng dụng "Phòng thi Toán online" vào máy tính!',
          );
          return;
        }
        if (outcome === 'dismissed') {
          return;
        }
      } finally {
        setInstalling(false);
      }
    }
    setShowGuide(true);
  };

  return (
    <>
      {variant === 'header' ? (
        <button
          type="button"
          onClick={handleClick}
          disabled={installing}
          title={labelFull}
          aria-label={labelFull}
          className="inline-flex items-center justify-center gap-1.5 w-9 h-9 sm:w-auto sm:h-auto sm:px-3 sm:py-1.5 rounded-lg bg-white/12 hover:bg-white/22 border border-white/20 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
        >
          {isMobile ? (
            <Smartphone className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-[#f2c14e]" />
          ) : (
            <MonitorDown className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-[#f2c14e]" />
          )}
          <span className="hidden sm:inline md:hidden">{labelShort}</span>
          <span className="hidden md:inline">{labelFull}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={handleClick}
          disabled={installing}
          className="inline-flex items-center gap-1.5 font-medium text-[#17231e] dark:text-[#e6eee9] hover:text-[#14503c] dark:hover:text-[#8fd3b6] transition-colors cursor-pointer disabled:opacity-60"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{labelFull}</span>
        </button>
      )}

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-title"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] shadow-xl overflow-hidden text-left"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="bg-[#14503c] text-white px-5 py-4 border-b-4 border-[#f2c14e] flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src="/pwa-192x192.png"
                  alt="Biểu tượng Phòng thi Toán online"
                  className="w-10 h-10 rounded-xl shrink-0 shadow-sm"
                />
                <div className="min-w-0">
                  <h3 id="pwa-install-title" className="text-base font-bold leading-tight truncate">
                    {isMobile ? 'Cài vào màn hình chính' : 'Cài ứng dụng vào máy tính'}
                  </h3>
                  <p className="text-xs text-white/80 mt-0.5 truncate">
                    Phòng thi Toán online · Mở nhanh như ứng dụng riêng
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Đóng hướng dẫn cài ứng dụng"
                className="p-1.5 rounded-lg hover:bg-white/15 text-white/85 hover:text-white transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-4 text-sm text-[#17231e] dark:text-[#e6eee9]">
              {isInAppBrowser && (
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 p-3.5 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                  <div className="font-bold flex items-center gap-1.5">
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    <span>Đang mở trong trình duyệt Zalo / Messenger</span>
                  </div>
                  <p>
                    Hãy bấm biểu tượng menu góc trên rồi chọn{' '}
                    <strong>{isIOS ? 'Mở bằng Safari' : 'Mở bằng trình duyệt Chrome'}</strong> để cài đặt ứng dụng vào màn hình chính.
                  </p>
                </div>
              )}

              {isIOS ? (
                <ol className="space-y-3 text-sm leading-relaxed">
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-[#14503c] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <span>
                      Mở trang này bằng trình duyệt <strong>Safari</strong> trên iPhone / iPad.
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-[#14503c] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <span>
                      Chạm biểu tượng <strong>Chia sẻ</strong>{' '}
                      <Share className="w-4 h-4 inline-block align-text-bottom text-[#14503c] dark:text-[#8fd3b6]" />{' '}
                      ở thanh công cụ phía dưới (hoặc góc trên trên iPad).
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-[#14503c] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <span>
                      Cuộn xuống chọn <strong>Thêm vào MH chính</strong>{' '}
                      <PlusSquare className="w-4 h-4 inline-block align-text-bottom text-[#14503c] dark:text-[#8fd3b6]" />{' '}
                      rồi bấm <strong>Thêm</strong>.
                    </span>
                  </li>
                </ol>
              ) : isAndroid ? (
                <ol className="space-y-3 text-sm leading-relaxed">
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-[#14503c] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <span>
                      Mở trang này bằng trình duyệt <strong>Chrome</strong> (hoặc Samsung Internet / Edge).
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-[#14503c] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <span>
                      Chạm biểu tượng menu <strong>3 chấm</strong>{' '}
                      <MoreVertical className="w-4 h-4 inline-block align-text-bottom text-[#14503c] dark:text-[#8fd3b6]" />{' '}
                      ở góc trên bên phải trình duyệt.
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-[#14503c] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <span>
                      Chọn <strong>Cài đặt ứng dụng</strong> hoặc <strong>Thêm vào màn hình chính</strong> rồi xác nhận <strong>Cài đặt</strong>.
                    </span>
                  </li>
                </ol>
              ) : (
                <ol className="space-y-3 text-sm leading-relaxed">
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-[#14503c] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <span>
                      Mở ứng dụng ở tab trình duyệt <strong>Chrome</strong> hoặc <strong>Microsoft Edge</strong> (nếu đang xem trong khung nhúng, hãy mở ra tab mới).
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-[#14503c] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <span>
                      Bấm biểu tượng <strong>Cài đặt ứng dụng</strong>{' '}
                      <MonitorDown className="w-4 h-4 inline-block align-text-bottom text-[#14503c] dark:text-[#8fd3b6]" />{' '}
                      ở góc phải thanh địa chỉ (hoặc vào menu <strong>⋮ → Lưu và chia sẻ → Cài đặt trang dưới dạng ứng dụng</strong>).
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="w-6 h-6 rounded-full bg-[#14503c] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <span>
                      Bấm <strong>Cài đặt (Install)</strong> để tạo biểu tượng ngoài màn hình Desktop / thanh tác vụ và mở cửa sổ độc lập.
                    </span>
                  </li>
                </ol>
              )}

              <div className="rounded-xl bg-[#f3f6f4] dark:bg-[#101714] border border-[#dde6e1] dark:border-[#24322b] px-3.5 py-2.5 flex items-center gap-2 text-xs text-[#546960] dark:text-[#98aea3]">
                <CheckCircle2 className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
                <span>
                  Cài đặt nhẹ, không tốn dung lượng, tự cập nhật phiên bản mới và mở toàn màn hình không vướng thanh địa chỉ.
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                {isInstallable && (
                  <button
                    type="button"
                    onClick={async () => {
                      setShowGuide(false);
                      await handleClick();
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-sm font-semibold transition-colors cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Cài ngay</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="px-4 py-2 rounded-lg bg-[#e8efeb] hover:bg-[#dbe6e0] dark:bg-[#223029] dark:hover:bg-[#2b3c33] text-[#17231e] dark:text-[#e6eee9] text-sm font-semibold transition-colors cursor-pointer"
                >
                  Đã hiểu
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
