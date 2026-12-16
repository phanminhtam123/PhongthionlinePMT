import { useEffect } from 'react';
import {
  BookOpen,
  Check,
  Clock,
  Columns2,
  Eye,
  LayoutList,
  Maximize2,
  Minimize2,
  Moon,
  Palette,
  RotateCcw,
  Rows2,
  SlidersHorizontal,
  Sun,
  Type,
  X,
} from 'lucide-react';
import {
  APP_PALETTES,
  DEFAULT_UI_PREFERENCES,
  type AppSurfaceMode,
  type AppTextScale,
  type ExamFontSize,
  type ExamLayoutMode,
  type ExamTimerStyle,
  type UiPreferences,
} from '../lib/uiPreferences';

interface AppearanceSettingsModalProps {
  open: boolean;
  prefs: UiPreferences;
  onChange: (patch: Partial<UiPreferences>) => void;
  onReset: () => void;
  onClose: () => void;
  /** Highlight exam-taking options first when opened directly from a student exam */
  prioritizeExamSection?: boolean;
}

export function AppearanceSettingsModal({
  open,
  prefs,
  onChange,
  onReset,
  onClose,
  prioritizeExamSection = false,
}: AppearanceSettingsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const isDefault = JSON.stringify(prefs) === JSON.stringify(DEFAULT_UI_PREFERENCES);

  const examSection = (
    <section className="space-y-4">
      <div className="flex items-center gap-2 border-b border-[#e5ede8] dark:border-[#26352e] pb-2">
        <SlidersHorizontal className="w-4 h-4 text-[var(--accent)]" />
        <h3 className="text-sm font-bold text-[var(--ink)]">
          Giao diện làm bài của học sinh
        </h3>
      </div>

      {/* Exam Question Layout Mode */}
      <div className="space-y-2">
        <div className="text-xs font-semibold text-[var(--muted)]">
          Cách hiển thị câu hỏi khi làm bài
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {(
            [
              {
                id: 'all',
                title: 'Toàn bộ đề (cuộn dọc)',
                desc: 'Xem liền mạch tất cả câu theo Phần I, II, III.',
                icon: LayoutList,
              },
              {
                id: 'single',
                title: 'Từng câu tập trung',
                desc: 'Hiển thị 1 câu/màn hình, dùng phím ← / → để chuyển.',
                icon: Eye,
              },
            ] as Array<{ id: ExamLayoutMode; title: string; desc: string; icon: typeof LayoutList }>
          ).map((item) => {
            const Icon = item.icon;
            const active = prefs.examLayout === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChange({ examLayout: item.id })}
                className={`text-left p-3 rounded-xl border transition-colors cursor-pointer ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)]'
                    : 'border-[var(--card-border)] hover:border-[var(--accent)]/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
                    <Icon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span>{item.title}</span>
                  </span>
                  {active && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                </div>
                <p className="text-[11px] text-[var(--muted)] mt-1 leading-relaxed">
                  {item.desc}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Exam Font Size */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--muted)]">
            Cỡ chữ đề thi &amp; công thức Toán
          </span>
          <span className="text-[11px] font-mono text-[var(--muted)]">
            {prefs.examFontSize === 'sm'
              ? 'Nhỏ'
              : prefs.examFontSize === 'md'
                ? 'Vừa (mặc định)'
                : prefs.examFontSize === 'lg'
                  ? 'Lớn'
                  : 'Rất lớn'}
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1.5 p-1 rounded-lg bg-[#f1f5f3] dark:bg-[#121a17]">
          {(
            [
              { id: 'sm', label: 'Nhỏ', sample: 'A' },
              { id: 'md', label: 'Vừa', sample: 'A' },
              { id: 'lg', label: 'Lớn', sample: 'A+' },
              { id: 'xl', label: 'Rất lớn', sample: 'A++' },
            ] as Array<{ id: ExamFontSize; label: string; sample: string }>
          ).map((opt) => {
            const active = prefs.examFontSize === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({ examFontSize: opt.id })}
                className={`py-2 px-2 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Multiple-Choice Option Columns */}
      <div className="space-y-2">
        <div className="text-xs font-semibold text-[var(--muted)]">
          Bố cục đáp án trắc nghiệm (A, B, C, D)
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onChange({ mcColumns: 1 })}
            className={`inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              prefs.mcColumns === 1
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)] text-[var(--accent)]'
                : 'border-[var(--card-border)] text-[var(--ink)] hover:border-[var(--accent)]/50'
            }`}
          >
            <Rows2 className="w-3.5 h-3.5 shrink-0" />
            <span>1 cột dọc (dễ đọc)</span>
          </button>
          <button
            type="button"
            onClick={() => onChange({ mcColumns: 2 })}
            className={`inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              prefs.mcColumns === 2
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)] text-[var(--accent)]'
                : 'border-[var(--card-border)] text-[var(--ink)] hover:border-[var(--accent)]/50'
            }`}
          >
            <Columns2 className="w-3.5 h-3.5 shrink-0" />
            <span>2 cột song song (A–B / C–D)</span>
          </button>
        </div>
      </div>

      {/* Countdown Timer Style */}
      <div className="space-y-2">
        <div className="text-xs font-semibold text-[var(--muted)] flex items-center gap-1.5">
          <Clock className="w-3.5 h-3.5" />
          <span>Kiểu đồng hồ đếm ngược</span>
        </div>
        <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-[#f1f5f3] dark:bg-[#121a17]">
          {(
            [
              { id: 'dial', label: 'Vòng tròn' },
              { id: 'digital', label: 'Bảng số lớn' },
              { id: 'minimal', label: 'Gọn nhẹ' },
            ] as Array<{ id: ExamTimerStyle; label: string }>
          ).map((item) => {
            const active = prefs.timerStyle === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChange({ timerStyle: item.id })}
                className={`py-2 px-2 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Distraction-free Exam Focus Toggle */}
      <label className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[var(--card-border)] cursor-pointer hover:border-[var(--accent)]/50 transition-colors">
        <div className="min-w-0">
          <div className="text-xs font-bold text-[var(--ink)] flex items-center gap-1.5">
            {prefs.focusMode ? (
              <Minimize2 className="w-3.5 h-3.5 text-[var(--accent)]" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5 text-[var(--accent)]" />
            )}
            <span>Chế độ tập trung tối đa khi thi</span>
          </div>
          <p className="text-[11px] text-[var(--muted)] mt-0.5">
            Ẩn thanh tiêu đề và chân trang khi đang làm bài để dành toàn bộ không gian cho đề thi.
          </p>
        </div>
        <input
          type="checkbox"
          checked={prefs.focusMode}
          onChange={(e) => onChange({ focusMode: e.target.checked })}
          className="w-4 h-4 accent-[var(--board)] shrink-0 cursor-pointer"
        />
      </label>
    </section>
  );

  const appSection = (
    <section className="space-y-4">
      <div className="flex items-center gap-2 border-b border-[#e5ede8] dark:border-[#26352e] pb-2">
        <Palette className="w-4 h-4 text-[var(--accent)]" />
        <h3 className="text-sm font-bold text-[var(--ink)]">
          Giao diện toàn ứng dụng
        </h3>
      </div>

      {/* Surface / Reading Background Mode */}
      <div className="space-y-2">
        <div className="text-xs font-semibold text-[var(--muted)]">
          Chế độ nền đọc bài
        </div>
        <div className="grid grid-cols-3 gap-2">
          {(
            [
              {
                id: 'light',
                label: 'Sáng chuẩn',
                icon: Sun,
                swatchBg: '#f3f6f4',
                swatchCard: '#ffffff',
                swatchInk: '#17231e',
              },
              {
                id: 'sepia',
                label: 'Giấy dịu mắt',
                icon: BookOpen,
                swatchBg: '#f5efe2',
                swatchCard: '#fdfaf2',
                swatchInk: '#292117',
              },
              {
                id: 'dark',
                label: 'Tối bảo vệ mắt',
                icon: Moon,
                swatchBg: '#101714',
                swatchCard: '#18221e',
                swatchInk: '#e6eee9',
              },
            ] as Array<{
              id: AppSurfaceMode;
              label: string;
              icon: typeof Sun;
              swatchBg: string;
              swatchCard: string;
              swatchInk: string;
            }>
          ).map((mode) => {
            const Icon = mode.icon;
            const active = prefs.surface === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() => onChange({ surface: mode.id })}
                className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)]'
                    : 'border-[var(--card-border)] hover:border-[var(--accent)]/50'
                }`}
              >
                <div
                  className="h-9 rounded-lg border border-black/10 p-1.5 flex items-center justify-between mb-2"
                  style={{ backgroundColor: mode.swatchBg }}
                >
                  <span
                    className="w-6 h-full rounded border border-black/10"
                    style={{ backgroundColor: mode.swatchCard }}
                  />
                  <Icon className="w-3.5 h-3.5" style={{ color: mode.swatchInk }} />
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold text-[var(--ink)] truncate">
                    {mode.label}
                  </span>
                  {active && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Color Palette Picker */}
      <div className="space-y-2">
        <div className="text-xs font-semibold text-[var(--muted)]">
          Bảng màu chủ đạo
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {APP_PALETTES.map((pal) => {
            const active = prefs.palette === pal.id;
            return (
              <button
                key={pal.id}
                type="button"
                onClick={() => onChange({ palette: pal.id })}
                className={`flex items-center gap-3 p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)]'
                    : 'border-[var(--card-border)] hover:border-[var(--accent)]/50'
                }`}
              >
                <span
                  className="w-8 h-8 rounded-lg shrink-0 flex items-end justify-end p-1 border border-black/10"
                  style={{ backgroundColor: pal.primary }}
                  aria-hidden="true"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-sm"
                    style={{ backgroundColor: pal.accent }}
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-bold text-[var(--ink)] truncate">
                      {pal.name}
                    </span>
                    {active && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                  </div>
                  <div className="text-[11px] text-[var(--muted)] truncate">
                    {pal.description}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* App Text Scale & Container Width */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-[var(--muted)] flex items-center gap-1.5">
            <Type className="w-3.5 h-3.5" />
            <span>Cỡ chữ giao diện app</span>
          </div>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#f1f5f3] dark:bg-[#121a17]">
            {(
              [
                { id: 'compact', label: 'Gọn' },
                { id: 'normal', label: 'Chuẩn' },
                { id: 'large', label: 'Lớn' },
              ] as Array<{ id: AppTextScale; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({ textScale: opt.id })}
                className={`py-1.5 px-2 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  prefs.textScale === opt.id
                    ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-[var(--muted)]">
            Độ rộng khung nội dung
          </div>
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#f1f5f3] dark:bg-[#121a17]">
            <button
              type="button"
              onClick={() => onChange({ widthMode: 'standard' })}
              className={`py-1.5 px-2 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                prefs.widthMode === 'standard'
                  ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              Tiêu chuẩn
            </button>
            <button
              type="button"
              onClick={() => onChange({ widthMode: 'wide' })}
              className={`py-1.5 px-2 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                prefs.widthMode === 'wide'
                  ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              Mở rộng
            </button>
          </div>
        </div>
      </div>
    </section>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Tùy chỉnh giao diện ứng dụng và làm bài"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[90vh] bg-[var(--card-bg)] border border-[var(--card-border)] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-5 py-4 border-b border-[var(--card-border)] flex items-center justify-between gap-3 shrink-0">
          <div>
            <h2 className="text-base font-bold text-[var(--ink)]">
              Tùy chỉnh giao diện
            </h2>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Tự động lưu trên thiết bị và áp dụng ngay lập tức
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng tùy chỉnh giao diện"
            className="p-2 rounded-lg border border-[var(--card-border)] text-[var(--muted)] hover:text-[var(--ink)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6">
          {prioritizeExamSection ? (
            <>
              {examSection}
              {appSection}
            </>
          ) : (
            <>
              {appSection}
              {examSection}
            </>
          )}
        </div>

        <footer className="px-5 py-3.5 border-t border-[var(--card-border)] flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            disabled={isDefault}
            onClick={onReset}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--muted)] hover:text-[var(--ink)] disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Khôi phục mặc định</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-[var(--board)] hover:bg-[var(--board-hover)] text-white text-xs font-bold whitespace-nowrap transition-colors cursor-pointer"
          >
            Xong
          </button>
        </footer>
      </div>
    </div>
  );
}
