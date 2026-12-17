import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import QRCode from 'qrcode';
import * as XLSX from 'xlsx';
import {
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileImage,
  FileText,
  FileUp,
  GraduationCap,
  KeyRound,
  Loader2,
  Lock,
  LockOpen,
  Maximize2,
  PenLine,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScanText,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { ClassroomRecord } from '../types/exam';
import {
  ESSAY_LIMITS,
  formatBytesCompact,
  getEffectiveEssayScore,
  normalizeEssayMaxPages,
  type EssayAnswerKeyRecord,
  type EssayExamRecord,
  type EssayOcrReport,
  type EssayPromptPage,
  type EssaySubmissionRecord,
} from '../types/essay';
import {
  decryptEssayPagesForTeacher,
  optimizeTeacherPromptImages,
  type DecryptedEssayImage,
} from '../lib/essayCrypto';
import {
  base64ToPdfBlobUrl,
  buildEssayExamUrl,
  buildReturnedEssayUrl,
  clearEssaySubmissionOcrReport,
  deleteAllEssaySubmissions,
  deleteEssayExam,
  deleteEssaySubmission,
  fetchEssayAnswerKey,
  fetchEssayExamsSubmissionSummaryMap,
  fetchEssayPromptPdfBase64,
  listEssaySubmissions,
  listTeacherEssayExams,
  saveEssayExam,
  saveEssaySubmissionOcrReport,
  setEssayExamStatus,
  summarizeEssaySubmissions,
  type EssayExamSubmissionSummary,
} from '../lib/essayFirebase';
import {
  exportEssayGradedImage,
  exportEssayGradedPdf,
  formatVnScore,
  summarizeComponentScores,
} from '../lib/essayPaperExport';
import { formatFirestoreErrorForUser, listTeacherClassrooms } from '../lib/firebase';
import { parseDocxExam } from '../lib/docxParser';
import { EssayPaperGraderModal } from './EssayPaperGraderModal';
import { MathContent } from './MathContent';
import { PdfCanvasViewer } from './PdfCanvasViewer';
import { StudentEssayView } from './StudentEssayView';

interface EssayExamsTabProps {
  user: User;
  defaultSchool?: string;
  onOpenStudentEssayInApp: (url: string) => void;
  onOpenGradingHub?: (examCode: string) => void;
  onNotify: (msg: string) => void;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error(`Không đọc được tệp "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function stripDataUrlPrefix(dataUrl: string): { mimeType: string; dataBase64: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return { mimeType: 'image/jpeg', dataBase64: dataUrl };
  return { mimeType: match[1], dataBase64: match[2] };
}

export function EssayExamsTab({
  user,
  defaultSchool = '',
  onOpenStudentEssayInApp,
  onOpenGradingHub,
  onNotify,
}: EssayExamsTabProps) {
  const [exams, setExams] = useState<EssayExamRecord[]>([]);
  const [loadingExams, setLoadingExams] = useState(true);
  const [examSummaryMap, setExamSummaryMap] = useState<Record<string, EssayExamSubmissionSummary>>({});
  const [loadingSummaries, setLoadingSummaries] = useState(false);
  const [classrooms, setClassrooms] = useState<ClassroomRecord[]>([]);

  // Composer / Editor state
  const [editingCode, setEditingCode] = useState('');
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('Toán học');
  const [cls, setCls] = useState('');
  const [school, setSchool] = useState(defaultSchool);
  const [durationMinutes, setDurationMinutes] = useState<number>(45);
  const [maxPages, setMaxPages] = useState<number>(4);
  const [selectedClassCodes, setSelectedClassCodes] = useState<string[]>([]);

  // Step 1: Upload Đề (Chỉ nhận PDF nguyên bản, giữ nguyên gửi học sinh)
  const [promptFileName, setPromptFileName] = useState('');
  const [promptText, setPromptText] = useState('');
  const [promptPages, setPromptPages] = useState<EssayPromptPage[]>([]);
  const [promptPdfBase64, setPromptPdfBase64] = useState('');
  const [promptPdfBytes, setPromptPdfBytes] = useState(0);
  const [promptPdfStoredChunks, setPromptPdfStoredChunks] = useState(0);
  const [promptPdfPreviewUrl, setPromptPdfPreviewUrl] = useState('');
  const [fullscreenPromptPdf, setFullscreenPromptPdf] = useState(false);
  const [uploadingPrompt, setUploadingPrompt] = useState(false);
  const promptInputRef = useRef<HTMLInputElement>(null);

  // Step 2: Upload Đáp án
  const [answerFileName, setAnswerFileName] = useState('');
  const [answerText, setAnswerText] = useState('');
  const [answerPages, setAnswerPages] = useState<EssayPromptPage[]>([]);
  const [uploadingAnswer, setUploadingAnswer] = useState(false);
  const [previewAnswerMath, setPreviewAnswerMath] = useState(false);
  const answerInputRef = useRef<HTMLInputElement>(null);

  // Step 3: Publish
  const [publishing, setPublishing] = useState(false);
  const [lastPublishedExam, setLastPublishedExam] = useState<EssayExamRecord | null>(null);
  const [qrModalExam, setQrModalExam] = useState<EssayExamRecord | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedCode, setCopiedCode] = useState('');
  const [studentEssayPreview, setStudentEssayPreview] = useState<{
    exam: EssayExamRecord;
    pdfUrl?: string;
  } | null>(null);

  const handlePreviewDraftAsStudent = () => {
    const hasPrompt = Boolean(promptPdfPreviewUrl || promptText.trim() || promptPages.length > 0);
    if (!hasPrompt) {
      onNotify('Hãy tải tệp PDF đề bài ở Bước 1 trước khi xem thử giao diện học sinh.');
      return;
    }
    const existing = editingCode ? exams.find((e) => e.code === editingCode) : undefined;
    const previewRecord: EssayExamRecord = {
      code: editingCode || 'xem-thu-tu-luan',
      ownerId: user.uid,
      teacherName: user.displayName || existing?.teacherName || 'Giáo viên',
      title: title.trim() || 'Đề thi Tự luận (Xem thử)',
      school: school.trim(),
      cls: cls.trim() || '12A1',
      subject: subject.trim() || 'Toán học',
      durationMinutes: Math.max(0, Math.round(Number(durationMinutes) || 0)),
      maxPages: normalizeEssayMaxPages(maxPages),
      classCodes: selectedClassCodes,
      promptFileName: promptFileName || 'de-thi-tu-luan.pdf',
      promptText,
      promptPages,
      promptPdfBytes: promptPdfBytes || existing?.promptPdfBytes || 0,
      promptPdfChunkCount: promptPdfStoredChunks || existing?.promptPdfChunkCount || 0,
      hasAnswerKey: Boolean(answerText.trim() || answerPages.length > 0),
      status: 'open',
      publicKeySpkiB64: existing?.publicKeySpkiB64 || '',
    };
    setStudentEssayPreview({
      exam: previewRecord,
      pdfUrl: promptPdfPreviewUrl || undefined,
    });
  };

  // Submissions & OCR Standardization workspace
  const [activeExam, setActiveExam] = useState<EssayExamRecord | null>(null);
  const [activeAnswerKey, setActiveAnswerKey] = useState<EssayAnswerKeyRecord | null>(null);
  const [activePromptPdfBase64, setActivePromptPdfBase64] = useState('');
  const [activePromptPdfUrl, setActivePromptPdfUrl] = useState('');
  const [showActivePromptPdf, setShowActivePromptPdf] = useState(false);
  const [submissions, setSubmissions] = useState<EssaySubmissionRecord[]>([]);
  const [loadingSubmissions, setLoadingSubmissions] = useState(false);
  const [selectedSub, setSelectedSub] = useState<EssaySubmissionRecord | null>(null);
  const [decryptedPages, setDecryptedPages] = useState<DecryptedEssayImage[]>([]);
  const [decryptingSub, setDecryptingSub] = useState(false);
  const [decryptError, setDecryptError] = useState('');
  const [rotationMap, setRotationMap] = useState<Record<number, number>>({});
  const [zoomedImageUrl, setZoomedImageUrl] = useState('');

  // OCR grading state
  const [runningOcr, setRunningOcr] = useState(false);
  const [batchOcrProgress, setBatchOcrProgress] = useState<{ done: number; total: number } | null>(null);
  const [savingScore, setSavingScore] = useState(false);
  const [showRawOcrLatex, setShowRawOcrLatex] = useState(false);
  const [editTeacherScore, setEditTeacherScore] = useState('');
  const [editTeacherNote, setEditTeacherNote] = useState('');
  const [confirmDeleteSubId, setConfirmDeleteSubId] = useState<string | null>(null);
  const [confirmDeleteAllSubs, setConfirmDeleteAllSubs] = useState(false);
  const [deletingSub, setDeletingSub] = useState(false);
  const [clearingOcr, setClearingOcr] = useState(false);
  const [paperGraderOpen, setPaperGraderOpen] = useState(false);
  const [exportingManualPdf, setExportingManualPdf] = useState(false);
  const [exportingManualImg, setExportingManualImg] = useState(false);
  const [copiedReturnUrlId, setCopiedReturnUrlId] = useState('');

  const loadExamsAndClasses = useCallback(async () => {
    setLoadingExams(true);
    try {
      const [examList, classList] = await Promise.all([
        listTeacherEssayExams(user.uid),
        listTeacherClassrooms(user.uid).catch(() => [] as ClassroomRecord[]),
      ]);
      setExams(examList);
      setClassrooms(classList);
      if (examList.length > 0) {
        setLoadingSummaries(true);
        void fetchEssayExamsSubmissionSummaryMap(examList.map((e) => e.code))
          .then((map) => setExamSummaryMap(map))
          .catch(() => {})
          .finally(() => setLoadingSummaries(false));
      } else {
        setExamSummaryMap({});
      }
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách bài thi tự luận.'));
    } finally {
      setLoadingExams(false);
    }
  }, [user.uid, onNotify]);

  useEffect(() => {
    void loadExamsAndClasses();
  }, [loadExamsAndClasses]);

  useEffect(() => {
    if (!activeExam || loadingSubmissions) return;
    setExamSummaryMap((prev) => ({
      ...prev,
      [activeExam.code]: summarizeEssaySubmissions(submissions),
    }));
  }, [activeExam, submissions, loadingSubmissions]);

  useEffect(() => {
    if (!qrModalExam) {
      setQrDataUrl('');
      return;
    }
    const url = buildEssayExamUrl(qrModalExam.code);
    QRCode.toDataURL(url, { width: 280, margin: 2, color: { dark: '#14503c', light: '#ffffff' } })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [qrModalExam]);

  useEffect(() => {
    return () => {
      if (promptPdfPreviewUrl) URL.revokeObjectURL(promptPdfPreviewUrl);
    };
  }, [promptPdfPreviewUrl]);

  useEffect(() => {
    return () => {
      if (activePromptPdfUrl) URL.revokeObjectURL(activePromptPdfUrl);
    };
  }, [activePromptPdfUrl]);

  const resetComposer = () => {
    setEditingCode('');
    setTitle('');
    setSubject('Toán học');
    setCls('');
    setSchool(defaultSchool);
    setDurationMinutes(45);
    setMaxPages(4);
    setSelectedClassCodes([]);
    setPromptFileName('');
    setPromptText('');
    setPromptPages([]);
    setPromptPdfBase64('');
    setPromptPdfBytes(0);
    setPromptPdfStoredChunks(0);
    setPromptPdfPreviewUrl('');
    setFullscreenPromptPdf(false);
    setAnswerFileName('');
    setAnswerText('');
    setAnswerPages([]);
    setLastPublishedExam(null);
  };

  const handleLoadExamToEdit = async (ex: EssayExamRecord) => {
    setEditingCode(ex.code);
    setTitle(ex.title);
    setSubject(ex.subject || 'Toán học');
    setCls(ex.cls || '');
    setSchool(ex.school || '');
    setDurationMinutes(ex.durationMinutes || 0);
    setMaxPages(ex.maxPages || 4);
    setSelectedClassCodes(ex.classCodes || []);
    setPromptFileName(ex.promptFileName || '');
    setPromptText(ex.promptText || '');
    setPromptPages(ex.promptPages || []);
    setPromptPdfBase64('');
    setPromptPdfBytes(ex.promptPdfBytes || 0);
    setPromptPdfStoredChunks(ex.promptPdfChunkCount || 0);
    setPromptPdfPreviewUrl('');
    setLastPublishedExam(ex);

    try {
      const [key, pdfB64] = await Promise.all([
        fetchEssayAnswerKey(ex.code),
        ex.promptPdfChunkCount && ex.promptPdfChunkCount > 0
          ? fetchEssayPromptPdfBase64(ex.code, ex.promptPdfChunkCount)
          : Promise.resolve(''),
      ]);
      if (key) {
        setAnswerFileName(key.answerFileName || '');
        setAnswerText(key.answerText || '');
        setAnswerPages(key.answerPages || []);
      }
      if (pdfB64) {
        setPromptPdfPreviewUrl(base64ToPdfBlobUrl(pdfB64));
      }
    } catch {
      // ignore
    }
    onNotify(`Đã nạp bài tự luận "${ex.title}" vào biểu mẫu chỉnh sửa.`);
  };

  // Prompt Upload Handler: Strictly original PDF only, zero TeX conversion
  const handleUploadPromptPdf = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const file = fileList[0];
    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.pdf') && file.type !== 'application/pdf') {
      onNotify('Đề bài Tự luận chỉ nhận tệp PDF (.pdf).');
      return;
    }
    if (file.size <= 0) {
      onNotify('Tệp PDF đề thi bị rỗng.');
      return;
    }
    if (file.size > ESSAY_LIMITS.MAX_PROMPT_PDF_BYTES) {
      onNotify(
        `Tệp PDF "${file.name}" (${formatBytesCompact(file.size)}) vượt quá giới hạn tối đa ${formatBytesCompact(ESSAY_LIMITS.MAX_PROMPT_PDF_BYTES)}. Hãy nén nhẹ tệp PDF rồi thử lại.`,
      );
      return;
    }

    setUploadingPrompt(true);
    try {
      const buffer = await file.arrayBuffer();
      const head = new TextDecoder('latin1').decode(new Uint8Array(buffer.slice(0, 1024)));
      if (!head.includes('%PDF-')) {
        throw new Error('Tệp được chọn không phải định dạng PDF hợp lệ.');
      }
      const b64 = arrayBufferToBase64(buffer);
      const blobUrl = URL.createObjectURL(file);
      setPromptFileName(file.name);
      setPromptPdfBase64(b64);
      setPromptPdfBytes(file.size);
      setPromptPdfStoredChunks(0);
      setPromptPdfPreviewUrl(blobUrl);
      setPromptText('');
      setPromptPages([]);
      if (!title.trim()) {
        setTitle(file.name.replace(/\.pdf$/i, '').trim());
      }
      onNotify(
        `Đã nạp nguyên bản đề PDF "${file.name}" (${formatBytesCompact(file.size)}). Học sinh sẽ nhận đúng bản PDF gốc này.`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể đọc tệp PDF đề bài.');
    } finally {
      setUploadingPrompt(false);
    }
  };

  // Generic Upload Handler for Đề bài & Đáp án (Images / PDF / Word / TXT)
  const handleUploadDocument = async (role: 'prompt' | 'answer', fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    const setBusy = role === 'prompt' ? setUploadingPrompt : setUploadingAnswer;
    setBusy(true);

    try {
      const imageFiles = files.filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name) || f.type.startsWith('image/'));
      const firstFile = files[0];
      const lowerName = firstFile.name.toLowerCase();

      if (imageFiles.length > 0) {
        const optimized = await optimizeTeacherPromptImages(imageFiles, ESSAY_LIMITS.MAX_PROMPT_PAGES);
        const fileLabel = imageFiles.map((f) => f.name).join(', ').slice(0, 220);

        if (role === 'prompt') {
          setPromptPages(optimized);
          setPromptFileName(fileLabel);
        } else {
          setAnswerPages(optimized);
          setAnswerFileName(fileLabel);
        }

        // Optional clean OCR extraction of prompt/answer images so text/LaTeX is also immediately available!
        try {
          const res = await fetch('/api/essay-extract-document', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              role,
              fileName: fileLabel,
              files: optimized.map((p) => stripDataUrlPrefix(p.dataUrl)),
            }),
          });
          if (res.ok) {
            const data = (await res.json()) as { suggestedTitle?: string; extractedText?: string };
            if (data.extractedText) {
              if (role === 'prompt') {
                setPromptText((prev) => prev.trim() || data.extractedText || '');
                if (!title.trim() && data.suggestedTitle) setTitle(data.suggestedTitle);
              } else {
                setAnswerText((prev) => prev.trim() || data.extractedText || '');
              }
            }
          }
        } catch {
          // Non-fatal: the optimized images are already saved & ready for students/OCR!
        }

        onNotify(
          `Đã tối ưu ${optimized.length} trang ảnh ${role === 'prompt' ? 'đề bài' : 'đáp án'} (${formatBytesCompact(optimized.reduce((s, p) => s + p.bytes, 0))}).`,
        );
        return;
      }

      if (lowerName.endsWith('.docx')) {
        const ab = await firstFile.arrayBuffer();
        const parsed = await parseDocxExam(ab);
        if (!parsed.text.trim()) {
          throw new Error(`Tệp Word "${firstFile.name}" không có nội dung văn bản đọc được.`);
        }
        if (role === 'prompt') {
          setPromptFileName(firstFile.name);
          setPromptText(parsed.text.trim());
          setPromptPages([]);
          if (!title.trim()) setTitle(firstFile.name.replace(/\.docx$/i, ''));
        } else {
          setAnswerFileName(firstFile.name);
          setAnswerText(parsed.text.trim());
          setAnswerPages([]);
        }
        onNotify(`Đã đọc tệp Word "${firstFile.name}" thành công.`);
        return;
      }

      if (lowerName.endsWith('.txt') || lowerName.endsWith('.tex')) {
        const text = (await firstFile.text()).trim();
        if (role === 'prompt') {
          setPromptFileName(firstFile.name);
          setPromptText(text);
          setPromptPages([]);
        } else {
          setAnswerFileName(firstFile.name);
          setAnswerText(text);
          setAnswerPages([]);
        }
        onNotify(`Đã nạp tệp văn bản "${firstFile.name}".`);
        return;
      }

      if (lowerName.endsWith('.pdf')) {
        const b64 = await fileToBase64(firstFile);
        const res = await fetch('/api/essay-extract-document', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            role,
            fileName: firstFile.name,
            files: [{ mimeType: 'application/pdf', dataBase64: b64 }],
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          suggestedTitle?: string;
          extractedText?: string;
          error?: string;
        };
        if (!res.ok || !data.extractedText) {
          throw new Error(data.error || `Không trích xuất được nội dung từ tệp PDF "${firstFile.name}".`);
        }
        if (role === 'prompt') {
          setPromptFileName(firstFile.name);
          setPromptText(data.extractedText);
          setPromptPages([]);
          if (!title.trim() && data.suggestedTitle) setTitle(data.suggestedTitle);
        } else {
          setAnswerFileName(firstFile.name);
          setAnswerText(data.extractedText);
          setAnswerPages([]);
        }
        onNotify(`Đã trích xuất nội dung LaTeX từ PDF "${firstFile.name}".`);
        return;
      }

      throw new Error('Hỗ trợ ảnh (.jpg, .png, .webp), PDF (.pdf), Word (.docx) hoặc .txt/.tex.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không thể đọc tệp đã chọn.');
    } finally {
      setBusy(false);
    }
  };

  const handlePublishEssayExam = async () => {
    if (!title.trim()) {
      onNotify('Vui lòng nhập tiêu đề bài thi Tự luận.');
      return;
    }
    if (
      !promptPdfBase64 &&
      promptPdfStoredChunks <= 0 &&
      !promptText.trim() &&
      promptPages.length === 0
    ) {
      onNotify('Vui lòng Upload tệp PDF đề bài Tự luận trước khi giao bài.');
      return;
    }
    setPublishing(true);
    try {
      const { exam } = await saveEssayExam(user, {
        code: editingCode || undefined,
        title,
        school,
        cls,
        subject,
        durationMinutes,
        maxPages,
        classCodes: selectedClassCodes,
        promptFileName,
        promptText,
        promptPages,
        promptPdfBase64: promptPdfBase64 || undefined,
        promptPdfBytes: promptPdfBase64 ? promptPdfBytes : undefined,
        answerFileName,
        answerText,
        answerPages,
        status: 'open',
      });
      setEditingCode(exam.code);
      setPromptPdfStoredChunks(exam.promptPdfChunkCount || 0);
      setPromptPdfBytes(exam.promptPdfBytes || 0);
      setPromptPdfBase64('');
      setLastPublishedExam(exam);
      setExams((prev) => [exam, ...prev.filter((e) => e.code !== exam.code)]);
      onNotify(`Đã giao bài tự luận "${exam.title}" (mã ${exam.code}) giữ nguyên bản đề PDF gốc.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không thể giao bài thi tự luận.'));
    } finally {
      setPublishing(false);
    }
  };

  const handleCopyUrl = async (code: string) => {
    const url = buildEssayExamUrl(code);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(''), 2000);
      onNotify('Đã sao chép link giao bài Tự luận.');
    } catch {
      onNotify(`Link bài thi: ${url}`);
    }
  };

  const handleToggleLock = async (ex: EssayExamRecord) => {
    const nextStatus = ex.status === 'open' ? 'locked' : 'open';
    try {
      await setEssayExamStatus(ex.code, nextStatus);
      setExams((prev) => prev.map((item) => (item.code === ex.code ? { ...item, status: nextStatus } : item)));
      if (activeExam?.code === ex.code) {
        setActiveExam((prev) => (prev ? { ...prev, status: nextStatus } : null));
      }
      onNotify(
        nextStatus === 'locked'
          ? `Đã khóa link nhận bài "${ex.title}".`
          : `Đã mở lại link nhận bài "${ex.title}".`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không đổi được trạng thái bài thi.'));
    }
  };

  const handleDeleteExam = async (ex: EssayExamRecord) => {
    try {
      await deleteEssayExam(ex.code);
      setExams((prev) => prev.filter((item) => item.code !== ex.code));
      if (activeExam?.code === ex.code) {
        setActiveExam(null);
        setSelectedSub(null);
      }
      if (editingCode === ex.code) {
        resetComposer();
      }
      onNotify(`Đã xóa bài tự luận "${ex.title}".`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không thể xóa bài thi tự luận.'));
    }
  };

  const openSubmissionsWorkspace = async (ex: EssayExamRecord) => {
    setActiveExam(ex);
    setSelectedSub(null);
    setDecryptedPages([]);
    setDecryptError('');
    setActivePromptPdfBase64('');
    setActivePromptPdfUrl('');
    setShowActivePromptPdf(false);
    setLoadingSubmissions(true);
    try {
      const [subs, ansKey, pdfB64] = await Promise.all([
        listEssaySubmissions(ex.code),
        fetchEssayAnswerKey(ex.code),
        ex.promptPdfChunkCount && ex.promptPdfChunkCount > 0
          ? fetchEssayPromptPdfBase64(ex.code, ex.promptPdfChunkCount).catch(() => '')
          : Promise.resolve(''),
      ]);
      setSubmissions(subs);
      setActiveAnswerKey(ansKey);
      if (pdfB64) {
        setActivePromptPdfBase64(pdfB64);
        setActivePromptPdfUrl(base64ToPdfBlobUrl(pdfB64));
      }
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách bài nộp tự luận.'));
    } finally {
      setLoadingSubmissions(false);
    }
  };

  const handleSelectSubmission = async (sub: EssaySubmissionRecord) => {
    setSelectedSub(sub);
    setDecryptedPages([]);
    setDecryptError('');
    setRotationMap({});
    setShowRawOcrLatex(false);
    setEditTeacherScore(
      sub.ocrReport?.teacherScore !== undefined && sub.ocrReport?.teacherScore !== null
        ? String(sub.ocrReport.teacherScore)
        : sub.ocrReport
          ? String(sub.ocrReport.suggestedTotalScore)
          : '',
    );
    setEditTeacherNote(sub.ocrReport?.teacherNote || '');

    if (!activeAnswerKey?.privateKeyPkcs8B64) {
      setDecryptError('Không tìm thấy khóa bí mật RSA của đề này để giải mã ảnh.');
      return;
    }

    setDecryptingSub(true);
    try {
      const plainPages = await decryptEssayPagesForTeacher(
        sub.wrappedAesKeyB64,
        sub.pages,
        activeAnswerKey.privateKeyPkcs8B64,
      );
      setDecryptedPages(plainPages);
    } catch (err) {
      setDecryptError(
        err instanceof Error ? err.message : 'Không giải mã được ảnh bài làm của học sinh.',
      );
    } finally {
      setDecryptingSub(false);
    }
  };

  const runOcrForSubmission = async (
    sub: EssaySubmissionRecord,
    decrypted: DecryptedEssayImage[],
  ): Promise<EssayOcrReport> => {
    if (!activeExam) {
      throw new Error('Chưa chọn bài thi tự luận.');
    }
    const response = await fetch('/api/essay-ocr-grade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        examTitle: activeExam.title,
        studentName: sub.studentName,
        studentClass: sub.studentClass,
        promptText: activeExam.promptText,
        promptImages: (activeExam.promptPages || []).map((p) => stripDataUrlPrefix(p.dataUrl)),
        promptPdf: activePromptPdfBase64
          ? { mimeType: 'application/pdf', dataBase64: activePromptPdfBase64 }
          : undefined,
        answerText: activeAnswerKey?.answerText || '',
        answerImages: (activeAnswerKey?.answerPages || []).map((p) => stripDataUrlPrefix(p.dataUrl)),
        studentImages: decrypted.map((p) => stripDataUrlPrefix(p.dataUrl)),
      }),
    });
    const data = (await response.json().catch(() => ({}))) as {
      report?: EssayOcrReport;
      error?: string;
    };
    if (!response.ok || !data.report) {
      throw new Error(data.error || 'Không thể chuẩn hoá OCR bài làm này.');
    }
    return data.report;
  };

  const handleRunSingleOcr = async () => {
    if (!activeExam || !selectedSub || !selectedSub.id) return;
    if (decryptedPages.length === 0) {
      onNotify('Ảnh bài làm chưa được giải mã để nhận diện OCR.');
      return;
    }
    setRunningOcr(true);
    try {
      const report = await runOcrForSubmission(selectedSub, decryptedPages);
      const mergedReport: EssayOcrReport = {
        ...report,
        teacherScore: report.suggestedTotalScore,
        teacherNote: editTeacherNote || report.matchedSummary,
      };
      await saveEssaySubmissionOcrReport(activeExam.code, selectedSub.id, mergedReport);
      setEditTeacherScore(String(mergedReport.suggestedTotalScore));
      setEditTeacherNote(mergedReport.teacherNote || '');
      const updatedSub: EssaySubmissionRecord = {
        ...selectedSub,
        ocrReport: mergedReport,
      };
      setSelectedSub(updatedSub);
      setSubmissions((prev) => prev.map((s) => (s.id === selectedSub.id ? updatedSub : s)));
      onNotify(
        `Đã chuẩn hoá OCR bài làm của ${selectedSub.studentName} theo đáp án (${mergedReport.suggestedTotalScore}/10 điểm).`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi chuẩn hoá OCR.');
    } finally {
      setRunningOcr(false);
    }
  };

  const handleBatchOcrUngraded = async () => {
    if (!activeExam || !activeAnswerKey?.privateKeyPkcs8B64) return;
    const targets = submissions.filter((s) => !s.ocrReport && s.id);
    if (targets.length === 0) {
      onNotify('Tất cả bài nộp hiện có đã được chuẩn hoá OCR.');
      return;
    }
    setBatchOcrProgress({ done: 0, total: targets.length });
    let successCount = 0;

    for (let i = 0; i < targets.length; i++) {
      const sub = targets[i];
      try {
        const plain = await decryptEssayPagesForTeacher(
          sub.wrappedAesKeyB64,
          sub.pages,
          activeAnswerKey.privateKeyPkcs8B64,
        );
        const report = await runOcrForSubmission(sub, plain);
        const merged: EssayOcrReport = {
          ...report,
          teacherScore: report.suggestedTotalScore,
          teacherNote: report.matchedSummary,
        };
        await saveEssaySubmissionOcrReport(activeExam.code, sub.id!, merged);
        const updated = { ...sub, ocrReport: merged };
        setSubmissions((prev) => prev.map((item) => (item.id === sub.id ? updated : item)));
        if (selectedSub?.id === sub.id) {
          setSelectedSub(updated);
          setEditTeacherScore(String(merged.suggestedTotalScore));
          setEditTeacherNote(merged.teacherNote || '');
        }
        successCount++;
      } catch {
        // Continue batch cleanly
      }
      setBatchOcrProgress({ done: i + 1, total: targets.length });
    }
    setBatchOcrProgress(null);
    onNotify(`Đã chuẩn hoá OCR xong ${successCount}/${targets.length} bài nộp.`);
  };

  const handleSaveTeacherScore = async () => {
    if (!activeExam || !selectedSub?.id || !selectedSub.ocrReport) return;
    const numScore = Number(editTeacherScore.replace(',', '.'));
    if (!Number.isFinite(numScore) || numScore < 0 || numScore > 10) {
      onNotify('Điểm giáo viên phải nằm trong khoảng từ 0 đến 10.');
      return;
    }
    setSavingScore(true);
    try {
      const nextReport: EssayOcrReport = {
        ...selectedSub.ocrReport,
        teacherScore: Math.round(numScore * 100) / 100,
        teacherNote: editTeacherNote.trim(),
      };
      await saveEssaySubmissionOcrReport(activeExam.code, selectedSub.id, nextReport);
      const updated = { ...selectedSub, ocrReport: nextReport };
      setSelectedSub(updated);
      setSubmissions((prev) => prev.map((s) => (s.id === selectedSub.id ? updated : s)));
      onNotify(`Đã lưu điểm (${nextReport.teacherScore}/10) cho ${selectedSub.studentName}.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không lưu được điểm chấm.'));
    } finally {
      setSavingScore(false);
    }
  };

  const handleDeleteSingleEssaySubmission = async (sub: EssaySubmissionRecord) => {
    if (!activeExam || !sub.id || deletingSub) return;
    setDeletingSub(true);
    try {
      await deleteEssaySubmission(activeExam.code, sub.id);
      setSubmissions((prev) => prev.filter((item) => item.id !== sub.id));
      if (selectedSub?.id === sub.id) {
        setSelectedSub(null);
        setDecryptedPages([]);
        setDecryptError('');
      }
      setConfirmDeleteSubId(null);
      onNotify(`Đã xóa bài nộp của ${sub.studentName} để học sinh nộp lại bài mới.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được bài nộp tự luận.'));
    } finally {
      setDeletingSub(false);
    }
  };

  const handleDeleteAllEssaySubmissions = async () => {
    if (!activeExam || deletingSub || submissions.length === 0) return;
    setDeletingSub(true);
    try {
      const deletedCount = await deleteAllEssaySubmissions(activeExam.code);
      setSubmissions([]);
      setSelectedSub(null);
      setDecryptedPages([]);
      setDecryptError('');
      setConfirmDeleteAllSubs(false);
      setConfirmDeleteSubId(null);
      onNotify(`Đã xóa toàn bộ ${deletedCount} bài nộp tự luận để học sinh nộp lại.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được danh sách bài nộp tự luận.'));
    } finally {
      setDeletingSub(false);
    }
  };

  const handleClearSingleOcr = async (sub: EssaySubmissionRecord) => {
    if (!activeExam || !sub.id || clearingOcr) return;
    setClearingOcr(true);
    try {
      await clearEssaySubmissionOcrReport(activeExam.code, sub.id);
      const cleared: EssaySubmissionRecord = { ...sub, ocrReport: null };
      setSelectedSub(cleared);
      setSubmissions((prev) => prev.map((item) => (item.id === sub.id ? cleared : item)));
      setEditTeacherScore('');
      setEditTeacherNote('');
      onNotify(`Đã xóa kết quả chấm & điểm OCR của ${sub.studentName}.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được điểm OCR.'));
    } finally {
      setClearingOcr(false);
    }
  };

  const handleQuickExportManualSlip = async (format: 'pdf' | 'image') => {
    if (!activeExam || !selectedSub || decryptedPages.length === 0) {
      onNotify('Hãy đợi giải mã ảnh bài làm xong trước khi xuất kết quả chấm.');
      return;
    }
    const mg = selectedSub.manualGrading;
    const payload = {
      exam: activeExam,
      submission: selectedSub,
      decryptedPages,
      stamps: mg?.stamps || [],
      totalScore: mg?.totalScore ?? getEffectiveEssayScore(selectedSub) ?? 0,
      maxScore: mg?.maxScore || 10,
      teacherNote: mg?.teacherNote || selectedSub.ocrReport?.teacherNote || '',
      pageRotations: Object.fromEntries(
        Object.entries(mg?.pageRotations || {}).map(([k, v]) => [Number(k), Number(v) || 0]),
      ),
      gradedAtMs: mg?.gradedAtMs || Date.now(),
    };
    if (format === 'pdf') {
      setExportingManualPdf(true);
      try {
        const filename = await exportEssayGradedPdf(payload);
        onNotify(`Đã xuất PDF phiếu chấm & bài làm: ${filename}`);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Không xuất được PDF bài chấm.');
      } finally {
        setExportingManualPdf(false);
      }
      return;
    }
    setExportingManualImg(true);
    try {
      await exportEssayGradedImage(payload, 'combined');
      onNotify(`Đã tải ảnh phiếu chấm bài gửi cho ${selectedSub.studentName}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Không xuất được ảnh phiếu chấm.');
    } finally {
      setExportingManualImg(false);
    }
  };

  const handleCopyStudentReturnLink = async (sub: EssaySubmissionRecord) => {
    if (!activeExam || !sub.id) return;
    const url = buildReturnedEssayUrl(activeExam.code, sub.id);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedReturnUrlId(sub.id);
      setTimeout(() => setCopiedReturnUrlId(''), 2000);
      onNotify(`Đã sao chép link Trả bài làm cho ${sub.studentName}.`);
    } catch {
      onNotify(`Link trả bài: ${url}`);
    }
  };

  const handleExportEssayExcel = () => {
    if (!activeExam || submissions.length === 0) return;
    const rows = submissions.map((s, idx) => {
      const rep = s.ocrReport;
      const mg = s.manualGrading;
      const finalScore = getEffectiveEssayScore(s);
      return {
        STT: idx + 1,
        'Họ và tên': s.studentName,
        Lớp: s.studentClass,
        'Số trang ảnh': s.pages.length,
        'Dung lượng tối ưu (KB)': Math.round(
          s.pages.reduce((sum, p) => sum + (p.optimizedBytes || 0), 0) / 1024,
        ),
        'Mã hóa': s.encryptionAlgo,
        'Thời gian nộp': s.submittedAtMs
          ? new Date(s.submittedAtMs).toLocaleString('vi-VN')
          : '',
        'Điểm gợi ý OCR (/10)': rep ? rep.suggestedTotalScore : '',
        'Điểm chính thức': finalScore !== null ? finalScore : '',
        'Trạng thái trả bài': mg?.returnedToStudent ? 'Đã trả bài' : mg ? 'Đã chấm' : 'Chưa trả',
        'Nhận xét giáo viên':
          mg?.teacherNote || rep?.teacherNote || rep?.matchedSummary || 'Chưa nhận xét',
      };
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 6 },
      { wch: 24 },
      { wch: 12 },
      { wch: 13 },
      { wch: 20 },
      { wch: 22 },
      { wch: 20 },
      { wch: 18 },
      { wch: 16 },
      { wch: 16 },
      { wch: 48 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'Ket_qua_Tu_luan');
    XLSX.writeFile(wb, `TuLuan_${activeExam.code}.xlsx`);
    onNotify(`Đã xuất bảng điểm Tự luận "${activeExam.title}" ra Excel.`);
  };

  // Sub-view: Receiving Submissions & OCR Grading for a specific Essay Exam
  if (activeExam) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5">
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => {
                setActiveExam(null);
                setSelectedSub(null);
              }}
              className="text-xs font-bold text-[var(--accent)] hover:underline cursor-pointer"
            >
              &larr; Quay lại danh sách bài Tự luận
            </button>
            <h2 className="text-xl font-bold text-[var(--ink)]">{activeExam.title}</h2>
            <p className="text-xs text-[var(--muted)]">
              Mã bài: <span className="font-mono font-bold text-[var(--ink)]">{activeExam.code}</span>
              {' · '}
              {submissions.length} bài nộp
              {' · '}
              {activeAnswerKey?.answerText || (activeAnswerKey?.answerPages?.length || 0) > 0
                ? 'Đã có đáp án chuẩn để đối chiếu OCR'
                : 'Chưa có đáp án mẫu (OCR vẫn nhận diện & chuẩn hóa LaTeX)'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activePromptPdfUrl && (
              <button
                type="button"
                onClick={() => setShowActivePromptPdf((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{showActivePromptPdf ? 'Ẩn đề PDF gốc' : 'Xem đề PDF gốc'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => openSubmissionsWorkspace(activeExam)}
              disabled={loadingSubmissions}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingSubmissions ? 'animate-spin' : ''}`} />
              <span>Làm mới</span>
            </button>
            <button
              type="button"
              onClick={handleBatchOcrUngraded}
              disabled={Boolean(batchOcrProgress) || submissions.every((s) => Boolean(s.ocrReport))}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[var(--accent)] hover:brightness-95 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
            >
              {batchOcrProgress ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>
                    Đang OCR {batchOcrProgress.done}/{batchOcrProgress.total}...
                  </span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Chuẩn hoá OCR tất cả bài chưa chấm</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={handleExportEssayExcel}
              disabled={submissions.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-bold text-[var(--ink)] disabled:opacity-50 hover:bg-black/5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Xuất Excel</span>
            </button>
            {submissions.length > 0 && (
              confirmDeleteAllSubs ? (
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[#b42318]/40 bg-[#fee4e2] dark:bg-[#3a1616]">
                  <button
                    type="button"
                    disabled={deletingSub}
                    onClick={() => void handleDeleteAllEssaySubmissions()}
                    className="text-xs font-bold text-[#b42318] dark:text-[#fda29b] hover:underline disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {deletingSub ? 'Đang xóa...' : `Xác nhận xóa tất cả (${submissions.length})`}
                  </button>
                  <button
                    type="button"
                    disabled={deletingSub}
                    onClick={() => setConfirmDeleteAllSubs(false)}
                    className="text-xs font-semibold text-[var(--muted)] hover:underline cursor-pointer"
                  >
                    Hủy
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteAllSubs(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] text-xs font-bold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fee4e2]/60 dark:hover:bg-[#3a1616] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Xóa tất cả bài nộp</span>
                </button>
              )
            )}
          </div>
        </div>

        {showActivePromptPdf && activePromptPdfUrl && (
          <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-bold text-[var(--ink)]">
                Đề PDF gốc: {activeExam.promptFileName || `${activeExam.code}.pdf`}
              </span>
              <a
                href={activePromptPdfUrl}
                download={activeExam.promptFileName || `${activeExam.code}.pdf`}
                className="font-semibold text-[var(--accent)] hover:underline"
              >
                Tải xuống PDF
              </a>
            </div>
            <PdfCanvasViewer
              srcUrl={activePromptPdfUrl}
              fileName={activeExam.promptFileName || `${activeExam.code}.pdf`}
              title={activeExam.promptFileName || 'Đề PDF gốc'}
              className="w-full h-[540px] rounded-lg border border-[var(--card-border)]"
            />
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Student Submissions Roster */}
          <div className="lg:col-span-4 bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl overflow-hidden flex flex-col max-h-[75vh]">
            <div className="px-4 py-3 border-b border-[var(--card-border)] flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--ink)]">
                Bài nộp của học sinh ({submissions.length})
              </h3>
              <span className="text-[11px] font-semibold text-[#0f6b4b] dark:text-[#7ee0b8] inline-flex items-center gap-1">
                <Lock className="w-3 h-3" />
                AES-256-GCM
              </span>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[var(--card-border)]">
              {loadingSubmissions ? (
                <div className="p-8 text-center text-xs text-[var(--muted)]">
                  Đang tải bài nộp...
                </div>
              ) : submissions.length === 0 ? (
                <div className="p-8 text-center text-xs text-[var(--muted)] space-y-2">
                  <p>Chưa có học sinh nào nộp bài tự luận này.</p>
                  <button
                    type="button"
                    onClick={() => handleCopyUrl(activeExam.code)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white font-semibold cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Sao chép link gửi học sinh</span>
                  </button>
                </div>
              ) : (
                submissions.map((sub) => {
                  const isActive = selectedSub?.id === sub.id;
                  const mg = sub.manualGrading;
                  const effectiveScore = getEffectiveEssayScore(sub);
                  const maxScale = mg?.maxScore || 10;
                  const totalKb = Math.round(
                    sub.pages.reduce((s, p) => s + (p.optimizedBytes || 0), 0) / 1024,
                  );
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => handleSelectSubmission(sub)}
                      className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[var(--accent)]/10 border-l-4 border-[var(--accent)]'
                          : 'hover:bg-black/3 dark:hover:bg-white/5'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-sm text-[var(--ink)] truncate">
                            {sub.studentName}
                          </div>
                          <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
                            Lớp {sub.studentClass} · {sub.pages.length} trang ({totalKb} KB)
                          </div>
                          <div className="text-[11px] text-[var(--muted)] mt-0.5 tabular-nums">
                            {sub.submittedAtMs
                              ? new Date(sub.submittedAtMs).toLocaleString('vi-VN')
                              : ''}
                            {mg?.returnedToStudent ? ' · Đã trả bài' : mg ? ' · Đã chấm trên giấy' : ''}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          {effectiveScore !== null ? (
                            <div
                              className={`text-sm font-extrabold tabular-nums ${
                                mg
                                  ? 'text-[#c81e1e] dark:text-[#fda29b]'
                                  : 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                              }`}
                            >
                              {formatVnScore(effectiveScore, true)}/{formatVnScore(maxScale)}
                            </div>
                          ) : (
                            <span className="text-[11px] font-semibold text-[#b45309] dark:text-[#fcd34d]">
                              Chờ chấm
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Decrypted Photos + OCR Rubric Standardization Panel */}
          <div className="lg:col-span-8 bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 space-y-5">
            {!selectedSub ? (
              <div className="py-16 text-center text-sm text-[var(--muted)]">
                Chọn một bài nộp bên trái để giải mã ảnh chụp và thực hiện chuẩn hoá OCR theo đáp án.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--card-border)]">
                  <div>
                    <h3 className="text-base font-bold text-[var(--ink)]">
                      {selectedSub.studentName} · Lớp {selectedSub.studentClass}
                    </h3>
                    <p className="text-xs text-[var(--muted)] tabular-nums">
                      Nộp lúc{' '}
                      {selectedSub.submittedAtMs
                        ? new Date(selectedSub.submittedAtMs).toLocaleString('vi-VN')
                        : '—'}{' '}
                      · Mã hóa: {selectedSub.encryptionAlgo}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {confirmDeleteSubId === selectedSub.id ? (
                      <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[#b42318]/40 bg-[#fee4e2] dark:bg-[#3a1616]">
                        <button
                          type="button"
                          disabled={deletingSub}
                          onClick={() => void handleDeleteSingleEssaySubmission(selectedSub)}
                          className="text-xs font-bold text-[#b42318] dark:text-[#fda29b] hover:underline disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {deletingSub ? 'Đang xóa...' : 'Xác nhận xóa bài nộp'}
                        </button>
                        <button
                          type="button"
                          disabled={deletingSub}
                          onClick={() => setConfirmDeleteSubId(null)}
                          className="text-xs font-semibold text-[var(--muted)] hover:underline cursor-pointer"
                        >
                          Hủy
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteSubId(selectedSub.id || null)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fee4e2]/60 dark:hover:bg-[#3a1616] cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Cho làm lại (Xóa bài)</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setPaperGraderOpen(true)}
                      disabled={decryptingSub || decryptedPages.length === 0}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#c81e1e] hover:bg-[#a61717] disabled:opacity-50 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      <PenLine className="w-4 h-4" />
                      <span>
                        {selectedSub.manualGrading ? 'Sửa điểm trên giấy' : 'Chấm bài trên giấy'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={handleRunSingleOcr}
                      disabled={runningOcr || decryptingSub || decryptedPages.length === 0}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                    >
                      {runningOcr ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Đang chuẩn hoá OCR theo đáp án...</span>
                        </>
                      ) : (
                        <>
                          <ScanText className="w-4 h-4" />
                          <span>
                            {selectedSub.ocrReport
                              ? 'Chạy lại chuẩn hoá OCR'
                              : 'Chuẩn hoá OCR ảnh chụp theo đáp án'}
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Manual On-Paper Grading Result & Return Summary */}
                {selectedSub.manualGrading && (
                  <div className="rounded-xl border border-[#f2b3b3] dark:border-[#6e2c2c] bg-[#fff8f8] dark:bg-[#241515] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-bold text-[#c81e1e] dark:text-[#fda29b]">
                          Kết quả chấm trực tiếp trên giấy (Phiếu làm bài ảo)
                        </div>
                        <div className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
                          {selectedSub.manualGrading.stamps.length} dấu chấm ·{' '}
                          {selectedSub.manualGrading.returnedToStudent
                            ? `Đã xác nhận trả bài (${
                                selectedSub.manualGrading.returnedAtMs
                                  ? new Date(selectedSub.manualGrading.returnedAtMs).toLocaleString('vi-VN')
                                  : ''
                              })`
                            : 'Chưa xác nhận trả bài cho học sinh'}
                        </div>
                      </div>

                      <div className="text-xl font-extrabold text-[#c81e1e] dark:text-[#fda29b] tabular-nums">
                        {formatVnScore(selectedSub.manualGrading.totalScore, true)}/
                        {formatVnScore(selectedSub.manualGrading.maxScore)} đ
                      </div>
                    </div>

                    {selectedSub.manualGrading.stamps.length > 0 && (
                      <div className="text-xs text-[var(--ink)] flex flex-wrap gap-x-4 gap-y-1">
                        {summarizeComponentScores(selectedSub.manualGrading.stamps).map((row) => (
                          <span key={row.key} className="tabular-nums">
                            <strong>{row.label}:</strong>{' '}
                            <span className="text-[#c81e1e] dark:text-[#fda29b] font-bold">
                              +{formatVnScore(row.score)}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}

                    {selectedSub.manualGrading.teacherNote && (
                      <p className="text-xs text-[var(--muted)]">
                        <strong className="text-[var(--ink)]">Nhận xét:</strong>{' '}
                        {selectedSub.manualGrading.teacherNote}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setPaperGraderOpen(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#c81e1e] hover:bg-[#a61717] text-white text-xs font-bold cursor-pointer"
                      >
                        <PenLine className="w-3.5 h-3.5" />
                        <span>Mở giao diện chấm</span>
                      </button>
                      <button
                        type="button"
                        disabled={exportingManualPdf || decryptingSub || decryptedPages.length === 0}
                        onClick={() => void handleQuickExportManualSlip('pdf')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-bold text-[var(--ink)] hover:border-[#14503c] disabled:opacity-50 cursor-pointer"
                      >
                        {exportingManualPdf ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FileText className="w-3.5 h-3.5" />
                        )}
                        <span>Xuất PDF trả bài</span>
                      </button>
                      <button
                        type="button"
                        disabled={exportingManualImg || decryptingSub || decryptedPages.length === 0}
                        onClick={() => void handleQuickExportManualSlip('image')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-bold text-[var(--ink)] hover:border-[#14503c] disabled:opacity-50 cursor-pointer"
                      >
                        {exportingManualImg ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FileImage className="w-3.5 h-3.5" />
                        )}
                        <span>Xuất Ảnh trả bài</span>
                      </button>
                      {selectedSub.id && (
                        <button
                          type="button"
                          onClick={() => void handleCopyStudentReturnLink(selectedSub)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] hover:border-[#14503c] cursor-pointer"
                        >
                          {copiedReturnUrlId === selectedSub.id ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {copiedReturnUrlId === selectedSub.id
                              ? 'Đã chép link trả bài'
                              : 'Chép link trả bài'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Decrypted Student Photos Gallery */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold uppercase tracking-wide text-[var(--muted)] flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-[#0f6b4b]" />
                      <span>Ảnh bài làm đã giải mã ({selectedSub.pages.length} trang)</span>
                    </h4>
                  </div>

                  {decryptingSub ? (
                    <div className="p-6 text-center text-xs text-[var(--muted)] flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Đang dùng khóa bí mật RSA giải mã ảnh AES-256-GCM...</span>
                    </div>
                  ) : decryptError ? (
                    <div className="p-4 rounded-lg bg-[#fee4e2] dark:bg-[#3a1616] text-xs text-[#b42318] dark:text-[#fda29b]">
                      {decryptError}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {decryptedPages.map((pg) => {
                        const deg = rotationMap[pg.pageIndex] || 0;
                        return (
                          <div
                            key={pg.pageIndex}
                            className="border border-[var(--card-border)] rounded-lg overflow-hidden bg-black/5 dark:bg-white/5"
                          >
                            <div className="px-3 py-1.5 border-b border-[var(--card-border)] flex items-center justify-between text-[11px] text-[var(--muted)] tabular-nums">
                              <span>
                                Trang {pg.pageIndex + 1} · {pg.optimizedWidth}×{pg.optimizedHeight}px (
                                {formatBytesCompact(pg.optimizedBytes)})
                              </span>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRotationMap((prev) => ({
                                      ...prev,
                                      [pg.pageIndex]: ((prev[pg.pageIndex] || 0) + 90) % 360,
                                    }))
                                  }
                                  title="Xoay ảnh 90°"
                                  className="hover:text-[var(--ink)] cursor-pointer"
                                >
                                  <RotateCw className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setZoomedImageUrl(pg.dataUrl)}
                                  title="Phóng to"
                                  className="hover:text-[var(--ink)] cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                            <div className="p-2 flex items-center justify-center bg-white dark:bg-[#101714] min-h-[200px] overflow-hidden">
                              <img
                                src={pg.dataUrl}
                                alt={`Bài làm trang ${pg.pageIndex + 1}`}
                                onClick={() => setZoomedImageUrl(pg.dataUrl)}
                                style={{ transform: `rotate(${deg}deg)` }}
                                className="max-h-80 w-auto object-contain cursor-zoom-in transition-transform"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* OCR Standardized Output & Rubric Matching */}
                {selectedSub.ocrReport && (
                  <div className="space-y-4 pt-4 border-t border-[var(--card-border)]">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h4 className="text-sm font-bold text-[var(--ink)] flex items-center gap-1.5">
                        <ClipboardCheck className="w-4 h-4 text-[#0f6b4b]" />
                        <span>Kết quả chuẩn hoá OCR theo đáp án</span>
                      </h4>
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          disabled={clearingOcr}
                          onClick={() => void handleClearSingleOcr(selectedSub)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{clearingOcr ? 'Đang xóa điểm...' : 'Xóa điểm OCR'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowRawOcrLatex((v) => !v)}
                          className="text-xs font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          {showRawOcrLatex ? 'Xem dạng công thức Toán' : 'Xem mã LaTeX thô'}
                        </button>
                      </div>
                    </div>

                    {/* Score & Teacher Override Bar */}
                    <div className="rounded-lg border border-[var(--card-border)] bg-black/[0.02] dark:bg-white/[0.03] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="text-xs text-[var(--muted)]">
                          Điểm OCR gợi ý:{' '}
                          <strong className="text-base text-[#0f6b4b] dark:text-[#7ee0b8] tabular-nums">
                            {selectedSub.ocrReport.suggestedTotalScore}/10
                          </strong>
                        </div>
                        <div className="flex items-center gap-2">
                          <label
                            htmlFor="essay-teacher-score"
                            className="text-xs font-semibold text-[var(--ink)]"
                          >
                            Điểm chốt (/10):
                          </label>
                          <input
                            id="essay-teacher-score"
                            type="text"
                            value={editTeacherScore}
                            onChange={(e) => setEditTeacherScore(e.target.value)}
                            className="w-20 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm font-bold text-[var(--ink)] tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={handleSaveTeacherScore}
                            disabled={savingScore}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            {savingScore ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            <span>Lưu điểm</span>
                          </button>
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="essay-teacher-note"
                          className="block text-xs font-semibold text-[var(--ink)] mb-1"
                        >
                          Nhận xét tổng quát (đối chiếu theo đáp án):
                        </label>
                        <textarea
                          id="essay-teacher-note"
                          rows={2}
                          value={editTeacherNote}
                          onChange={(e) => setEditTeacherNote(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs text-[var(--ink)]"
                        />
                      </div>
                    </div>

                    {/* Question-by-question alignment table */}
                    {selectedSub.ocrReport.questionChecks.length > 0 && (
                      <div className="space-y-2">
                        <h5 className="text-xs font-bold text-[var(--ink)]">
                          Đối chiếu chi tiết từng Câu / Ý theo Đáp án:
                        </h5>
                        <div className="space-y-2.5">
                          {selectedSub.ocrReport.questionChecks.map((qc, idx) => (
                            <div
                              key={idx}
                              className="rounded-lg border border-[var(--card-border)] p-3 space-y-2 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-bold text-[var(--ink)]">
                                  {qc.questionLabel}
                                </span>
                                <span
                                  className={`font-bold tabular-nums ${
                                    qc.status === 'correct'
                                      ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                                      : qc.status === 'partial'
                                        ? 'text-[#b45309] dark:text-[#fcd34d]'
                                        : 'text-[#b42318] dark:text-[#fda29b]'
                                  }`}
                                >
                                  {qc.status === 'correct'
                                    ? 'Đạt chuẩn'
                                    : qc.status === 'partial'
                                      ? 'Đúng một phần'
                                      : qc.status === 'wrong'
                                        ? 'Chưa đúng'
                                        : 'Chưa làm'}{' '}
                                  · {qc.suggestedScore}/{qc.maxScore || 10} đ
                                </span>
                              </div>
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                <div className="p-2.5 rounded bg-black/[0.025] dark:bg-white/[0.03]">
                                  <div className="text-[11px] font-semibold text-[var(--muted)] mb-1">
                                    Bài làm học sinh (OCR):
                                  </div>
                                  <MathContent
                                    source={qc.recognizedWork || '(Không có)'}
                                    className="text-xs text-[var(--ink)]"
                                  />
                                </div>
                                <div className="p-2.5 rounded bg-[#0f6b4b]/5 dark:bg-[#0f6b4b]/15">
                                  <div className="text-[11px] font-semibold text-[#0f6b4b] dark:text-[#7ee0b8] mb-1">
                                    Chuẩn đáp án giáo viên:
                                  </div>
                                  <MathContent
                                    source={qc.expectedKey || '(Theo biểu điểm chung)'}
                                    className="text-xs text-[var(--ink)]"
                                  />
                                </div>
                              </div>
                              {qc.comment && (
                                <p className="text-xs text-[var(--muted)]">
                                  <strong className="text-[var(--ink)]">Nhận xét:</strong> {qc.comment}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Full Standardized OCR Transcript */}
                    <div className="space-y-1.5">
                      <h5 className="text-xs font-bold text-[var(--ink)]">
                        Bản chép OCR đã chuẩn hoá toàn bài:
                      </h5>
                      <div className="rounded-lg border border-[var(--card-border)] p-4 bg-[var(--card-bg)] max-h-96 overflow-y-auto">
                        {showRawOcrLatex ? (
                          <pre className="text-xs font-mono whitespace-pre-wrap text-[var(--ink)]">
                            {selectedSub.ocrReport.standardizedLatex}
                          </pre>
                        ) : (
                          <MathContent
                            source={selectedSub.ocrReport.standardizedLatex}
                            className="text-sm text-[var(--ink)]"
                          />
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Zoom Image Lightbox */}
        {zoomedImageUrl && (
          <div
            onClick={() => setZoomedImageUrl('')}
            className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 cursor-zoom-out"
          >
            <button
              type="button"
              onClick={() => setZoomedImageUrl('')}
              className="fixed top-4 right-4 p-2 rounded-lg bg-white/15 text-white hover:bg-white/25 cursor-pointer"
              aria-label="Đóng ảnh"
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src={zoomedImageUrl}
              alt="Xem chi tiết bài làm"
              className="max-w-full max-h-[90vh] object-contain rounded-lg"
            />
          </div>
        )}

        {/* Interactive Paper Grading Studio Modal */}
        {paperGraderOpen && selectedSub && (
          <EssayPaperGraderModal
            exam={activeExam}
            submission={selectedSub}
            decryptedPages={decryptedPages}
            decrypting={decryptingSub}
            decryptError={decryptError}
            hasPrevSubmission={submissions.findIndex((s) => s.id === selectedSub.id) > 0}
            hasNextSubmission={(() => {
              const i = submissions.findIndex((s) => s.id === selectedSub.id);
              return i >= 0 && i < submissions.length - 1;
            })()}
            onPrevSubmission={() => {
              const i = submissions.findIndex((s) => s.id === selectedSub.id);
              if (i > 0) void handleSelectSubmission(submissions[i - 1]);
            }}
            onNextSubmission={() => {
              const i = submissions.findIndex((s) => s.id === selectedSub.id);
              if (i >= 0 && i < submissions.length - 1) void handleSelectSubmission(submissions[i + 1]);
            }}
            onUpdatedSubmission={(updated) => {
              setSelectedSub(updated);
              setSubmissions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
            }}
            onClose={() => setPaperGraderOpen(false)}
            onNotify={onNotify}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Section 1: Create & Assign Essay Exam (Upload Đề -> Upload Đáp án -> Giao bài) */}
      <section className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[var(--ink)]">
              {editingCode
                ? `Chỉnh sửa bài Thi Tự Luận (${editingCode})`
                : 'Tạo & Giao bài Thi Tự Luận'}
            </h2>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Quy trình 3 bước: Upload đề PDF gốc (giữ nguyên gửi học sinh, không chuyển TeX) &rarr; Upload đáp án &rarr; Giao bài. Ảnh học sinh nộp được tự động chỉnh độ phân giải và mã hoá AES-256-GCM.
            </p>
          </div>
          {editingCode && (
            <button
              type="button"
              onClick={resetComposer}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tạo bài Tự luận mới</span>
            </button>
          )}
        </div>

        {/* Basic Info Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="sm:col-span-2">
            <label htmlFor="essay-title" className="block text-xs font-semibold text-[var(--ink)] mb-1">
              Tiêu đề bài thi Tự luận *
            </label>
            <input
              id="essay-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ví dụ: Kiểm tra Tự luận Chương I - Hàm số"
              className="w-full px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm text-[var(--ink)]"
            />
          </div>

          <div>
            <label htmlFor="essay-cls" className="block text-xs font-semibold text-[var(--ink)] mb-1">
              Lớp / Khối
            </label>
            <input
              id="essay-cls"
              type="text"
              value={cls}
              onChange={(e) => setCls(e.target.value)}
              placeholder="VD: 12A1"
              className="w-full px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm text-[var(--ink)]"
            />
          </div>

          <div>
            <label htmlFor="essay-subject" className="block text-xs font-semibold text-[var(--ink)] mb-1">
              Môn học
            </label>
            <input
              id="essay-subject"
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Toán học"
              className="w-full px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm text-[var(--ink)]"
            />
          </div>

          <div>
            <label htmlFor="essay-school" className="block text-xs font-semibold text-[var(--ink)] mb-1">
              Trường
            </label>
            <input
              id="essay-school"
              type="text"
              value={school}
              onChange={(e) => setSchool(e.target.value)}
              placeholder="Tên trường"
              className="w-full px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm text-[var(--ink)]"
            />
          </div>

          <div>
            <label htmlFor="essay-minutes" className="block text-xs font-semibold text-[var(--ink)] mb-1">
              Thời gian làm bài (phút, 0 = tự do)
            </label>
            <input
              id="essay-minutes"
              type="number"
              min={0}
              max={300}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Math.max(0, Math.min(300, Number(e.target.value) || 0)))}
              className="w-full px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm text-[var(--ink)] tabular-nums"
            />
          </div>

          <div>
            <label htmlFor="essay-max-pages" className="block text-xs font-semibold text-[var(--ink)] mb-1">
              Số ảnh bài làm tối đa
            </label>
            <select
              id="essay-max-pages"
              value={maxPages}
              onChange={(e) => setMaxPages(normalizeEssayMaxPages(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-sm text-[var(--ink)]"
            >
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  Tối đa {n} trang ảnh
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Optional Class Scope */}
        {classrooms.length > 0 && (
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-[var(--ink)]">
              Phạm vi giao bài (không chọn = mở tự do cho mọi học sinh nhập Họ tên &amp; Lớp):
            </span>
            <div className="flex flex-wrap gap-2">
              {classrooms.map((c) => {
                const checked = selectedClassCodes.includes(c.code);
                return (
                  <label
                    key={c.code}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                      checked
                        ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)]'
                        : 'border-[var(--card-border)] text-[var(--ink)]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setSelectedClassCodes((prev) =>
                          e.target.checked
                            ? [...prev, c.code]
                            : prev.filter((code) => code !== c.code),
                        );
                      }}
                      className="accent-[var(--accent)]"
                    />
                    <span>
                      {c.name} ({c.code})
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {/* Step 1 & Step 2 Side-by-Side: Upload Đề & Upload Đáp án */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* 1. Upload Đề (Chỉ nhận PDF nguyên bản) */}
          <div className="rounded-xl border border-[var(--card-border)] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[var(--ink)] flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-[var(--accent)]" />
                <span>1. Upload Đề bài Tự luận (Chỉ nhận PDF) *</span>
              </h3>
              <button
                type="button"
                onClick={() => promptInputRef.current?.click()}
                disabled={uploadingPrompt}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:brightness-95 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
              >
                {uploadingPrompt ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                <span>{uploadingPrompt ? 'Đang nạp PDF...' : 'Upload Đề PDF'}</span>
              </button>
              <input
                ref={promptInputRef}
                type="file"
                accept=".pdf,application/pdf"
                className="hidden"
                onChange={(e) => {
                  void handleUploadPromptPdf(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>

            <p className="text-xs text-[var(--muted)]">
              Hệ thống giữ nguyên 100% tệp PDF gốc của giáo viên (công thức, hình vẽ, bố cục) để phát trực tiếp cho học sinh, không chuyển đổi sang mã TeX. Tối đa {formatBytesCompact(ESSAY_LIMITS.MAX_PROMPT_PDF_BYTES)}.
            </p>

            {(promptPdfPreviewUrl || promptPdfStoredChunks > 0) ? (
              <div className="rounded-lg border border-[#0f6b4b]/30 bg-[#0f6b4b]/5 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[#0f6b4b] dark:text-[#7ee0b8] truncate">
                      {promptFileName || 'de-thi-tu-luan.pdf'}
                    </div>
                    <div className="text-[11px] text-[var(--muted)] tabular-nums">
                      Nguyên bản PDF · {formatBytesCompact(promptPdfBytes)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {promptPdfPreviewUrl && (
                      <button
                        type="button"
                        onClick={() => setFullscreenPromptPdf(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                        <span>Phóng to</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setPromptFileName('');
                        setPromptPdfBase64('');
                        setPromptPdfBytes(0);
                        setPromptPdfStoredChunks(0);
                        setPromptPdfPreviewUrl('');
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#f5c2c0] text-xs font-semibold text-[#b42318] hover:bg-[#fee4e2]/60 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Gỡ bỏ</span>
                    </button>
                  </div>
                </div>

                {promptPdfPreviewUrl ? (
                  <PdfCanvasViewer
                    srcUrl={promptPdfPreviewUrl}
                    fileName={promptFileName || 'de-thi-tu-luan.pdf'}
                    title={promptFileName || 'Xem trước đề PDF gốc'}
                    compact
                    className="w-full h-80 rounded-md border border-[var(--card-border)]"
                  />
                ) : (
                  <div className="py-6 text-center text-xs text-[var(--muted)]">
                    Đang tải bản xem trước PDF nguyên bản...
                  </div>
                )}
              </div>
            ) : (promptText || promptPages.length > 0) ? (
              <div className="rounded-lg border border-[#f59e0b]/40 bg-[#fffbeb] dark:bg-[#2a2110] p-3 text-xs text-[#92400e] dark:text-[#fde68a] space-y-1.5">
                <div className="font-semibold">
                  Đề cũ đang lưu ở dạng văn bản/ảnh. Bạn có thể bấm &ldquo;Upload Đề PDF&rdquo; để thay thế bằng tệp PDF nguyên bản.
                </div>
                {promptFileName && <div className="truncate">Tệp cũ: {promptFileName}</div>}
              </div>
            ) : (
              <div
                onClick={() => promptInputRef.current?.click()}
                className="rounded-lg border-2 border-dashed border-[var(--card-border)] hover:border-[var(--accent)] p-8 text-center space-y-2 cursor-pointer transition-colors"
              >
                <FileText className="w-8 h-8 mx-auto text-[var(--accent)] opacity-80" />
                <div className="text-xs font-bold text-[var(--ink)]">
                  Bấm để chọn tệp đề thi PDF gốc (.pdf)
                </div>
                <div className="text-[11px] text-[var(--muted)]">
                  Chỉ nhận định dạng .pdf · Học sinh nhận và xem đúng 100% file PDF này
                </div>
              </div>
            )}
          </div>

          {/* 2. Upload Đáp án */}
          <div className="rounded-xl border border-[var(--card-border)] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[var(--ink)] flex items-center gap-1.5">
                <ClipboardCheck className="w-4 h-4 text-[#0f6b4b]" />
                <span>2. Upload Đáp án &amp; Biểu điểm (dùng cho OCR)</span>
              </h3>
              <button
                type="button"
                onClick={() => answerInputRef.current?.click()}
                disabled={uploadingAnswer}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
              >
                {uploadingAnswer ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileUp className="w-3.5 h-3.5" />
                )}
                <span>{uploadingAnswer ? 'Đang xử lý...' : 'Upload Đáp án'}</span>
              </button>
              <input
                ref={answerInputRef}
                type="file"
                multiple
                accept="image/*,.pdf,.docx,.txt,.tex"
                className="hidden"
                onChange={(e) => {
                  void handleUploadDocument('answer', e.target.files);
                  e.target.value = '';
                }}
              />
            </div>

            {answerFileName && (
              <div className="text-xs text-[#0f6b4b] dark:text-[#7ee0b8] font-medium truncate">
                Tệp đáp án đã tải: {answerFileName}
              </div>
            )}

            {answerPages.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {answerPages.map((pg, idx) => (
                  <div key={idx} className="relative rounded border border-[var(--card-border)] overflow-hidden">
                    <img
                      src={pg.dataUrl}
                      alt={`Trang đáp án ${idx + 1}`}
                      className="w-full h-24 object-cover"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setAnswerPages((prev) => prev.filter((_, i) => i !== idx))
                      }
                      aria-label="Xóa trang đáp án"
                      className="absolute top-1 right-1 p-1 rounded bg-black/60 text-white cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-xs text-[var(--muted)]">
                  Nội dung Đáp án chuẩn &amp; Biểu điểm (chỉ lưu riêng cho Giáo viên):
                </span>
                <button
                  type="button"
                  onClick={() => setPreviewAnswerMath((v) => !v)}
                  className="text-xs font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                >
                  {previewAnswerMath ? 'Chỉnh sửa văn bản' : 'Xem trước công thức'}
                </button>
              </div>
              {previewAnswerMath ? (
                <div className="min-h-[140px] max-h-60 overflow-y-auto p-3 rounded-lg border border-[var(--card-border)] bg-black/[0.02] dark:bg-white/[0.03]">
                  <MathContent source={answerText || '(Chưa có văn bản đáp án)'} className="text-xs" />
                </div>
              ) : (
                <textarea
                  rows={6}
                  value={answerText}
                  onChange={(e) => setAnswerText(e.target.value)}
                  placeholder="Nhập hoặc tải tệp đáp án chi tiết (ảnh, PDF, Word) để chuẩn hoá OCR đối chiếu bài làm học sinh..."
                  className="w-full px-3 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-mono text-[var(--ink)]"
                />
              )}
            </div>
          </div>
        </div>

        {/* Step 3: Giao bài */}
        <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--card-border)]">
          <div className="text-xs text-[var(--muted)] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#0f6b4b]" />
            <span>
              Đáp án được tách riêng quyền đọc; ảnh bài làm học sinh được tối ưu độ phân giải và mã hóa RSA-OAEP + AES-256-GCM trước khi gửi.
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePreviewDraftAsStudent}
              disabled={!(promptPdfPreviewUrl || promptText.trim() || promptPages.length > 0)}
              title="Xem trước đúng như giao diện học sinh nhận đề PDF và chụp ảnh nộp bài"
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#edf6f1] dark:bg-[#163026] text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#e1efe7] dark:hover:bg-[#1b3a2e] disabled:opacity-45 transition-colors cursor-pointer"
            >
              <GraduationCap className="w-4 h-4" />
              <span>Xem giao diện HS</span>
            </button>

            <button
              type="button"
              onClick={handlePublishEssayExam}
              disabled={publishing}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[var(--accent)] hover:brightness-95 disabled:opacity-50 text-white text-sm font-bold cursor-pointer"
            >
              {publishing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
              <span>{editingCode ? 'Cập nhật & Giao bài' : '3. Giao bài Tự luận'}</span>
            </button>
          </div>
        </div>

        {/* Share Banner when published */}
        {lastPublishedExam && (
          <div className="rounded-lg border border-[#0f6b4b]/30 bg-[#0f6b4b]/8 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="text-xs font-bold text-[#0f6b4b] dark:text-[#7ee0b8] flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                <span>Đã phát hành bài Tự luận: {lastPublishedExam.title}</span>
              </div>
              <div className="text-xs font-mono text-[var(--ink)] break-all">
                {buildEssayExamUrl(lastPublishedExam.code)}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleCopyUrl(lastPublishedExam.code)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs font-bold cursor-pointer"
              >
                {copiedCode === lastPublishedExam.code ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>Sao chép link</span>
              </button>
              <button
                type="button"
                onClick={() => setQrModalExam(lastPublishedExam)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-semibold text-[var(--ink)] cursor-pointer"
              >
                <QrCode className="w-3.5 h-3.5" />
                <span>Mã QR</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenStudentEssayInApp(buildEssayExamUrl(lastPublishedExam.code))}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] text-xs font-semibold text-[var(--ink)] cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Mở trang HS</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Section 2: Assigned Essay Exams List */}
      <section className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-bold text-[var(--ink)]">
            Danh sách bài Thi Tự Luận đã giao ({exams.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenGradingHub && (
              <button
                type="button"
                onClick={() => onOpenGradingHub(exams[0]?.code || '')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#c81e1e] hover:bg-[#a61717] text-white text-xs font-bold whitespace-nowrap cursor-pointer"
              >
                <PenLine className="w-3.5 h-3.5" />
                <span>Mở mục Chấm tự luận</span>
              </button>
            )}
            <button
              type="button"
              onClick={loadExamsAndClasses}
              disabled={loadingExams}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingExams ? 'animate-spin' : ''}`} />
              <span>Tải lại</span>
            </button>
          </div>
        </div>

        {loadingExams ? (
          <div className="py-8 text-center text-xs text-[var(--muted)]">Đang tải danh sách...</div>
        ) : exams.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--muted)]">
            Chưa có bài thi Tự luận nào được giao. Hãy tạo và giao bài ở mục phía trên.
          </div>
        ) : (
          <div className="divide-y divide-[var(--card-border)]">
            {exams.map((ex) => (
              <div
                key={ex.code}
                className="py-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-bold text-sm text-[var(--ink)]">{ex.title}</span>
                    <span className="font-mono text-xs text-[var(--muted)]">· {ex.code}</span>
                    <span
                      className={`text-xs font-semibold ${
                        ex.status === 'open'
                          ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                          : 'text-[#b42318] dark:text-[#fda29b]'
                      }`}
                    >
                      · {ex.status === 'open' ? 'Đang mở nhận bài' : 'Đã khóa link'}
                    </span>
                    {(() => {
                      const sum = examSummaryMap[ex.code];
                      if (!sum && loadingSummaries) {
                        return (
                          <span className="text-xs text-[var(--muted)]">
                            · Đang đếm bài nộp...
                          </span>
                        );
                      }
                      if (!sum) return null;
                      return (
                        <span className="text-xs tabular-nums">
                          <span className="text-[var(--muted)]">· </span>
                          <strong className="text-[var(--ink)]">
                            {sum.total} bài đã nộp
                          </strong>{' '}
                          <span className="text-[var(--muted)]">(</span>
                          <span className="text-[#0f6b4b] dark:text-[#7ee0b8] font-semibold">
                            Đã chấm: {sum.graded}
                          </span>
                          <span className="text-[var(--muted)]"> · </span>
                          <span
                            className={
                              sum.ungraded > 0
                                ? 'text-[#b45309] dark:text-[#fcd34d] font-semibold'
                                : 'text-[var(--muted)] font-semibold'
                            }
                          >
                            Chưa chấm: {sum.ungraded}
                          </span>
                          <span className="text-[var(--muted)]">)</span>
                        </span>
                      );
                    })()}
                  </div>
                  <div className="text-xs text-[var(--muted)]">
                    {ex.cls ? `Lớp ${ex.cls} · ` : ''}
                    {ex.durationMinutes > 0 ? `${ex.durationMinutes} phút · ` : 'Không giới hạn · '}
                    Tối đa {ex.maxPages} ảnh ·{' '}
                    {ex.hasAnswerKey ? 'Có đáp án chuẩn OCR' : 'Chưa kèm đáp án'}
                    {ex.classCodes.length > 0 ? ` · Giao lớp: ${ex.classCodes.join(', ')}` : ' · Link mở tự do'}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {onOpenGradingHub && (
                    <button
                      type="button"
                      onClick={() => onOpenGradingHub(ex.code)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#c81e1e] hover:bg-[#a61717] text-white text-xs font-bold cursor-pointer"
                    >
                      <PenLine className="w-3.5 h-3.5" />
                      <span>Chấm bài &amp; Trả bài</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openSubmissionsWorkspace(ex)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-bold cursor-pointer"
                  >
                    <ScanText className="w-3.5 h-3.5" />
                    <span>Nhận bài &amp; Chuẩn hoá OCR</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStudentEssayPreview({ exam: ex })}
                    title="Xem trước bài thi Tự luận đúng như giao diện học sinh"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#edf6f1] dark:bg-[#163026] text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#e1efe7] dark:hover:bg-[#1b3a2e] cursor-pointer"
                  >
                    <GraduationCap className="w-3.5 h-3.5" />
                    <span>Giao diện HS</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopyUrl(ex.code)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy link</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setQrModalExam(ex)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
                    title="Hiện mã QR"
                  >
                    <QrCode className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleLoadExamToEdit(ex)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
                  >
                    <span>Sửa</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleLock(ex)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:bg-black/5 cursor-pointer"
                    title={ex.status === 'open' ? 'Khóa link nhận bài' : 'Mở lại link'}
                  >
                    {ex.status === 'open' ? (
                      <Lock className="w-3.5 h-3.5" />
                    ) : (
                      <LockOpen className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteExam(ex)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[#b42318] hover:bg-[#fee4e2] cursor-pointer"
                    title="Xóa bài tự luận"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* QR Code Modal */}
      {qrModalExam && (
        <div
          onClick={() => setQrModalExam(null)}
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl max-w-sm w-full p-5 text-center space-y-4"
          >
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-sm text-[var(--ink)] truncate">
                Mã QR: {qrModalExam.title}
              </h4>
              <button
                type="button"
                onClick={() => setQrModalExam(null)}
                className="p-1 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {qrDataUrl && (
              <img
                src={qrDataUrl}
                alt="QR bài thi tự luận"
                className="w-56 h-56 mx-auto rounded-lg border border-[var(--card-border)] bg-white p-2"
              />
            )}
            <p className="text-xs font-mono break-all text-[var(--muted)]">
              {buildEssayExamUrl(qrModalExam.code)}
            </p>
            <button
              type="button"
              onClick={() => handleCopyUrl(qrModalExam.code)}
              className="w-full py-2 rounded-lg bg-[var(--accent)] text-white text-xs font-bold cursor-pointer"
            >
              Sao chép đường dẫn giao bài
            </button>
          </div>
        </div>
      )}

      {/* Fullscreen PDF Prompt Modal */}
      {fullscreenPromptPdf && promptPdfPreviewUrl && (
        <div
          onClick={() => setFullscreenPromptPdf(false)}
          className="fixed inset-0 z-50 bg-black/80 flex flex-col p-4 sm:p-6 gap-3"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex items-center justify-between text-white"
          >
            <div className="font-bold text-sm truncate">
              Đề PDF gốc: {promptFileName || 'de-thi-tu-luan.pdf'}
            </div>
            <button
              type="button"
              onClick={() => setFullscreenPromptPdf(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-bold cursor-pointer"
            >
              <X className="w-4 h-4" />
              <span>Đóng</span>
            </button>
          </div>
          <PdfCanvasViewer
            onClick={(e) => e.stopPropagation()}
            srcUrl={promptPdfPreviewUrl}
            fileName={promptFileName || 'de-thi-tu-luan.pdf'}
            title={promptFileName || 'Đề PDF gốc toàn màn hình'}
            showDownloadButton
            className="flex-1 min-h-0 w-full rounded-xl"
          />
        </div>
      )}

      {/* Student Essay Preview Simulation Modal */}
      {studentEssayPreview && (
        <div
          className="fixed inset-0 z-40 flex flex-col bg-[#f4f7f5] dark:bg-[#0f1613] overflow-hidden"
          role="dialog"
          aria-modal="true"
          aria-label={`Xem với giao diện học sinh — ${studentEssayPreview.exam.title}`}
        >
          <div className="shrink-0 bg-[#14503c] text-white px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 shadow-sm">
            <div className="flex items-center gap-2 min-w-0">
              <GraduationCap className="w-4 h-4 shrink-0 text-[#8fd3b6]" />
              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-bold truncate">
                  Đang xem với giao diện học sinh (Tự luận): {studentEssayPreview.exam.title}
                </div>
                <div className="text-[11px] text-white/80 truncate">
                  Chế độ mô phỏng an toàn — bài nộp thử không lưu vào dữ liệu lớp học
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setStudentEssayPreview(null)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-[#14503c] hover:bg-white/90 text-xs font-bold whitespace-nowrap cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Đóng xem thử</span>
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-5">
            <StudentEssayView
              examCode={studentEssayPreview.exam.code}
              user={user}
              classroomSession={null}
              previewExam={studentEssayPreview.exam}
              previewPdfUrl={studentEssayPreview.pdfUrl || ''}
              previewSimulation
              onGoHome={() => setStudentEssayPreview(null)}
              onNotify={onNotify}
            />
          </div>
        </div>
      )}
    </div>
  );
}
