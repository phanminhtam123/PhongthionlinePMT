import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import {
  Check,
  Columns2,
  FileText,
  LayoutTemplate,
  Palette,
  PanelBottom,
  Printer,
  QrCode,
  RotateCcw,
  Rows2,
  SlidersHorizontal,
  Video,
  X,
} from 'lucide-react';
import {
  formatExamMinutes,
  getSafeSolutionVideoUrl,
  type StudentQuestion,
} from '../types/exam';
import { CHOICE_LETTERS, gradeQuestionPart } from '../lib/mathParser';
import { buildOnlineExamUrl } from '../lib/webExport';
import { MathContent } from './MathContent';

export type PrintLayoutMode =
  | 'exam_only'
  | 'exam_with_key'
  | 'full_solutions'
  | 'student_graded';

export type PrintFontScale = 'compact' | 'standard' | 'large';

export type PrintHeaderTemplate =
  | 'official_ministry'
  | 'framed_classic'
  | 'modern_banner'
  | 'school_card'
  | 'minimal_clean';

export type PrintInkTheme = 'classic_bw' | 'emerald_accent';

export type PrintFooterBoxStyle =
  | 'none'
  | 'reminder_qr'
  | 'teacher_feedback'
  | 'answer_sheet_strip';

export type PrintQrPlacement = 'footer' | 'header';

type ToolbarTab = 'layout' | 'header' | 'qr' | 'footer';

export interface PrintableExamModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  school?: string;
  cls?: string;
  code?: string;
  minutes?: number;
  questions: StudentQuestion[];
  answerKeys?: string[];
  solutions?: string[];
  solutionVideoUrl?: string;
  /** Optional student submission data (for Student review or Teacher graded detail view) */
  studentAnswers?: string[];
  studentName?: string;
  studentClass?: string;
  score?: number | null;
  submittedAtLabel?: string;
  attemptLabel?: string;
  /** Permission flags (e.g. hide answers/solutions when printing from restricted student review) */
  allowAnswers?: boolean;
  allowSolutions?: boolean;
  allowCorrectWrong?: boolean;
  defaultMode?: PrintLayoutMode;
}

const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV'] as const;

const SECTION_TITLES: Record<'mc' | 'tf' | 'sa' | 'tl', string> = {
  mc: 'CÂU TRẮC NGHIỆM NHIỀU PHƯƠNG ÁN LỰA CHỌN',
  tf: 'CÂU TRẮC NGHIỆM ĐÚNG SAI',
  sa: 'CÂU TRẮC NGHIỆM TRẢ LỜI NGẮN',
  tl: 'TỰ LUẬN',
};

const SECTION_HINTS: Record<'mc' | 'tf' | 'sa' | 'tl', string> = {
  mc: 'Mỗi câu hỏi thí sinh chỉ chọn một phương án.',
  tf: 'Trong mỗi ý a), b), c), d) ở mỗi câu, thí sinh chọn đúng hoặc sai.',
  sa: 'Thí sinh điền đáp số vào phiếu trả lời.',
  tl: 'Thí sinh trình bày lời giải chi tiết.',
};

const HEADER_TEMPLATE_OPTIONS: Array<{
  id: PrintHeaderTemplate;
  label: string;
  desc: string;
}> = [
  {
    id: 'official_ministry',
    label: 'Chuẩn Sở / Bộ',
    desc: '2 cột cổ điển trang trọng',
  },
  {
    id: 'framed_classic',
    label: 'Khung viền kép',
    desc: 'Viền đôi + ô mã đề nổi bật',
  },
  {
    id: 'modern_banner',
    label: 'Hiện đại thanh lịch',
    desc: 'Thanh nhấn đầu trang + thẻ mã đề',
  },
  {
    id: 'school_card',
    label: 'Phiếu có ô điểm',
    desc: 'Kèm ô Điểm & Lời phê góc phải',
  },
  {
    id: 'minimal_clean',
    label: 'Tối giản gọn gàng',
    desc: 'Tiết kiệm diện tích trang 1',
  },
];

const FOOTER_STYLE_OPTIONS: Array<{
  id: PrintFooterBoxStyle;
  label: string;
  desc: string;
}> = [
  {
    id: 'reminder_qr',
    label: 'Khung dặn dò & QR',
    desc: 'Lưu ý thí sinh + mã QR tra cứu',
  },
  {
    id: 'teacher_feedback',
    label: 'Nhận xét & Chữ ký',
    desc: 'Ô điểm, lời phê GV và chữ ký',
  },
  {
    id: 'answer_sheet_strip',
    label: 'Phiếu ghi đáp án',
    desc: 'Bảng điền nhanh đáp án cuối đề',
  },
  {
    id: 'none',
    label: 'Không dùng khung',
    desc: 'Chỉ hiển thị dòng — HẾT —',
  },
];

function computeDefaultHeaders(props: {
  title: string;
  school: string;
  cls: string;
  code: string;
  minutes: number;
}) {
  const cleanSchool = props.school.trim();
  const cleanCls = props.cls.trim();
  return {
    org: 'SỞ GIÁO DỤC VÀ ĐÀO TẠO',
    school: cleanSchool || 'TRƯỜNG THPT · PHÒNG THI TOÁN ONLINE',
    leftSub: cleanCls ? `Khối / Lớp: ${cleanCls}` : 'TỔ TOÁN - TIN HỌC',
    title: (props.title || 'ĐỀ THI MÔN TOÁN').trim(),
    subjectTime: `Môn: Toán · ${
      props.minutes > 0
        ? `Thời gian làm bài: ${props.minutes} phút`
        : formatExamMinutes(0)
    }`,
    note:
      props.minutes > 0
        ? '(Không kể thời gian phát đề)'
        : 'Đề kiểm tra kiến thức Toán',
    examCode: props.code ? props.code.trim().toUpperCase() : '',
  };
}

export function PrintableExamModal({
  open,
  onClose,
  title,
  school = '',
  cls = '',
  code = '',
  minutes = 0,
  questions,
  answerKeys = [],
  solutions = [],
  solutionVideoUrl = '',
  studentAnswers,
  studentName = '',
  studentClass = '',
  score = null,
  submittedAtLabel = '',
  attemptLabel = '',
  allowAnswers = true,
  allowSolutions = true,
  allowCorrectWrong = true,
  defaultMode,
}: PrintableExamModalProps) {
  const hasStudentData = Boolean(studentAnswers && studentAnswers.length > 0);
  const hasAnyAnswerKeys = useMemo(
    () => answerKeys.some((a) => String(a || '').trim().length > 0),
    [answerKeys],
  );
  const hasAnySolutions = useMemo(
    () => solutions.some((s) => String(s || '').trim().length > 0),
    [solutions],
  );

  const initialMode: PrintLayoutMode =
    defaultMode || (hasStudentData ? 'student_graded' : 'exam_only');

  const [activeToolbarTab, setActiveToolbarTab] = useState<ToolbarTab>('layout');
  const [printMode, setPrintMode] = useState<PrintLayoutMode>(initialMode);
  const [mcColumns, setMcColumns] = useState<1 | 2>(2);
  const [fontScale, setFontScale] = useState<PrintFontScale>('standard');
  const [showStudentBox, setShowStudentBox] = useState(true);
  const [pageBreakBeforeKey, setPageBreakBeforeKey] = useState(true);
  const [showWritingLines, setShowWritingLines] = useState(true);

  // Header template & editable typography fields
  const [headerTemplate, setHeaderTemplate] =
    useState<PrintHeaderTemplate>('official_ministry');
  const [inkTheme, setInkTheme] = useState<PrintInkTheme>('classic_bw');
  const [headerOrg, setHeaderOrg] = useState('SỞ GIÁO DỤC VÀ ĐÀO TẠO');
  const [headerSchool, setHeaderSchool] = useState('');
  const [headerLeftSub, setHeaderLeftSub] = useState('');
  const [headerTitle, setHeaderTitle] = useState('');
  const [headerSubjectTime, setHeaderSubjectTime] = useState('');
  const [headerNote, setHeaderNote] = useState('');
  const [headerExamCode, setHeaderExamCode] = useState('');

  // QR codes (Solution link + Video solution link)
  const [includeSolutionQr, setIncludeSolutionQr] = useState(false);
  const [solutionQrUrl, setSolutionQrUrl] = useState('');
  const [solutionQrLabel, setSolutionQrLabel] = useState(
    'Quét mã QR xem đề & lời giải',
  );
  const [solutionQrDataUrl, setSolutionQrDataUrl] = useState('');

  const [includeVideoQr, setIncludeVideoQr] = useState(false);
  const [videoQrUrl, setVideoQrUrl] = useState('');
  const [videoQrLabel, setVideoQrLabel] = useState(
    'Quét mã QR xem video bài giải',
  );
  const [videoQrDataUrl, setVideoQrDataUrl] = useState('');
  const [qrPlacement, setQrPlacement] = useState<PrintQrPlacement>('footer');

  // Footer box options
  const [footerBoxStyle, setFooterBoxStyle] =
    useState<PrintFooterBoxStyle>('reminder_qr');
  const [footerNoteText, setFooterNoteText] = useState(
    'Thí sinh kiểm tra kỹ số câu và mã đề trước khi nộp bài. Nghiêm cấm sử dụng tài liệu.',
  );
  const [footerShowSignatures, setFooterShowSignatures] = useState(false);

  const resetHeaderToExamDefaults = useCallback(() => {
    const d = computeDefaultHeaders({ title, school, cls, code, minutes });
    setHeaderOrg(d.org);
    setHeaderSchool(d.school);
    setHeaderLeftSub(d.leftSub);
    setHeaderTitle(d.title);
    setHeaderSubjectTime(d.subjectTime);
    setHeaderNote(d.note);
    setHeaderExamCode(d.examCode);
  }, [title, school, cls, code, minutes]);

  // Re-initialize form defaults cleanly whenever modal opens on an exam
  useEffect(() => {
    if (!open) return;
    setActiveToolbarTab('layout');
    setPrintMode(
      defaultMode || (hasStudentData ? 'student_graded' : 'exam_only'),
    );
    resetHeaderToExamDefaults();

    const defaultVideo = getSafeSolutionVideoUrl(solutionVideoUrl);
    const defaultSolLink =
      (allowAnswers || allowSolutions) && code.trim()
        ? buildOnlineExamUrl(code.trim())
        : '';

    setSolutionQrUrl(defaultSolLink);
    setIncludeSolutionQr(Boolean(defaultSolLink));
    setVideoQrUrl(defaultVideo);
    setIncludeVideoQr(Boolean(defaultVideo));
    setFooterBoxStyle('reminder_qr');
  }, [
    open,
    defaultMode,
    hasStudentData,
    resetHeaderToExamDefaults,
    solutionVideoUrl,
    allowAnswers,
    allowSolutions,
    code,
  ]);

  // Generate QR data URL for Solution link
  useEffect(() => {
    let active = true;
    const safeUrl = getSafeSolutionVideoUrl(solutionQrUrl);
    if (!open || !includeSolutionQr || !safeUrl) {
      setSolutionQrDataUrl('');
      return () => {
        active = false;
      };
    }
    const darkInk = inkTheme === 'emerald_accent' ? '#14503c' : '#111111';
    QRCode.toDataURL(safeUrl, {
      width: 180,
      margin: 1,
      color: { dark: darkInk, light: '#ffffff' },
    })
      .then((dataUrl) => {
        if (active) setSolutionQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (active) setSolutionQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [open, includeSolutionQr, solutionQrUrl, inkTheme]);

  // Generate QR data URL for Video link
  useEffect(() => {
    let active = true;
    const safeUrl = getSafeSolutionVideoUrl(videoQrUrl);
    if (!open || !includeVideoQr || !safeUrl) {
      setVideoQrDataUrl('');
      return () => {
        active = false;
      };
    }
    const darkInk = inkTheme === 'emerald_accent' ? '#14503c' : '#111111';
    QRCode.toDataURL(safeUrl, {
      width: 180,
      margin: 1,
      color: { dark: darkInk, light: '#ffffff' },
    })
      .then((dataUrl) => {
        if (active) setVideoQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (active) setVideoQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [open, includeVideoQr, videoQrUrl, inkTheme]);

  // Toggle body class so @media print hides #root cleanly and prints ONLY the portal A4 sheet
  useEffect(() => {
    if (!open) return;
    document.body.classList.add('has-print-sheet');
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.classList.remove('has-print-sheet');
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  const sections = useMemo(() => {
    const out: Array<{
      type: 'mc' | 'tf' | 'sa' | 'tl';
      roman: string;
      items: Array<{ q: StudentQuestion; idx: number }>;
    }> = [];
    for (const type of ['mc', 'tf', 'sa', 'tl'] as const) {
      const items = questions
        .map((q, idx) => ({ q, idx }))
        .filter((entry) => entry.q.type === type);
      if (items.length > 0) {
        out.push({
          type,
          roman: ROMAN_NUMERALS[out.length] || String(out.length + 1),
          items,
        });
      }
    }
    return out;
  }, [questions]);

  if (!open || typeof document === 'undefined') return null;

  const isGradedMode = printMode === 'student_graded' && hasStudentData;
  const showInlineKey =
    (printMode === 'full_solutions' && allowAnswers && hasAnyAnswerKeys) ||
    (isGradedMode && allowAnswers && hasAnyAnswerKeys);
  const showSolutionsInline =
    ((printMode === 'full_solutions' && allowSolutions) ||
      (isGradedMode && allowSolutions)) &&
    hasAnySolutions;
  const showKeyTableAtEnd =
    printMode === 'exam_with_key' && allowAnswers && hasAnyAnswerKeys;

  const isEmerald = inkTheme === 'emerald_accent';
  const borderAccent = isEmerald ? 'border-[#14503c]' : 'border-[#111111]';
  const textAccent = isEmerald ? 'text-[#14503c]' : 'text-[#111111]';
  const bgAccent = isEmerald ? 'bg-[#14503c]' : 'bg-[#111111]';
  const softAccentBg = isEmerald ? 'bg-[#f2f8f5]' : 'bg-[#f8f9fa]';
  const softBorder = isEmerald ? 'border-[#b9d6c8]' : 'border-[#9ca3af]';

  const activeQrCards = [
    includeSolutionQr && solutionQrDataUrl
      ? {
          id: 'solution',
          dataUrl: solutionQrDataUrl,
          title: 'QR LỜI GIẢI',
          caption: solutionQrLabel.trim() || 'Quét xem đáp án & lời giải',
        }
      : null,
    includeVideoQr && videoQrDataUrl
      ? {
          id: 'video',
          dataUrl: videoQrDataUrl,
          title: 'QR VIDEO',
          caption: videoQrLabel.trim() || 'Quét xem video bài giải',
        }
      : null,
  ].filter(Boolean) as Array<{
    id: string;
    dataUrl: string;
    title: string;
    caption: string;
  }>;

  const hasAnyActiveQr = activeQrCards.length > 0;
  const showQrInHeader = hasAnyActiveQr && qrPlacement === 'header';
  const showQrInFooter = hasAnyActiveQr && qrPlacement === 'footer';

  const fontSizeClass =
    fontScale === 'compact'
      ? 'text-[10.5pt] leading-[1.45]'
      : fontScale === 'large'
        ? 'text-[13pt] leading-[1.55]'
        : 'text-[11.5pt] leading-[1.5]';

  const displayTitle = headerTitle.trim() || 'ĐỀ THI MÔN TOÁN';
  const displayCode = headerExamCode.trim().toUpperCase();

  const handlePrint = () => {
    window.print();
  };

  const renderHeaderQrStrip = () => {
    if (!showQrInHeader) return null;
    return (
      <div className="flex items-start gap-2 shrink-0 justify-center sm:justify-end">
        {activeQrCards.map((qr) => (
          <div
            key={qr.id}
            className={`border ${softBorder} bg-white p-1.5 rounded-xs text-center w-[76px]`}
          >
            <img
              src={qr.dataUrl}
              alt={qr.title}
              className="w-[56px] h-[56px] mx-auto block"
            />
            <div
              className={`mt-1 text-[0.62em] font-bold leading-tight uppercase ${textAccent}`}
            >
              {qr.title}
            </div>
          </div>
        ))}
      </div>
    );
  };

  const renderPaperHeader = () => {
    if (headerTemplate === 'framed_classic') {
      return (
        <div
          className={`border-2 ${borderAccent} p-1 rounded-xs`}
        >
          <div
            className={`border ${softBorder} px-4 py-3 ${softAccentBg}`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-center sm:text-left space-y-0.5">
                {headerOrg.trim() && (
                  <div className="text-[0.76em] font-semibold uppercase tracking-wider text-[#4b5563]">
                    {headerOrg}
                  </div>
                )}
                <div className={`text-[0.88em] font-bold uppercase ${textAccent}`}>
                  {headerSchool || 'TRƯỜNG THPT · PHÒNG THI TOÁN ONLINE'}
                </div>
                {headerLeftSub.trim() && (
                  <div className="text-[0.8em] text-[#4b5563]">
                    {headerLeftSub}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-center sm:justify-end gap-2.5">
                {displayCode && (
                  <div
                    className={`border-2 ${borderAccent} bg-white px-3 py-1 text-center`}
                  >
                    <div className="text-[0.65em] uppercase tracking-wider text-[#4b5563] font-semibold">
                      Mã đề
                    </div>
                    <div
                      className={`text-[1em] font-mono font-extrabold leading-tight ${textAccent}`}
                    >
                      {displayCode}
                    </div>
                  </div>
                )}
                {renderHeaderQrStrip()}
              </div>
            </div>

            <div className={`mt-2.5 pt-2.5 border-t ${softBorder} text-center space-y-0.5`}>
              <div className={`text-[1.08em] font-extrabold uppercase tracking-tight ${textAccent}`}>
                {displayTitle}
              </div>
              <div className="text-[0.85em] font-semibold text-[#111111]">
                {headerSubjectTime}
                {questions.length > 0 ? ` · ${questions.length} câu` : ''}
              </div>
              {headerNote.trim() && (
                <div className="text-[0.78em] italic text-[#4b5563]">
                  {headerNote}
                </div>
              )}
            </div>
          </div>
        </div>
      );
    }

    if (headerTemplate === 'modern_banner') {
      return (
        <div className={`border-b-2 ${borderAccent} pb-3.5`}>
          <div className={`h-1.5 w-full ${bgAccent} mb-3 rounded-xs`} />
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div className="space-y-1 flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.78em] font-bold uppercase tracking-wide text-[#4b5563]">
                {headerOrg.trim() && <span>{headerOrg}</span>}
                {headerOrg.trim() && headerSchool.trim() && <span>·</span>}
                <span className={textAccent}>{headerSchool}</span>
              </div>
              <h1 className={`text-[1.14em] font-extrabold uppercase tracking-tight leading-snug ${textAccent}`}>
                {displayTitle}
              </h1>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.84em] font-semibold text-[#111111]">
                <span>{headerSubjectTime}</span>
                {headerLeftSub.trim() && (
                  <span className="text-[#4b5563]">· {headerLeftSub}</span>
                )}
                {headerNote.trim() && (
                  <span className="text-[#4b5563] italic font-normal">
                    {headerNote}
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-start gap-2 shrink-0">
              <div className={`border ${borderAccent} ${softAccentBg} px-3 py-1.5 text-center rounded-xs`}>
                <div className="text-[0.68em] uppercase tracking-wider text-[#4b5563] font-semibold">
                  {displayCode ? 'Mã đề thi' : 'Tổng số'}
                </div>
                <div className={`text-[1em] font-mono font-extrabold ${textAccent}`}>
                  {displayCode || `${questions.length} CÂU`}
                </div>
                {displayCode && (
                  <div className="text-[0.72em] text-[#4b5563]">
                    {questions.length} câu hỏi
                  </div>
                )}
              </div>
              {renderHeaderQrStrip()}
            </div>
          </div>
        </div>
      );
    }

    if (headerTemplate === 'school_card') {
      return (
        <div className={`border ${borderAccent} rounded-xs overflow-hidden`}>
          <div className="grid grid-cols-1 sm:grid-cols-[1.5fr_0.75fr]">
            <div className="p-3.5 space-y-1.5 border-b sm:border-b-0 sm:border-r border-[#9ca3af]">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[0.78em]">
                <span className={`font-bold uppercase ${textAccent}`}>
                  {headerSchool || 'TRƯỜNG THPT'}
                </span>
                {headerLeftSub.trim() && (
                  <span className="text-[#4b5563] font-semibold">
                    {headerLeftSub}
                  </span>
                )}
              </div>
              <div className={`text-[1.06em] font-extrabold uppercase leading-snug ${textAccent}`}>
                {displayTitle}
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[0.82em]">
                <span className="font-semibold">{headerSubjectTime}</span>
                {displayCode && (
                  <span className={`font-mono font-bold border ${borderAccent} px-1.5 py-0.2`}>
                    MÃ ĐỀ: {displayCode}
                  </span>
                )}
                <span>· {questions.length} câu</span>
              </div>
              {headerNote.trim() && (
                <div className="text-[0.76em] italic text-[#4b5563]">
                  {headerNote}
                </div>
              )}
            </div>

            <div className={`p-2.5 ${softAccentBg} flex items-center justify-between gap-2`}>
              <div className="flex-1 text-center space-y-1">
                <div className={`text-[0.72em] font-bold uppercase tracking-wide ${textAccent}`}>
                  Điểm số &amp; Lời phê
                </div>
                <div className="h-10 border border-dashed border-[#9ca3af] bg-white rounded-xs flex items-center justify-center font-mono text-[0.95em] font-bold">
                  {isGradedMode && score !== null && typeof score === 'number'
                    ? `${score.toFixed(2)} / 10`
                    : ''}
                </div>
              </div>
              {renderHeaderQrStrip()}
            </div>
          </div>
        </div>
      );
    }

    if (headerTemplate === 'minimal_clean') {
      return (
        <div className={`border-b-2 ${borderAccent} pb-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2`}>
          <div className="space-y-0.5 min-w-0">
            <div className="text-[0.76em] font-semibold uppercase tracking-wide text-[#4b5563]">
              {[headerSchool, headerLeftSub].filter((v) => v.trim()).join(' · ')}
            </div>
            <div className={`text-[1.05em] font-extrabold uppercase ${textAccent}`}>
              {displayTitle}
            </div>
            <div className="text-[0.82em] text-[#111111]">
              {headerSubjectTime} · {questions.length} câu
              {headerNote.trim() ? ` · ${headerNote}` : ''}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {displayCode && (
              <span className={`font-mono text-[0.84em] font-bold border ${borderAccent} px-2 py-0.5`}>
                MÃ ĐỀ {displayCode}
              </span>
            )}
            {renderHeaderQrStrip()}
          </div>
        </div>
      );
    }

    // Default: 'official_ministry'
    return (
      <div className={`border-b-2 ${borderAccent} pb-3.5`}>
        <div className="flex flex-col sm:flex-row sm:items-start gap-3">
          <div className="flex-1 grid grid-cols-1 sm:grid-cols-[0.95fr_1.15fr] gap-3 items-start">
            <div className="text-center space-y-0.5">
              {headerOrg.trim() && (
                <div className="text-[0.76em] font-semibold uppercase tracking-wide text-[#4b5563]">
                  {headerOrg}
                </div>
              )}
              <div className={`text-[0.88em] font-bold uppercase tracking-wide ${textAccent}`}>
                {headerSchool || 'TRƯỜNG THPT · PHÒNG THI TOÁN ONLINE'}
              </div>
              {headerLeftSub.trim() && (
                <div className="text-[0.8em] text-[#4b5563]">
                  {headerLeftSub}
                </div>
              )}
              <div className={`w-24 h-px ${bgAccent} mx-auto mt-1.5`} />
            </div>

            <div className="text-center space-y-0.5">
              <div className={`text-[0.98em] font-extrabold uppercase ${textAccent}`}>
                {displayTitle}
              </div>
              <div className="text-[0.85em] font-semibold">
                {headerSubjectTime}
              </div>
              {headerNote.trim() && (
                <div className="text-[0.76em] italic text-[#4b5563]">
                  {headerNote}
                </div>
              )}
              <div className="flex items-center justify-center gap-2.5 text-[0.8em] font-mono pt-1">
                {displayCode && (
                  <span className={`border ${borderAccent} ${softAccentBg} px-2 py-0.5 font-bold ${textAccent}`}>
                    MÃ ĐỀ: {displayCode}
                  </span>
                )}
                <span>Tổng số: {questions.length} câu</span>
              </div>
            </div>
          </div>
          {renderHeaderQrStrip()}
        </div>
      </div>
    );
  };

  const renderFooterBox = () => {
    if (questions.length === 0) return null;

    const qrStrip = showQrInFooter ? (
      <div className="flex flex-wrap items-stretch gap-2.5 shrink-0">
        {activeQrCards.map((qr) => (
          <div
            key={qr.id}
            className={`border ${softBorder} bg-white p-2 rounded-xs flex items-center gap-2.5 max-w-[200px]`}
          >
            <img
              src={qr.dataUrl}
              alt={qr.title}
              className="w-[62px] h-[62px] shrink-0 block"
            />
            <div className="min-w-0 space-y-0.5">
              <div className={`text-[0.7em] font-extrabold uppercase tracking-wide ${textAccent}`}>
                {qr.title}
              </div>
              <div className="text-[0.72em] text-[#4b5563] leading-snug">
                {qr.caption}
              </div>
            </div>
          </div>
        ))}
      </div>
    ) : null;

    const signaturesBlock = footerShowSignatures ? (
      <div className="mt-3 pt-2.5 border-t border-dashed border-[#9ca3af] grid grid-cols-2 gap-6 text-center text-[0.8em]">
        <div className="space-y-8">
          <div className="font-bold uppercase text-[#111111]">
            Chữ ký Giáo viên
          </div>
          <div className="text-[#4b5563] italic">(Ký và ghi rõ họ tên)</div>
        </div>
        <div className="space-y-8">
          <div className="font-bold uppercase text-[#111111]">
            Chữ ký Phụ huynh / Thí sinh
          </div>
          <div className="text-[#4b5563] italic">(Ký và ghi rõ họ tên)</div>
        </div>
      </div>
    ) : null;

    if (footerBoxStyle === 'none') {
      return (
        <div className="print-footer-box mt-6 space-y-4">
          <div className="pt-3 border-t border-[#d1d5db] text-center text-[0.82em] font-semibold tracking-widest uppercase text-[#4b5563]">
            — HẾT —
          </div>
          {qrStrip && <div className="flex justify-center">{qrStrip}</div>}
          {signaturesBlock}
        </div>
      );
    }

    if (footerBoxStyle === 'teacher_feedback') {
      return (
        <div className="print-footer-box mt-6 space-y-3">
          <div className="text-center text-[0.8em] font-semibold tracking-widest uppercase text-[#4b5563]">
            — HẾT —
          </div>
          <div className={`border ${borderAccent} rounded-xs overflow-hidden`}>
            <div className={`${softAccentBg} px-3.5 py-1.5 border-b ${softBorder} flex items-center justify-between text-[0.8em] font-bold uppercase ${textAccent}`}>
              <span>Đánh giá &amp; Nhận xét kết quả bài làm</span>
              <span>
                {isGradedMode && score !== null && typeof score === 'number'
                  ? `Điểm: ${score.toFixed(2)} / 10`
                  : 'Điểm: .......... / 10'}
              </span>
            </div>
            <div className="p-3.5 space-y-3 bg-white">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="flex-1 space-y-2.5 text-[0.84em]">
                  <div className="font-semibold text-[#111111]">
                    Nhận xét của giáo viên:
                  </div>
                  <div className="border-b border-dotted border-[#9ca3af] h-4" />
                  <div className="border-b border-dotted border-[#9ca3af] h-4" />
                  {footerNoteText.trim() && (
                    <p className="text-[0.88em] italic text-[#4b5563] pt-0.5">
                      {footerNoteText}
                    </p>
                  )}
                </div>
                {qrStrip}
              </div>
              {footerShowSignatures && (
                <div className="pt-2 border-t border-dashed border-[#d1d5db] grid grid-cols-2 gap-6 text-center text-[0.8em]">
                  <div className="space-y-8">
                    <div className="font-bold uppercase">Giáo viên chấm bài</div>
                    <div className="text-[#4b5563] italic">(Ký và ghi rõ họ tên)</div>
                  </div>
                  <div className="space-y-8">
                    <div className="font-bold uppercase">Phụ huynh xác nhận</div>
                    <div className="text-[#4b5563] italic">(Ký và ghi rõ họ tên)</div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      );
    }

    if (footerBoxStyle === 'answer_sheet_strip') {
      return (
        <div className="print-footer-box mt-6 space-y-3">
          <div className="text-center text-[0.8em] font-semibold tracking-widest uppercase text-[#4b5563]">
            — HẾT —
          </div>
          <div className={`border ${borderAccent} rounded-xs overflow-hidden`}>
            <div className={`${softAccentBg} px-3.5 py-1.5 border-b ${softBorder} flex items-center justify-between text-[0.8em] font-bold uppercase ${textAccent}`}>
              <span>Phiếu ghi nhanh đáp án của thí sinh</span>
              <span className="font-mono">{questions.length} câu</span>
            </div>
            <div className="p-3 bg-white space-y-3">
              <div className="grid grid-cols-5 sm:grid-cols-8 gap-1.5 text-[0.78em] font-mono">
                {questions.map((q, idx) => (
                  <div
                    key={idx}
                    className={`border ${softBorder} px-1.5 py-1 flex items-center justify-between gap-1`}
                  >
                    <span className="font-bold">{idx + 1}.</span>
                    <span className="text-[#4b5563]">
                      {q.type === 'tf' ? '....' : '.....'}
                    </span>
                  </div>
                ))}
              </div>
              {(footerNoteText.trim() || qrStrip) && (
                <div className="pt-2 border-t border-dashed border-[#d1d5db] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <p className="text-[0.8em] italic text-[#4b5563] flex-1">
                    {footerNoteText}
                  </p>
                  {qrStrip}
                </div>
              )}
              {signaturesBlock}
            </div>
          </div>
        </div>
      );
    }

    // Default: 'reminder_qr'
    return (
      <div className="print-footer-box mt-6 space-y-3">
        <div className="text-center text-[0.8em] font-semibold tracking-widest uppercase text-[#4b5563]">
          — HẾT —
        </div>
        <div className={`border ${borderAccent} ${softAccentBg} rounded-xs p-3.5 space-y-2.5`}>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex-1 space-y-1 text-[0.84em]">
              <div className={`font-bold uppercase tracking-wide ${textAccent}`}>
                Lưu ý &amp; Hướng dẫn tra cứu cuối đề
              </div>
              <p className="text-[#111111] leading-relaxed">
                {footerNoteText.trim() ||
                  'Thí sinh kiểm tra lại toàn bộ bài làm trước khi nộp.'}
              </p>
            </div>
            {qrStrip}
          </div>
          {signaturesBlock}
        </div>
      </div>
    );
  };

  return createPortal(
    <div
      className="print-sheet-portal fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Định dạng in ấn: ${displayTitle}`}
      onClick={onClose}
    >
      <div
        className="print-sheet-frame w-full max-w-5xl max-h-[95vh] bg-[#e9eeeb] dark:bg-[#141d19] border border-[var(--card-border)] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Print Studio Toolbar (completely hidden when printing) */}
        <div className="no-print bg-[var(--card-bg)] border-b border-[var(--card-border)] px-4 sm:px-6 py-3 space-y-2.5 shrink-0">
          {/* Header Row: Title + Print/Close actions */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)] text-[var(--accent)] flex items-center justify-center shrink-0">
                <Printer className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-bold text-[var(--ink)] truncate">
                  Xuất bản in chuẩn giấy A4 / Lưu PDF
                </h2>
                <p className="text-xs text-[var(--muted)] truncate">
                  Tùy chỉnh mẫu tiêu đề, mã QR lời giải · video &amp; khung cuối đề — chọn &ldquo;Lưu dưới dạng PDF&rdquo; khi in
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handlePrint}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--board)] hover:bg-[var(--board-hover)] text-white text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>In ngay / Lưu PDF</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Đóng bản xem trước in"
                className="p-2 rounded-lg border border-[var(--card-border)] text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--canvas-bg)] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Studio Category Tabs */}
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--card-border)]/70">
            {(
              [
                {
                  id: 'layout',
                  label: 'Bố cục & Nội dung',
                  icon: SlidersHorizontal,
                },
                {
                  id: 'header',
                  label: 'Tiêu đề & Mẫu trang',
                  icon: LayoutTemplate,
                },
                {
                  id: 'qr',
                  label: `Mã QR (${activeQrCards.length})`,
                  icon: QrCode,
                },
                {
                  id: 'footer',
                  label: 'Khung cuối đề',
                  icon: PanelBottom,
                },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const isActive = activeToolbarTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveToolbarTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    isActive
                      ? 'bg-[var(--board)] text-white'
                      : 'bg-[var(--canvas-bg)] text-[var(--muted)] hover:text-[var(--ink)] border border-[var(--card-border)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Tab Panel 1: Layout & Content */}
          {activeToolbarTab === 'layout' && (
            <div className="space-y-2 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div
                  className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--canvas-bg)] border border-[var(--card-border)]"
                  role="group"
                  aria-label="Nội dung trang in"
                >
                  {hasStudentData && (
                    <button
                      type="button"
                      onClick={() => setPrintMode('student_graded')}
                      className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                        printMode === 'student_graded'
                          ? 'bg-[var(--board)] text-white'
                          : 'text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      Bài làm học sinh
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setPrintMode('exam_only')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      printMode === 'exam_only'
                        ? 'bg-[var(--board)] text-white'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    Đề thi (phát HS)
                  </button>
                  {allowAnswers && hasAnyAnswerKeys && (
                    <button
                      type="button"
                      onClick={() => setPrintMode('exam_with_key')}
                      className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                        printMode === 'exam_with_key'
                          ? 'bg-[var(--board)] text-white'
                          : 'text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      Đề + Bảng đáp án
                    </button>
                  )}
                  {allowAnswers && hasAnyAnswerKeys && (
                    <button
                      type="button"
                      onClick={() => setPrintMode('full_solutions')}
                      className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                        printMode === 'full_solutions'
                          ? 'bg-[var(--board)] text-white'
                          : 'text-[var(--muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      Đáp án &amp; Lời giải
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setMcColumns(1)}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-semibold whitespace-nowrap cursor-pointer ${
                        mcColumns === 1
                          ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                          : 'text-[var(--muted)]'
                      }`}
                    >
                      <Rows2 className="w-3.5 h-3.5" />
                      <span>1 cột</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMcColumns(2)}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-semibold whitespace-nowrap cursor-pointer ${
                        mcColumns === 2
                          ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                          : 'text-[var(--muted)]'
                      }`}
                    >
                      <Columns2 className="w-3.5 h-3.5" />
                      <span>2 cột</span>
                    </button>
                  </div>

                  <div className="inline-flex items-center rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] p-0.5">
                    {(
                      [
                        { id: 'compact', label: 'Tiết kiệm' },
                        { id: 'standard', label: 'Chuẩn A4' },
                        { id: 'large', label: 'Chữ lớn' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setFontScale(opt.id)}
                        className={`px-2 py-1 rounded-md font-semibold whitespace-nowrap cursor-pointer ${
                          fontScale === opt.id
                            ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                            : 'text-[var(--muted)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[var(--ink)]">
                {!isGradedMode && (
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showStudentBox}
                      onChange={(e) => setShowStudentBox(e.target.checked)}
                      className="w-3.5 h-3.5 accent-[var(--board)] rounded cursor-pointer"
                    />
                    <span>Hiện khung Họ tên / Lớp / SBD / Điểm</span>
                  </label>
                )}
                {printMode === 'exam_with_key' && (
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={pageBreakBeforeKey}
                      onChange={(e) => setPageBreakBeforeKey(e.target.checked)}
                      className="w-3.5 h-3.5 accent-[var(--board)] rounded cursor-pointer"
                    />
                    <span>Tách Bảng đáp án sang trang riêng</span>
                  </label>
                )}
                {printMode === 'exam_only' && (
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showWritingLines}
                      onChange={(e) => setShowWritingLines(e.target.checked)}
                      className="w-3.5 h-3.5 accent-[var(--board)] rounded cursor-pointer"
                    />
                    <span>Chừa ô / dòng kẻ cho câu Trả lời ngắn &amp; Tự luận</span>
                  </label>
                )}
              </div>
            </div>
          )}

          {/* Tab Panel 2: Header Templates, Ink Color & Live Title Editor */}
          {activeToolbarTab === 'header' && (
            <div className="space-y-2.5 pt-1 text-xs max-h-[34vh] overflow-y-auto pr-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {HEADER_TEMPLATE_OPTIONS.map((tpl) => {
                    const active = headerTemplate === tpl.id;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => setHeaderTemplate(tpl.id)}
                        title={tpl.desc}
                        className={`px-2.5 py-1.5 rounded-lg border text-left transition-colors whitespace-nowrap cursor-pointer ${
                          active
                            ? 'bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)] border-[var(--board)] text-[var(--accent)] font-bold'
                            : 'bg-[var(--canvas-bg)] border-[var(--card-border)] text-[var(--ink)] hover:border-[var(--accent)]/60 font-medium'
                        }`}
                      >
                        {tpl.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] p-0.5">
                    <Palette className="w-3.5 h-3.5 ml-1.5 text-[var(--muted)]" />
                    <button
                      type="button"
                      onClick={() => setInkTheme('classic_bw')}
                      className={`px-2 py-1 rounded-md font-semibold whitespace-nowrap cursor-pointer ${
                        inkTheme === 'classic_bw'
                          ? 'bg-[var(--card-bg)] text-[var(--ink)] shadow-xs'
                          : 'text-[var(--muted)]'
                      }`}
                    >
                      Đen trắng
                    </button>
                    <button
                      type="button"
                      onClick={() => setInkTheme('emerald_accent')}
                      className={`px-2 py-1 rounded-md font-semibold whitespace-nowrap cursor-pointer ${
                        inkTheme === 'emerald_accent'
                          ? 'bg-[var(--card-bg)] text-[#14503c] shadow-xs'
                          : 'text-[var(--muted)]'
                      }`}
                    >
                      Xanh học thuật
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={resetHeaderToExamDefaults}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--canvas-bg)] font-semibold whitespace-nowrap cursor-pointer"
                    title="Khôi phục tiêu đề mặc định của đề thi"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Khôi phục</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                <label className="space-y-1">
                  <span className="block text-[11px] font-semibold text-[var(--muted)]">
                    Tiêu đề kỳ thi (chính)
                  </span>
                  <input
                    type="text"
                    value={headerTitle}
                    onChange={(e) => setHeaderTitle(e.target.value)}
                    placeholder="ĐỀ THI MÔN TOÁN"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-[var(--ink)] focus:outline-none focus:border-[var(--board)]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="block text-[11px] font-semibold text-[var(--muted)]">
                    Đơn vị chủ quản (trên trái)
                  </span>
                  <input
                    type="text"
                    value={headerOrg}
                    onChange={(e) => setHeaderOrg(e.target.value)}
                    placeholder="SỞ GIÁO DỤC VÀ ĐÀO TẠO"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-[var(--ink)] focus:outline-none focus:border-[var(--board)]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="block text-[11px] font-semibold text-[var(--muted)]">
                    Tên trường / Trung tâm
                  </span>
                  <input
                    type="text"
                    value={headerSchool}
                    onChange={(e) => setHeaderSchool(e.target.value)}
                    placeholder="TRƯỜNG THPT..."
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-[var(--ink)] focus:outline-none focus:border-[var(--board)]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="block text-[11px] font-semibold text-[var(--muted)]">
                    Khối / Lớp / Tổ bộ môn
                  </span>
                  <input
                    type="text"
                    value={headerLeftSub}
                    onChange={(e) => setHeaderLeftSub(e.target.value)}
                    placeholder="Tổ Toán - Tin học"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-[var(--ink)] focus:outline-none focus:border-[var(--board)]"
                  />
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="block text-[11px] font-semibold text-[var(--muted)]">
                    Môn học &amp; Thời gian làm bài
                  </span>
                  <input
                    type="text"
                    value={headerSubjectTime}
                    onChange={(e) => setHeaderSubjectTime(e.target.value)}
                    placeholder="Môn: Toán · Thời gian làm bài: 90 phút"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-[var(--ink)] focus:outline-none focus:border-[var(--board)]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="block text-[11px] font-semibold text-[var(--muted)]">
                    Ghi chú dưới tiêu đề
                  </span>
                  <input
                    type="text"
                    value={headerNote}
                    onChange={(e) => setHeaderNote(e.target.value)}
                    placeholder="(Không kể thời gian phát đề)"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-[var(--ink)] focus:outline-none focus:border-[var(--board)]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="block text-[11px] font-semibold text-[var(--muted)]">
                    Mã đề in trên giấy
                  </span>
                  <input
                    type="text"
                    value={headerExamCode}
                    onChange={(e) => setHeaderExamCode(e.target.value)}
                    placeholder="VD: 101"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-[var(--ink)] font-mono uppercase focus:outline-none focus:border-[var(--board)]"
                  />
                </label>
              </div>
            </div>
          )}

          {/* Tab Panel 3: Solution QR & Video Solution QR */}
          {activeToolbarTab === 'qr' && (
            <div className="space-y-2.5 pt-1 text-xs max-h-[34vh] overflow-y-auto pr-1">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Solution QR Card */}
                <div className="p-2.5 rounded-xl border border-[var(--card-border)] bg-[var(--canvas-bg)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 font-bold text-[var(--ink)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeSolutionQr}
                        onChange={(e) => setIncludeSolutionQr(e.target.checked)}
                        className="w-3.5 h-3.5 accent-[var(--board)] rounded cursor-pointer"
                      />
                      <QrCode className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Kèm mã QR Lời giải / Link đề</span>
                    </label>
                  </div>
                  <input
                    type="url"
                    value={solutionQrUrl}
                    onChange={(e) => {
                      setSolutionQrUrl(e.target.value);
                      if (e.target.value.trim() && !includeSolutionQr) {
                        setIncludeSolutionQr(true);
                      }
                    }}
                    placeholder="https://... (Dán link lời giải PDF hoặc link đề online)"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-[var(--ink)] focus:outline-none focus:border-[var(--board)]"
                  />
                  <input
                    type="text"
                    value={solutionQrLabel}
                    onChange={(e) => setSolutionQrLabel(e.target.value)}
                    placeholder="Chú thích dưới mã QR lời giải..."
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-[var(--ink)] focus:outline-none focus:border-[var(--board)]"
                  />
                </div>

                {/* Video Solution QR Card */}
                <div className="p-2.5 rounded-xl border border-[var(--card-border)] bg-[var(--canvas-bg)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 font-bold text-[var(--ink)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeVideoQr}
                        onChange={(e) => setIncludeVideoQr(e.target.checked)}
                        className="w-3.5 h-3.5 accent-[var(--board)] rounded cursor-pointer"
                      />
                      <Video className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Kèm mã QR Video bài giải</span>
                    </label>
                  </div>
                  <input
                    type="url"
                    value={videoQrUrl}
                    onChange={(e) => {
                      setVideoQrUrl(e.target.value);
                      if (e.target.value.trim() && !includeVideoQr) {
                        setIncludeVideoQr(true);
                      }
                    }}
                    placeholder="https://youtube.com/... hoặc Google Drive video bài giải"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-[var(--ink)] focus:outline-none focus:border-[var(--board)]"
                  />
                  <input
                    type="text"
                    value={videoQrLabel}
                    onChange={(e) => setVideoQrLabel(e.target.value)}
                    placeholder="Chú thích dưới mã QR video..."
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-[var(--ink)] focus:outline-none focus:border-[var(--board)]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-[var(--muted)]">
                    Vị trí đặt mã QR trên trang:
                  </span>
                  <div className="inline-flex items-center rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setQrPlacement('footer')}
                      className={`px-2.5 py-1 rounded-md font-semibold whitespace-nowrap cursor-pointer ${
                        qrPlacement === 'footer'
                          ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                          : 'text-[var(--muted)]'
                      }`}
                    >
                      Trong khung cuối đề
                    </button>
                    <button
                      type="button"
                      onClick={() => setQrPlacement('header')}
                      className={`px-2.5 py-1 rounded-md font-semibold whitespace-nowrap cursor-pointer ${
                        qrPlacement === 'header'
                          ? 'bg-[var(--card-bg)] text-[var(--accent)] shadow-xs'
                          : 'text-[var(--muted)]'
                      }`}
                    >
                      Góc phải tiêu đề trang 1
                    </button>
                  </div>
                </div>
                <span className="text-[11px] text-[var(--muted)]">
                  Chỉ tạo mã QR cho đường dẫn bắt đầu bằng http:// hoặc https://
                </span>
              </div>
            </div>
          )}

          {/* Tab Panel 4: Footer Box Options */}
          {activeToolbarTab === 'footer' && (
            <div className="space-y-2.5 pt-1 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                {FOOTER_STYLE_OPTIONS.map((opt) => {
                  const active = footerBoxStyle === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFooterBoxStyle(opt.id)}
                      title={opt.desc}
                      className={`px-2.5 py-1.5 rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)] border-[var(--board)] text-[var(--accent)] font-bold'
                          : 'bg-[var(--canvas-bg)] border-[var(--card-border)] text-[var(--ink)] hover:border-[var(--accent)]/60 font-medium'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2.5 items-center">
                <input
                  type="text"
                  value={footerNoteText}
                  onChange={(e) => setFooterNoteText(e.target.value)}
                  disabled={footerBoxStyle === 'none'}
                  placeholder="Nội dung dặn dò / khẩu hiệu ở khung cuối đề..."
                  className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-[var(--ink)] disabled:opacity-50 focus:outline-none focus:border-[var(--board)]"
                />

                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={footerShowSignatures}
                    onChange={(e) => setFooterShowSignatures(e.target.checked)}
                    className="w-3.5 h-3.5 accent-[var(--board)] rounded cursor-pointer"
                  />
                  <span>Kèm chữ ký GV / Phụ huynh</span>
                </label>
              </div>
            </div>
          )}
        </div>

        {/* Scrollable A4 Paper Preview */}
        <div className="print-sheet-scroll flex-1 overflow-y-auto p-3 sm:p-6">
          <div
            className={`print-paper-page ${
              isEmerald ? 'print-color-emerald' : ''
            } max-w-[210mm] mx-auto bg-white text-[#111111] border border-[#d4dbd7] shadow-lg rounded-sm px-6 py-7 sm:px-[16mm] sm:py-[14mm] ${fontSizeClass}`}
          >
            {/* Customizable Exam Paper Header */}
            <header className="mb-5">
              {renderPaperHeader()}

              {/* Student Identity Strip on Blank Exam Paper */}
              {!isGradedMode && showStudentBox && (
                <div className="mt-3 pt-2.5 border-t border-dashed border-[#9ca3af] grid grid-cols-1 sm:grid-cols-[1.6fr_0.8fr_0.9fr_0.7fr] gap-2 text-[0.86em]">
                  <div>Họ và tên: ..................................................</div>
                  <div>Lớp: ................</div>
                  <div>SBD: ................</div>
                  <div>Điểm: ............</div>
                </div>
              )}

              {/* Graded Student Summary Strip */}
              {isGradedMode && (
                <div className={`mt-3 pt-2.5 border-t border-dashed ${softBorder} flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[0.88em]`}>
                  <div className="space-x-3">
                    <span>
                      Họ và tên: <strong>{studentName || 'Học sinh'}</strong>
                    </span>
                    {studentClass && (
                      <span>
                        Lớp: <strong>{studentClass}</strong>
                      </span>
                    )}
                    {attemptLabel && <span>{attemptLabel}</span>}
                    {submittedAtLabel && (
                      <span className="text-[#4b5563]">({submittedAtLabel})</span>
                    )}
                  </div>
                  {score !== null && typeof score === 'number' && (
                    <div className={`font-mono font-bold border ${borderAccent} ${softAccentBg} ${textAccent} px-2.5 py-0.5`}>
                      ĐIỂM: {score.toFixed(2)} / 10
                    </div>
                  )}
                </div>
              )}
            </header>

            {/* Questions Body */}
            <div className="space-y-5">
              {questions.length === 0 ? (
                <div className="py-12 text-center text-[#4b5563]">
                  <FileText className="w-8 h-8 mx-auto mb-2 opacity-50" />
                  <p>Chưa có câu hỏi nào để định dạng trang in.</p>
                </div>
              ) : (
                sections.map((sec) => (
                  <section key={sec.type} className="space-y-3">
                    <div
                      className={`print-section-head border-b ${softBorder} pb-1 ${
                        isEmerald ? 'border-l-4 border-l-[#14503c] pl-2.5' : ''
                      }`}
                    >
                      <h3 className={`font-bold text-[0.95em] uppercase tracking-tight ${textAccent}`}>
                        PHẦN {sec.roman}. {SECTION_TITLES[sec.type]}
                      </h3>
                      <p className="text-[0.8em] italic text-[#4b5563]">
                        {SECTION_HINTS[sec.type]}
                      </p>
                    </div>

                    <div className="space-y-3.5">
                      {sec.items.map(({ q, idx }) => {
                        const keyVal = answerKeys[idx] ?? '';
                        const stuVal = studentAnswers?.[idx] ?? '';
                        const solText = (solutions[idx] ?? '').trim();
                        const [earned, maxPts] = isGradedMode
                          ? gradeQuestionPart(q, keyVal, stuVal)
                          : [0, 0];

                        return (
                          <article
                            key={idx}
                            className="print-avoid-break pb-2.5 border-b border-dotted border-[#e5e7eb] last:border-b-0 space-y-2"
                          >
                            {/* Question Stem */}
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex-1 min-w-0">
                                <span className={`font-bold mr-1.5 ${textAccent}`}>
                                  Câu {idx + 1}.
                                </span>
                                <span className="inline">
                                  <MathContent source={q.t} className="inline [&>p]:inline" />
                                </span>
                              </div>
                              {isGradedMode && allowCorrectWrong && maxPts > 0 && (
                                <span className={`shrink-0 font-mono text-[0.82em] font-bold border ${softBorder} px-1.5 py-0.5 rounded-xs tabular-nums`}>
                                  {earned === maxPts ? '✓ ' : '✗ '}
                                  {earned}/{maxPts}đ
                                </span>
                              )}
                            </div>

                            {/* Multiple Choice Options */}
                            {q.type === 'mc' && (
                              <div
                                className={
                                  mcColumns === 2
                                    ? 'grid grid-cols-2 gap-x-5 gap-y-1.5 pl-3'
                                    : 'space-y-1 pl-3'
                                }
                              >
                                {q.o.map((opt, k) => {
                                  const letter = CHOICE_LETTERS[k];
                                  const isKey = Boolean(keyVal) && keyVal === letter;
                                  const isPicked = isGradedMode && stuVal === letter;
                                  const highlightKey = showInlineKey && isKey;

                                  return (
                                    <div
                                      key={letter}
                                      className={`flex items-start gap-1.5 px-1.5 py-0.5 rounded-xs ${
                                        highlightKey
                                          ? `font-bold underline decoration-2 underline-offset-2 ${softAccentBg} ${textAccent}`
                                          : isPicked
                                            ? 'bg-[#f3f4f6]'
                                            : ''
                                      }`}
                                    >
                                      <span className="font-bold shrink-0">
                                        {isPicked ? `[${letter}]` : `${letter}.`}
                                      </span>
                                      <div className="min-w-0 flex-1">
                                        <MathContent source={opt} className="[&>p]:inline" />
                                      </div>
                                      {highlightKey && (
                                        <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {/* True / False Statements */}
                            {q.type === 'tf' && (
                              <div className="space-y-1.5 pl-3">
                                {q.o.map((opt, k) => {
                                  const subLetter = 'abcd'[k];
                                  const keyChar =
                                    keyVal[k] === 'D' || keyVal[k] === 'S' ? keyVal[k] : '';
                                  const stuChar =
                                    stuVal[k] === 'D' || stuVal[k] === 'S' ? stuVal[k] : '';

                                  return (
                                    <div
                                      key={subLetter}
                                      className="flex items-start justify-between gap-3"
                                    >
                                      <div className="flex items-start gap-1.5 min-w-0 flex-1">
                                        <span className="font-semibold shrink-0">
                                          {subLetter})
                                        </span>
                                        <div className="min-w-0 flex-1">
                                          <MathContent source={opt} className="[&>p]:inline" />
                                        </div>
                                      </div>
                                      <div className="shrink-0 text-[0.85em] font-mono whitespace-nowrap">
                                        {isGradedMode ? (
                                          <span>
                                            Chọn:{' '}
                                            <strong>
                                              {stuChar === 'D'
                                                ? 'Đúng'
                                                : stuChar === 'S'
                                                  ? 'Sai'
                                                  : '—'}
                                            </strong>
                                            {showInlineKey && keyChar && (
                                              <span className="ml-1.5 text-[#4b5563]">
                                                (ĐA: {keyChar === 'D' ? 'Đ' : 'S'})
                                              </span>
                                            )}
                                          </span>
                                        ) : showInlineKey && keyChar ? (
                                          <span className={`font-bold border ${borderAccent} ${textAccent} px-1.5 py-0.5`}>
                                            {keyChar === 'D' ? 'Đúng' : 'Sai'}
                                          </span>
                                        ) : (
                                          <span className="text-[#4b5563]">[ ] Đ · [ ] S</span>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {/* Short Answer */}
                            {q.type === 'sa' && (
                              <div className="pl-3 pt-0.5 text-[0.9em]">
                                {isGradedMode ? (
                                  <div className="flex flex-wrap gap-x-5">
                                    <span>
                                      Bài làm:{' '}
                                      <strong className="font-mono">
                                        {stuVal || '(bỏ trống)'}
                                      </strong>
                                    </span>
                                    {showInlineKey && keyVal && (
                                      <span>
                                        Đáp án đúng:{' '}
                                        <strong className={`font-mono ${textAccent}`}>{keyVal}</strong>
                                      </span>
                                    )}
                                  </div>
                                ) : showInlineKey && keyVal ? (
                                  <div>
                                    Đáp số đúng:{' '}
                                    <strong className={`font-mono border ${borderAccent} ${textAccent} px-2 py-0.5`}>
                                      {keyVal}
                                    </strong>
                                  </div>
                                ) : showWritingLines ? (
                                  <div className="text-[#4b5563] pt-0.5">
                                    Đáp số: ....................................................
                                  </div>
                                ) : null}
                              </div>
                            )}

                            {/* Essay writing space on paper */}
                            {q.type === 'tl' && !isGradedMode && !showSolutionsInline && showWritingLines && (
                              <div className="pl-3 pt-1 space-y-3 text-[#9ca3af]">
                                <div className="border-b border-dotted border-[#9ca3af] h-5" />
                                <div className="border-b border-dotted border-[#9ca3af] h-5" />
                                <div className="border-b border-dotted border-[#9ca3af] h-5" />
                              </div>
                            )}

                            {/* Detailed Solution Box */}
                            {showSolutionsInline && solText && (
                              <div className={`ml-3 mt-1.5 pl-3 border-l-2 ${borderAccent} ${softAccentBg} py-1.5 pr-2 text-[0.92em]`}>
                                <span className={`font-bold mr-1.5 ${textAccent}`}>Lời giải:</span>
                                <MathContent source={solText} className="[&>p]:inline" />
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  </section>
                ))
              )}
            </div>

            {/* Paper Footer Box (HẾT + Khung cuối đề + QR Lời giải / Video) */}
            {renderFooterBox()}

            {/* Compact Answer Key Table at End (when exam_with_key is chosen) */}
            {showKeyTableAtEnd && questions.length > 0 && (
              <section
                className={
                  pageBreakBeforeKey
                    ? 'print-page-break pt-2 space-y-4'
                    : `mt-8 pt-5 border-t-2 ${borderAccent} space-y-4`
                }
              >
                <div className={`text-center border-b ${borderAccent} pb-2`}>
                  <h3 className={`font-bold text-[1em] uppercase ${textAccent}`}>
                    BẢNG ĐÁP ÁN — {displayTitle}
                    {displayCode ? ` (Mã đề ${displayCode})` : ''}
                  </h3>
                </div>

                {sections.map((sec) => {
                  const hasKeysInSection = sec.items.some(({ idx }) =>
                    Boolean(String(answerKeys[idx] || '').trim()),
                  );
                  if (!hasKeysInSection) return null;

                  return (
                    <div key={`key-${sec.type}`} className="print-avoid-break space-y-1.5">
                      <h4 className={`font-bold text-[0.88em] ${textAccent}`}>
                        PHẦN {sec.roman}. {SECTION_TITLES[sec.type]}
                      </h4>
                      <div className="grid grid-cols-5 sm:grid-cols-6 gap-1.5 text-[0.84em] font-mono">
                        {sec.items.map(({ q, idx }) => {
                          const raw = String(answerKeys[idx] || '').trim();
                          const displayKey =
                            q.type === 'tf' && raw
                              ? raw
                                  .slice(0, 4)
                                  .split('')
                                  .map((c, i) => `${'abcd'[i]}:${c}`)
                                  .join(' ')
                              : raw || '—';

                          return (
                            <div
                              key={idx}
                              className={`border ${softBorder} px-2 py-1 flex items-center justify-between gap-1`}
                            >
                              <span className="font-bold">C{idx + 1}</span>
                              <span className="truncate">{displayKey}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </section>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
