import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Camera,
  Check,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Flag,
  ImagePlus,
  Loader2,
  Paperclip,
  RefreshCw,
  ScanLine,
  Send,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import { CHOICE_LETTERS, gradeQuestionPart } from '../lib/mathParser';
import {
  fetchQuestionAttachmentFullPdf,
  questionPdfBase64ToBlobUrl,
} from '../lib/firebase';
import {
  getExamFontSizeClass,
  type ExamFontSize,
  type ExamMcColumns,
} from '../lib/uiPreferences';
import {
  FIELD_LIMITS,
  type QuestionSubmissionAttachment,
  type StudentQuestion,
} from '../types/exam';
import { MathContent } from './MathContent';
import { PdfCanvasViewer } from './PdfCanvasViewer';
import { DocumentScannerModal } from './DocumentScannerModal';

function formatBytesCompact(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface StagedQuestionWork {
  kind: 'images' | 'pdf';
  files: File[];
  previewUrls: string[];
  pdfName?: string;
  pdfBytes?: number;
}

interface QuestionCardProps {
  question: StudentQuestion;
  index: number;
  mode: 'preview' | 'take' | 'review';
  answerKey?: string;
  studentAnswer?: string;
  /** In review mode: show right/wrong status for this question and picked options (default true) */
  showCorrectWrong?: boolean;
  /** In review mode: reveal the official answer key (default true) */
  showAnswerKey?: boolean;
  /** Optional detailed solution extracted from \loigiai{...} */
  solution?: string;
  /** In review mode: render detailed solution box when solution is non-empty */
  showSolution?: boolean;
  /** Optional student exam display preferences */
  examFontSize?: ExamFontSize;
  mcColumns?: ExamMcColumns;
  /** Optional bookmark/flag state in taking mode */
  flagged?: boolean;
  onToggleFlag?: () => void;
  onChange?: (value: string) => void;
  /** Per-question submitted file attachment (images or PDF) */
  attachment?: QuestionSubmissionAttachment | null;
  /** True while compressing/uploading/deleting attachment */
  attachmentBusy?: boolean;
  /** Error message shown inside this question's attachment section */
  attachmentError?: string;
  /** True when the attachment was only staged locally (e.g., offline portable or guest user) */
  attachmentLocalOnly?: boolean;
  /** Fires right before native OS file picker opens so anti-cheat pauses false window blur alerts */
  onPrepareFilePicker?: () => void;
  /** Submit newly selected images/PDF files for this question */
  onSubmitAttachment?: (payload: { kind: 'images' | 'pdf'; files: File[] }) => Promise<boolean>;
  /** Remove previously submitted attachment for this question */
  onRemoveAttachment?: () => Promise<void> | void;
  onNotify?: (msg: string) => void;
}

export function QuestionCard({
  question,
  index,
  mode,
  answerKey = '',
  studentAnswer = '',
  showCorrectWrong = true,
  showAnswerKey = true,
  solution = '',
  showSolution = false,
  examFontSize = 'md',
  mcColumns = 1,
  flagged = false,
  onToggleFlag,
  onChange,
  attachment = null,
  attachmentBusy = false,
  attachmentError = '',
  attachmentLocalOnly = false,
  onPrepareFilePicker,
  onSubmitAttachment,
  onRemoveAttachment,
  onNotify,
}: QuestionCardProps) {
  const [staged, setStaged] = useState<StagedQuestionWork | null>(null);
  const [localError, setLocalError] = useState('');
  const [justConfirmedAt, setJustConfirmedAt] = useState<number>(0);
  const [confirmDeleteAtt, setConfirmDeleteAtt] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; title: string } | null>(null);
  const [pdfModal, setPdfModal] = useState<{ url: string; fileName: string } | null>(null);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const revokeStagedUrls = (work: StagedQuestionWork | null) => {
    if (!work) return;
    work.previewUrls.forEach((u) => {
      try {
        URL.revokeObjectURL(u);
      } catch {
        // ignore
      }
    });
  };

  useEffect(() => {
    return () => {
      revokeStagedUrls(staged);
    };
  }, [staged]);

  useEffect(() => {
    return () => {
      if (pdfModal?.url) {
        try {
          URL.revokeObjectURL(pdfModal.url);
        } catch {
          // ignore
        }
      }
    };
  }, [pdfModal]);

  const typeLabel =
    question.type === 'mc'
      ? 'Trắc nghiệm 4 lựa chọn'
      : question.type === 'tf'
        ? 'Đúng / Sai'
        : question.type === 'sa'
          ? 'Trả lời ngắn'
          : 'Tự luận';

  const [earned, maxPts] =
    mode === 'review' ? gradeQuestionPart(question, answerKey, studentAnswer) : [0, 0];
  const isFullCredit = mode === 'review' && maxPts > 0 && earned === maxPts;
  const trimmedSolution = solution.trim();
  const contentFontClass = getExamFontSizeClass(examFontSize);

  const setTfAt = (k: number, val: 'D' | 'S') => {
    const current = (studentAnswer || '----').padEnd(4, '-').slice(0, 4).split('');
    current[k] = val;
    onChange?.(current.join(''));
  };

  const handleOpenPicker = (kind: 'mixed' | 'camera') => {
    onPrepareFilePicker?.();
    if (kind === 'camera') {
      cameraInputRef.current?.click();
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleAttachScannedFiles = (files: File[]) => {
    if (!files.length) return;
    setLocalError('');
    setConfirmDeleteAtt(false);
    onPrepareFilePicker?.();
    const selected = files.slice(0, FIELD_LIMITS.Q_ATT_MAX_IMAGES);
    setStaged((prev) => {
      revokeStagedUrls(prev);
      return {
        kind: 'images',
        files: selected,
        previewUrls: selected.map((f) => URL.createObjectURL(f)),
      };
    });
  };

  const handleAttachScannedPdf = (pdfFile: File) => {
    setLocalError('');
    setConfirmDeleteAtt(false);
    onPrepareFilePicker?.();
    if (pdfFile.size > FIELD_LIMITS.Q_ATT_MAX_PDF_BYTES) {
      setLocalError('Tệp PDF vượt quá 2 MB. Em hãy chọn bộ lọc Trắng đen hoặc giảm số trang.');
      return;
    }
    setStaged((prev) => {
      revokeStagedUrls(prev);
      return {
        kind: 'pdf',
        files: [pdfFile],
        previewUrls: [],
        pdfName: pdfFile.name || `cau-${index + 1}.pdf`,
        pdfBytes: pdfFile.size,
      };
    });
  };

  const handleFilesSelected = (rawList: FileList | null) => {
    setLocalError('');
    setConfirmDeleteAtt(false);
    if (!rawList || rawList.length === 0) return;

    const picked = Array.from(rawList);
    const pdfFiles = picked.filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
    );
    const imageFiles = picked.filter((f) => {
      const t = String(f.type || '').toLowerCase();
      const n = String(f.name || '').toLowerCase();
      return t.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/.test(n);
    });

    if (pdfFiles.length > 0 && imageFiles.length > 0) {
      setLocalError('Mỗi câu chỉ chọn 1 tệp PDF hoặc tối đa 4 tệp ảnh (không chọn chung PDF và ảnh).');
      return;
    }

    if (pdfFiles.length > 0) {
      if (pdfFiles.length > 1) {
        setLocalError('Mỗi câu chỉ nộp 1 tệp PDF (tối đa 2 MB).');
        return;
      }
      const pdfFile = pdfFiles[0];
      if (pdfFile.size <= 0) {
        setLocalError('Tệp PDF được chọn đang rỗng.');
        return;
      }
      if (pdfFile.size > FIELD_LIMITS.Q_ATT_MAX_PDF_BYTES) {
        setLocalError('Tệp PDF vượt quá 2 MB. Em hãy chọn tệp nhỏ hơn hoặc chụp ảnh nộp từng trang.');
        return;
      }
      setStaged((prev) => {
        revokeStagedUrls(prev);
        return {
          kind: 'pdf',
          files: [pdfFile],
          previewUrls: [],
          pdfName: pdfFile.name || 'bai-lam.pdf',
          pdfBytes: pdfFile.size,
        };
      });
      return;
    }

    if (imageFiles.length === 0) {
      setLocalError('Chỉ hỗ trợ tệp ảnh (JPG, PNG, WEBP...) hoặc tệp PDF.');
      return;
    }

    setStaged((prev) => {
      if (prev && prev.kind === 'images') {
        const room = Math.max(0, FIELD_LIMITS.Q_ATT_MAX_IMAGES - prev.files.length);
        if (room <= 0) {
          setLocalError(`Mỗi câu chỉ đính kèm tối đa ${FIELD_LIMITS.Q_ATT_MAX_IMAGES} ảnh.`);
          return prev;
        }
        const added = imageFiles.slice(0, room);
        if (imageFiles.length > room) {
          setLocalError(`Chỉ lấy thêm ${room} ảnh đầu tiên (tối đa ${FIELD_LIMITS.Q_ATT_MAX_IMAGES} ảnh/câu).`);
        }
        return {
          kind: 'images',
          files: [...prev.files, ...added],
          previewUrls: [...prev.previewUrls, ...added.map((f) => URL.createObjectURL(f))],
        };
      }

      revokeStagedUrls(prev);
      const selected = imageFiles.slice(0, FIELD_LIMITS.Q_ATT_MAX_IMAGES);
      if (imageFiles.length > FIELD_LIMITS.Q_ATT_MAX_IMAGES) {
        setLocalError(`Đã chọn ${FIELD_LIMITS.Q_ATT_MAX_IMAGES} ảnh đầu tiên (tối đa ${FIELD_LIMITS.Q_ATT_MAX_IMAGES} ảnh/câu).`);
      }
      return {
        kind: 'images',
        files: selected,
        previewUrls: selected.map((f) => URL.createObjectURL(f)),
      };
    });
  };

  const handleRemoveStagedImageAt = (removeIdx: number) => {
    setStaged((prev) => {
      if (!prev || prev.kind !== 'images') return prev;
      const targetUrl = prev.previewUrls[removeIdx];
      if (targetUrl) {
        try {
          URL.revokeObjectURL(targetUrl);
        } catch {
          // ignore
        }
      }
      const nextFiles = prev.files.filter((_, i) => i !== removeIdx);
      const nextUrls = prev.previewUrls.filter((_, i) => i !== removeIdx);
      if (nextFiles.length === 0) return null;
      return {
        kind: 'images',
        files: nextFiles,
        previewUrls: nextUrls,
      };
    });
  };

  const handleCancelStaged = () => {
    setLocalError('');
    setStaged((prev) => {
      revokeStagedUrls(prev);
      return null;
    });
  };

  const handleSendStaged = async () => {
    if (!staged || !onSubmitAttachment || attachmentBusy) return;
    setLocalError('');
    const ok = await onSubmitAttachment({
      kind: staged.kind,
      files: staged.files,
    });
    if (ok) {
      setStaged((prev) => {
        revokeStagedUrls(prev);
        return null;
      });
      setJustConfirmedAt(Date.now());
    }
  };

  const resolvePdfUrl = async (att: QuestionSubmissionAttachment): Promise<string> => {
    let b64 = att.pdfBase64 || '';
    if (!b64 && att.chunkCount <= 1 && att.pdfChunk0) {
      b64 = att.pdfChunk0;
    }
    if (!b64 && att.chunkCount > 1 && att.examCode && att.studentUid) {
      b64 = await fetchQuestionAttachmentFullPdf(
        att.examCode,
        att.studentUid,
        att.id,
        att.pdfChunk0 || '',
        att.chunkCount,
      );
    }
    if (!b64) {
      throw new Error('Không tìm thấy dữ liệu tệp PDF bài làm.');
    }
    return questionPdfBase64ToBlobUrl(b64);
  };

  const handlePreviewPdf = async (att: QuestionSubmissionAttachment) => {
    if (loadingPdf) return;
    setLoadingPdf(true);
    setLocalError('');
    try {
      const url = await resolvePdfUrl(att);
      setPdfModal((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return { url, fileName: att.fileName };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không mở được tệp PDF bài làm.';
      setLocalError(msg);
      onNotify?.(msg);
    } finally {
      setLoadingPdf(false);
    }
  };

  const handleDownloadPdf = async (att: QuestionSubmissionAttachment) => {
    if (loadingPdf) return;
    setLoadingPdf(true);
    setLocalError('');
    try {
      const url = await resolvePdfUrl(att);
      const a = document.createElement('a');
      a.href = url;
      a.download = att.fileName || `cau-${index + 1}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không tải được tệp PDF bài làm.';
      setLocalError(msg);
      onNotify?.(msg);
    } finally {
      setLoadingPdf(false);
    }
  };

  const activeErrorMsg = localError || attachmentError;
  const submittedTimeText =
    attachment && attachment.submittedAtMs > 0
      ? new Date(attachment.submittedAtMs).toLocaleTimeString('vi-VN', { hour12: false })
      : '';
  const isFreshlyConfirmed =
    justConfirmedAt > 0 && Date.now() - justConfirmedAt < 12000;

  return (
    <article
      className={`bg-[var(--card-bg)] border rounded-xl p-5 space-y-4 transition-colors ${
        mode === 'take' && flagged
          ? 'border-[#d97706] dark:border-[#f59e0b]/70'
          : 'border-[var(--card-border)]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--card-border)]/70 pb-3">
        <div className="flex items-baseline gap-2.5">
          <h3 className="text-base font-bold text-[var(--accent)] tabular-nums">
            Câu {index + 1}
          </h3>
          <span className="text-xs text-[var(--muted)]">{typeLabel}</span>
          {mode === 'take' && attachment && !staged && (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0f6b4b] dark:text-[#7ee0b8]">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Đã gửi bài làm</span>
            </span>
          )}
        </div>

        {mode === 'take' && onToggleFlag && (
          <button
            type="button"
            onClick={onToggleFlag}
            aria-pressed={flagged}
            title={flagged ? 'Bỏ đánh dấu xem lại' : 'Đánh dấu câu này để xem lại sau'}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              flagged
                ? 'border-[#d97706] bg-[#fef3c7] dark:bg-[#3a280a] text-[#b45309] dark:text-[#fcd34d]'
                : 'border-[var(--card-border)] text-[var(--muted)] hover:border-[#d97706] hover:text-[#b45309] dark:hover:text-[#fcd34d]'
            }`}
          >
            <Flag className={`w-3.5 h-3.5 ${flagged ? 'fill-current' : ''}`} />
            <span>{flagged ? 'Đã đánh dấu' : 'Xem lại sau'}</span>
          </button>
        )}

        {mode === 'review' && showCorrectWrong && maxPts > 0 && (
          <div
            className={`inline-flex items-center gap-1.5 text-xs font-semibold tabular-nums ${
              isFullCredit
                ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                : 'text-[#b42318] dark:text-[#fda29b]'
            }`}
          >
            {isFullCredit ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
            <span>
              {isFullCredit ? 'Đúng (trọn điểm)' : 'Sai / chưa trọn điểm'} ({earned}/{maxPts})
            </span>
          </div>
        )}
      </div>

      <MathContent source={question.t} className={`${contentFontClass} text-[var(--ink)]`} />

      {question.type === 'mc' && (
        <div
          className={
            mcColumns === 2
              ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1'
              : 'space-y-2 pt-1'
          }
        >
          {question.o.map((opt, k) => {
            const letter = CHOICE_LETTERS[k];
            const isRealKey = Boolean(answerKey) && answerKey === letter;
            const revealKey = (mode === 'preview' || mode === 'review') && showAnswerKey;
            const isKeyShown = revealKey && isRealKey;
            const isPicked = (mode === 'take' || mode === 'review') && studentAnswer === letter;
            const pickedCorrect = mode === 'review' && isPicked && isRealKey && showCorrectWrong;
            const pickedWrong = mode === 'review' && isPicked && !isRealKey && showCorrectWrong;

            let optionBoxClass =
              'border-[var(--card-border)] hover:border-[var(--accent)]/60';
            if (isKeyShown || pickedCorrect) {
              optionBoxClass =
                'border-[var(--accent)] bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)]';
            } else if (pickedWrong) {
              optionBoxClass =
                'border-[#b42318]/60 dark:border-[#f04438]/60 bg-[#fef3f2] dark:bg-[#2b1414]';
            } else if (isPicked) {
              optionBoxClass =
                'border-[var(--accent)] bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)]';
            }

            let circleClass = 'border-[var(--accent)] text-[var(--accent)]';
            if (isKeyShown || pickedCorrect) {
              circleClass =
                'bg-[var(--board)] dark:bg-[var(--accent)] border-[var(--board)] dark:border-[var(--accent)] text-white dark:text-[#101714]';
            } else if (pickedWrong) {
              circleClass =
                'bg-[#b42318] dark:bg-[#f04438] border-[#b42318] dark:border-[#f04438] text-white';
            } else if (isPicked) {
              circleClass =
                'bg-[var(--board)] dark:bg-[var(--accent)] border-[var(--board)] dark:border-[var(--accent)] text-white dark:text-[#101714]';
            }

            return (
              <label
                key={letter}
                className={`flex items-start gap-3 p-3 rounded-lg border transition-colors ${
                  mode === 'take' ? 'cursor-pointer' : 'cursor-default'
                } ${optionBoxClass}`}
              >
                {mode === 'take' && (
                  <input
                    type="radio"
                    name={`q-${index}`}
                    value={letter}
                    checked={isPicked}
                    onChange={() => onChange?.(letter)}
                    className="sr-only"
                  />
                )}
                <span
                  className={`flex-none w-7 h-7 rounded-full border-2 flex items-center justify-center text-xs font-bold transition-colors ${circleClass}`}
                >
                  {letter}
                </span>
                <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start justify-between gap-1 sm:gap-3 pt-0.5">
                  <div className="min-w-0 overflow-x-auto break-words">
                    <MathContent source={opt} className={contentFontClass} />
                  </div>
                  {mode === 'preview' && isKeyShown && (
                    <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-[var(--accent)] sm:pt-0.5">
                      Đáp án đúng
                    </span>
                  )}
                  {mode === 'review' && (isKeyShown || isPicked) && (
                    <span
                      className={`shrink-0 whitespace-nowrap text-xs font-semibold sm:pt-0.5 ${
                        pickedCorrect || isKeyShown
                          ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                          : pickedWrong
                            ? 'text-[#b42318] dark:text-[#fda29b]'
                            : 'text-[var(--muted)]'
                      }`}
                    >
                      {pickedCorrect
                        ? 'Em chọn đúng'
                        : isKeyShown
                          ? 'Đáp án đúng'
                          : pickedWrong
                            ? 'Em chọn sai'
                            : 'Em đã chọn'}
                    </span>
                  )}
                </div>
              </label>
            );
          })}
        </div>
      )}

      {question.type === 'tf' && (
        <div className="divide-y divide-[var(--card-border)]/70 border-t border-[var(--card-border)]/70">
          {question.o.map((opt, k) => {
            const subLetter = 'abcd'[k];
            const picked = studentAnswer[k] === 'D' || studentAnswer[k] === 'S' ? studentAnswer[k] : '';
            const keyVal = answerKey[k] === 'D' || answerKey[k] === 'S' ? answerKey[k] : '';
            const revealKey = (mode === 'preview' || mode === 'review') && showAnswerKey;
            const subCorrect = Boolean(picked && keyVal && picked === keyVal);
            const subWrong = Boolean(picked && keyVal && picked !== keyVal);

            return (
              <div
                key={subLetter}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <span className="font-semibold text-[var(--accent)] shrink-0">
                    {subLetter})
                  </span>
                  <MathContent source={opt} className={contentFontClass} />
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {(['D', 'S'] as const).map((v) => {
                    const label = v === 'D' ? 'Đúng' : 'Sai';
                    const isKeyShown = revealKey && keyVal === v;
                    const isSelected = (mode === 'take' || mode === 'review') && picked === v;
                    const isPickedCorrect = mode === 'review' && isSelected && subCorrect && showCorrectWrong;
                    const isPickedWrong = mode === 'review' && isSelected && subWrong && showCorrectWrong;

                    let btnClass =
                      'border-[var(--card-border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--ink)]';
                    if (isKeyShown || isPickedCorrect) {
                      btnClass =
                        'bg-[var(--board)] dark:bg-[var(--accent)] text-white dark:text-[#101714] border-[var(--board)] dark:border-[var(--accent)]';
                    } else if (isPickedWrong) {
                      btnClass =
                        'bg-[#fef3f2] dark:bg-[#2b1414] text-[#b42318] dark:text-[#fda29b] border-[#b42318]/70 dark:border-[#f04438]/70';
                    } else if (isSelected) {
                      btnClass =
                        'bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)] text-[var(--accent)] border-[var(--accent)]';
                    }

                    return (
                      <button
                        key={v}
                        type="button"
                        disabled={mode !== 'take'}
                        onClick={() => mode === 'take' && setTfAt(k, v)}
                        className={`min-w-[68px] px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
                          mode === 'take' ? 'cursor-pointer' : 'cursor-default'
                        } ${btnClass}`}
                      >
                        {label}
                      </button>
                    );
                  })}
                  {mode === 'review' && showCorrectWrong && !showAnswerKey && (
                    <span
                      className={`text-xs font-semibold min-w-[54px] text-right ${
                        subCorrect
                          ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                          : 'text-[#b42318] dark:text-[#fda29b]'
                      }`}
                    >
                      {subCorrect ? 'Đúng' : picked ? 'Sai' : 'Bỏ trống'}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {question.type === 'sa' && (
        <div className="pt-1">
          {mode === 'preview' ? (
            showAnswerKey ? (
              <div className="text-sm text-[var(--muted)]">
                Đáp án trả lời ngắn:{' '}
                <span className="font-mono font-semibold text-[var(--accent)]">
                  {answerKey || '(chưa nhập)'}
                </span>
              </div>
            ) : null
          ) : mode === 'take' ? (
            <input
              type="text"
              value={studentAnswer}
              onChange={(e) => onChange?.(e.target.value)}
              aria-label={`Đáp án câu ${index + 1}`}
              placeholder="Nhập đáp án (ví dụ: 2,5 hoặc -3)"
              className="w-full sm:max-w-sm px-3.5 py-2.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-[var(--ink)] font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
            />
          ) : (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
              <span>
                Bài làm:{' '}
                <strong className="font-mono">{studentAnswer || '(bỏ trống)'}</strong>
              </span>
              {showAnswerKey ? (
                <span>
                  Đáp án đúng:{' '}
                  <strong className="font-mono text-[#14503c] dark:text-[#8fd3b6]">
                    {answerKey}
                  </strong>
                </span>
              ) : (
                showCorrectWrong && (
                  <span
                    className={`font-semibold text-xs ${
                      isFullCredit
                        ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                        : 'text-[#b42318] dark:text-[#fda29b]'
                    }`}
                  >
                    {isFullCredit ? 'Trả lời đúng' : 'Chưa đúng'}
                  </span>
                )
              )}
            </div>
          )}
        </div>
      )}

      {/* Per-Question Work Submission (Taking mode: Images / PDF upload inside every Câu lớn) */}
      {mode === 'take' && onSubmitAttachment && (
        <div
          className={`no-print rounded-xl border p-3.5 sm:p-4 space-y-3 transition-colors ${
            question.type === 'tl'
              ? 'border-[#b9cec3] dark:border-[#2e463a] bg-[#f8fbf9] dark:bg-[#131d19]'
              : 'border-[var(--card-border)]/80 bg-[var(--canvas-bg)]/55'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,application/pdf,.pdf"
            multiple
            className="hidden"
            onChange={(e) => {
              handleFilesSelected(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              handleFilesSelected(e.target.files);
              e.target.value = '';
            }}
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Paperclip className="w-4 h-4 text-[var(--accent)] shrink-0" />
              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-bold text-[var(--ink)]">
                  {question.type === 'tl'
                    ? `Nộp bài làm tự luận Câu ${index + 1} (Ảnh / PDF)`
                    : `Gửi bài làm Câu ${index + 1} (Ảnh / PDF)`}
                </div>
                <div className="text-[11px] text-[var(--muted)]">
                  Chọn tối đa 4 ảnh hoặc 1 tệp PDF (≤ 2 MB) rồi bấm &ldquo;Gửi bài làm&rdquo;.
                </div>
              </div>
            </div>

            {!staged && (
              <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                <button
                  type="button"
                  disabled={attachmentBusy}
                  onClick={() => handleOpenPicker('mixed')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--accent)]/50 bg-[var(--card-bg)] text-xs font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)] dark:hover:bg-[var(--accent-soft-dark)] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  <span>{attachment ? 'Gửi lại (Ảnh / PDF)' : 'Chọn Ảnh / PDF'}</span>
                </button>
                <button
                  type="button"
                  disabled={attachmentBusy}
                  onClick={() => handleOpenPicker('camera')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>Chụp ảnh</span>
                </button>
                <button
                  type="button"
                  disabled={attachmentBusy}
                  onClick={() => {
                    onPrepareFilePicker?.();
                    setScannerOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#eef7f2] dark:bg-[#162921] text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] hover:brightness-95 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ScanLine className="w-3.5 h-3.5" />
                  <span>Quét Scanner / PDF</span>
                </button>
              </div>
            )}
          </div>

          {activeErrorMsg && (
            <div className="rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] bg-[#fef2f2] dark:bg-[#2b1414] px-3 py-2 text-xs text-[#912018] dark:text-[#fda29b] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{activeErrorMsg}</span>
            </div>
          )}

          {/* Staged Files Ready To Submit */}
          {staged && (
            <div className="rounded-lg border border-[#d97706]/40 bg-[#fffbeb] dark:bg-[#261f12] p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#92400e] dark:text-[#fcd34d]">
                  {staged.kind === 'pdf'
                    ? `Đã chọn 1 tệp PDF sẵn sàng gửi:`
                    : `Đã chọn ${staged.files.length}/${FIELD_LIMITS.Q_ATT_MAX_IMAGES} ảnh sẵn sàng gửi:`}
                </span>
                {staged.kind === 'images' && staged.files.length < FIELD_LIMITS.Q_ATT_MAX_IMAGES && (
                  <button
                    type="button"
                    disabled={attachmentBusy}
                    onClick={() => handleOpenPicker('mixed')}
                    className="text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:underline cursor-pointer"
                  >
                    + Thêm ảnh
                  </button>
                )}
              </div>

              {staged.kind === 'pdf' ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#e5d29c] dark:border-[#4b3e1f] bg-white dark:bg-[#18221e] px-3 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-4 h-4 text-[#b42318] dark:text-[#fda29b] shrink-0" />
                    <span className="text-xs font-semibold text-[var(--ink)] truncate">
                      {staged.pdfName}
                    </span>
                    <span className="text-[11px] font-mono text-[var(--muted)] shrink-0">
                      {formatBytesCompact(staged.pdfBytes || 0)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {staged.files[0] && (
                      <button
                        type="button"
                        disabled={attachmentBusy}
                        onClick={() => {
                          const f = staged.files[0];
                          if (!f) return;
                          const url = URL.createObjectURL(f);
                          setPdfModal({ url, fileName: staged.pdfName || f.name || 'bai-lam.pdf' });
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#cdd9d2] dark:border-[#34463d] text-[11px] font-semibold text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Xem PDF</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={attachmentBusy}
                      onClick={handleCancelStaged}
                      aria-label="Bỏ tệp PDF đã chọn"
                      className="p-1 rounded text-[var(--muted)] hover:text-[#b42318] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {staged.previewUrls.map((url, imgIdx) => (
                    <div
                      key={`${url}-${imgIdx}`}
                      className="relative group rounded-lg overflow-hidden border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#121a17]"
                    >
                      <img
                        src={url}
                        alt={`Trang ${imgIdx + 1} câu ${index + 1}`}
                        className="w-full h-24 object-cover block"
                      />
                      <button
                        type="button"
                        disabled={attachmentBusy}
                        onClick={() => handleRemoveStagedImageAt(imgIdx)}
                        aria-label={`Bỏ ảnh ${imgIdx + 1}`}
                        className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/70 text-white flex items-center justify-center hover:bg-[#b42318] transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                      <div className="px-2 py-1 text-[10px] font-mono text-[var(--muted)] truncate">
                        Trang {imgIdx + 1}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={attachmentBusy}
                  onClick={() => void handleSendStaged()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-60 text-white text-xs sm:text-sm font-bold transition-colors cursor-pointer whitespace-nowrap"
                >
                  {attachmentBusy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4" />
                  )}
                  <span>
                    {attachmentBusy
                      ? 'Đang nén và gửi bài làm...'
                      : `Gửi bài làm câu ${index + 1}`}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={attachmentBusy}
                  onClick={handleCancelStaged}
                  className="px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-semibold text-[var(--muted)] hover:text-[var(--ink)] disabled:opacity-50 cursor-pointer"
                >
                  Hủy chọn
                </button>
              </div>
            </div>
          )}

          {/* Explicit Confirmation Card After Submission */}
          {attachment && (
            <div
              className={`rounded-lg border px-3.5 py-3 space-y-2.5 transition-all ${
                isFreshlyConfirmed
                  ? 'border-[#0f6b4b] dark:border-[#7ee0b8] bg-[#e6f5ee] dark:bg-[#132f24] ring-2 ring-[#0f6b4b]/25'
                  : 'border-[#b7dac8] dark:border-[#24523f] bg-[#edf7f2] dark:bg-[#142b22]'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <CheckCircle2 className="w-4 h-4 text-[#0f6b4b] dark:text-[#7ee0b8] shrink-0 mt-0.5" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs sm:text-sm font-bold text-[#0f513b] dark:text-[#8fd3b6]">
                      Đã gửi bài làm câu {index + 1} thành công
                    </div>
                    <div className="text-[11px] text-[#3a5c4e] dark:text-[#a8cab9] tabular-nums">
                      {[
                        attachment.kind === 'pdf'
                          ? `${attachment.fileName} (PDF)`
                          : `${attachment.images?.length || 1} ảnh đã tối ưu`,
                        formatBytesCompact(attachment.totalBytes),
                        submittedTimeText ? `Lúc ${submittedTimeText}` : '',
                        attachmentLocalOnly
                          ? 'Đã lưu trên máy'
                          : 'Đã lưu lên hệ thống giáo viên',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                </div>

                {onRemoveAttachment && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={attachmentBusy}
                      onClick={() => handleOpenPicker('mixed')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#14503c]/30 dark:border-[#8fd3b6]/30 bg-white/80 dark:bg-[#18221e] text-[11px] font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:border-[#14503c] cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Gửi lại</span>
                    </button>
                    {confirmDeleteAtt ? (
                      <span className="inline-flex items-center gap-1 text-[11px]">
                        <button
                          type="button"
                          disabled={attachmentBusy}
                          onClick={async () => {
                            await onRemoveAttachment();
                            setConfirmDeleteAtt(false);
                          }}
                          className="px-2 py-1 rounded bg-[#b42318] text-white font-bold cursor-pointer"
                        >
                          Xác nhận xóa
                        </button>
                        <button
                          type="button"
                          disabled={attachmentBusy}
                          onClick={() => setConfirmDeleteAtt(false)}
                          className="px-1.5 py-1 text-[var(--muted)] font-semibold cursor-pointer"
                        >
                          Hủy
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={attachmentBusy}
                        onClick={() => setConfirmDeleteAtt(true)}
                        aria-label="Xóa bài gửi của câu này"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#f5c2c0] dark:border-[#5b2523] bg-white/80 dark:bg-[#2a1716] text-[11px] font-semibold text-[#b42318] dark:text-[#fda29b] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Xóa</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {attachment.kind === 'pdf' ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#cde0d6] dark:border-[#244336] bg-white/90 dark:bg-[#101714] px-3 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-4 h-4 text-[#b42318] dark:text-[#fda29b] shrink-0" />
                    <span className="text-xs font-semibold text-[var(--ink)] truncate">
                      {attachment.fileName}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={loadingPdf}
                      onClick={() => void handlePreviewPdf(attachment)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                    >
                      {loadingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
                      <span>Xem PDF</span>
                    </button>
                    <button
                      type="button"
                      disabled={loadingPdf}
                      onClick={() => void handleDownloadPdf(attachment)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Tải về</span>
                    </button>
                  </div>
                </div>
              ) : (
                attachment.images &&
                attachment.images.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {attachment.images.map((img, i) => (
                      <button
                        key={`${img.fileName}-${i}`}
                        type="button"
                        onClick={() =>
                          setLightboxImage({
                            src: img.dataUrl,
                            title: `Câu ${index + 1} · Trang ${i + 1}`,
                          })
                        }
                        className="group relative rounded-lg overflow-hidden border border-[#cde0d6] dark:border-[#244336] bg-white dark:bg-[#101714] text-left cursor-pointer"
                      >
                        <img
                          src={img.dataUrl}
                          alt={`Bài làm câu ${index + 1} trang ${i + 1}`}
                          className="w-full h-24 object-cover block"
                        />
                        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/25 transition-colors flex items-center justify-center">
                          <ZoomIn className="w-5 h-5 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
                        </div>
                        <div className="px-2 py-1 text-[10px] font-mono text-[var(--muted)] truncate">
                          Trang {i + 1} · {formatBytesCompact(img.bytes)}
                        </div>
                      </button>
                    ))}
                  </div>
                )
              )}
            </div>
          )}
        </div>
      )}

      {/* Review Mode Submitted Attachment Display (Student Review + Teacher Grading Modal) */}
      {mode === 'review' && attachment && (
        <div className="rounded-xl border border-[#b7dac8] dark:border-[#24523f] bg-[#edf7f2]/75 dark:bg-[#142b22]/75 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0f513b] dark:text-[#8fd3b6]">
              <Paperclip className="w-3.5 h-3.5 shrink-0" />
              <span>
                Bài làm Ảnh / PDF đã nộp ({attachment.kind === 'pdf' ? 'PDF' : `${attachment.images?.length || 1} ảnh`})
              </span>
            </div>
            <span className="text-[11px] font-mono text-[#3a5c4e] dark:text-[#a8cab9] tabular-nums">
              {formatBytesCompact(attachment.totalBytes)}
              {submittedTimeText ? ` · Lúc ${submittedTimeText}` : ''}
            </span>
          </div>

          {attachment.kind === 'pdf' ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#cde0d6] dark:border-[#244336] bg-white dark:bg-[#101714] px-3 py-2">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="w-4 h-4 text-[#b42318] dark:text-[#fda29b] shrink-0" />
                <span className="text-xs font-semibold text-[var(--ink)] truncate">
                  {attachment.fileName}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={loadingPdf}
                  onClick={() => void handlePreviewPdf(attachment)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                >
                  {loadingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
                  <span>Xem PDF</span>
                </button>
                <button
                  type="button"
                  disabled={loadingPdf}
                  onClick={() => void handleDownloadPdf(attachment)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Tải PDF</span>
                </button>
              </div>
            </div>
          ) : (
            attachment.images &&
            attachment.images.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {attachment.images.map((img, i) => (
                  <button
                    key={`${img.fileName}-${i}`}
                    type="button"
                    onClick={() =>
                      setLightboxImage({
                        src: img.dataUrl,
                        title: `Bài làm Câu ${index + 1} · Trang ${i + 1}`,
                      })
                    }
                    className="group relative rounded-lg overflow-hidden border border-[#cde0d6] dark:border-[#244336] bg-white dark:bg-[#101714] text-left cursor-pointer"
                  >
                    <img
                      src={img.dataUrl}
                      alt={`Bài làm câu ${index + 1} trang ${i + 1}`}
                      className="w-full h-28 object-cover block"
                    />
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/25 transition-colors flex items-center justify-center">
                      <ZoomIn className="w-5 h-5 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
                    </div>
                    <div className="px-2 py-1 text-[10px] font-mono text-[var(--muted)] truncate">
                      Trang {i + 1} · {formatBytesCompact(img.bytes)}
                    </div>
                  </button>
                ))}
              </div>
            )
          )}
        </div>
      )}

      {(mode === 'review' || (mode === 'preview' && showSolution)) && showSolution && trimmedSolution && (
        <div className="rounded-lg border border-[#14503c]/30 dark:border-[#8fd3b6]/30 bg-[#edf6f1]/70 dark:bg-[#142b22]/70 px-4 py-3 space-y-1.5">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#14503c] dark:text-[#8fd3b6]">
            <BookOpen className="w-3.5 h-3.5" />
            <span>Lời giải chi tiết</span>
          </div>
          <MathContent
            source={trimmedSolution}
            className="text-sm text-[#17231e] dark:text-[#e6eee9]"
          />
        </div>
      )}

      {mode === 'preview' && !showSolution && trimmedSolution && (
        <details className="rounded-lg border border-[#dde6e1] dark:border-[#2a3a33] bg-[#fafcfb] dark:bg-[#131c18] px-3.5 py-2.5 text-sm">
          <summary className="cursor-pointer select-none text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] flex items-center gap-1.5">
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            <span>Lời giải chi tiết (trích từ \loigiai)</span>
          </summary>
          <div className="mt-2 pt-2 border-t border-[#e5ede8] dark:border-[#26352e]">
            <MathContent
              source={trimmedSolution}
              className="text-sm text-[#17231e] dark:text-[#e6eee9]"
            />
          </div>
        </details>
      )}

      {/* In-DOM Image Lightbox Modal */}
      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.title}
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex flex-col items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-4xl w-full max-h-[90vh] bg-white dark:bg-[#18221e] rounded-2xl overflow-hidden flex flex-col shadow-2xl"
          >
            <div className="px-4 py-3 border-b border-[#dde6e1] dark:border-[#2a3a33] flex items-center justify-between gap-2">
              <span className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
                {lightboxImage.title}
              </span>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                aria-label="Đóng xem ảnh"
                className="p-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto bg-[#0f1412] flex items-center justify-center p-3">
              <img
                src={lightboxImage.src}
                alt={lightboxImage.title}
                className="max-w-full max-h-[78vh] object-contain rounded"
              />
            </div>
          </div>
        </div>
      )}

      {/* In-DOM PDF Viewer Modal */}
      {pdfModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={pdfModal.fileName}
          onClick={() => setPdfModal(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex flex-col items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-5xl w-full h-[88vh] bg-white dark:bg-[#18221e] rounded-2xl overflow-hidden flex flex-col shadow-2xl"
          >
            <div className="px-4 py-3 border-b border-[#dde6e1] dark:border-[#2a3a33] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="w-4 h-4 text-[#b42318] dark:text-[#fda29b] shrink-0" />
                <span className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
                  {pdfModal.fileName}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={pdfModal.url}
                  download={pdfModal.fileName}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-semibold"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Tải xuống</span>
                </a>
                <button
                  type="button"
                  onClick={() => setPdfModal(null)}
                  aria-label="Đóng xem PDF"
                  className="p-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <PdfCanvasViewer
              srcUrl={pdfModal.url}
              fileName={pdfModal.fileName}
              title={pdfModal.fileName}
              className="flex-1 min-h-0 w-full"
            />
          </div>
        </div>
      )}

      <DocumentScannerModal
        open={scannerOpen}
        initialMode="camera"
        maxPages={8}
        contextTitle={`Quét bài làm Câu ${index + 1}`}
        submitMode="question_attachment"
        defaultPdfFileName={`BaiLam_Cau${index + 1}.pdf`}
        onAttachPdf={handleAttachScannedPdf}
        onAttachImages={handleAttachScannedFiles}
        onNotify={onNotify}
        onClose={() => setScannerOpen(false)}
      />
    </article>
  );
}
