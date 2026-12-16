import { useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Maximize2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import {
  describeExamAntiCheatConfig,
  detectAntiCheatPreset,
  FIELD_LIMITS,
  getPresetAntiCheatConfig,
  normalizeMaxViolations,
  resolveExamAntiCheatConfig,
  type ExamAntiCheatConfig,
  type ExamAntiCheatPreset,
} from '../types/exam';

interface AntiCheatConfigPanelProps {
  value: ExamAntiCheatConfig | undefined;
  onChange: (next: ExamAntiCheatConfig) => void;
  title?: string;
  compact?: boolean;
}

export function AntiCheatConfigPanel({
  value,
  onChange,
  title = 'Chế độ chống gian lận & bảo vệ đề thi',
  compact = false,
}: AntiCheatConfigPanelProps) {
  const cfg = resolveExamAntiCheatConfig({ antiCheat: value });
  const activePreset = detectAntiCheatPreset(cfg);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(
    activePreset === 'custom' || (cfg.enabled && !compact),
  );

  const presets: Array<{
    id: Exclude<ExamAntiCheatPreset, 'custom'>;
    label: string;
    hint: string;
  }> = [
    {
      id: 'off',
      label: 'Tắt giám sát',
      hint: 'Làm bài tự do, không khóa màn hình hay chặn thao tác',
    },
    {
      id: 'standard',
      label: 'Tiêu chuẩn',
      hint: 'Thủy vân động, chống chụp màn hình, báo chuyển tab (5 lần)',
    },
    {
      id: 'strict',
      label: 'Nghiêm ngặt',
      hint: 'Toàn màn hình, từng câu một, chống chụp & thu bài (3 lần)',
    },
  ];

  const handleSelectPreset = (presetId: Exclude<ExamAntiCheatPreset, 'custom'>) => {
    const next = getPresetAntiCheatConfig(presetId);
    onChange(next);
    if (presetId === 'off') {
      setShowAdvanced(false);
    }
  };

  const updateField = <K extends keyof ExamAntiCheatConfig>(
    key: K,
    nextVal: ExamAntiCheatConfig[K],
  ) => {
    const merged: ExamAntiCheatConfig = {
      ...cfg,
      [key]: nextVal,
    };
    const anyRuleActive =
      merged.requireFullscreen ||
      merged.detectTabSwitch ||
      merged.blockCopyAndShortcuts ||
      merged.preventScreenshot ||
      merged.dynamicWatermark ||
      merged.requireWebcam ||
      merged.forceSingleQuestion;
    onChange({
      ...merged,
      enabled: key === 'enabled' ? Boolean(nextVal) : anyRuleActive,
    });
  };

  return (
    <div className="rounded-xl border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#131c18] p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9] inline-flex items-center gap-1.5">
            {cfg.enabled ? (
              <ShieldCheck className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
            ) : (
              <ShieldOff className="w-4 h-4 text-[#546960] dark:text-[#98aea3] shrink-0" />
            )}
            <span>{title}</span>
          </h3>
          <p className="text-xs text-[#546960] dark:text-[#98aea3]">
            Trạng thái:{' '}
            <strong
              className={
                cfg.enabled
                  ? 'text-[#14503c] dark:text-[#8fd3b6]'
                  : 'text-[#546960] dark:text-[#98aea3]'
              }
            >
              {describeExamAntiCheatConfig(cfg)}
            </strong>
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="inline-flex items-center gap-1 text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:underline cursor-pointer"
        >
          <span>{showAdvanced ? 'Thu gọn tùy chọn' : 'Tùy chỉnh chi tiết'}</span>
          {showAdvanced ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* 3 Preset Modes */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {presets.map((p) => {
          const isActive = activePreset === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => handleSelectPreset(p.id)}
              className={`text-left px-3 py-2.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                isActive
                  ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6] font-bold'
                  : 'border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
              }`}
            >
              <div className="font-semibold leading-snug flex items-center gap-1.5">
                {p.id === 'off' ? (
                  <ShieldOff className="w-3.5 h-3.5 shrink-0" />
                ) : p.id === 'strict' ? (
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Shield className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{p.label}</span>
              </div>
              <div className="text-[11px] text-[#546960] dark:text-[#98aea3] font-normal mt-0.5 leading-tight">
                {p.hint}
              </div>
            </button>
          );
        })}
      </div>

      {/* Granular Safeguards */}
      {showAdvanced && (
        <div className="pt-2 border-t border-[#dde6e1] dark:border-[#2a3a33] space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
              <input
                type="checkbox"
                checked={cfg.preventScreenshot}
                onChange={(e) => updateField('preventScreenshot', e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="text-[#17231e] dark:text-[#e6eee9]">
                <span className="font-medium inline-flex items-center gap-1">
                  <EyeOff className="w-3.5 h-3.5 text-[#14503c] dark:text-[#8fd3b6]" />
                  Chống chụp màn hình
                </span>
                <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                  Phát hiện PrintScreen, Snipping Tool (Win+Shift+S), Cmd+Shift+3/4/5 — tự che đen đề và xóa bộ nhớ tạm
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
              <input
                type="checkbox"
                checked={cfg.dynamicWatermark}
                onChange={(e) => updateField('dynamicWatermark', e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="text-[#17231e] dark:text-[#e6eee9]">
                <span className="font-medium">Thủy vân định danh động (chống dùng máy khác chụp)</span>
                <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                  Phủ chìm tên học sinh, mã tài khoản &amp; giờ thực di chuyển liên tục trên đề thi để truy vết nếu dùng điện thoại khác chụp
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
              <input
                type="checkbox"
                checked={cfg.detectTabSwitch}
                onChange={(e) => updateField('detectTabSwitch', e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="text-[#17231e] dark:text-[#e6eee9]">
                <span className="font-medium">Phát hiện chuyển tab / rời cửa sổ</span>
                <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                  Tự động ẩn câu hỏi ngay khi học sinh mở tab khác, chia đôi màn hình hoặc chuyển ứng dụng
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
              <input
                type="checkbox"
                checked={cfg.blockCopyAndShortcuts}
                onChange={(e) => updateField('blockCopyAndShortcuts', e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="text-[#17231e] dark:text-[#e6eee9]">
                <span className="font-medium">Chặn sao chép, chuột phải, F12 &amp; in PDF</span>
                <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                  Vô hiệu hóa bôi đen đề bài, Ctrl+C/P/U/S, menu chuột phải và công cụ kiểm tra trình duyệt
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
              <input
                type="checkbox"
                checked={cfg.requireFullscreen}
                onChange={(e) => updateField('requireFullscreen', e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="text-[#17231e] dark:text-[#e6eee9]">
                <span className="font-medium inline-flex items-center gap-1">
                  <Maximize2 className="w-3.5 h-3.5 text-[#14503c] dark:text-[#8fd3b6]" />
                  Bắt buộc toàn màn hình (Fullscreen)
                </span>
                <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                  Tạm che đề và tính vi phạm mỗi khi thí sinh thoát chế độ toàn màn hình
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm">
              <input
                type="checkbox"
                checked={cfg.forceSingleQuestion}
                onChange={(e) => updateField('forceSingleQuestion', e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="text-[#17231e] dark:text-[#e6eee9]">
                <span className="font-medium">Ép hiển thị từng câu một</span>
                <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                  Ngăn học sinh thu nhỏ màn hình hoặc dùng điện thoại khác chụp cùng lúc nhiều câu hỏi
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer select-none text-sm sm:col-span-2">
              <input
                type="checkbox"
                checked={cfg.requireWebcam}
                onChange={(e) => updateField('requireWebcam', e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[#14503c] rounded cursor-pointer"
              />
              <span className="text-[#17231e] dark:text-[#e6eee9]">
                <span className="font-medium inline-flex items-center gap-1">
                  <Camera className="w-3.5 h-3.5 text-[#14503c] dark:text-[#8fd3b6]" />
                  Yêu cầu bật Camera giám sát khi thi (tùy chọn)
                </span>
                <span className="block text-xs text-[#546960] dark:text-[#98aea3]">
                  Học sinh phải cấp quyền camera trước khi vào đề; nếu tắt/ngắt camera giữa chừng sẽ bị cảnh báo &amp; ghi vi phạm (không lưu video lên máy chủ)
                </span>
              </span>
            </label>
          </div>

          <div className="pt-2.5 border-t border-[#dde6e1] dark:border-[#2a3a33] flex flex-wrap items-center justify-between gap-3">
            <label
              htmlFor="anticheat-max-violations"
              className="text-xs font-semibold text-[#17231e] dark:text-[#e6eee9]"
            >
              Xử lý khi vượt ngưỡng vi phạm (tối đa {FIELD_LIMITS.MAX_VIOLATIONS_MAX}):
            </label>
            <select
              id="anticheat-max-violations"
              value={cfg.maxViolations}
              disabled={!cfg.enabled}
              onChange={(e) =>
                updateField('maxViolations', normalizeMaxViolations(e.target.value))
              }
              className="px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-[#14503c]"
            >
              <option value={0}>Chỉ cảnh báo &amp; ghi nhật ký (không tự thu bài)</option>
              <option value={1}>Tự động thu bài ngay sau 1 lần vi phạm</option>
              <option value={2}>Tự động thu bài sau 2 lần vi phạm</option>
              <option value={3}>Tự động thu bài sau 3 lần vi phạm (Khuyên dùng)</option>
              <option value={5}>Tự động thu bài sau 5 lần vi phạm</option>
              <option value={7}>Tự động thu bài sau 7 lần vi phạm</option>
              <option value={10}>Tự động thu bài sau 10 lần vi phạm</option>
            </select>
          </div>
        </div>
      )}
    </div>
  );
}
