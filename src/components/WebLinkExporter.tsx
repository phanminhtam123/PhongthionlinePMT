import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  Globe,
  GraduationCap,
  Link2,
  Lock,
  MessageSquare,
  Pencil,
  Printer,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlock,
  Video,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  describeExamAntiCheatConfig,
  describeExamResultOptions,
  describeExamShuffleConfig,
  formatExamMinutes,
  formatMaxAttempts,
  getSafeSolutionVideoUrl,
  hasActiveStudentShuffle,
  resolveExamAntiCheatConfig,
  resolveExamResultOptions,
  resolveExamShuffleConfig,
  type ExamDraft,
  type ExamKeyRecord,
  type ParsedQuestion,
} from '../types/exam';
import { auditExam } from '../lib/mathParser';
import { questionFingerprint } from './ExamAuditTab';
import {
  buildIframeSnippet,
  buildOnlineExamUrl,
  buildShareMessage,
  encodePortableExamUrl,
  generateStandaloneExamHtml,
  getBaseWebUrl,
  isPrivateDevUrl,
  normalizeShareableBaseUrl,
  saveCustomBaseUrl,
  slugifyFilename,
  triggerFileDownload,
} from '../lib/webExport';
import { SolutionVideoModal } from './SolutionVideoModal';
import { PrintableExamModal } from './PrintableExamModal';

interface WebLinkExporterProps {
  user: User | null;
  draft: ExamDraft;
  draftQuestions: ParsedQuestion[];
  verifiedMap: Record<number, string>;
  cloudExams: ExamKeyRecord[];
  loadingExams: boolean;
  onSaveCurrentToCloud: () => Promise<ExamKeyRecord | null>;
  onSelectExamForEdit: (exam: ExamKeyRecord) => void;
  onToggleLockExam?: (exam: ExamKeyRecord) => Promise<void>;
  onUpdateSolutionVideoUrl?: (exam: ExamKeyRecord, videoUrl: string) => Promise<void>;
  onDeleteCloudExam: (code: string) => Promise<void>;
  onOpenExamInApp: (targetUrl: string) => void;
  onPreviewAsStudent?: (exam: ExamDraft, questions: ParsedQuestion[]) => void;
  onGoToAudit: (examToLoad?: ExamKeyRecord) => void;
  onSignIn: () => Promise<void>;
  onNotify: (msg: string) => void;
}

type ExportTab = 'online' | 'portable' | 'html';

export function WebLinkExporter({
  user,
  draft,
  draftQuestions,
  verifiedMap,
  cloudExams,
  loadingExams,
  onSaveCurrentToCloud,
  onSelectExamForEdit,
  onToggleLockExam,
  onUpdateSolutionVideoUrl,
  onDeleteCloudExam,
  onOpenExamInApp,
  onPreviewAsStudent,
  onGoToAudit,
  onSignIn,
  onNotify,
}: WebLinkExporterProps) {
  const [selectedSource, setSelectedSource] = useState<string>(draft.code || '__draft__');
  const [exportTab, setExportTab] = useState<ExportTab>('online');
  const [baseUrl, setBaseUrl] = useState<string>(() => getBaseWebUrl());
  const runningOnPrivateDev =
    typeof window !== 'undefined' && isPrivateDevUrl(window.location.origin);
  const enteredPrivateDev = isPrivateDevUrl(baseUrl);
  const [portableIncludeAns, setPortableIncludeAns] = useState<boolean>(true);
  const [htmlIncludeAns, setHtmlIncludeAns] = useState<boolean>(true);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [savingCloud, setSavingCloud] = useState(false);
  const [confirmDeleteCode, setConfirmDeleteCode] = useState<string | null>(null);
  const [togglingLockCode, setTogglingLockCode] = useState<string | null>(null);
  const [videoModalExamCode, setVideoModalExamCode] = useState<string | null>(null);
  const [printOpen, setPrintOpen] = useState(false);

  const handleToggleLock = async (exam: ExamKeyRecord) => {
    if (!onToggleLockExam || togglingLockCode) return;
    setTogglingLockCode(exam.code);
    try {
      await onToggleLockExam(exam);
    } finally {
      setTogglingLockCode(null);
    }
  };

  const ownExams = useMemo(
    () => (user ? cloudExams.filter((e) => e.ownerId === user.uid) : []),
    [cloudExams, user],
  );

  // Sync selectedSource when draft gets a newly saved code or when account changes
  useEffect(() => {
    if (draft.code && ownExams.some((e) => e.code === draft.code)) {
      setSelectedSource(draft.code);
    } else if (selectedSource !== '__draft__' && !ownExams.some((e) => e.code === selectedSource)) {
      setSelectedSource('__draft__');
    }
  }, [draft.code, ownExams, selectedSource]);

  const activeExam: ExamDraft = useMemo(() => {
    if (selectedSource !== '__draft__') {
      const found = ownExams.find((e) => e.code === selectedSource);
      if (found) return found;
    }
    return draft;
  }, [selectedSource, ownExams, draft]);

  const activeAudit = useMemo(() => auditExam(activeExam), [activeExam]);
  const activeQuestions: ParsedQuestion[] = activeAudit.questions;
  const isDraftSelected = selectedSource === '__draft__' || activeExam.src === draft.src;
  const verifiedCount = useMemo(() => {
    if (!isDraftSelected) return activeQuestions.length;
    return activeQuestions.filter(
      (q, idx) => verifiedMap[idx] === questionFingerprint(q.rawBlock, idx),
    ).length;
  }, [isDraftSelected, activeQuestions, verifiedMap]);

  const activeCloudRecord = useMemo(
    () => (activeExam.code ? ownExams.find((e) => e.code === activeExam.code) || null : null),
    [activeExam.code, ownExams],
  );
  const isSavedOnCloud = Boolean(activeCloudRecord);

  const onlineUrl = useMemo(() => {
    if (!isSavedOnCloud || !activeExam.code || !activeAudit.canExport) return '';
    return buildOnlineExamUrl(activeExam.code, baseUrl);
  }, [isSavedOnCloud, activeExam.code, activeAudit.canExport, baseUrl]);

  const portableInfo = useMemo(() => {
    if (!activeAudit.canExport || activeQuestions.length === 0) {
      return { url: '', charCount: 0, qrCompatible: false };
    }
    return encodePortableExamUrl(activeExam, activeQuestions, portableIncludeAns, baseUrl);
  }, [activeAudit.canExport, activeExam, activeQuestions, portableIncludeAns, baseUrl]);

  const iframeUrl = onlineUrl || portableInfo.url;
  const iframeSnippet = useMemo(
    () => (iframeUrl ? buildIframeSnippet(iframeUrl, activeExam.name || 'Phòng thi Toán online') : ''),
    [iframeUrl, activeExam.name],
  );

  useEffect(() => {
    let cancelled = false;
    const urlForQr =
      exportTab === 'online'
        ? onlineUrl
        : exportTab === 'portable' && portableInfo.qrCompatible
          ? portableInfo.url
          : '';

    if (!urlForQr) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(urlForQr, {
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
  }, [exportTab, onlineUrl, portableInfo.url, portableInfo.qrCompatible]);

  const copyText = async (text: string, key: string, successMessage: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotify(successMessage);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 2200);
    } catch {
      onNotify('Không sao chép tự động được. Hãy bôi đen đường dẫn để sao chép.');
    }
  };

  const handleSaveCloudNow = async () => {
    setSavingCloud(true);
    try {
      const saved = await onSaveCurrentToCloud();
      if (saved) {
        setSelectedSource(saved.code);
      }
    } finally {
      setSavingCloud(false);
    }
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `qr-${slugifyFilename(activeExam.name)}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    onNotify('Đã tải ảnh mã QR.');
  };

  const handleDownloadStandaloneHtml = () => {
    if (!activeAudit.canExport) {
      onNotify(
        `Không thể xuất đề vì còn ${activeAudit.errors.length} lỗi nghiêm trọng. Hãy kiểm duyệt trước.`,
      );
      return;
    }
    if (activeQuestions.length === 0) {
      onNotify('Đề thi chưa có câu hỏi nào để xuất trang web.');
      return;
    }
    const html = generateStandaloneExamHtml(activeExam, activeQuestions, htmlIncludeAns);
    const filename = `de-thi-${slugifyFilename(activeExam.name)}.html`;
    triggerFileDownload(filename, html, 'text/html;charset=utf-8');
    onNotify(`Đã xuất file web độc lập: ${filename}`);
  };

  const selectedCloudRecord =
    selectedSource !== '__draft__'
      ? ownExams.find((e) => e.code === selectedSource)
      : undefined;

  return (
    <div className="space-y-8">
      {/* Primary Export Studio */}
      <section className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[#e5ede8] dark:border-[#26352e] pb-5">
          <div className="space-y-1">
            <h2 className="text-xl font-bold text-[#17231e] dark:text-[#e6eee9]">
              Xuất link dạng web &amp; chia sẻ đề thi
            </h2>
            <p className="text-sm text-[#546960] dark:text-[#98aea3]">
              Tạo đường dẫn web để học sinh làm bài trực tiếp trên điện thoại hoặc máy tính, kèm mã QR và file HTML độc lập.
            </p>
          </div>

          <div className="w-full lg:w-80">
            <label className="block text-xs font-semibold text-[#4a5d54] dark:text-[#a2b5ab] mb-1.5">
              Chọn đề thi cần xuất (chỉ đề của bạn)
            </label>
            <select
              value={selectedSource}
              onChange={(e) => setSelectedSource(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm text-[#17231e] dark:text-[#e6eee9] focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            >
              <option value="__draft__">
                Bản đang soạn: {draft.name || 'Chưa đặt tên'} ({draftQuestions.length} câu)
              </option>
              {ownExams.map((ex) => (
                <option key={ex.code} value={ex.code}>
                  {ex.name} — Mã {ex.code} ({ex.questionCount} câu)
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Pre-Export Audit Gate Banner */}
        <div
          className={`rounded-lg border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm ${
            !activeAudit.canExport
              ? 'border-[#f04438]/40 bg-[#fef3f2] dark:bg-[#2b1414] text-[#912018] dark:text-[#fda29b]'
              : activeAudit.warnings.length > 0 || (isDraftSelected && verifiedCount < activeQuestions.length)
                ? 'border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                : 'border-[#14503c]/35 bg-[#edf6f1] dark:bg-[#142c23] text-[#14503c] dark:text-[#8fd3b6]'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {!activeAudit.canExport ? (
              <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            ) : activeAudit.warnings.length > 0 || (isDraftSelected && verifiedCount < activeQuestions.length) ? (
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            ) : (
              <ShieldCheck className="w-5 h-5 shrink-0 mt-0.5" />
            )}
            <div className="space-y-0.5">
              {!activeAudit.canExport ? (
                <>
                  <p className="font-semibold">
                    Đã tạm khóa xuất đề: còn {activeAudit.errors.length} lỗi nghiêm trọng cần khắc phục
                  </p>
                  <p className="text-xs opacity-90">
                    {activeAudit.errors
                      .slice(0, 2)
                      .map((e) => e.title)
                      .join(' · ')}
                  </p>
                </>
              ) : activeAudit.warnings.length > 0 || (isDraftSelected && verifiedCount < activeQuestions.length) ? (
                <p className="tabular-nums">
                  <strong>Kiểm duyệt tự động: 0 lỗi</strong> · {activeAudit.warnings.length} cảnh báo
                  {isDraftSelected
                    ? ` · Đã đối chiếu thủ công ${verifiedCount}/${activeQuestions.length} câu`
                    : ''}
                  . Khuyến nghị rà soát kỹ từng câu trước khi gửi cho học sinh.
                </p>
              ) : (
                <p className="tabular-nums">
                  <strong>Đề thi đã vượt qua kiểm duyệt chi tiết</strong> ({activeQuestions.length} câu · 0 lỗi · 0 cảnh báo). Sẵn sàng xuất link web.
                </p>
              )}
              {hasActiveStudentShuffle(activeExam) && (
                <p className="text-xs font-semibold opacity-95">
                  Chế độ trộn tự động: {describeExamShuffleConfig(resolveExamShuffleConfig(activeExam))} (giữ nguyên thứ tự TN → Đúng/Sai → TLN).
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onPreviewAsStudent && (
              <button
                type="button"
                disabled={activeQuestions.length === 0}
                onClick={() => onPreviewAsStudent(activeExam, activeQuestions)}
                title="Xem trước bài thi đúng như giao diện học sinh làm bài"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] text-white text-xs font-bold whitespace-nowrap shrink-0 hover:bg-[#0f3f2f] disabled:opacity-45 transition-colors cursor-pointer"
              >
                <GraduationCap className="w-3.5 h-3.5" />
                <span>Xem giao diện học sinh</span>
              </button>
            )}
            <button
              type="button"
              disabled={activeQuestions.length === 0}
              onClick={() => setPrintOpen(true)}
              title="Xuất định dạng in trang giấy A4 / Lưu file PDF"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/85 dark:bg-[#18221e]/85 border border-current text-xs font-bold whitespace-nowrap shrink-0 hover:opacity-90 disabled:opacity-45 transition-opacity cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>In đề / Xuất PDF</span>
            </button>
            <button
              type="button"
              onClick={() => onGoToAudit(selectedCloudRecord)}
              className="px-3.5 py-1.5 rounded-lg border border-current text-xs font-bold whitespace-nowrap shrink-0 hover:opacity-85 transition-opacity cursor-pointer"
            >
              {!activeAudit.canExport ? 'Mở Kiểm duyệt để sửa lỗi' : 'Xem lại Kiểm duyệt'}
            </button>
          </div>
        </div>

        {!activeAudit.canExport ? (
          <div className="rounded-xl border border-[#e5ede8] dark:border-[#26352e] bg-[#fafcfb] dark:bg-[#131c18] p-5 space-y-3">
            <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
              Các lỗi bắt buộc phải sửa trước khi xuất link web:
            </h3>
            <ul className="space-y-1.5 text-sm text-[#4a5d54] dark:text-[#a2b5ab]">
              {activeAudit.errors.map((err) => (
                <li key={err.id}>
                  <strong className="text-[#b42318] dark:text-[#fda29b]">Dòng {err.line}:</strong>{' '}
                  {err.title} — {err.detail}
                </li>
              ))}
            </ul>
            <div>
              <button
                type="button"
                onClick={() => onGoToAudit(selectedCloudRecord)}
                className="px-4 py-2 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] transition-colors"
              >
                Đi tới trang Kiểm duyệt đề
              </button>
            </div>
          </div>
        ) : (
        <>
        {/* Mode selector tabs */}
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#eef3f0] dark:bg-[#121a17] rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setExportTab('online')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              exportTab === 'online'
                ? 'bg-white dark:bg-[#1d2b25] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                : 'text-[#4a5d54] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>Link thi trực tuyến</span>
          </button>
          <button
            type="button"
            onClick={() => setExportTab('portable')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              exportTab === 'portable'
                ? 'bg-white dark:bg-[#1d2b25] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                : 'text-[#4a5d54] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Link web độc lập</span>
          </button>
          <button
            type="button"
            onClick={() => setExportTab('html')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              exportTab === 'html'
                ? 'bg-white dark:bg-[#1d2b25] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                : 'text-[#4a5d54] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
            }`}
          >
            <FileCode className="w-3.5 h-3.5" />
            <span>File Web HTML &amp; Nhúng</span>
          </button>
        </div>

        {/* Mode 1: Online Cloud-Synced Web Link */}
        {exportTab === 'online' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
            <div className="lg:col-span-2 space-y-4">
              <div className="text-sm text-[#4a5d54] dark:text-[#a2b5ab] space-y-1">
                <p className="font-semibold text-[#17231e] dark:text-[#e6eee9]">
                  Link ngắn có thu bài tự động về bảng Thống kê
                </p>
                <p>
                  Học sinh mở link này để làm bài. Khi nộp bài, điểm và bài làm được lưu tự động để giáo viên xem phổ điểm và tải file CSV ở mục Thống kê.
                </p>
                <p className="text-xs text-[#14503c] dark:text-[#8fd3b6] font-medium pt-0.5">
                  Hiển thị sau khi nộp bài: {describeExamResultOptions(resolveExamResultOptions(activeExam))} · {formatMaxAttempts(activeExam.maxAttempts, true)} · {describeExamAntiCheatConfig(resolveExamAntiCheatConfig(activeExam))}
                </p>
              </div>

              {!isSavedOnCloud ? (
                <div className="rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#131c18] p-5 space-y-3">
                  <p className="text-sm text-[#17231e] dark:text-[#e6eee9]">
                    Đề <strong>{activeExam.name || 'hiện tại'}</strong> chưa được lưu lên đám mây. Hãy lưu để cấp mã đề ngắn và tạo link web thu bài tự động.
                  </p>
                  <div className="flex flex-wrap gap-3">
                    {user ? (
                      <button
                        type="button"
                        disabled={savingCloud}
                        onClick={handleSaveCloudNow}
                        className="px-4 py-2 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] disabled:opacity-60 transition-colors"
                      >
                        {savingCloud ? 'Đang lưu đề...' : 'Lưu đề & tạo link thi trực tuyến'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={onSignIn}
                        className="px-4 py-2 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] transition-colors"
                      >
                        Đăng nhập Google để tạo link thu bài
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setExportTab('portable')}
                      className="px-4 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors"
                    >
                      Hoặc xuất Link web độc lập ngay
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-[#4a5d54] dark:text-[#a2b5ab] mb-1.5">
                      Địa chỉ web chia sẻ cho học sinh
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        readOnly
                        value={onlineUrl}
                        onFocus={(e) => e.currentTarget.select()}
                        className="flex-1 px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#121a17] font-mono text-sm text-[#17231e] dark:text-[#e6eee9]"
                      />
                      <button
                        type="button"
                        onClick={() => copyText(onlineUrl, 'online-url', 'Đã sao chép link web đề thi.')}
                        className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] transition-colors whitespace-nowrap shrink-0"
                      >
                        {copiedKey === 'online-url' ? (
                          <Check className="w-4 h-4" />
                        ) : (
                          <Copy className="w-4 h-4" />
                        )}
                        <span>{copiedKey === 'online-url' ? 'Đã chép' : 'Sao chép link'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => onOpenExamInApp(onlineUrl)}
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
                    >
                      <ExternalLink className="w-4 h-4" />
                      <span>Mở thử trang làm bài</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        copyText(
                          buildShareMessage(
                            activeExam.name,
                            activeExam.cls,
                            activeExam.minutes,
                            onlineUrl,
                            activeExam.code,
                          ),
                          'online-msg',
                          'Đã chép lời nhắn gửi Zalo / Classroom.',
                        )
                      }
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
                    >
                      {copiedKey === 'online-msg' ? (
                        <Check className="w-4 h-4" />
                      ) : (
                        <MessageSquare className="w-4 h-4" />
                      )}
                      <span>Chép lời nhắn Zalo / Classroom</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        copyText(activeExam.code, 'online-code', `Đã chép mã đề: ${activeExam.code}`)
                      }
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap font-mono"
                    >
                      <span>Mã đề: {activeExam.code}</span>
                    </button>

                    {activeCloudRecord && onUpdateSolutionVideoUrl && (
                      <button
                        type="button"
                        onClick={() => setVideoModalExamCode(activeCloudRecord.code)}
                        className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                          getSafeSolutionVideoUrl(activeCloudRecord.solutionVideoUrl)
                            ? 'border-[#14503c]/45 dark:border-[#8fd3b6]/45 bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                            : 'border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                        }`}
                      >
                        <Video className="w-4 h-4" />
                        <span>
                          {getSafeSolutionVideoUrl(activeCloudRecord.solutionVideoUrl)
                            ? 'Sửa link video bài giải'
                            : 'Gắn link video bài giải'}
                        </span>
                      </button>
                    )}

                    {activeCloudRecord && onToggleLockExam && (
                      <button
                        type="button"
                        disabled={togglingLockCode === activeCloudRecord.code}
                        onClick={() => handleToggleLock(activeCloudRecord)}
                        className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border text-sm font-semibold transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer ${
                          activeCloudRecord.locked
                            ? 'border-[#b42318] bg-[#fef2f2] dark:bg-[#2c1918] text-[#b42318] dark:text-[#fda29b] hover:bg-[#fee4e2] dark:hover:bg-[#3a1f1e]'
                            : 'border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#b42318] hover:text-[#b42318] dark:hover:text-[#fda29b]'
                        }`}
                      >
                        {activeCloudRecord.locked ? (
                          <Unlock className="w-4 h-4" />
                        ) : (
                          <Lock className="w-4 h-4" />
                        )}
                        <span>
                          {togglingLockCode === activeCloudRecord.code
                            ? 'Đang cập nhật...'
                            : activeCloudRecord.locked
                              ? 'Mở khóa link làm bài'
                              : 'Khóa link làm bài'}
                        </span>
                      </button>
                    )}
                  </div>

                  {activeCloudRecord?.locked && (
                    <div className="rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] bg-[#fef2f2] dark:bg-[#2a1716] px-3.5 py-2.5 text-xs text-[#912018] dark:text-[#fda29b] flex items-center gap-2">
                      <Lock className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Link làm bài này hiện đang bị khóa. Học sinh truy cập link sẽ thấy thông báo đề đã khóa và không thể làm bài mới.
                      </span>
                    </div>
                  )}

                  <div className="pt-3 border-t border-[#e5ede8] dark:border-[#26352e] space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="block text-xs font-medium text-[#546960] dark:text-[#98aea3]">
                        Tên miền gốc của đường dẫn web (dùng link chia sẻ <code className="font-mono">ais-pre-...</code> hoặc link công khai sau khi xuất bản)
                      </label>
                      {enteredPrivateDev && (
                        <button
                          type="button"
                          onClick={() => {
                            const fixed = normalizeShareableBaseUrl(baseUrl);
                            setBaseUrl(fixed);
                            saveCustomBaseUrl(fixed);
                          }}
                          className="text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] underline underline-offset-2"
                        >
                          Đổi sang ais-pre ngay
                        </button>
                      )}
                    </div>
                    <input
                      type="url"
                      value={baseUrl}
                      onChange={(e) => {
                        const val = e.target.value;
                        setBaseUrl(val);
                        saveCustomBaseUrl(val);
                      }}
                      className="w-full px-3 py-1.5 rounded-lg border border-[#dde6e1] dark:border-[#2a3a33] bg-transparent font-mono text-xs text-[#4a5d54] dark:text-[#a2b5ab]"
                    />
                    {(runningOnPrivateDev || enteredPrivateDev) && (
                      <p className="text-xs text-[#b54708] dark:text-[#fec84b] leading-relaxed">
                        Lưu ý: Link dạng <code className="font-mono">ais-dev-...</code> chỉ mở được bằng tài khoản tạo ứng dụng (mở trên điện thoại hoặc tài khoản khác sẽ báo lỗi <strong>403</strong>). Hệ thống đã tự chuyển sang link chia sẻ <code className="font-mono">ais-pre-...</code>. Nếu muốn học sinh truy cập công khai vĩnh viễn không cần cấp quyền AI Studio, hãy xuất bản (Publish) ứng dụng rồi dán link công khai vào ô trên, hoặc dùng tab <strong>File Web HTML</strong> để gửi file làm bài trực tiếp.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* QR Code Panel */}
            <div className="rounded-xl border border-[#dde6e1] dark:border-[#2a3a33] bg-[#fafcfb] dark:bg-[#131c18] p-5 flex flex-col items-center text-center space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#4a5d54] dark:text-[#a2b5ab]">
                <QrCode className="w-4 h-4" />
                <span>Mã QR chiếu lên bảng</span>
              </div>
              {qrDataUrl ? (
                <>
                  <img
                    src={qrDataUrl}
                    alt={`Mã QR đề ${activeExam.name}`}
                    className="w-44 h-44 rounded-lg border border-[#e5ede8] bg-white p-1.5"
                  />
                  <button
                    type="button"
                    onClick={handleDownloadQr}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Tải ảnh QR (.png)</span>
                  </button>
                </>
              ) : (
                <p className="text-xs text-[#647a70] dark:text-[#8ea59a] py-8">
                  Lưu đề để tự động sinh mã QR cho học sinh quét vào phòng thi.
                </p>
              )}
            </div>
          </div>
        )}

        {/* Mode 2: Portable Self-Contained Web Link (#web=...) */}
        {exportTab === 'portable' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
            <div className="lg:col-span-2 space-y-4">
              <div className="text-sm text-[#4a5d54] dark:text-[#a2b5ab] space-y-1">
                <p className="font-semibold text-[#17231e] dark:text-[#e6eee9]">
                  Link web độc lập chứa toàn bộ đề trong đường dẫn
                </p>
                <p>
                  Không cần đăng nhập hay lưu máy chủ. Toàn bộ đề thi, bảng biến thiên và đồ thị được nén gọn trực tiếp vào đường dẫn web — phù hợp giao bài tự luyện nhanh.
                </p>
              </div>

              <label className="inline-flex items-center gap-2.5 text-sm font-medium cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={portableIncludeAns}
                  onChange={(e) => setPortableIncludeAns(e.target.checked)}
                  className="w-4 h-4 accent-[#14503c] rounded"
                />
                <span>Kèm đáp án để học sinh xem điểm và chữa bài ngay sau khi nộp</span>
              </label>

              <div>
                <div className="flex items-center justify-between text-xs text-[#546960] dark:text-[#98aea3] mb-1.5">
                  <span className="font-semibold">Đường dẫn web độc lập</span>
                  <span className="font-mono tabular-nums">
                    {portableInfo.charCount.toLocaleString('vi-VN')} ký tự · {activeQuestions.length} câu
                  </span>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    readOnly
                    value={portableInfo.url}
                    onFocus={(e) => e.currentTarget.select()}
                    className="flex-1 px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#121a17] font-mono text-xs text-[#17231e] dark:text-[#e6eee9]"
                  />
                  <button
                    type="button"
                    disabled={!portableInfo.url}
                    onClick={() =>
                      copyText(portableInfo.url, 'portable-url', 'Đã sao chép link web độc lập.')
                    }
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'portable-url' ? (
                      <Check className="w-4 h-4" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                    <span>{copiedKey === 'portable-url' ? 'Đã chép' : 'Sao chép link'}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={!portableInfo.url}
                  onClick={() => onOpenExamInApp(portableInfo.url)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <ExternalLink className="w-4 h-4" />
                  <span>Mở thử trang web này</span>
                </button>
                <button
                  type="button"
                  disabled={!portableInfo.url}
                  onClick={() =>
                    copyText(
                      buildShareMessage(
                        activeExam.name,
                        activeExam.cls,
                        activeExam.minutes,
                        portableInfo.url,
                      ),
                      'portable-msg',
                      'Đã chép lời nhắn kèm link web độc lập.',
                    )
                  }
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <MessageSquare className="w-4 h-4" />
                  <span>Chép lời nhắn gửi học sinh</span>
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-[#dde6e1] dark:border-[#2a3a33] bg-[#fafcfb] dark:bg-[#131c18] p-5 flex flex-col items-center text-center space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#4a5d54] dark:text-[#a2b5ab]">
                <QrCode className="w-4 h-4" />
                <span>Mã QR link độc lập</span>
              </div>
              {qrDataUrl ? (
                <>
                  <img
                    src={qrDataUrl}
                    alt="Mã QR link web độc lập"
                    className="w-44 h-44 rounded-lg border border-[#e5ede8] bg-white p-1.5"
                  />
                  <button
                    type="button"
                    onClick={handleDownloadQr}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Tải ảnh QR (.png)</span>
                  </button>
                </>
              ) : (
                <p className="text-xs text-[#647a70] dark:text-[#8ea59a] py-6">
                  {portableInfo.charCount > 2400
                    ? 'Đề dài vượt dung lượng mã QR. Hãy dùng tab Link thi trực tuyến để có mã QR ngắn gọn.'
                    : 'Chưa có câu hỏi để tạo mã QR.'}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Mode 3: Standalone HTML Web File + iFrame Embed */}
        {exportTab === 'html' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl border border-[#dde6e1] dark:border-[#2a3a33] p-5 space-y-4">
              <div className="space-y-1">
                <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
                  Xuất trang Web độc lập (.html)
                </h3>
                <p className="text-sm text-[#546960] dark:text-[#98aea3]">
                  Tải về một tệp HTML duy nhất chứa đầy đủ công thức MathJax, bảng biến thiên, đồ thị và bộ đếm giờ. Có thể đưa lên Google Drive, GitHub Pages, Netlify hoặc gửi thẳng qua Zalo.
                </p>
              </div>

              <label className="inline-flex items-center gap-2.5 text-sm font-medium cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={htmlIncludeAns}
                  onChange={(e) => setHtmlIncludeAns(e.target.checked)}
                  className="w-4 h-4 accent-[#14503c] rounded"
                />
                <span>Tự động chấm điểm &amp; hiện đáp án sau khi nộp</span>
              </label>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleDownloadStandaloneHtml}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Tải file Web (.html)</span>
                </button>
                <button
                  type="button"
                  disabled={activeQuestions.length === 0}
                  onClick={() => setPrintOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>In / Xuất PDF (A4)</span>
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-[#dde6e1] dark:border-[#2a3a33] p-5 space-y-4">
              <div className="space-y-1">
                <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9] flex items-center gap-2">
                  <Code2 className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
                  <span>Mã nhúng vào website (Google Sites, Moodle, LMS)</span>
                </h3>
                <p className="text-sm text-[#546960] dark:text-[#98aea3]">
                  Dán đoạn mã iFrame này vào trang web trường học hoặc bài giảng trực tuyến.
                </p>
              </div>

              <textarea
                readOnly
                rows={4}
                value={iframeSnippet}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#121a17] font-mono text-xs text-[#17231e] dark:text-[#e6eee9]"
              />

              <button
                type="button"
                disabled={!iframeSnippet}
                onClick={() => copyText(iframeSnippet, 'iframe', 'Đã sao chép mã nhúng iFrame.')}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] disabled:opacity-50 transition-colors"
              >
                {copiedKey === 'iframe' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copiedKey === 'iframe' ? 'Đã chép mã nhúng' : 'Sao chép mã iFrame'}</span>
              </button>
            </div>
          </div>
        )}
        </>
        )}
      </section>

      {/* Saved Cloud Exams List */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-[#17231e] dark:text-[#e6eee9]">
              Kho đề thi riêng đã lưu trực tuyến
            </h2>
            {user?.email && (
              <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                Chỉ hiển thị các đề do tài khoản <strong>{user.email}</strong> tạo ra.
              </p>
            )}
          </div>
          <span className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
            {ownExams.length} đề thi
          </span>
        </div>

        {!user ? (
          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <p className="text-sm text-[#4a5d54] dark:text-[#a2b5ab]">
              Đăng nhập Google để quản lý kho đề đã lưu, cấp link ngắn thu bài và xem bảng thống kê điểm.
            </p>
            <button
              type="button"
              onClick={onSignIn}
              className="px-4 py-2 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] transition-colors whitespace-nowrap shrink-0"
            >
              Đăng nhập Google
            </button>
          </div>
        ) : loadingExams ? (
          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 text-sm text-[#546960] dark:text-[#98aea3]">
            Đang tải danh sách kỳ thi…
          </div>
        ) : ownExams.length === 0 ? (
          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 text-sm text-[#546960] dark:text-[#98aea3]">
            Tài khoản này chưa có kỳ thi nào được lưu trên đám mây. Hãy bấm “Lưu đề &amp; tạo link thi trực tuyến” ở trên hoặc upload hàng loạt tại mục Kho đề của tôi.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {ownExams.map((item) => {
              const link = buildOnlineExamUrl(item.code, baseUrl);
              const isSelected = selectedSource === item.code;
              return (
                <article
                  key={item.code}
                  className={`bg-white dark:bg-[#18221e] border rounded-xl p-5 space-y-3 transition-colors ${
                    isSelected
                      ? 'border-[#14503c] dark:border-[#8fd3b6]'
                      : 'border-[#cdd9d2] dark:border-[#34463d]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
                        {item.name}
                      </h3>
                      <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-0.5 tabular-nums">
                        {[
                          item.cls ? `Lớp ${item.cls}` : '',
                          formatExamMinutes(item.minutes),
                          `${item.questionCount} câu`,
                          formatMaxAttempts(item.maxAttempts),
                          `Mã ${item.code}`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        {item.locked && (
                          <span className="text-[#b42318] dark:text-[#fda29b] font-semibold">
                            {' '}· Đã khóa link
                          </span>
                        )}
                        {getSafeSolutionVideoUrl(item.solutionVideoUrl) && (
                          <span className="text-[#14503c] dark:text-[#8fd3b6] font-semibold">
                            {' '}· Có video giải
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSource(item.code);
                        setExportTab('online');
                        copyText(link, `list-${item.code}`, `Đã chép link web đề ${item.code}`);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] transition-colors whitespace-nowrap"
                    >
                      {copiedKey === `list-${item.code}` ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Link2 className="w-3.5 h-3.5" />
                      )}
                      <span>Chép link web</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onOpenExamInApp(link)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Mở làm bài</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onSelectExamForEdit(item)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Sửa đề</span>
                    </button>

                    {onUpdateSolutionVideoUrl && (
                      <button
                        type="button"
                        onClick={() => setVideoModalExamCode(item.code)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                          getSafeSolutionVideoUrl(item.solutionVideoUrl)
                            ? 'border-[#14503c]/45 dark:border-[#8fd3b6]/45 bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                            : 'border-[#cdd9d2] dark:border-[#34463d] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                        }`}
                      >
                        <Video className="w-3.5 h-3.5" />
                        <span>
                          {getSafeSolutionVideoUrl(item.solutionVideoUrl)
                            ? 'Video giải'
                            : 'Gắn video giải'}
                        </span>
                      </button>
                    )}

                    {onToggleLockExam && (
                      <button
                        type="button"
                        disabled={togglingLockCode === item.code}
                        onClick={() => handleToggleLock(item)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer ${
                          item.locked
                            ? 'border-[#b42318] bg-[#fef2f2] dark:bg-[#2c1918] text-[#b42318] dark:text-[#fda29b]'
                            : 'border-[#cdd9d2] dark:border-[#34463d] hover:border-[#b42318] hover:text-[#b42318] dark:hover:text-[#fda29b]'
                        }`}
                      >
                        {item.locked ? (
                          <Unlock className="w-3.5 h-3.5" />
                        ) : (
                          <Lock className="w-3.5 h-3.5" />
                        )}
                        <span>{item.locked ? 'Mở khóa link' : 'Khóa link'}</span>
                      </button>
                    )}

                    {confirmDeleteCode === item.code ? (
                      <button
                        type="button"
                        onClick={async () => {
                          await onDeleteCloudExam(item.code);
                          setConfirmDeleteCode(null);
                          if (selectedSource === item.code) setSelectedSource('__draft__');
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#b42318] text-white text-xs font-semibold hover:bg-[#912018] transition-colors whitespace-nowrap"
                      >
                        <span>Xác nhận xóa</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteCode(item.code)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#7a312c] dark:text-[#f09b95] hover:bg-[#fef2f2] dark:hover:bg-[#2c1918] transition-colors whitespace-nowrap"
                        aria-label={`Xóa đề ${item.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {videoModalExamCode &&
        onUpdateSolutionVideoUrl &&
        (() => {
          const targetExam = ownExams.find((e) => e.code === videoModalExamCode);
          if (!targetExam) return null;
          return (
            <SolutionVideoModal
              exam={targetExam}
              onClose={() => setVideoModalExamCode(null)}
              onSave={onUpdateSolutionVideoUrl}
              onNotify={onNotify}
            />
          );
        })()}

      <PrintableExamModal
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title={activeExam.name}
        school={activeExam.school}
        cls={activeExam.cls}
        code={activeExam.code}
        minutes={activeExam.minutes}
        questions={activeQuestions}
        answerKeys={activeQuestions.map((q) => q.a)}
        solutions={activeQuestions.map((q) => q.sol || '')}
        solutionVideoUrl={activeExam.solutionVideoUrl}
      />
    </div>
  );
}
