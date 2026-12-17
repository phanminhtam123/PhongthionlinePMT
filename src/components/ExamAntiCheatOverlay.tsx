import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  EyeOff,
  Maximize2,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  describeExamAntiCheatConfig,
  type AntiCheatReport,
  type AntiCheatViolationEvent,
  type AntiCheatViolationType,
  type ExamAntiCheatConfig,
} from '../types/exam';

export function createInitialAntiCheatReport(webcamActive = false): AntiCheatReport {
  return {
    violationCount: 0,
    screenshotAttempts: 0,
    tabSwitchCount: 0,
    fullscreenExitCount: 0,
    blurSeconds: 0,
    autoSubmitted: false,
    ...(webcamActive ? { webcamActive: true } : {}),
    events: [],
  };
}

export const VIOLATION_TYPE_LABELS: Record<AntiCheatViolationType, string> = {
  tab_switch: 'Chuyển tab / rời trình duyệt',
  window_blur: 'Rời khỏi cửa sổ thi',
  fullscreen_exit: 'Thoát chế độ toàn màn hình',
  screenshot_attempt: 'Nghi vấn chụp màn hình',
  copy_paste: 'Sao chép / cắt dán / chuột phải',
  devtools_shortcut: 'Mở công cụ trình duyệt (F12)',
  print_attempt: 'Thử in hoặc xuất PDF đề',
  window_resize: 'Thu nhỏ / chia đôi cửa sổ',
  camera_off: 'Tắt hoặc ngắt kết nối Camera',
};

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

interface AntiCheatPreExamNoticeProps {
  config: ExamAntiCheatConfig;
  webcamStream: MediaStream | null;
  webcamError: string;
  requestingWebcam: boolean;
  onRequestWebcam: () => void;
}

export function AntiCheatPreExamNotice({
  config,
  webcamStream,
  webcamError,
  requestingWebcam,
  onRequestWebcam,
}: AntiCheatPreExamNoticeProps) {
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = previewVideoRef.current;
    if (!el) return;
    if (webcamStream) {
      el.srcObject = webcamStream;
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [webcamStream]);

  if (!config.enabled) return null;

  const activeProtections: string[] = [];
  if (config.requireFullscreen) {
    activeProtections.push('Bắt buộc làm bài ở chế độ toàn màn hình (Fullscreen).');
  }
  if (config.detectTabSwitch) {
    activeProtections.push('Tự động ẩn câu hỏi và ghi nhận vi phạm nếu chuyển tab, rời cửa sổ hoặc chia đôi màn hình.');
  }
  if (config.preventScreenshot) {
    activeProtections.push('Chặn và phát hiện chụp màn hình (PrintScreen, Snipping Tool, Cmd+Shift) kèm xóa bộ nhớ tạm.');
  }
  if (config.dynamicWatermark) {
    activeProtections.push('Hiển thị thủy vân định danh (họ tên, mã tài khoản, giờ thực) di chuyển liên tục trên đề thi.');
  }
  if (config.blockCopyAndShortcuts) {
    activeProtections.push('Khóa sao chép đề bài, chuột phải, phím tắt F12 và chức năng in trang.');
  }
  if (config.forceSingleQuestion) {
    activeProtections.push('Chỉ hiển thị từng câu hỏi một trên màn hình.');
  }
  if (config.requireWebcam) {
    activeProtections.push('Yêu cầu bật Camera giám sát liên tục trong suốt thời gian làm bài.');
  }

  return (
    <div className="rounded-xl border border-[#b45309]/40 bg-[#fffbeb] dark:bg-[#2a2110] p-4 space-y-3">
      <div className="flex items-start gap-2.5">
        <ShieldCheck className="w-5 h-5 text-[#b45309] dark:text-[#fcd34d] shrink-0 mt-0.5" />
        <div className="space-y-1 min-w-0">
          <h3 className="text-sm font-bold text-[#92400e] dark:text-[#fde68a]">
            Bài thi đang bật chế độ chống gian lận
          </h3>
          <p className="text-xs text-[#78350f] dark:text-[#fcd34d]">
            {describeExamAntiCheatConfig(config)}
            {config.maxViolations > 0
              ? ` · Hệ thống sẽ tự động thu bài ngay khi chạm mốc ${config.maxViolations} lần vi phạm.`
              : ' · Mọi thao tác bất thường sẽ được ghi lại gửi giáo viên.'}
          </p>
        </div>
      </div>

      <ul className="text-xs text-[#78350f] dark:text-[#fde68a]/90 space-y-1 pl-5 list-disc">
        {activeProtections.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>

      {config.requireWebcam && (
        <div className="pt-2.5 border-t border-[#f59e0b]/30 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0 flex-1">
            <div className="text-xs font-bold text-[#92400e] dark:text-[#fde68a] flex items-center gap-1.5">
              <Camera className="w-4 h-4 shrink-0" />
              <span>Kiểm tra Camera giám sát trước khi vào thi</span>
            </div>
            {webcamStream ? (
              <p className="text-xs text-[#0f6b4b] dark:text-[#7ee0b8] font-semibold">
                Camera đã sẵn sàng (hình ảnh chỉ kiểm tra tại máy của em, không tải lên máy chủ).
              </p>
            ) : (
              <p className="text-xs text-[#78350f] dark:text-[#fcd34d]">
                Vui lòng bấm &ldquo;Bật Camera kiểm tra&rdquo; và chọn Cho phép (Allow) trên trình duyệt.
              </p>
            )}
            {webcamError && (
              <p className="text-xs font-semibold text-[#b42318] dark:text-[#fda29b]">
                {webcamError}
              </p>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {webcamStream && (
              <video
                ref={previewVideoRef}
                autoPlay
                muted
                playsInline
                className="w-24 h-16 rounded-lg object-cover border border-[#14503c] bg-black -scale-x-100"
              />
            )}
            <button
              type="button"
              disabled={requestingWebcam}
              onClick={onRequestWebcam}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>
                {requestingWebcam
                  ? 'Đang mở...'
                  : webcamStream
                    ? 'Camera đã bật'
                    : 'Bật Camera kiểm tra'}
              </span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface ExamAntiCheatRuntimeProps {
  active: boolean;
  config: ExamAntiCheatConfig;
  studentName: string;
  studentIdentifier: string;
  examOrRoomCode: string;
  webcamStream: MediaStream | null;
  onUpdateWebcamStream: (stream: MediaStream | null) => void;
  reportRef: MutableRefObject<AntiCheatReport>;
  suspendFocusDetectionRef?: MutableRefObject<number>;
  onAutoSubmitViolation: (snapshot: AntiCheatReport) => void;
  onNotify: (msg: string) => void;
}

export function ExamAntiCheatRuntime({
  active,
  config,
  studentName,
  studentIdentifier,
  examOrRoomCode,
  webcamStream,
  onUpdateWebcamStream,
  reportRef,
  suspendFocusDetectionRef,
  onAutoSubmitViolation,
  onNotify,
}: ExamAntiCheatRuntimeProps) {
  const [violationCount, setViolationCount] = useState(0);
  const [screenshotAttempts, setScreenshotAttempts] = useState(0);
  const [lastWarningMsg, setLastWarningMsg] = useState('');
  const [screenshotShieldActive, setScreenshotShieldActive] = useState(false);
  const [blurShieldActive, setBlurShieldActive] = useState(false);
  const [fullscreenMissing, setFullscreenMissing] = useState(false);
  const [cameraMissing, setCameraMissing] = useState(false);
  const [clockText, setClockText] = useState(() =>
    new Date().toLocaleTimeString('vi-VN', { hour12: false }),
  );
  const [watermarkStep, setWatermarkStep] = useState(0);

  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const blurStartedAtRef = useRef<number | null>(null);
  const lastFocusViolationAtRef = useRef<number>(0);
  const lastScreenshotAtRef = useRef<number>(0);
  const lastShortcutWarnAtRef = useRef<number>(0);
  const lastResizeWarnAtRef = useRef<number>(0);
  const lastCameraWarnAtRef = useRef<number>(0);
  const autoSubmitTriggeredRef = useRef<boolean>(false);
  const shieldTimerRef = useRef<number | null>(null);
  const metaShiftPressedAtRef = useRef<number>(0);

  const triggerScreenshotShield = useCallback((durationMs = 2800) => {
    setScreenshotShieldActive(true);
    if (shieldTimerRef.current) {
      window.clearTimeout(shieldTimerRef.current);
    }
    shieldTimerRef.current = window.setTimeout(() => {
      setScreenshotShieldActive(false);
    }, durationMs);

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        void navigator.clipboard.writeText('').catch(() => {});
      }
    } catch {
      // Clipboard API may be blocked if document is unfocused
    }
  }, []);

  const recordViolation = useCallback(
    (type: AntiCheatViolationType, detail: string) => {
      if (!active || !config.enabled || autoSubmitTriggeredRef.current) return;

      const rep = reportRef.current;
      const now = Date.now();
      rep.violationCount += 1;
      if (type === 'screenshot_attempt') rep.screenshotAttempts += 1;
      if (type === 'tab_switch' || type === 'window_blur') rep.tabSwitchCount += 1;
      if (type === 'fullscreen_exit') rep.fullscreenExitCount += 1;

      const evt: AntiCheatViolationEvent = {
        type,
        label: detail.slice(0, 160),
        timestampMs: now,
      };
      if (rep.events.length < 30) {
        rep.events.push(evt);
      }

      setViolationCount(rep.violationCount);
      setScreenshotAttempts(rep.screenshotAttempts);
      setLastWarningMsg(`${VIOLATION_TYPE_LABELS[type]} — ${detail}`);

      const limit = config.maxViolations;
      if (limit > 0 && rep.violationCount >= limit) {
        autoSubmitTriggeredRef.current = true;
        rep.autoSubmitted = true;
        onNotify(
          `Đã đạt ngưỡng ${limit} lần vi phạm quy chế thi. Hệ thống tự động nộp bài của em.`,
        );
        onAutoSubmitViolation({
          ...rep,
          autoSubmitted: true,
          events: [...rep.events],
        });
      } else if (limit > 0) {
        onNotify(
          `Cảnh báo (${rep.violationCount}/${limit}): ${VIOLATION_TYPE_LABELS[type]}.`,
        );
      } else {
        onNotify(`Đã ghi nhận nhắc nhở (${rep.violationCount}): ${VIOLATION_TYPE_LABELS[type]}.`);
      }
    },
    [active, config.enabled, config.maxViolations, onAutoSubmitViolation, onNotify, reportRef],
  );

  useEffect(() => {
    if (!active) {
      setViolationCount(0);
      setScreenshotAttempts(0);
      setLastWarningMsg('');
      setScreenshotShieldActive(false);
      setBlurShieldActive(false);
      setFullscreenMissing(false);
      setCameraMissing(false);
      autoSubmitTriggeredRef.current = false;
      blurStartedAtRef.current = null;
    }
  }, [active]);

  // Manage body print & text selection locks while anti-cheat is active
  useEffect(() => {
    if (!active || !config.enabled || !config.blockCopyAndShortcuts) return;
    document.body.classList.add('exam-anticheat-noprint', 'exam-anticheat-noselect');
    return () => {
      document.body.classList.remove('exam-anticheat-noprint', 'exam-anticheat-noselect');
    };
  }, [active, config.enabled, config.blockCopyAndShortcuts]);

  // Dynamic watermark clock & slow grid offset drift (prevents simple cropping/editing of second-device photos)
  useEffect(() => {
    if (!active || !config.enabled || !config.dynamicWatermark) return;
    const iv = window.setInterval(() => {
      setClockText(new Date().toLocaleTimeString('vi-VN', { hour12: false }));
      setWatermarkStep((s) => (s + 1) % 12);
    }, 8000);
    return () => window.clearInterval(iv);
  }, [active, config.enabled, config.dynamicWatermark]);

  // Initial fullscreen check + exit detection
  useEffect(() => {
    if (!active || !config.enabled || !config.requireFullscreen) {
      setFullscreenMissing(false);
      return;
    }
    const fullscreenSupported =
      typeof document.fullscreenEnabled === 'boolean' ? document.fullscreenEnabled : true;
    if (!fullscreenSupported) {
      setFullscreenMissing(false);
      return;
    }

    setFullscreenMissing(!document.fullscreenElement);

    const onFullscreenChange = () => {
      if (!active) return;
      const isFs = Boolean(document.fullscreenElement);
      const isPickerSuspended =
        Boolean(suspendFocusDetectionRef?.current) &&
        Date.now() < (suspendFocusDetectionRef?.current || 0);
      if (isPickerSuspended && !isFs) {
        return;
      }
      setFullscreenMissing(!isFs);
      if (!isFs) {
        const now = Date.now();
        if (now - lastFocusViolationAtRef.current > 1200) {
          lastFocusViolationAtRef.current = now;
          recordViolation('fullscreen_exit', 'Thí sinh đã thoát chế độ toàn màn hình.');
        }
      }
    };

    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      if (document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => {});
      }
    };
  }, [active, config.enabled, config.requireFullscreen, recordViolation, suspendFocusDetectionRef]);

  // Tab switch, focus loss, resize & screenshot detection
  useEffect(() => {
    if (!active || !config.enabled) return;

    const recordScreenshot = (detail: string) => {
      const now = Date.now();
      if (now - lastScreenshotAtRef.current < 1500) return;
      lastScreenshotAtRef.current = now;
      lastFocusViolationAtRef.current = now;
      triggerScreenshotShield(2800);
      recordViolation('screenshot_attempt', detail);
    };

    const isPickerSuspended = () =>
      Boolean(suspendFocusDetectionRef?.current) &&
      Date.now() < (suspendFocusDetectionRef?.current || 0);

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (isPickerSuspended()) return;
        if (!blurStartedAtRef.current) blurStartedAtRef.current = Date.now();
        if (config.detectTabSwitch) {
          setBlurShieldActive(true);
        }
        const now = Date.now();
        if (config.preventScreenshot && now - metaShiftPressedAtRef.current < 2000) {
          recordScreenshot('Phát hiện tổ hợp phím chụp màn hình hệ điều hành.');
          return;
        }
        if (config.detectTabSwitch && now - lastFocusViolationAtRef.current > 1200) {
          lastFocusViolationAtRef.current = now;
          recordViolation('tab_switch', 'Chuyển sang tab khác hoặc thu nhỏ trình duyệt.');
        }
      } else {
        if (suspendFocusDetectionRef && suspendFocusDetectionRef.current > 0) {
          window.setTimeout(() => {
            if (suspendFocusDetectionRef) suspendFocusDetectionRef.current = 0;
          }, 500);
        }
        if (blurStartedAtRef.current) {
          const secs = Math.max(1, Math.round((Date.now() - blurStartedAtRef.current) / 1000));
          reportRef.current.blurSeconds += secs;
          blurStartedAtRef.current = null;
        }
        if (config.detectTabSwitch) {
          setBlurShieldActive(false);
        }
      }
    };

    const handleWindowBlur = () => {
      if (isPickerSuspended()) return;
      if (!blurStartedAtRef.current) blurStartedAtRef.current = Date.now();
      if (config.detectTabSwitch || config.preventScreenshot) {
        setBlurShieldActive(true);
      }
      const now = Date.now();
      // Windows Snipping Tool (Win + Shift + S) triggers Shift+Meta then immediate window.blur
      if (config.preventScreenshot && now - metaShiftPressedAtRef.current < 2000) {
        recordScreenshot('Phát hiện mở công cụ cắt/chụp màn hình (Win/Cmd+Shift).');
        return;
      }
      if (config.detectTabSwitch && now - lastFocusViolationAtRef.current > 1200) {
        lastFocusViolationAtRef.current = now;
        recordViolation('window_blur', 'Rời tiêu điểm khỏi cửa sổ làm bài.');
      }
    };

    const handleWindowFocus = () => {
      if (suspendFocusDetectionRef && suspendFocusDetectionRef.current > 0) {
        window.setTimeout(() => {
          if (suspendFocusDetectionRef) suspendFocusDetectionRef.current = 0;
        }, 500);
      }
      if (blurStartedAtRef.current) {
        const secs = Math.max(1, Math.round((Date.now() - blurStartedAtRef.current) / 1000));
        reportRef.current.blurSeconds += secs;
        blurStartedAtRef.current = null;
      }
      setBlurShieldActive(false);
    };

    const handleResize = () => {
      if (!config.detectTabSwitch) return;
      const availW = window.screen?.availWidth || 0;
      if (availW >= 960 && window.innerWidth > 0 && window.innerWidth < availW * 0.58) {
        const now = Date.now();
        if (now - lastResizeWarnAtRef.current > 8000) {
          lastResizeWarnAtRef.current = now;
          recordViolation('window_resize', 'Thu nhỏ cửa sổ xuống dưới 60% chiều rộng màn hình.');
        }
      }
    };

    const handleKeyEvent = (e: KeyboardEvent) => {
      const upperKey = (e.key || '').toUpperCase();
      const ctrlOrMeta = e.ctrlKey || e.metaKey;

      if (e.metaKey && e.shiftKey) {
        metaShiftPressedAtRef.current = Date.now();
      }

      if (config.preventScreenshot) {
        const isPrintScreen = e.key === 'PrintScreen' || e.code === 'PrintScreen';
        const isMacSnap =
          e.metaKey && e.shiftKey && ['3', '4', '5', '6'].includes(upperKey);
        const isWinSnip =
          (e.metaKey || e.ctrlKey) && e.shiftKey && upperKey === 'S';
        if (isPrintScreen || isMacSnap || isWinSnip) {
          e.preventDefault();
          recordScreenshot(
            isPrintScreen
              ? 'Nhấn phím PrintScreen khi đang làm bài.'
              : 'Nhấn tổ hợp phím chụp ảnh màn hình.',
          );
          return;
        }
      }

      if (config.blockCopyAndShortcuts && e.type === 'keydown') {
        const isDevTools =
          e.key === 'F12' ||
          (ctrlOrMeta && e.shiftKey && ['I', 'J', 'C', 'K'].includes(upperKey));
        if (isDevTools) {
          e.preventDefault();
          const now = Date.now();
          if (now - lastShortcutWarnAtRef.current > 2500) {
            lastShortcutWarnAtRef.current = now;
            recordViolation('devtools_shortcut', 'Nhấn phím tắt mở DevTools.');
          }
          return;
        }

        if (ctrlOrMeta && upperKey === 'P') {
          e.preventDefault();
          triggerScreenshotShield(2200);
          const now = Date.now();
          if (now - lastShortcutWarnAtRef.current > 2500) {
            lastShortcutWarnAtRef.current = now;
            recordViolation('print_attempt', 'Nhấn Ctrl+P thử in hoặc xuất PDF đề.');
          }
          return;
        }

        if (ctrlOrMeta && ['U', 'S'].includes(upperKey)) {
          e.preventDefault();
          const now = Date.now();
          if (now - lastShortcutWarnAtRef.current > 2500) {
            lastShortcutWarnAtRef.current = now;
            recordViolation('copy_paste', `Chặn phím tắt Ctrl+${upperKey}.`);
          }
          return;
        }

        if (ctrlOrMeta && ['C', 'X'].includes(upperKey) && !isEditableElement(e.target)) {
          e.preventDefault();
          const now = Date.now();
          if (now - lastShortcutWarnAtRef.current > 2500) {
            lastShortcutWarnAtRef.current = now;
            recordViolation('copy_paste', `Chặn sao chép nội dung đề (Ctrl+${upperKey}).`);
          }
        }
      }
    };

    const handleCopyOrContext = (e: Event) => {
      if (!config.blockCopyAndShortcuts) return;
      if (e.type !== 'contextmenu' && isEditableElement(e.target)) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastShortcutWarnAtRef.current > 2500) {
        lastShortcutWarnAtRef.current = now;
        recordViolation(
          'copy_paste',
          e.type === 'contextmenu' ? 'Nhấn chuột phải trên đề thi.' : 'Thao tác sao chép/cắt dán bị khóa.',
        );
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('resize', handleResize);
    window.addEventListener('keydown', handleKeyEvent, true);
    window.addEventListener('keyup', handleKeyEvent, true);
    document.addEventListener('copy', handleCopyOrContext, true);
    document.addEventListener('cut', handleCopyOrContext, true);
    document.addEventListener('contextmenu', handleCopyOrContext, true);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyEvent, true);
      window.removeEventListener('keyup', handleKeyEvent, true);
      document.removeEventListener('copy', handleCopyOrContext, true);
      document.removeEventListener('cut', handleCopyOrContext, true);
      document.removeEventListener('contextmenu', handleCopyOrContext, true);
      if (shieldTimerRef.current) window.clearTimeout(shieldTimerRef.current);
    };
  }, [
    active,
    config.enabled,
    config.detectTabSwitch,
    config.preventScreenshot,
    config.blockCopyAndShortcuts,
    recordViolation,
    triggerScreenshotShield,
    reportRef,
    suspendFocusDetectionRef,
  ]);

  // Webcam liveness monitoring when requireWebcam is enabled
  const ensureLiveWebcam = useCallback(async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraMissing(true);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 240 }, facingMode: 'user' },
        audio: false,
      });
      onUpdateWebcamStream(stream);
      reportRef.current.webcamActive = true;
      setCameraMissing(false);
    } catch {
      setCameraMissing(true);
    }
  }, [onUpdateWebcamStream, reportRef]);

  useEffect(() => {
    if (!active || !config.enabled || !config.requireWebcam) {
      setCameraMissing(false);
      return;
    }

    if (!webcamStream) {
      void ensureLiveWebcam();
      return;
    }

    const videoEl = liveVideoRef.current;
    if (videoEl) {
      videoEl.srcObject = webcamStream;
      void videoEl.play().catch(() => {});
    }

    const tracks = webcamStream.getVideoTracks();
    const isAlive = tracks.some((t) => t.readyState === 'live' && !t.muted);
    reportRef.current.webcamActive = isAlive;
    setCameraMissing(!isAlive);

    const handleTrackInterrupted = () => {
      setCameraMissing(true);
      const now = Date.now();
      if (now - lastCameraWarnAtRef.current > 3500) {
        lastCameraWarnAtRef.current = now;
        recordViolation('camera_off', 'Camera giám sát bị tắt hoặc bị ngắt kết nối.');
      }
    };

    const handleTrackUnmute = () => {
      setCameraMissing(false);
      reportRef.current.webcamActive = true;
    };

    tracks.forEach((t) => {
      t.addEventListener('ended', handleTrackInterrupted);
      t.addEventListener('mute', handleTrackInterrupted);
      t.addEventListener('unmute', handleTrackUnmute);
    });

    return () => {
      tracks.forEach((t) => {
        t.removeEventListener('ended', handleTrackInterrupted);
        t.removeEventListener('mute', handleTrackInterrupted);
        t.removeEventListener('unmute', handleTrackUnmute);
      });
    };
  }, [
    active,
    config.enabled,
    config.requireWebcam,
    webcamStream,
    ensureLiveWebcam,
    recordViolation,
    reportRef,
  ]);

  const handleEnterFullscreenNow = async () => {
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
      setFullscreenMissing(false);
    } catch {
      onNotify('Trình duyệt không cho phép mở toàn màn hình tự động. Em hãy bấm phím F11.');
    }
  };

  // Watermark tile text
  const watermarkLabel = useMemo(() => {
    const cleanName = (studentName || 'Học sinh').trim().slice(0, 28);
    const cleanId = (studentIdentifier || '').trim().slice(0, 24);
    const cleanCode = (examOrRoomCode || '').trim().toUpperCase().slice(0, 16);
    return [cleanName, cleanId, cleanCode ? `Mã ${cleanCode}` : '', clockText]
      .filter(Boolean)
      .join(' · ');
  }, [studentName, studentIdentifier, examOrRoomCode, clockText]);

  if (!active || !config.enabled) return null;

  const showPrivacyLock =
    screenshotShieldActive || blurShieldActive || fullscreenMissing || cameraMissing;

  return (
    <>
      {/* Dynamic Anti-Photo Diagonal Watermark Matrix (traces second-device camera photos) */}
      {config.dynamicWatermark && (
        <div
          aria-hidden="true"
          className="no-print fixed inset-0 z-20 pointer-events-none select-none overflow-hidden"
        >
          <div
            className="absolute -inset-24 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-y-20 gap-x-8 items-center justify-items-center opacity-[0.13] dark:opacity-[0.16] transition-transform duration-1000"
            style={{
              transform: `rotate(-24deg) translate(${(watermarkStep % 4) * 28 - 40}px, ${
                Math.floor(watermarkStep / 4) * 24 - 24
              }px)`,
            }}
          >
            {Array.from({ length: 24 }).map((_, idx) => (
              <div
                key={idx}
                className="text-[11px] sm:text-xs font-mono font-bold tracking-wider text-[#17231e] dark:text-[#e6eee9] whitespace-nowrap"
              >
                {watermarkLabel}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Compact In-Exam Anti-Cheat Status Strip */}
      <div className="no-print mb-4 rounded-xl border border-[#cdd9d2] dark:border-[#34463d] bg-[var(--card-bg)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
        <div className="flex flex-wrap items-center gap-2 text-[#17231e] dark:text-[#e6eee9]">
          <ShieldCheck className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6] shrink-0" />
          <span className="font-semibold">Đang bật giám sát thi</span>
          <span className="text-[#546960] dark:text-[#98aea3]">
            · Vi phạm:{' '}
            <strong
              className={
                violationCount > 0
                  ? 'text-[#b42318] dark:text-[#fda29b]'
                  : 'text-[#0f6b4b] dark:text-[#7ee0b8]'
              }
            >
              {violationCount}
              {config.maxViolations > 0 ? `/${config.maxViolations}` : ''}
            </strong>
            {screenshotAttempts > 0 ? ` · Chụp màn hình: ${screenshotAttempts}` : ''}
          </span>
        </div>

        {lastWarningMsg && (
          <span className="text-[11px] font-medium text-[#b42318] dark:text-[#fda29b] truncate max-w-md">
            Gần nhất: {lastWarningMsg}
          </span>
        )}
      </div>

      {/* Live Local Camera Corner Preview when requireWebcam is enabled */}
      {config.requireWebcam && webcamStream && !cameraMissing && (
        <div className="no-print fixed bottom-4 left-4 z-30 rounded-xl overflow-hidden border-2 border-[#14503c] bg-black shadow-lg">
          <video
            ref={liveVideoRef}
            autoPlay
            muted
            playsInline
            className="w-28 h-20 object-cover -scale-x-100 block"
          />
          <div className="bg-[#14503c]/90 text-white text-[10px] font-semibold px-2 py-0.5 text-center">
            Camera đang bật
          </div>
        </div>
      )}

      {/* Instant Blackout / Privacy Shield Overlay */}
      {showPrivacyLock && (
        <div
          role="dialog"
          aria-modal="true"
          className="no-print fixed inset-0 z-50 bg-[#0d1411]/95 backdrop-blur-md flex items-center justify-center p-4"
        >
          <div className="max-w-md w-full bg-white dark:bg-[#18221e] border border-[#f5c2c0] dark:border-[#5b2523] rounded-2xl p-6 text-center space-y-4 shadow-2xl">
            <div className="w-12 h-12 mx-auto rounded-full bg-[#fef2f2] dark:bg-[#2c1918] flex items-center justify-center text-[#b42318] dark:text-[#fda29b]">
              {screenshotShieldActive ? (
                <EyeOff className="w-6 h-6" />
              ) : cameraMissing ? (
                <CameraOff className="w-6 h-6" />
              ) : (
                <ShieldAlert className="w-6 h-6" />
              )}
            </div>

            <div className="space-y-1.5">
              <h3 className="text-lg font-bold text-[#17231e] dark:text-[#e6eee9]">
                {screenshotShieldActive
                  ? 'Phát hiện thao tác chụp màn hình'
                  : cameraMissing
                    ? 'Camera giám sát bị tắt'
                    : fullscreenMissing
                      ? 'Vui lòng bật lại chế độ toàn màn hình'
                      : 'Cảnh báo rời khỏi màn hình làm bài'}
              </h3>
              <p className="text-xs sm:text-sm text-[#546960] dark:text-[#98aea3] leading-relaxed">
                {screenshotShieldActive
                  ? 'Nội dung đề thi đã được tự động che bảo vệ và hệ thống vừa ghi nhận 1 lượt vi phạm chụp màn hình.'
                  : cameraMissing
                    ? 'Bài thi yêu cầu giữ Camera giám sát luôn bật. Hãy cấp quyền hoặc kết nối lại Camera để hiển thị tiếp đề thi.'
                    : fullscreenMissing
                      ? 'Bài thi yêu cầu làm bài ở chế độ toàn màn hình để hạn chế gian lận. Hãy bấm nút bên dưới để tiếp tục.'
                      : 'Hệ thống tự động ẩn câu hỏi khi em chuyển tab hoặc rời cửa sổ thi.'}
              </p>
            </div>

            <div className="rounded-lg bg-[#fef2f2] dark:bg-[#2a1716] px-3.5 py-2 text-xs font-semibold text-[#912018] dark:text-[#fda29b] tabular-nums inline-flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>
                Số vi phạm hiện tại: {violationCount}
                {config.maxViolations > 0 ? ` / ${config.maxViolations} (tự động thu bài)` : ''}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              {fullscreenMissing && !screenshotShieldActive && (
                <button
                  type="button"
                  onClick={handleEnterFullscreenNow}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs sm:text-sm font-bold cursor-pointer"
                >
                  <Maximize2 className="w-4 h-4" />
                  <span>Vào toàn màn hình &amp; tiếp tục</span>
                </button>
              )}

              {cameraMissing && !screenshotShieldActive && (
                <button
                  type="button"
                  onClick={() => void ensureLiveWebcam()}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs sm:text-sm font-bold cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  <span>Bật lại Camera</span>
                </button>
              )}

              {blurShieldActive && !fullscreenMissing && !cameraMissing && !screenshotShieldActive && (
                <button
                  type="button"
                  onClick={() => setBlurShieldActive(false)}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs sm:text-sm font-bold cursor-pointer"
                >
                  <span>Tôi đã quay lại · Tiếp tục làm bài</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
