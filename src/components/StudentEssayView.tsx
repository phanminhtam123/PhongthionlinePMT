import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Camera,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileCheck2,
  FileText,
  ImagePlus,
  Loader2,
  Lock,
  Maximize2,
  RefreshCw,
  ScanLine,
  Send,
  ShieldCheck,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import type { ClassroomStudentSession } from '../types/exam';
import {
  formatBytesCompact,
  normalizeEssayCode,
  type EssayExamRecord,
  type EssaySubmissionRecord,
} from '../types/essay';
import {
  encryptEssayPagesForExam,
  optimizeEssayImageFile,
  type OptimizedEssayImage,
} from '../lib/essayCrypto';
import {
  base64ToPdfBlobUrl,
  fetchEssayExamByCode,
  fetchEssayPromptPdfBase64,
  fetchEssaySubmissionById,
  submitEssayExamPhotos,
} from '../lib/essayFirebase';
import { formatVnScore, summarizeComponentScores } from '../lib/essayPaperExport';
import { detectInAppBrowserName, formatFirestoreErrorForUser } from '../lib/firebase';
import { splitClockParts } from './ExamCountdownTimer';
import { MathContent } from './MathContent';
import { PdfCanvasViewer, triggerSmartPdfDownload } from './PdfCanvasViewer';
import { DocumentScannerModal } from './DocumentScannerModal';

interface StudentEssayViewProps {
  examCode: string;
  returnedSubmissionId?: string;
  user: User | null;
  classroomSession: ClassroomStudentSession | null;
  previewExam?: EssayExamRecord | null;
  previewPdfUrl?: string;
  previewSimulation?: boolean;
  onGoHome: () => void;
  onNotify: (msg: string) => void;
}

export function StudentEssayView({
  examCode,
  returnedSubmissionId = '',
  user,
  classroomSession,
  previewExam = null,
  previewPdfUrl = '',
  previewSimulation = false,
  onGoHome,
  onNotify,
}: StudentEssayViewProps) {
  const [stage, setStage] = useState<'loading' | 'not_found' | 'locked' | 'active' | 'submitted' | 'returned'>('loading');
  const [exam, setExam] = useState<EssayExamRecord | null>(null);
  const [returnedSub, setReturnedSub] = useState<EssaySubmissionRecord | null>(null);
  const [returnedLookupError, setReturnedLookupError] = useState('');
  const [checkingResult, setCheckingResult] = useState(false);

  const [studentName, setStudentName] = useState('');
  const [studentClass, setStudentClass] = useState('');
  const [pages, setPages] = useState<OptimizedEssayImage[]>([]);
  const [optimizing, setOptimizing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState('');
  const [submittedRec, setSubmittedRec] = useState<EssaySubmissionRecord | null>(null);
  const [zoomUrl, setZoomUrl] = useState('');
  const [promptPdfUrl, setPromptPdfUrl] = useState('');
  const [loadingPromptPdf, setLoadingPromptPdf] = useState(false);
  const [promptPdfError, setPromptPdfError] = useState('');
  const [fullscreenPdf, setFullscreenPdf] = useState(false);
  const [lookupSubIdInput, setLookupSubIdInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);

  const [secondsLeft, setSecondsLeft] = useState<number>(0);

  const galleryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (promptPdfUrl && promptPdfUrl !== previewPdfUrl) {
        URL.revokeObjectURL(promptPdfUrl);
      }
    };
  }, [promptPdfUrl, previewPdfUrl]);

  useEffect(() => {
    let cancelled = false;
    if (previewExam) {
      setExam(previewExam);
      setSecondsLeft(previewExam.durationMinutes > 0 ? previewExam.durationMinutes * 60 : 0);
      setStudentName((prev) => prev || 'Học sinh (Xem thử)');
      setStudentClass((prev) => prev || previewExam.cls || '12A1');
      setStage('active');
      setFullscreenPdf(false);
      setPromptPdfError('');
      if (previewPdfUrl) {
        setPromptPdfUrl(previewPdfUrl);
        setLoadingPromptPdf(false);
      } else {
        setPromptPdfUrl('');
        const chunks = Math.max(0, Math.round(Number(previewExam.promptPdfChunkCount) || 0));
        if (chunks > 0) {
          setLoadingPromptPdf(true);
          fetchEssayPromptPdfBase64(previewExam.code, chunks)
            .then((b64) => {
              if (cancelled || !b64) return;
              setPromptPdfUrl(base64ToPdfBlobUrl(b64));
            })
            .catch((err) => {
              if (!cancelled) {
                setPromptPdfError(
                  err instanceof Error ? err.message : 'Không tải được tệp PDF đề thi gốc.',
                );
              }
            })
            .finally(() => {
              if (!cancelled) setLoadingPromptPdf(false);
            });
        }
      }
      return () => {
        cancelled = true;
      };
    }

    const clean = normalizeEssayCode(examCode);
    if (!clean) {
      setStage('not_found');
      return;
    }
    setStage('loading');
    setPromptPdfUrl('');
    setPromptPdfError('');
    setFullscreenPdf(false);
    setReturnedSub(null);
    setReturnedLookupError('');

    let lookupErr = '';

    Promise.all([
      fetchEssayExamByCode(clean),
      returnedSubmissionId
        ? fetchEssaySubmissionById(clean, returnedSubmissionId).catch((err) => {
            lookupErr = formatFirestoreErrorForUser(
              err,
              'Chưa mở được phiếu trả bài (giáo viên chưa xác nhận Trả bài hoặc mã bài nộp chưa đúng).',
            );
            return null;
          })
        : Promise.resolve(null),
    ])
      .then(([found, retSub]) => {
        if (cancelled) return;
        if (!found) {
          setExam(null);
          setStage('not_found');
          return;
        }
        setExam(found);
        setSecondsLeft(found.durationMinutes > 0 ? found.durationMinutes * 60 : 0);

        if (returnedSubmissionId) {
          if (retSub && retSub.manualGrading) {
            setReturnedSub(retSub);
            setReturnedLookupError('');
            setStage('returned');
          } else {
            setReturnedLookupError(
              lookupErr ||
                'Bài làm này chưa được giáo viên chấm xong hoặc chưa bật Trả bài làm.',
            );
            setStage('returned');
          }
        } else {
          setStage(found.status === 'locked' ? 'locked' : 'active');
        }

        const chunks = Math.max(0, Math.round(Number(found.promptPdfChunkCount) || 0));
        if ((returnedSubmissionId || found.status !== 'locked') && chunks > 0) {
          setLoadingPromptPdf(true);
          fetchEssayPromptPdfBase64(found.code, chunks)
            .then((b64) => {
              if (cancelled || !b64) return;
              setPromptPdfUrl(base64ToPdfBlobUrl(b64));
            })
            .catch((err) => {
              if (!cancelled) {
                setPromptPdfError(
                  err instanceof Error ? err.message : 'Không tải được tệp PDF đề thi gốc.',
                );
              }
            })
            .finally(() => {
              if (!cancelled) setLoadingPromptPdf(false);
            });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setExam(null);
          setStage('not_found');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [examCode, returnedSubmissionId, previewExam, previewPdfUrl]);

  // Pre-fill student name & class if signed in via Google or Classroom
  useEffect(() => {
    if (classroomSession) {
      setStudentName((prev) => prev || classroomSession.member.fullName);
      setStudentClass((prev) => prev || classroomSession.classroom.name);
    } else if (user?.displayName) {
      setStudentName((prev) => prev || user.displayName || '');
    }
  }, [classroomSession, user?.displayName]);

  useEffect(() => {
    if (exam?.cls) {
      setStudentClass((prev) => prev || exam.cls);
    }
  }, [exam?.cls]);

  // Optional countdown display when teacher sets durationMinutes > 0
  useEffect(() => {
    if (stage !== 'active' || !exam || exam.durationMinutes <= 0) return;
    const iv = window.setInterval(() => {
      setSecondsLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(iv);
  }, [stage, exam]);

  const handleSelectImageFiles = async (rawFiles: File[]) => {
    if (!rawFiles.length || !exam) return;
    setSubmissionError('');

    const maxPages = exam.maxPages || 4;
    const remainingSlots = Math.max(0, maxPages - pages.length);
    if (remainingSlots <= 0) {
      onNotify(`Bài thi này chỉ cho phép tối đa ${maxPages} trang ảnh.`);
      return;
    }

    const picked = rawFiles
      .filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|heic|heif)$/i.test(f.name))
      .slice(0, remainingSlots);

    if (picked.length === 0) {
      onNotify('Vui lòng chọn tệp ảnh hợp lệ (.jpg, .png, .webp).');
      return;
    }

    // Adaptive per-page byte budget so all pages combined stay safely under Firestore's 1MB limit after base64/GCM overhead
    const totalExpectedPages = Math.min(maxPages, pages.length + picked.length);
    const perPageTargetBytes = Math.min(160 * 1024, Math.floor((660 * 1024) / Math.max(1, totalExpectedPages)));

    setOptimizing(true);
    try {
      const optimizedList: OptimizedEssayImage[] = [];
      for (let i = 0; i < picked.length; i++) {
        const opt = await optimizeEssayImageFile(picked[i], pages.length + i, {
          maxDimension: 1440,
          targetMaxBytes: perPageTargetBytes,
        });
        optimizedList.push(opt);
      }
      setPages((prev) =>
        [...prev, ...optimizedList].map((item, idx) => ({ ...item, pageIndex: idx })),
      );
      onNotify(`Đã tự động chỉnh độ phân giải & tối ưu ${optimizedList.length} ảnh bài làm.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không xử lý được ảnh đã chọn.';
      setSubmissionError(msg);
      onNotify(msg);
    } finally {
      setOptimizing(false);
    }
  };

  const handleSelectImages = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    await handleSelectImageFiles(Array.from(fileList));
  };

  const movePage = (idx: number, delta: -1 | 1) => {
    setPages((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy.map((p, i) => ({ ...p, pageIndex: i }));
    });
  };

  const removePage = (idx: number) => {
    setPages((prev) =>
      prev.filter((_, i) => i !== idx).map((p, i) => ({ ...p, pageIndex: i })),
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!exam) return;
    setSubmissionError('');

    const cleanName = studentName.trim();
    const cleanClass = studentClass.trim();
    if (!cleanName) {
      setSubmissionError('Em hãy nhập Họ và tên.');
      return;
    }
    if (!cleanClass) {
      setSubmissionError('Em hãy nhập Lớp.');
      return;
    }
    if (pages.length === 0) {
      setSubmissionError('Em hãy chọn hoặc chụp ít nhất 1 ảnh bài làm trước khi gửi.');
      return;
    }

    setSubmitting(true);
    try {
      if (previewSimulation) {
        const fakeRec: EssaySubmissionRecord = {
          examCode: exam.code,
          submitterUid: 'preview-student',
          studentName: cleanName,
          studentClass: cleanClass,
          classCode: '',
          encryptionAlgo: 'RSA-OAEP-AES-256-GCM',
          wrappedAesKeyB64: 'preview',
          pages: pages.map((p) => ({
            pageIndex: p.pageIndex,
            mimeType: p.mimeType,
            originalWidth: p.originalWidth,
            originalHeight: p.originalHeight,
            optimizedWidth: p.optimizedWidth,
            optimizedHeight: p.optimizedHeight,
            originalBytes: p.originalBytes,
            optimizedBytes: p.optimizedBytes,
            sha256: p.sha256,
            ivB64: '',
            ciphertextB64: '',
          })),
          submittedAtMs: Date.now(),
        };
        setSubmittedRec(fakeRec);
        setStage('submitted');
        onNotify('Xem thử thành công! Bài làm mô phỏng không gửi lên hệ thống.');
        return;
      }
      const encrypted = await encryptEssayPagesForExam(pages, exam.publicKeySpkiB64);
      const saved = await submitEssayExamPhotos(exam, {
        studentName: cleanName,
        studentClass: cleanClass,
        wrappedAesKeyB64: encrypted.wrappedAesKeyB64,
        pages: encrypted.pages,
        classroomSession,
      });
      setSubmittedRec(saved);
      setStage('submitted');
      onNotify('Đã tối ưu độ phân giải, mã hoá ảnh và gửi bài làm thành công!');
    } catch (err) {
      const msg = formatFirestoreErrorForUser(err, 'Không thể gửi bài làm lúc này.');
      setSubmissionError(msg);
      onNotify(msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (stage === 'loading') {
    return (
      <div className="max-w-3xl mx-auto py-16 text-center space-y-3">
        <Loader2 className="w-8 h-8 animate-spin mx-auto text-[var(--accent)]" />
        <p className="text-sm text-[var(--muted)]">Đang tải đề thi Tự luận...</p>
      </div>
    );
  }

  if (stage === 'not_found' || !exam) {
    return (
      <div className="max-w-lg mx-auto bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-6 text-center space-y-4">
        <h2 className="text-lg font-bold text-[var(--ink)]">Không tìm thấy bài thi Tự luận</h2>
        <p className="text-sm text-[var(--muted)]">
          Đường dẫn hoặc mã bài thi Tự luận ({examCode}) không tồn tại hoặc đã bị gỡ bỏ.
        </p>
        <button
          type="button"
          onClick={onGoHome}
          className="px-4 py-2 rounded-lg bg-[var(--accent)] text-white text-sm font-bold cursor-pointer"
        >
          Quay về trang chủ
        </button>
      </div>
    );
  }

  if (stage === 'locked') {
    return (
      <div className="max-w-lg mx-auto bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-6 text-center space-y-4">
        <Lock className="w-10 h-10 mx-auto text-[#b42318]" />
        <h2 className="text-lg font-bold text-[var(--ink)]">{exam.title}</h2>
        <p className="text-sm text-[var(--muted)]">
          Giáo viên đã khóa link nhận bài cho đề thi Tự luận này.
        </p>
        <button
          type="button"
          onClick={onGoHome}
          className="px-4 py-2 rounded-lg bg-[var(--accent)] text-white text-sm font-bold cursor-pointer"
        >
          Quay về trang chủ
        </button>
      </div>
    );
  }

  const handleCheckReturnedResult = async (subId: string) => {
    if (!exam || !subId) return;
    setCheckingResult(true);
    setReturnedLookupError('');
    try {
      const fresh = await fetchEssaySubmissionById(exam.code, subId);
      if (fresh && fresh.manualGrading) {
        setReturnedSub(fresh);
        setStage('returned');
        onNotify('Đã tải phiếu kết quả chấm bài từ giáo viên!');
      } else {
        onNotify('Giáo viên chưa hoàn tất trả bài làm cho lượt nộp này. Em vui lòng kiểm tra lại sau.');
      }
    } catch (err) {
      onNotify(
        formatFirestoreErrorForUser(
          err,
          'Chưa xem được kết quả (giáo viên chưa bật Trả bài làm).',
        ),
      );
    } finally {
      setCheckingResult(false);
    }
  };

  if (stage === 'returned') {
    const mg = returnedSub?.manualGrading;
    const componentRows = mg ? summarizeComponentScores(mg.stamps) : [];
    const annotatedStamps = mg ? mg.stamps.filter((s) => s.label || s.comment || s.score > 0) : [];

    return (
      <div className="max-w-3xl mx-auto space-y-5">
        <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl overflow-hidden shadow-xs">
          <div className="bg-[#14503c] text-white px-6 py-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-white/80 flex items-center gap-1.5">
                <FileCheck2 className="w-3.5 h-3.5" />
                <span>Phiếu kết quả chấm &amp; Trả bài tự luận</span>
              </div>
              <h2 className="text-lg sm:text-xl font-bold mt-0.5">{exam.title}</h2>
              <p className="text-xs text-white/85 mt-0.5">
                {[exam.subject || 'Toán học', exam.school, `GV: ${exam.teacherName}`]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>

            {mg && (
              <div className="px-4 py-2 rounded-xl bg-white text-[#c81e1e] text-center shrink-0">
                <div className="text-[10px] font-bold uppercase text-[#546960]">Tổng điểm</div>
                <div className="text-2xl font-extrabold tabular-nums">
                  {formatVnScore(mg.totalScore, true)}/{formatVnScore(mg.maxScore)}
                </div>
              </div>
            )}
          </div>

          <div className="p-6 space-y-5">
            {!mg ? (
              <div className="rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] bg-[#fee4e2]/60 dark:bg-[#3a1616] p-4 text-sm text-[#b42318] dark:text-[#fda29b]">
                {returnedLookupError ||
                  'Chưa có kết quả chấm hoặc giáo viên chưa xác nhận Trả bài làm cho bài nộp này.'}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-[var(--card-border)] bg-black/[0.02] dark:bg-white/[0.03] p-4 text-xs">
                  <div>
                    <span className="text-[var(--muted)] block">Thí sinh</span>
                    <strong className="text-sm text-[var(--ink)]">
                      {returnedSub?.studentName}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[var(--muted)] block">Lớp</span>
                    <strong className="text-sm text-[var(--ink)]">
                      {returnedSub?.studentClass}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[var(--muted)] block">Thời gian trả bài</span>
                    <strong className="text-[var(--ink)] tabular-nums">
                      {new Date(mg.returnedAtMs || mg.gradedAtMs).toLocaleString('vi-VN')}
                    </strong>
                  </div>
                </div>

                {/* Component Scores Breakdown */}
                <div className="space-y-2">
                  <h3 className="text-sm font-bold text-[var(--ink)]">
                    Bảng điểm thành phần trên phiếu chấm
                  </h3>
                  {componentRows.length === 0 ? (
                    <div className="rounded-lg border border-[var(--card-border)] p-3.5 text-xs text-[var(--muted)]">
                      Điểm tổng kết trực tiếp:{' '}
                      <strong className="text-[#c81e1e] dark:text-[#fda29b]">
                        {formatVnScore(mg.totalScore, true)}/{formatVnScore(mg.maxScore)} điểm
                      </strong>
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-lg border border-[var(--card-border)]">
                      <table className="w-full text-xs sm:text-sm">
                        <thead>
                          <tr className="bg-black/[0.03] dark:bg-white/[0.04] border-b border-[var(--card-border)] text-[var(--muted)]">
                            <th className="py-2 px-3 text-left font-semibold">Câu / Phần</th>
                            <th className="py-2 px-3 text-center font-semibold">Trang bài làm</th>
                            <th className="py-2 px-3 text-right font-semibold">Điểm thành phần</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--card-border)]">
                          {componentRows.map((row) => (
                            <tr key={row.key}>
                              <td className="py-2 px-3 font-bold text-[var(--ink)]">{row.label}</td>
                              <td className="py-2 px-3 text-center text-[var(--muted)] tabular-nums">
                                Trang {row.pages.join(', ')}
                              </td>
                              <td className="py-2 px-3 text-right font-extrabold text-[#c81e1e] dark:text-[#fda29b] tabular-nums">
                                +{formatVnScore(row.score)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Detailed Pen Annotations */}
                {annotatedStamps.some((s) => s.comment) && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-bold text-[var(--ink)]">
                      Ghi chú chi tiết của giáo viên trên từng trang
                    </h3>
                    <div className="space-y-1.5">
                      {annotatedStamps
                        .filter((s) => s.comment)
                        .map((s) => (
                          <div
                            key={s.id}
                            className="rounded-lg border border-[var(--card-border)] px-3 py-2 text-xs flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <span className="font-bold text-[var(--ink)]">
                                {s.label || `Trang ${s.pageIndex + 1}`}
                              </span>
                              <span className="text-[var(--muted)]">
                                {' '}
                                (Trang {s.pageIndex + 1}): {s.comment}
                              </span>
                            </div>
                            <span className="font-bold text-[#c81e1e] dark:text-[#fda29b] shrink-0 tabular-nums">
                              +{formatVnScore(s.score)}
                            </span>
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                {mg.teacherNote && (
                  <div className="rounded-lg border border-[#14503c]/30 bg-[#14503c]/5 dark:bg-[#14503c]/15 p-4 text-xs sm:text-sm space-y-1">
                    <div className="font-bold text-[#14503c] dark:text-[#8fd3b6]">
                      Nhận xét chung của giáo viên:
                    </div>
                    <p className="text-[var(--ink)] whitespace-pre-wrap">{mg.teacherNote}</p>
                  </div>
                )}

                <p className="text-xs text-[var(--muted)]">
                  Ảnh bài làm có dấu chấm bút đỏ nguyên bản do giáo viên giải mã và xuất gửi trực tiếp qua PDF / Ảnh nếu cần đối chiếu chi tiết từng nét chữ.
                </p>
              </>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-[var(--card-border)]">
              {exam.status === 'open' && (
                <button
                  type="button"
                  onClick={() => setStage('active')}
                  className="px-4 py-2 rounded-lg border border-[var(--card-border)] text-xs font-bold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
                >
                  Nộp bài làm mới
                </button>
              )}
              <button
                type="button"
                onClick={onGoHome}
                className="px-4 py-2 rounded-lg bg-[var(--accent)] text-white text-xs font-bold cursor-pointer"
              >
                Quay về trang chủ
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (stage === 'submitted' && submittedRec) {
    const totalOrigKb = Math.round(
      submittedRec.pages.reduce((s, p) => s + p.originalBytes, 0) / 1024,
    );
    const totalOptKb = Math.round(
      submittedRec.pages.reduce((s, p) => s + p.optimizedBytes, 0) / 1024,
    );

    return (
      <div className="max-w-2xl mx-auto bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-6 sm:p-8 space-y-5">
        <div className="text-center space-y-2">
          <CheckCircle2 className="w-12 h-12 mx-auto text-[#0f6b4b]" />
          <h2 className="text-xl font-bold text-[var(--ink)]">Đã nộp bài Tự luận thành công!</h2>
          <p className="text-sm text-[var(--muted)]">
            {exam.title} · Giáo viên: {exam.teacherName}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--card-border)] bg-black/[0.02] dark:bg-white/[0.03] p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          <div>
            <span className="text-xs text-[var(--muted)] block">Họ và tên thí sinh</span>
            <strong className="text-[var(--ink)]">{submittedRec.studentName}</strong>
          </div>
          <div>
            <span className="text-xs text-[var(--muted)] block">Lớp</span>
            <strong className="text-[var(--ink)]">{submittedRec.studentClass}</strong>
          </div>
          <div>
            <span className="text-xs text-[var(--muted)] block">Số trang ảnh đã gửi</span>
            <strong className="text-[var(--ink)] tabular-nums">
              {submittedRec.pages.length} trang ({totalOptKb} KB sau tối ưu, gốc {totalOrigKb} KB)
            </strong>
          </div>
          <div>
            <span className="text-xs text-[var(--muted)] block">Bảo mật ảnh bài làm</span>
            <strong className="text-[#0f6b4b] dark:text-[#7ee0b8] inline-flex items-center gap-1">
              <ShieldCheck className="w-4 h-4" />
              <span>Đã mã hoá {submittedRec.encryptionAlgo}</span>
            </strong>
          </div>
          {submittedRec.id && (
            <div className="sm:col-span-2 pt-2 border-t border-[var(--card-border)]">
              <span className="text-xs text-[var(--muted)] block">Mã tra cứu bài nộp</span>
              <strong className="font-mono text-xs text-[var(--ink)] select-all">
                {submittedRec.id}
              </strong>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          {submittedRec.id && !previewSimulation && (
            <button
              type="button"
              disabled={checkingResult}
              onClick={() => void handleCheckReturnedResult(submittedRec.id!)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[#14503c]/40 text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#14503c]/10 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingResult ? 'animate-spin' : ''}`} />
              <span>Kiểm tra phiếu điểm trả bài</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setPages([]);
              setSubmittedRec(null);
              setStage('active');
            }}
            className="px-4 py-2 rounded-lg border border-[var(--card-border)] text-xs font-bold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
          >
            Nộp lại bài làm khác
          </button>
          <button
            type="button"
            onClick={onGoHome}
            className="px-4 py-2 rounded-lg bg-[var(--accent)] text-white text-xs font-bold cursor-pointer"
          >
            Quay về trang chủ
          </button>
        </div>
      </div>
    );
  }

  const requiresClassAccount =
    exam.classCodes.length > 0 &&
    !(classroomSession && exam.classCodes.includes(classroomSession.classroom.code)) &&
    user?.uid !== exam.ownerId;

  const timerParts = splitClockParts(secondsLeft);
  const inAppBrowserName = detectInAppBrowserName();

  const handleCopyExamUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      onNotify('Đã sao chép link bài thi! Hãy dán vào Chrome hoặc Safari để mở.');
    } catch {
      onNotify('Hãy bấm nút ⋮ hoặc ••• ở góc trên → chọn "Mở bằng trình duyệt".');
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {inAppBrowserName && (
        <div className="bg-[#fffbeb] dark:bg-[#2a220e] border border-[#f59e0b]/40 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2.5 text-xs text-[#92400e] dark:text-[#fde68a]">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#d97706]" />
            <span>
              Em đang mở trong trình duyệt <strong>{inAppBrowserName}</strong>. Nếu tải PDF chưa được, hãy bấm nút <strong>⋮</strong> / <strong>•••</strong> ở góc trên và chọn <strong>Mở bằng trình duyệt (Chrome / Safari)</strong>.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyExamUrl()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#d97706] text-white font-bold text-[11px] hover:brightness-95 shrink-0 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Sao chép link</span>
          </button>
        </div>
      )}

      {/* Header Banner */}
      <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-semibold text-[var(--accent)] uppercase tracking-wide">
              Bài thi Tự luận trực tuyến · {exam.subject || 'Toán học'}
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-[var(--ink)]">{exam.title}</h1>
            <p className="text-xs text-[var(--muted)]">
              {[exam.school, exam.cls ? `Khối/Lớp ${exam.cls}` : '', `GV: ${exam.teacherName}`]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>

          {exam.durationMinutes > 0 && (
            <div className="px-4 py-2.5 rounded-xl border border-[var(--card-border)] bg-black/[0.03] dark:bg-white/[0.04] text-right">
              <div className="text-[11px] font-semibold text-[var(--muted)] flex items-center justify-end gap-1">
                <Clock className="w-3.5 h-3.5" />
                <span>Thời gian tham khảo</span>
              </div>
              <div className="text-2xl font-extrabold font-mono text-[var(--ink)] tabular-nums">
                {timerParts.formatted}
              </div>
            </div>
          )}
        </div>

        {!previewSimulation && (
          <div className="pt-3 border-t border-[var(--card-border)] flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-[var(--muted)]">
              Đã nộp bài và muốn xem điểm giáo viên đã trả bài?
            </span>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={lookupSubIdInput}
                onChange={(e) => setLookupSubIdInput(e.target.value)}
                placeholder="Nhập mã tra cứu bài nộp (sub_...)"
                className="px-3 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] font-mono text-xs text-[var(--ink)] w-52 sm:w-64"
              />
              <button
                type="button"
                disabled={checkingResult || !lookupSubIdInput.trim()}
                onClick={() => void handleCheckReturnedResult(lookupSubIdInput.trim())}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#14503c]/40 text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#14503c]/10 disabled:opacity-45 whitespace-nowrap cursor-pointer"
              >
                <FileCheck2 className="w-3.5 h-3.5" />
                <span>{checkingResult ? 'Đang tra...' : 'Xem điểm trả bài'}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Exam Prompt Section */}
      <section className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[var(--ink)] flex items-center gap-2">
            <FileText className="w-4 h-4 text-[var(--accent)]" />
            <span>Đề bài Tự luận (Nguyên bản PDF)</span>
          </h2>

          {promptPdfUrl && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setFullscreenPdf(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] hover:bg-black/5 text-xs font-semibold text-[var(--ink)] cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>Xem toàn màn hình</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void triggerSmartPdfDownload({
                    srcUrl: promptPdfUrl,
                    fileName: exam.promptFileName || `${exam.code}.pdf`,
                    onNotify,
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:brightness-95 text-white text-xs font-bold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Tải đề PDF gốc</span>
              </button>
            </div>
          )}
        </div>

        {(exam.promptPdfChunkCount || 0) > 0 && (
          <div className="space-y-2.5">
            {loadingPromptPdf ? (
              <div className="py-12 rounded-lg border border-[var(--card-border)] text-center space-y-2">
                <Loader2 className="w-6 h-6 animate-spin mx-auto text-[var(--accent)]" />
                <p className="text-xs text-[var(--muted)]">
                  Đang tải tệp PDF nguyên bản từ giáo viên...
                </p>
              </div>
            ) : promptPdfError ? (
              <div className="p-4 rounded-lg bg-[#fee4e2] dark:bg-[#3a1616] text-xs font-semibold text-[#b42318] dark:text-[#fda29b]">
                {promptPdfError}
              </div>
            ) : promptPdfUrl ? (
              <PdfCanvasViewer
                srcUrl={promptPdfUrl}
                fileName={exam.promptFileName || `${exam.code}.pdf`}
                title={exam.promptFileName || exam.title}
                onNotify={onNotify}
                className="w-full h-[70vh] min-h-[520px] rounded-lg border border-[var(--card-border)]"
              />
            ) : null}
          </div>
        )}

        {exam.promptPages.length > 0 && (
          <div className="space-y-3">
            {exam.promptPages.map((pg, idx) => (
              <div
                key={idx}
                className="rounded-lg border border-[var(--card-border)] overflow-hidden bg-white"
              >
                <div className="px-3 py-1 bg-black/[0.03] text-[11px] font-semibold text-[#475467] flex items-center justify-between">
                  <span>Trang đề {idx + 1}</span>
                  <span>Bấm ảnh để phóng to</span>
                </div>
                <img
                  src={pg.dataUrl}
                  alt={`Đề tự luận trang ${idx + 1}`}
                  onClick={() => setZoomUrl(pg.dataUrl)}
                  className="w-full max-h-[680px] object-contain cursor-zoom-in"
                />
              </div>
            ))}
          </div>
        )}

        {exam.promptText && (
          <div className="rounded-lg border border-[var(--card-border)] p-4 bg-black/[0.015] dark:bg-white/[0.02]">
            <MathContent source={exam.promptText} className="text-sm sm:text-base text-[var(--ink)]" />
          </div>
        )}
      </section>

      {/* Student Info & Image Upload Form */}
      <form
        onSubmit={handleSubmit}
        className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 sm:p-6 space-y-5"
      >
        <div className="space-y-1">
          <h2 className="text-base font-bold text-[var(--ink)] flex items-center gap-2">
            <UserIcon className="w-4 h-4 text-[var(--accent)]" />
            <span>Thông tin thí sinh &amp; Nộp ảnh bài làm</span>
          </h2>
          <p className="text-xs text-[var(--muted)]">
            Nhập đầy đủ Họ tên, Lớp và tải ảnh chụp bài giải viết tay (tối đa {exam.maxPages} ảnh). Hệ thống sẽ tự động chỉnh độ phân giải và mã hoá ảnh trước khi gửi.
          </p>
        </div>

        {requiresClassAccount && (
          <div className="p-4 rounded-lg bg-[#fffbeb] dark:bg-[#2a2110] border border-[#f59e0b]/40 text-xs text-[#92400e] dark:text-[#fde68a] space-y-2">
            <p className="font-semibold">
              Bài thi này được giao riêng cho lớp mã: {exam.classCodes.join(', ')}. Em cần đăng nhập bằng tài khoản Lớp học trước khi gửi bài.
            </p>
            <button
              type="button"
              onClick={onGoHome}
              className="px-3 py-1.5 rounded-lg bg-[#b45309] text-white font-bold cursor-pointer"
            >
              Đăng nhập vào Lớp học
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="essay-student-name" className="block text-xs font-semibold text-[var(--ink)] mb-1">
              Họ và tên *
            </label>
            <input
              id="essay-student-name"
              type="text"
              required
              value={studentName}
              onChange={(e) => setStudentName(e.target.value)}
              placeholder="Ví dụ: Nguyễn Văn An"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm text-[var(--ink)]"
            />
          </div>

          <div>
            <label htmlFor="essay-student-class" className="block text-xs font-semibold text-[var(--ink)] mb-1">
              Lớp *
            </label>
            <input
              id="essay-student-class"
              type="text"
              required
              value={studentClass}
              onChange={(e) => setStudentClass(e.target.value)}
              placeholder="Ví dụ: 12A1"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm text-[var(--ink)]"
            />
          </div>
        </div>

        {/* Upload Actions */}
        <div className="rounded-xl border-2 border-dashed border-[var(--card-border)] p-5 text-center space-y-3">
          <div className="text-sm font-semibold text-[var(--ink)]">
            Chọn upload ảnh bài làm viết tay ({pages.length}/{exam.maxPages} trang)
          </div>
          <p className="text-xs text-[var(--muted)]">
            Chụp rõ nét bài viết trên giấy trắng dưới ánh sáng tốt. Hệ thống tự động chỉnh độ phân giải và nén tối ưu ngay trên thiết bị.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => galleryInputRef.current?.click()}
              disabled={optimizing || pages.length >= exam.maxPages}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent)] hover:brightness-95 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
            >
              {optimizing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ImagePlus className="w-4 h-4" />
              )}
              <span>{optimizing ? 'Đang tối ưu độ phân giải...' : 'Chọn ảnh từ thiết bị'}</span>
            </button>

            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              disabled={optimizing || pages.length >= exam.maxPages}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] hover:bg-black/5 disabled:opacity-50 text-[var(--ink)] text-xs font-bold cursor-pointer"
            >
              <Camera className="w-4 h-4" />
              <span>Chụp ảnh bằng Camera</span>
            </button>

            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              disabled={optimizing || pages.length >= exam.maxPages}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[#14503c] dark:border-[#8fd3b6]/50 bg-[#eef7f2] dark:bg-[#162921] hover:brightness-95 disabled:opacity-50 text-[#14503c] dark:text-[#8fd3b6] text-xs font-bold cursor-pointer"
            >
              <ScanLine className="w-4 h-4" />
              <span>Quét Scanner (Cắt / Nét / Ghép PDF)</span>
            </button>
          </div>

          <input
            ref={galleryInputRef}
            type="file"
            multiple
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              void handleSelectImages(e.target.files);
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
              void handleSelectImages(e.target.files);
              e.target.value = '';
            }}
          />
        </div>

        {/* Optimized Image Previews */}
        {pages.length > 0 && (
          <div className="space-y-3">
            {pages.length > 1 && (
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[var(--muted)] tabular-nums">
                  Đã chọn {pages.length}/{exam.maxPages} trang ảnh
                </span>
                <button
                  type="button"
                  onClick={() => setPages([])}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef2f2] dark:hover:bg-[#2c1918] font-semibold cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Xóa tất cả ảnh</span>
                </button>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {pages.map((pg, idx) => (
                <div
                  key={`${pg.sha256}-${idx}`}
                  className="rounded-lg border border-[var(--card-border)] overflow-hidden bg-black/[0.02] dark:bg-white/[0.03]"
                >
                  <div className="px-3 py-2 border-b border-[var(--card-border)] flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-[var(--ink)]">Trang {idx + 1}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => movePage(idx, -1)}
                        disabled={idx === 0}
                        className="p-1 text-[var(--muted)] hover:text-[var(--ink)] disabled:opacity-30 cursor-pointer"
                        title="Đưa lên trước"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => movePage(idx, 1)}
                        disabled={idx === pages.length - 1}
                        className="p-1 text-[var(--muted)] hover:text-[var(--ink)] disabled:opacity-30 cursor-pointer"
                        title="Đưa xuống sau"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removePage(idx)}
                        className="p-1 text-[#b42318] hover:opacity-80 cursor-pointer"
                        title="Xóa ảnh này"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <img
                    src={pg.dataUrl}
                    alt={`Ảnh bài làm trang ${idx + 1}`}
                    onClick={() => setZoomUrl(pg.dataUrl)}
                    className="w-full h-56 object-contain bg-white dark:bg-[#101714] cursor-zoom-in"
                  />
                  <div className="px-3 py-2 text-[11px] text-[var(--muted)] space-y-0.5 tabular-nums border-t border-[var(--card-border)]">
                    <div>
                      Độ phân giải: {pg.originalWidth}×{pg.originalHeight} &rarr;{' '}
                      <strong className="text-[var(--ink)]">
                        {pg.optimizedWidth}×{pg.optimizedHeight}px
                      </strong>
                    </div>
                    <div>
                      Dung lượng: {formatBytesCompact(pg.originalBytes)} &rarr;{' '}
                      <strong className="text-[#0f6b4b] dark:text-[#7ee0b8]">
                        {formatBytesCompact(pg.optimizedBytes)}
                      </strong>{' '}
                      · Sẵn sàng mã hoá AES-256
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {submissionError && (
          <div className="p-3 rounded-lg bg-[#fee4e2] dark:bg-[#3a1616] text-xs font-semibold text-[#b42318] dark:text-[#fda29b]">
            {submissionError}
          </div>
        )}

        <div className="pt-2 border-t border-[var(--card-border)] flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-[var(--muted)] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#0f6b4b]" />
            <span>Ảnh được mã hóa AES-256-GCM + RSA-OAEP trước khi gửi tới giáo viên.</span>
          </div>
          <button
            type="submit"
            disabled={submitting || optimizing || pages.length === 0 || requiresClassAccount}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-50 text-white text-sm font-bold cursor-pointer"
          >
            {submitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
            <span>{submitting ? 'Đang mã hoá & gửi bài...' : 'Gửi bài làm (Mã hoá ảnh)'}</span>
          </button>
        </div>
      </form>

      {fullscreenPdf && promptPdfUrl && (
        <div
          onClick={() => setFullscreenPdf(false)}
          className="fixed inset-0 z-50 bg-black/85 flex flex-col p-3 sm:p-6 gap-3"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex flex-wrap items-center justify-between gap-2 text-white"
          >
            <div className="font-bold text-sm truncate">
              {exam.promptFileName || exam.title}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  void triggerSmartPdfDownload({
                    srcUrl: promptPdfUrl,
                    fileName: exam.promptFileName || `${exam.code}.pdf`,
                    onNotify,
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs font-bold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Tải PDF</span>
              </button>
              <button
                type="button"
                onClick={() => setFullscreenPdf(false)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-bold cursor-pointer"
              >
                <X className="w-4 h-4" />
                <span>Đóng</span>
              </button>
            </div>
          </div>
          <PdfCanvasViewer
            onClick={(e) => e.stopPropagation()}
            srcUrl={promptPdfUrl}
            fileName={exam.promptFileName || `${exam.code}.pdf`}
            title={exam.promptFileName || 'Đề bài PDF toàn màn hình'}
            onNotify={onNotify}
            className="flex-1 min-h-0 w-full rounded-xl"
          />
        </div>
      )}

      {zoomUrl && (
        <div
          onClick={() => setZoomUrl('')}
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 cursor-zoom-out"
        >
          <button
            type="button"
            onClick={() => setZoomUrl('')}
            className="fixed top-4 right-4 p-2 rounded-lg bg-white/15 text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={zoomUrl}
            alt="Phóng to ảnh"
            className="max-w-full max-h-[90vh] object-contain rounded-lg"
          />
        </div>
      )}

      <DocumentScannerModal
        open={scannerOpen}
        initialMode="camera"
        maxPages={Math.max(1, (exam?.maxPages || 4) - pages.length)}
        contextTitle={`Quét bài làm · ${exam?.title || 'Tự luận'}`}
        submitMode="essay_images"
        defaultPdfFileName={`BaiLam_${exam?.code || 'TuLuan'}.pdf`}
        onAttachImages={handleSelectImageFiles}
        onNotify={onNotify}
        onClose={() => setScannerOpen(false)}
      />
    </div>
  );
}
