import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Flag,
  Hash,
  LayoutList,
  Loader2,
  Lock,
  LogIn,
  Maximize2,
  Minimize2,
  Printer,
  QrCode,
  RefreshCw,
  Repeat,
  RotateCcw,
  Rows2,
  Send,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Video,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  buildQuestionAttachmentId,
  deleteQuestionSubmissionAttachment,
  fetchMyStudentRegistration,
  fetchMySubmission,
  fetchPublishedExam,
  formatFirestoreErrorForUser,
  listSubmissionQuestionAttachments,
  processQuestionImageFiles,
  readAndValidateQuestionPdfFile,
  saveQuestionSubmissionAttachment,
  submitExamAnswers,
} from '../lib/firebase';
import {
  FIELD_LIMITS,
  describeExamResultOptions,
  formatExamMinutes,
  formatMaxAttempts,
  getSafeSolutionVideoUrl,
  getSubmissionAttemptCount,
  getSubmissionAttempts,
  hasAnyStudentResult,
  normalizeExamMinutes,
  normalizeMaxAttempts,
  resolveExamAntiCheatConfig,
  resolveExamResultOptions,
  type AntiCheatReport,
  type ClassroomStudentSession,
  type ExamRoomStudentOverride,
  type PortableExamPayload,
  type PublishedExam,
  type QuestionAttachmentImageItem,
  type QuestionSubmissionAttachment,
  type SubmissionAttempt,
  type SubmissionRecord,
} from '../types/exam';
import { slugifyFilename } from '../lib/webExport';
import { calculateExamScore, gradeQuestionPart } from '../lib/mathParser';
import { analyzeStudentPerformance } from '../lib/studentFeedback';
import {
  buildStudentShuffledExamView,
  mapCanonicalAnswersToShuffled,
  mapShuffledAnswersToCanonical,
} from '../lib/examShuffle';
import {
  isCelebrationSoundMuted,
  playCelebrationSound,
  setCelebrationSoundMuted,
  stopCelebrationSound,
  unlockCelebrationAudio,
} from '../lib/celebrationSound';
import {
  DEFAULT_UI_PREFERENCES,
  type ExamFontSize,
  type UiPreferences,
} from '../lib/uiPreferences';
import { FireworksCelebration } from './FireworksCelebration';
import { QuestionCard } from './QuestionCard';
import { StudentFeedbackPanel } from './StudentFeedbackPanel';
import { LargeVisualCountdownCard, StickyExamCountdownBar } from './ExamCountdownTimer';
import { PrintableExamModal } from './PrintableExamModal';
import {
  AntiCheatPreExamNotice,
  createInitialAntiCheatReport,
  ExamAntiCheatRuntime,
} from './ExamAntiCheatOverlay';

const EXAM_FONT_ORDER: ExamFontSize[] = ['sm', 'md', 'lg', 'xl'];
const EXAM_FONT_SHORT_LABELS: Record<ExamFontSize, string> = {
  sm: 'Nhỏ',
  md: 'Vừa',
  lg: 'Lớn',
  xl: 'Rất lớn',
};

interface StudentExamViewProps {
  mode: 'online' | 'portable';
  examCode?: string;
  portableExam?: PortableExamPayload | null;
  roomOverride?: ExamRoomStudentOverride | null;
  previewSimulation?: boolean;
  user: User | null;
  classroomSession?: ClassroomStudentSession | null;
  uiPrefs?: UiPreferences;
  onUpdateUiPrefs?: (patch: Partial<UiPreferences>) => void;
  onOpenAppearance?: () => void;
  onTakingStageChange?: (isTaking: boolean) => void;
  onSignIn: () => Promise<void>;
  onGoToClassroomLogin?: () => void;
  onBackToClassroom?: () => void;
  onNotify: (msg: string) => void;
}

type Stage = 'loading' | 'not_found' | 'entry' | 'taking' | 'submitted';

const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV'] as const;

const SECTION_META: Record<
  'mc' | 'tf' | 'sa' | 'tl',
  { title: string; shortLabel: string; hint: string }
> = {
  mc: {
    title: 'Câu trắc nghiệm nhiều phương án lựa chọn',
    shortLabel: 'Trắc nghiệm',
    hint: 'Mỗi câu hỏi thí sinh chỉ chọn một phương án.',
  },
  tf: {
    title: 'Câu trắc nghiệm đúng sai',
    shortLabel: 'Đúng / Sai',
    hint: 'Trong mỗi ý a), b), c), d) ở mỗi câu, thí sinh chọn Đúng hoặc Sai.',
  },
  sa: {
    title: 'Câu trắc nghiệm trả lời ngắn',
    shortLabel: 'Trả lời ngắn',
    hint: 'Thí sinh điền đáp số ngắn gọn vào ô trả lời.',
  },
  tl: {
    title: 'Tự luận',
    shortLabel: 'Tự luận',
    hint: 'Câu hỏi tự luận.',
  },
};

function isAnswerFilled(val: string | undefined): boolean {
  return String(val || '').replace(/-/g, '').trim().length > 0;
}

export function StudentExamView({
  mode,
  examCode = '',
  portableExam = null,
  roomOverride = null,
  previewSimulation = false,
  user,
  classroomSession = null,
  uiPrefs,
  onUpdateUiPrefs,
  onOpenAppearance,
  onTakingStageChange,
  onSignIn,
  onGoToClassroomLogin,
  onBackToClassroom,
  onNotify,
}: StudentExamViewProps) {
  const effectivePrefs = uiPrefs || DEFAULT_UI_PREFERENCES;
  const [stage, setStage] = useState<Stage>('loading');
  const [onlineExam, setOnlineExam] = useState<PublishedExam | null>(null);
  const [checkingLock, setCheckingLock] = useState(false);
  const [studentName, setStudentName] = useState(
    classroomSession?.member.fullName || user?.displayName || '',
  );
  const [studentClass, setStudentClass] = useState(
    classroomSession?.classroom.grade || classroomSession?.classroom.name || '',
  );
  const [answers, setAnswers] = useState<string[]>([]);
  const [flaggedMap, setFlaggedMap] = useState<Record<number, boolean>>({});
  const [activeQuestionIndex, setActiveQuestionIndex] = useState<number>(0);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [recheckingRetake, setRecheckingRetake] = useState(false);
  const [confirmPortableReset, setConfirmPortableReset] = useState(false);
  const [submittedRecord, setSubmittedRecord] = useState<{
    studentName: string;
    studentClass: string;
    answers: string[];
    attempts: SubmissionAttempt[];
    attemptCount: number;
    antiCheatReport?: AntiCheatReport;
    syncedToTeacher: boolean;
    syncStatus: 'idle' | 'syncing' | 'synced' | 'error';
    syncError?: string;
    syncMs?: number;
  } | null>(null);
  const [currentAttemptNumber, setCurrentAttemptNumber] = useState<number>(1);
  const [selectedReviewAttemptNumber, setSelectedReviewAttemptNumber] = useState<number | null>(
    null,
  );
  const [studentViewMode, setStudentViewMode] = useState<'score_only' | 'details'>('details');
  const [reviewFilter, setReviewFilter] = useState<'all' | 'correct' | 'wrong'>('all');
  const [studentShowAnswerKey, setStudentShowAnswerKey] = useState(true);
  const [studentShowSolutions, setStudentShowSolutions] = useState(true);
  const [celebrationKey, setCelebrationKey] = useState(0);
  const [celebrationScore, setCelebrationScore] = useState<number | null>(null);
  const [soundMuted, setSoundMuted] = useState<boolean>(() => isCelebrationSoundMuted());
  const [previewShuffleNonce, setPreviewShuffleNonce] = useState(0);
  const [solutionVideoQrUrl, setSolutionVideoQrUrl] = useState('');
  const [copiedVideoLink, setCopiedVideoLink] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [webcamStream, setWebcamStream] = useState<MediaStream | null>(null);
  const [webcamError, setWebcamError] = useState('');
  const [requestingWebcam, setRequestingWebcam] = useState(false);
  const webcamStreamRef = useRef<MediaStream | null>(null);
  webcamStreamRef.current = webcamStream;
  const antiCheatReportRef = useRef<AntiCheatReport>(createInitialAntiCheatReport(false));
  const suspendFocusDetectionRef = useRef<number>(0);
  const [attachmentsByKey, setAttachmentsByKey] = useState<
    Record<string, QuestionSubmissionAttachment>
  >({});
  const [attachmentBusyByKey, setAttachmentBusyByKey] = useState<Record<string, boolean>>({});
  const [attachmentErrByKey, setAttachmentErrByKey] = useState<Record<string, string>>({});
  const attachmentsByKeyRef = useRef(attachmentsByKey);
  attachmentsByKeyRef.current = attachmentsByKey;
  const fallbackShuffleSeedRef = useRef<string>(Math.random().toString(36).slice(2, 10));
  const reviewSectionRef = useRef<HTMLDivElement>(null);
  const takingQuestionRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const timeAlertedRef = useRef<{ fiveMin: boolean; oneMin: boolean }>({
    fiveMin: false,
    oneMin: false,
  });

  const answersRef = useRef<string[]>([]);
  answersRef.current = answers;
  const stageRef = useRef<Stage>(stage);
  stageRef.current = stage;
  const submittedRef = useRef(submittedRecord);
  submittedRef.current = submittedRecord;
  const syncingRef = useRef(false);

  const stopWebcamStream = useCallback(() => {
    const stream = webcamStreamRef.current;
    if (stream) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore track stop error
        }
      });
    }
    setWebcamStream(null);
  }, []);

  const handleRequestEntryWebcam = useCallback(async (): Promise<MediaStream | null> => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const msg = 'Trình duyệt hoặc thiết bị hiện tại không hỗ trợ Camera (WebRTC).';
      setWebcamError(msg);
      onNotify(msg);
      return null;
    }
    setRequestingWebcam(true);
    setWebcamError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 240 }, facingMode: 'user' },
        audio: false,
      });
      setWebcamStream((prev) => {
        if (prev && prev !== stream) {
          prev.getTracks().forEach((t) => t.stop());
        }
        return stream;
      });
      return stream;
    } catch {
      const msg = 'Chưa cấp quyền Camera hoặc không tìm thấy Webcam. Hãy cho phép quyền Camera trên trình duyệt.';
      setWebcamError(msg);
      onNotify(msg);
      return null;
    } finally {
      setRequestingWebcam(false);
    }
  }, [onNotify]);

  const triggerCelebration = useCallback((scoreValue: number | null) => {
    setCelebrationScore(scoreValue);
    setCelebrationKey((k) => k + 1);
    playCelebrationSound({ score: scoreValue });
  }, []);

  const toggleCelebrationSound = useCallback(() => {
    setSoundMuted((prev) => {
      const next = !prev;
      setCelebrationSoundMuted(next);
      return next;
    });
  }, []);

  useEffect(() => {
    return () => {
      stopCelebrationSound();
      if (webcamStreamRef.current) {
        webcamStreamRef.current.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // ignore
          }
        });
      }
    };
  }, []);

  // Report active exam-taking stage so App shell can cleanly engage distraction-free Focus Mode
  useEffect(() => {
    onTakingStageChange?.(stage === 'taking');
    return () => {
      onTakingStageChange?.(false);
    };
  }, [stage, onTakingStageChange]);

  const activeExam = mode === 'portable' ? portableExam : onlineExam;
  const safeSolutionVideoUrl = useMemo(
    () => getSafeSolutionVideoUrl(activeExam?.solutionVideoUrl),
    [activeExam?.solutionVideoUrl],
  );

  useEffect(() => {
    let cancelled = false;
    if (stage !== 'submitted' || !safeSolutionVideoUrl) {
      setSolutionVideoQrUrl('');
      return;
    }
    QRCode.toDataURL(safeSolutionVideoUrl, {
      width: 240,
      margin: 2,
      color: { dark: '#14503c', light: '#ffffff' },
    })
      .then((dataUrl) => {
        if (!cancelled) setSolutionVideoQrUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setSolutionVideoQrUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [stage, safeSolutionVideoUrl]);
  const activeStudentUid = user?.uid || classroomSession?.member.authKey || '';
  const isOwnerPreview = Boolean(
    mode === 'online' && onlineExam && user && onlineExam.ownerId === user.uid,
  );
  const pendingBackupKey = activeExam ? `math_exam_pending_sub_${activeExam.code}` : '';

  const activeAttemptSeedNumber =
    stage === 'taking'
      ? currentAttemptNumber
      : selectedReviewAttemptNumber ?? submittedRecord?.attemptCount ?? 1;

  const studentShuffleSeed = useMemo(() => {
    if (!activeExam) return '';
    const attemptSuffix = activeAttemptSeedNumber > 1 ? `::a${activeAttemptSeedNumber}` : '';
    const nonceSuffix = isOwnerPreview && previewShuffleNonce > 0 ? `::p${previewShuffleNonce}` : '';
    if (activeStudentUid) {
      return `${activeExam.code}::${activeStudentUid}${attemptSuffix}${nonceSuffix}`;
    }
    const seedStorageKey = `math_exam_shuffle_seed_${mode}_${activeExam.code}`;
    try {
      const existing = localStorage.getItem(seedStorageKey);
      if (existing) return `${activeExam.code}::${existing}${attemptSuffix}${nonceSuffix}`;
      const generated = fallbackShuffleSeedRef.current;
      localStorage.setItem(seedStorageKey, generated);
      return `${activeExam.code}::${generated}${attemptSuffix}${nonceSuffix}`;
    } catch {
      return `${activeExam.code}::${fallbackShuffleSeedRef.current}${attemptSuffix}${nonceSuffix}`;
    }
  }, [
    activeExam?.code,
    activeStudentUid,
    activeAttemptSeedNumber,
    isOwnerPreview,
    mode,
    previewShuffleNonce,
  ]);

  const shuffledView = useMemo(() => {
    if (!activeExam) {
      return buildStudentShuffledExamView([], [], [], undefined, '');
    }
    return buildStudentShuffledExamView(
      activeExam.qs,
      activeExam.ans || [],
      activeExam.sols,
      activeExam.shuffleOptions,
      studentShuffleSeed,
    );
  }, [activeExam, studentShuffleSeed]);

  const syncSubmissionToCloud = useCallback(
    async (
      targetExamCode: string,
      recordName: string,
      recordClass: string,
      recordAnswers: string[],
      ownerPreviewFlag: boolean,
      celebrateScoreOnSuccess?: number | null,
      scoreHint?: number | null,
      maxAttemptsLimit?: number,
      antiCheatReport?: AntiCheatReport,
    ) => {
      if (syncingRef.current) return;
      if (mode !== 'online' || (!user && !classroomSession)) return;
      syncingRef.current = true;
      const startedAt = performance.now();
      setSubmittedRecord((prev) =>
        prev
          ? { ...prev, syncStatus: 'syncing', syncError: undefined }
          : {
              studentName: recordName,
              studentClass: recordClass,
              answers: recordAnswers,
              attempts: [
                {
                  attemptNumber: 1,
                  answers: recordAnswers,
                  submittedAtMs: Date.now(),
                  ...(typeof scoreHint === 'number' ? { score: scoreHint } : {}),
                  ...(antiCheatReport ? { antiCheatReport } : {}),
                },
              ],
              attemptCount: 1,
              ...(antiCheatReport ? { antiCheatReport } : {}),
              syncedToTeacher: false,
              syncStatus: 'syncing',
            },
      );

      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const savedRec = await submitExamAnswers(
            targetExamCode,
            recordName,
            recordClass,
            recordAnswers,
            ownerPreviewFlag,
            classroomSession,
            {
              scoreHint,
              maxAttempts: maxAttemptsLimit,
              antiCheatReport,
            },
          );
          const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
          try {
            localStorage.removeItem(`math_exam_pending_sub_${targetExamCode}`);
          } catch {
            // ignore storage errors
          }
          const syncedAttempts = getSubmissionAttempts(savedRec);
          const syncedCount = getSubmissionAttemptCount(savedRec);
          setSubmittedRecord((prev) =>
            prev
              ? {
                  ...prev,
                  answers: savedRec.answers,
                  attempts: syncedAttempts,
                  attemptCount: syncedCount,
                  syncedToTeacher: true,
                  syncStatus: 'synced',
                  syncError: undefined,
                  syncMs: elapsedMs,
                }
              : prev,
          );
          setSelectedReviewAttemptNumber(syncedCount);
          if (celebrateScoreOnSuccess !== undefined) {
            triggerCelebration(celebrateScoreOnSuccess);
          }
          syncingRef.current = false;
          return;
        } catch (err) {
          lastErr = err;
          const msg = err instanceof Error ? err.message.toLowerCase() : '';
          const isDuplicateOrPermission =
            msg.includes('đã nộp bài thi này') ||
            msg.includes('hết') ||
            msg.includes('permission') ||
            msg.includes('insufficient');
          if (isDuplicateOrPermission || attempt === 1) {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 1100));
        }
      }

      let friendly = formatFirestoreErrorForUser(
        lastErr,
        'Chưa lưu được điểm lên máy chủ. Em hãy bấm "Lưu điểm lại" khi mạng ổn định.',
      );
      if (!ownerPreviewFlag) {
        const errMsg = lastErr instanceof Error ? lastErr.message.toLowerCase() : '';
        if (errMsg.includes('permission') || errMsg.includes('insufficient')) {
          try {
            const freshExam = await fetchPublishedExam(targetExamCode, { forceFresh: true });
            if (freshExam) {
              setOnlineExam(freshExam);
              if (freshExam.locked) {
                friendly =
                  'Link làm bài đã bị giáo viên khóa, không thể nộp bài lên hệ thống. Em hãy liên hệ giáo viên nếu cần hỗ trợ.';
              }
            }
          } catch {
            // keep original friendly error
          }
        }
      }
      const alreadySubmittedEarlier = friendly.includes('đã nộp bài thi này');
      setSubmittedRecord((prev) =>
        prev
          ? {
              ...prev,
              syncedToTeacher: alreadySubmittedEarlier ? true : prev.syncedToTeacher,
              syncStatus: alreadySubmittedEarlier ? 'synced' : 'error',
              syncError: alreadySubmittedEarlier ? undefined : friendly,
            }
          : prev,
      );
      if (!alreadySubmittedEarlier) {
        onNotify(friendly);
      }
      syncingRef.current = false;
    },
    [mode, user, classroomSession, onNotify, triggerCelebration],
  );

  // Sync default studentName & registered/classroom class when user or classroomSession updates
  useEffect(() => {
    if (classroomSession) {
      if (classroomSession.member.fullName) {
        setStudentName((prev) => prev || classroomSession.member.fullName);
      }
      const clsLabel = classroomSession.classroom.grade || classroomSession.classroom.name;
      if (clsLabel) {
        setStudentClass((prev) => prev || clsLabel);
      }
      return;
    }
    if (user?.displayName && !studentName) {
      setStudentName(user.displayName);
    }
    if (!user?.email) return;
    let cancelled = false;
    fetchMyStudentRegistration(user.email).then((reg) => {
      if (cancelled || !reg) return;
      if (reg.fullName) setStudentName((prev) => prev || reg.fullName);
      if (reg.cls) setStudentClass((prev) => prev || reg.cls);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.displayName, user?.email, classroomSession]);

  // Effect 1: Load exam cleanly when route/examCode changes (parallelizing prior submission lookup when already logged in).
  // Deliberately does NOT re-run or wipe submittedRecord when the student logs in mid-session!
  useEffect(() => {
    let cancelled = false;
    setConfirmSubmit(false);
    setConfirmPortableReset(false);
    setSubmittedRecord(null);
    setFlaggedMap({});
    setAttachmentsByKey({});
    setAttachmentBusyByKey({});
    setAttachmentErrByKey({});
    setActiveQuestionIndex(0);
    setCurrentAttemptNumber(1);
    setSelectedReviewAttemptNumber(null);
    setReviewFilter('all');
    setStudentViewMode('details');
    setCelebrationKey(0);
    setCelebrationScore(null);

    if (mode === 'portable') {
      if (!portableExam) {
        setStage('not_found');
        return;
      }
      if (previewSimulation) {
        setStudentName((prev) => prev || 'Học sinh (Xem thử)');
        setStudentClass((prev) => prev || portableExam.cls || '12A1');
        setAnswers(portableExam.qs.map(() => ''));
        setStage('entry');
        return;
      }
      setStudentClass(portableExam.cls || '');
      setAnswers(portableExam.qs.map(() => ''));
      try {
        const key = `math_exam_portable_done_${window.location.hash.slice(0, 64)}`;
        const savedDone = sessionStorage.getItem(key);
        if (savedDone) {
          const parsed = JSON.parse(savedDone);
          if (parsed && Array.isArray(parsed.answers)) {
            const parsedAttempts: SubmissionAttempt[] =
              Array.isArray(parsed.attempts) && parsed.attempts.length > 0
                ? parsed.attempts
                : [
                    {
                      attemptNumber: 1,
                      answers: parsed.answers,
                      submittedAtMs: Number(parsed.submittedAtMs) || Date.now(),
                    },
                  ];
            const cnt = Number(parsed.attemptCount) || parsedAttempts.length;
            setSubmittedRecord({
              studentName: String(parsed.studentName || 'Học sinh'),
              studentClass: String(parsed.studentClass || ''),
              answers: parsed.answers,
              attempts: parsedAttempts,
              attemptCount: cnt,
              syncedToTeacher: false,
              syncStatus: 'idle',
            });
            setCurrentAttemptNumber(cnt);
            setSelectedReviewAttemptNumber(cnt);
            setStage('submitted');
            return;
          }
        }
      } catch {
        // ignore storage restrictions
      }
      setStage('entry');
      return;
    }

    if (!examCode) {
      setOnlineExam(null);
      setStage('not_found');
      return;
    }

    setStage('loading');
    const cleanCode = examCode.trim().toLowerCase();
    const initialUid = activeStudentUid;

    // Fetch exam (bypass cache so lock/unlock updates apply immediately), prior submission & question attachments in parallel!
    const examPromise = fetchPublishedExam(cleanCode, { forceFresh: true });
    const subPromise = initialUid
      ? fetchMySubmission(cleanCode, initialUid, { forceFresh: true }).catch(() => null)
      : Promise.resolve<SubmissionRecord | null>(null);
    const attPromise = initialUid
      ? listSubmissionQuestionAttachments(cleanCode, initialUid, {
          classCode: classroomSession?.classroom.code,
        }).catch(() => [] as QuestionSubmissionAttachment[])
      : Promise.resolve<QuestionSubmissionAttachment[]>([]);

    Promise.all([examPromise, subPromise, attPromise])
      .then(([exam, prevSub, prevAtts]) => {
        if (cancelled) return;
        if (!exam) {
          setOnlineExam(null);
          setStage('not_found');
          return;
        }
        setOnlineExam(exam);
        setStudentClass((prev) => prev || exam.cls || '');
        setAnswers(exam.qs.map(() => ''));

        if (prevAtts.length > 0) {
          const map: Record<string, QuestionSubmissionAttachment> = {};
          for (const item of prevAtts) {
            map[`${item.attemptNumber}:${item.questionIndex}`] = item;
          }
          setAttachmentsByKey(map);
        }

        if (prevSub && exam.ownerId !== user?.uid) {
          const prevAttempts = getSubmissionAttempts(prevSub);
          const prevCount = getSubmissionAttemptCount(prevSub);
          setSubmittedRecord({
            studentName: prevSub.studentName,
            studentClass: prevSub.studentClass,
            answers: prevSub.answers,
            attempts: prevAttempts,
            attemptCount: prevCount,
            ...(prevSub.antiCheatReport ? { antiCheatReport: prevSub.antiCheatReport } : {}),
            syncedToTeacher: true,
            syncStatus: 'synced',
          });
          setCurrentAttemptNumber(prevCount);
          setSelectedReviewAttemptNumber(prevCount);
          setStage('submitted');
          return;
        }
        if (!prevSub) {
          try {
            localStorage.removeItem(`math_exam_pending_sub_${cleanCode}`);
          } catch {
            // ignore storage errors
          }
        }
        setStage('entry');
      })
      .catch(() => {
        if (!cancelled) {
          setOnlineExam(null);
          setStage('not_found');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [mode, examCode, portableExam, previewSimulation]);

  // Effect 2: React smoothly when student logs in AFTER the exam is already loaded —
  // never flashes loading or loses answers; auto-syncs an un-synced submission if student just logged in on the result screen!
  useEffect(() => {
    if (mode !== 'online' || !onlineExam || !activeStudentUid) return;
    const ownerPreview = Boolean(user && onlineExam.ownerId === user.uid);

    // Push any local-only per-question attachments once student signs in, and load any cloud attachments
    const localPending = Object.entries(attachmentsByKeyRef.current).filter(
      ([, item]) => item.studentUid === 'local',
    );
    if (localPending.length > 0) {
      Promise.all(
        localPending.map(async ([key, item]) => {
          try {
            const saved = await saveQuestionSubmissionAttachment({
              examCode: onlineExam.code,
              attemptNumber: item.attemptNumber,
              questionIndex: item.questionIndex,
              kind: item.kind,
              fileName: item.fileName,
              images: item.images,
              pdfBase64: item.pdfBase64 || item.pdfChunk0,
              totalBytes: item.totalBytes,
              classroomSession,
            });
            return [key, saved] as const;
          } catch {
            return null;
          }
        }),
      ).then((results) => {
        const updates: Record<string, QuestionSubmissionAttachment> = {};
        for (const pair of results) {
          if (pair) updates[pair[0]] = pair[1];
        }
        if (Object.keys(updates).length > 0) {
          setAttachmentsByKey((prev) => ({ ...prev, ...updates }));
        }
      });
    } else {
      listSubmissionQuestionAttachments(onlineExam.code, activeStudentUid, {
        classCode: classroomSession?.classroom.code,
      })
        .then((atts) => {
          if (atts.length === 0) return;
          setAttachmentsByKey((prev) => {
            const next = { ...prev };
            for (const item of atts) {
              const k = `${item.attemptNumber}:${item.questionIndex}`;
              if (!next[k]) next[k] = item;
            }
            return next;
          });
        })
        .catch(() => {});
    }

    if (
      stageRef.current === 'submitted' &&
      submittedRef.current &&
      !submittedRef.current.syncedToTeacher &&
      submittedRef.current.syncStatus !== 'syncing'
    ) {
      const rec = submittedRef.current;
      const scoreHint =
        onlineExam.ans && onlineExam.ans.length > 0
          ? calculateExamScore(onlineExam.qs, onlineExam.ans, rec.answers)
          : null;
      void syncSubmissionToCloud(
        onlineExam.code,
        rec.studentName || classroomSession?.member.fullName || user?.displayName || 'Học sinh',
        rec.studentClass || classroomSession?.classroom.grade || classroomSession?.classroom.name || '',
        rec.answers,
        ownerPreview,
        undefined,
        scoreHint,
        onlineExam.maxAttempts,
        rec.antiCheatReport,
      );
      return;
    }

    if (stageRef.current !== 'entry' || ownerPreview) return;

    let cancelled = false;
    fetchMySubmission(onlineExam.code, activeStudentUid, { forceFresh: true })
      .then((prev) => {
        if (cancelled || !prev || stageRef.current !== 'entry') return;
        const prevAttempts = getSubmissionAttempts(prev);
        const prevCount = getSubmissionAttemptCount(prev);
        setSubmittedRecord({
          studentName: prev.studentName,
          studentClass: prev.studentClass,
          answers: prev.answers,
          attempts: prevAttempts,
          attemptCount: prevCount,
          ...(prev.antiCheatReport ? { antiCheatReport: prev.antiCheatReport } : {}),
          syncedToTeacher: true,
          syncStatus: 'synced',
        });
        setCurrentAttemptNumber(prevCount);
        setSelectedReviewAttemptNumber(prevCount);
        setStage('submitted');
      })
      .catch(() => {
        // ignore if no prior submission
      });

    return () => {
      cancelled = true;
    };
  }, [mode, onlineExam?.code, onlineExam?.ownerId, activeStudentUid, user?.uid, classroomSession, syncSubmissionToCloud]);

  const effectiveExamMinutes = roomOverride
    ? normalizeExamMinutes(roomOverride.durationMinutes)
    : normalizeExamMinutes(activeExam?.minutes ?? 0);
  const effectiveMaxAttempts = roomOverride
    ? normalizeMaxAttempts(roomOverride.maxAttempts)
    : normalizeMaxAttempts(activeExam?.maxAttempts ?? 0);
  const effectiveAntiCheat = useMemo(
    () =>
      roomOverride?.antiCheat
        ? resolveExamAntiCheatConfig({ antiCheat: roomOverride.antiCheat })
        : resolveExamAntiCheatConfig(activeExam ?? undefined),
    [roomOverride?.antiCheat, activeExam],
  );

  const storageKey =
    activeExam && !previewSimulation
      ? roomOverride
        ? `math_exam_end_${mode}_room_${roomOverride.roomCode}_${activeExam.code}`
        : `math_exam_end_${mode}_${activeExam.code}`
      : '';

  const finishExam = async (autoTimeUp = false, autoViolationSubmit = false) => {
    if (!activeExam || submitting) return;
    setSubmitting(true);
    const currentDisplayedAns = [...answersRef.current];
    // Always map displayed (possibly shuffled) answers back to canonical exam order before saving/grading
    const canonicalAns = mapShuffledAnswersToCanonical(
      currentDisplayedAns,
      activeExam.qs,
      shuffledView.plan,
    );
    const resolvedName =
      studentName.trim() || classroomSession?.member.fullName || user?.displayName || 'Học sinh';
    const resolvedClass =
      studentClass.trim() || classroomSession?.classroom.grade || classroomSession?.classroom.name || '';
    const canSyncNow = mode === 'online' && Boolean(user || classroomSession);

    const finalAntiCheatReport: AntiCheatReport | undefined = effectiveAntiCheat.enabled
      ? {
          ...antiCheatReportRef.current,
          autoSubmitted: autoViolationSubmit || antiCheatReportRef.current.autoSubmitted,
          events: [...antiCheatReportRef.current.events],
        }
      : undefined;

    stopWebcamStream();
    if (document.fullscreenElement && document.exitFullscreen) {
      void document.exitFullscreen().catch(() => {});
    }

    try {
      if (storageKey) localStorage.removeItem(storageKey);
    } catch {
      // ignore storage restrictions
    }

    // Compute visible score (only if allowed to be revealed, so sound never spoils a hidden score)
    const submitOpts = resolveExamResultOptions(activeExam, {
      defaultRequireLogin: mode === 'online',
    });
    const isLoggedInNow = mode === 'portable' || Boolean(user || classroomSession);
    const canRevealScoreNow =
      submitOpts.showScore &&
      Boolean(activeExam.ans && activeExam.ans.length > 0) &&
      !(mode === 'online' && submitOpts.requireLoginForResults && !isLoggedInNow);
    const computedScore =
      activeExam.ans && activeExam.ans.length > 0
        ? calculateExamScore(activeExam.qs, activeExam.ans, canonicalAns)
        : null;
    const revealedScore = canRevealScoreNow ? computedScore : null;

    const prevAttempts = submittedRef.current?.attempts || [];
    const nextAttemptCount = Math.min(
      FIELD_LIMITS.MAX_ATTEMPTS_MAX,
      (submittedRef.current?.attemptCount || prevAttempts.length) + 1,
    );
    const newAttemptEntry: SubmissionAttempt = {
      attemptNumber: nextAttemptCount,
      answers: canonicalAns,
      submittedAtMs: Date.now(),
      ...(computedScore !== null ? { score: computedScore } : {}),
      ...(finalAntiCheatReport ? { antiCheatReport: finalAntiCheatReport } : {}),
    };
    const nextAttempts = [...prevAttempts, newAttemptEntry].slice(-FIELD_LIMITS.MAX_ATTEMPTS_MAX);

    const record = {
      studentName: resolvedName,
      studentClass: resolvedClass,
      answers: canonicalAns,
      attempts: nextAttempts,
      attemptCount: nextAttemptCount,
      ...(finalAntiCheatReport ? { antiCheatReport: finalAntiCheatReport } : {}),
      syncedToTeacher: false,
      syncStatus: (canSyncNow ? 'syncing' : 'idle') as 'idle' | 'syncing' | 'synced' | 'error',
    };

    // Backup locally immediately so a sudden network drop never loses student answers
    if (mode === 'online' && pendingBackupKey) {
      try {
        localStorage.setItem(
          pendingBackupKey,
          JSON.stringify({
            examCode: activeExam.code,
            studentName: resolvedName,
            studentClass: resolvedClass,
            answers: canonicalAns,
            attempts: nextAttempts,
            attemptCount: nextAttemptCount,
            ...(finalAntiCheatReport ? { antiCheatReport: finalAntiCheatReport } : {}),
            savedAt: Date.now(),
          }),
        );
      } catch {
        // ignore storage restrictions
      }
    } else if (mode === 'portable' && !previewSimulation) {
      try {
        const key = `math_exam_portable_done_${window.location.hash.slice(0, 64)}`;
        sessionStorage.setItem(key, JSON.stringify(record));
      } catch {
        // ignore storage restrictions
      }
    }

    // Show score & review instantaneously (<10ms) with celebratory fireworks + sound while saving to Firestore in parallel!
    setSubmittedRecord(record);
    setSelectedReviewAttemptNumber(nextAttemptCount);
    setStage('submitted');
    setSubmitting(false);
    triggerCelebration(revealedScore);

    if (autoViolationSubmit) {
      onNotify('Đã tự động thu bài do vượt quá số lần vi phạm quy chế thi.');
    } else if (autoTimeUp) {
      onNotify('Đã hết thời gian làm bài. Hệ thống đã tự động nộp bài.');
    }

    if (canSyncNow) {
      void syncSubmissionToCloud(
        activeExam.code,
        resolvedName,
        resolvedClass,
        canonicalAns,
        isOwnerPreview,
        undefined,
        computedScore,
        effectiveMaxAttempts,
        finalAntiCheatReport,
      );
    }
    if (roomOverride?.onSubmitted) {
      roomOverride.onSubmitted(computedScore, nextAttemptCount, finalAntiCheatReport);
    }
  };

  const handleResetPortableExam = () => {
    if (mode !== 'portable' || !activeExam) return;
    if (!previewSimulation) {
      try {
        const doneKey = `math_exam_portable_done_${window.location.hash.slice(0, 64)}`;
        sessionStorage.removeItem(doneKey);
        if (storageKey) localStorage.removeItem(storageKey);
      } catch {
        // ignore storage restrictions
      }
    }
    setSubmittedRecord(null);
    setCurrentAttemptNumber(1);
    setSelectedReviewAttemptNumber(null);
    setAnswers(activeExam.qs.map(() => ''));
    setFlaggedMap({});
    setAttachmentsByKey({});
    setAttachmentBusyByKey({});
    setAttachmentErrByKey({});
    setActiveQuestionIndex(0);
    setConfirmSubmit(false);
    setConfirmPortableReset(false);
    setReviewFilter('all');
    setStudentViewMode('details');
    setCelebrationKey(0);
    setCelebrationScore(null);
    stopCelebrationSound();
    setStage('entry');
    onNotify('Đã xóa kết quả cũ. Em có thể làm lại bài thi từ đầu.');
  };

  const handlePrepareFilePicker = useCallback(() => {
    suspendFocusDetectionRef.current = Date.now() + 30_000;
  }, []);

  const handleSubmitQuestionAttachment = useCallback(
    async (
      canonIdx: number,
      displayNum: number,
      attemptNum: number,
      payload: { kind: 'images' | 'pdf'; files: File[] },
    ): Promise<boolean> => {
      if (!activeExam) return false;
      const key = `${attemptNum}:${canonIdx}`;
      setAttachmentBusyByKey((prev) => ({ ...prev, [key]: true }));
      setAttachmentErrByKey((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      try {
        let imagesPayload: QuestionAttachmentImageItem[] | undefined;
        let pdfPayload: { fileName: string; base64: string; totalBytes: number } | undefined;
        let fileName = '';

        if (payload.kind === 'images') {
          imagesPayload = await processQuestionImageFiles(payload.files, 0);
          fileName = imagesPayload[0]?.fileName || `cau-${displayNum}.jpg`;
        } else {
          const firstPdf = payload.files[0];
          if (!firstPdf) {
            throw new Error('Chưa chọn tệp PDF.');
          }
          pdfPayload = await readAndValidateQuestionPdfFile(firstPdf);
          fileName = pdfPayload.fileName;
        }

        const canSyncNow = mode === 'online' && Boolean(user || classroomSession);
        if (canSyncNow) {
          const saved = await saveQuestionSubmissionAttachment({
            examCode: activeExam.code,
            attemptNumber: attemptNum,
            questionIndex: canonIdx,
            kind: payload.kind,
            fileName,
            images: imagesPayload,
            pdfBase64: pdfPayload?.base64,
            totalBytes: pdfPayload?.totalBytes,
            classroomSession,
          });
          setAttachmentsByKey((prev) => ({ ...prev, [key]: saved }));
          onNotify(`Đã gửi bài làm câu ${displayNum} thành công!`);
          return true;
        }

        const totalBytes =
          payload.kind === 'images'
            ? (imagesPayload || []).reduce((sum, img) => sum + img.bytes, 0)
            : pdfPayload?.totalBytes || 0;
        const localRecord: QuestionSubmissionAttachment = {
          id: buildQuestionAttachmentId(attemptNum, canonIdx),
          examCode: activeExam.code,
          studentUid: 'local',
          classCode: '',
          attemptNumber: attemptNum,
          questionIndex: canonIdx,
          kind: payload.kind,
          fileName,
          mimeType: payload.kind === 'pdf' ? 'application/pdf' : 'image/jpeg',
          totalBytes: Math.max(1, totalBytes),
          chunkCount: payload.kind === 'pdf' ? 1 : 0,
          ...(payload.kind === 'images' ? { images: imagesPayload } : {}),
          ...(payload.kind === 'pdf' ? { pdfBase64: pdfPayload?.base64 || '' } : {}),
          submittedAtMs: Date.now(),
        };
        setAttachmentsByKey((prev) => ({ ...prev, [key]: localRecord }));
        onNotify(
          mode === 'online'
            ? `Đã lưu tạm bài làm câu ${displayNum} trên máy (hãy đăng nhập để đồng bộ về giáo viên).`
            : `Đã đính kèm bài làm câu ${displayNum} thành công!`,
        );
        return true;
      } catch (err) {
        const msg = formatFirestoreErrorForUser(
          err,
          `Chưa gửi được bài làm câu ${displayNum}. Em hãy thử lại.`,
        );
        setAttachmentErrByKey((prev) => ({ ...prev, [key]: msg }));
        onNotify(msg);
        return false;
      } finally {
        setAttachmentBusyByKey((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [activeExam, mode, user, classroomSession, onNotify],
  );

  const handleRemoveQuestionAttachment = useCallback(
    async (canonIdx: number, displayNum: number, attemptNum: number) => {
      if (!activeExam) return;
      const key = `${attemptNum}:${canonIdx}`;
      const existing = attachmentsByKeyRef.current[key];
      setAttachmentBusyByKey((prev) => ({ ...prev, [key]: true }));
      try {
        if (mode === 'online' && activeStudentUid && existing && existing.studentUid !== 'local') {
          await deleteQuestionSubmissionAttachment(
            activeExam.code,
            activeStudentUid,
            attemptNum,
            canonIdx,
          );
        }
        setAttachmentsByKey((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        onNotify(`Đã xóa bài gửi của câu ${displayNum}.`);
      } catch (err) {
        const msg = formatFirestoreErrorForUser(err, `Không xóa được bài gửi câu ${displayNum}.`);
        setAttachmentErrByKey((prev) => ({ ...prev, [key]: msg }));
        onNotify(msg);
      } finally {
        setAttachmentBusyByKey((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [activeExam, activeStudentUid, mode, onNotify],
  );

  const handleRecheckRetakeEligibility = async () => {
    if (mode !== 'online' || !activeExam || recheckingRetake) return;
    setRecheckingRetake(true);
    try {
      let targetCode = activeExam.code.trim().toLowerCase();
      let roomMaxOverride: number | null = null;
      if (roomOverride?.onRecheckEligibility) {
        const roomRes = await roomOverride.onRecheckEligibility();
        if (roomRes && typeof roomRes === 'object') {
          if (typeof roomRes.maxAttempts === 'number') {
            roomMaxOverride = normalizeMaxAttempts(roomRes.maxAttempts);
          }
          if (roomRes.examCode && roomRes.examCode.trim().toLowerCase() !== targetCode) {
            try {
              if (storageKey) localStorage.removeItem(storageKey);
              if (pendingBackupKey) localStorage.removeItem(pendingBackupKey);
            } catch {
              // ignore storage errors
            }
            onNotify(`Giáo viên đã đặt lại bài thi và phát mã đề mới (${roomRes.examCode}).`);
            return;
          }
        }
      }

      const [freshExam, freshSub] = await Promise.all([
        fetchPublishedExam(targetCode, { forceFresh: true }),
        activeStudentUid
          ? fetchMySubmission(targetCode, activeStudentUid, { forceFresh: true }).catch(() => null)
          : Promise.resolve<SubmissionRecord | null>(null),
      ]);

      if (!freshExam) {
        onNotify('Đề thi hiện không còn khả dụng trên hệ thống.');
        return;
      }
      setOnlineExam(freshExam);

      if (!freshSub) {
        try {
          if (storageKey) localStorage.removeItem(storageKey);
          if (pendingBackupKey) localStorage.removeItem(pendingBackupKey);
        } catch {
          // ignore storage errors
        }
        setSubmittedRecord(null);
        setCurrentAttemptNumber(1);
        setSelectedReviewAttemptNumber(null);
        setAnswers(freshExam.qs.map(() => ''));
        setFlaggedMap({});
        setAttachmentsByKey({});
        setActiveQuestionIndex(0);
        setConfirmSubmit(false);
        setReviewFilter('all');
        setStudentViewMode('details');
        setCelebrationKey(0);
        setCelebrationScore(null);
        stopCelebrationSound();
        setStage('entry');
        onNotify('Bài nộp trước đó đã được giáo viên đặt lại. Em có thể bắt đầu làm lại bài!');
        return;
      }

      const freshAttempts = getSubmissionAttempts(freshSub);
      const freshCount = getSubmissionAttemptCount(freshSub);
      setSubmittedRecord({
        studentName: freshSub.studentName,
        studentClass: freshSub.studentClass,
        answers: freshSub.answers,
        attempts: freshAttempts,
        attemptCount: freshCount,
        ...(freshSub.antiCheatReport ? { antiCheatReport: freshSub.antiCheatReport } : {}),
        syncedToTeacher: true,
        syncStatus: 'synced',
      });
      setCurrentAttemptNumber(freshCount);
      setSelectedReviewAttemptNumber(freshCount);

      const resolvedMax =
        roomMaxOverride !== null
          ? roomMaxOverride
          : roomOverride
            ? normalizeMaxAttempts(roomOverride.maxAttempts)
            : normalizeMaxAttempts(freshExam.maxAttempts);
      const stillLocked = Boolean(freshExam.locked);
      const canNow =
        !stillLocked &&
        (resolvedMax === 0 || freshCount < resolvedMax) &&
        freshCount < FIELD_LIMITS.MAX_ATTEMPTS_MAX;

      if (canNow) {
        onNotify('Đã cập nhật trạng thái từ giáo viên! Em đã có thể làm lại bài thi.');
      } else if (stillLocked) {
        onNotify('Đề thi vẫn đang khóa. Hãy liên hệ giáo viên nếu cần mở lại.');
      } else {
        onNotify('Chưa có lượt làm lại mới. Hãy liên hệ giáo viên nếu cần đặt lại bài thi.');
      }
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không kiểm tra được trạng thái làm lại lúc này.'));
    } finally {
      setRecheckingRetake(false);
    }
  };

  const handleStartRetake = async () => {
    if (!activeExam) return;
    let prevCount = submittedRecord?.attemptCount || submittedRecord?.attempts.length || 0;
    let allowedMax = effectiveMaxAttempts;

    if (mode === 'online' && onlineExam && !isOwnerPreview) {
      try {
        const [fresh, freshSub] = await Promise.all([
          fetchPublishedExam(onlineExam.code, { forceFresh: true }),
          activeStudentUid
            ? fetchMySubmission(onlineExam.code, activeStudentUid, { forceFresh: true }).catch(() => undefined)
            : Promise.resolve(undefined),
        ]);
        if (fresh) {
          setOnlineExam(fresh);
          if (fresh.locked) {
            onNotify('Link làm bài đã bị giáo viên khóa, không thể làm lại.');
            return;
          }
          allowedMax = roomOverride
            ? normalizeMaxAttempts(roomOverride.maxAttempts)
            : normalizeMaxAttempts(fresh.maxAttempts);
        }
        if (freshSub === null) {
          // Teacher deleted the previous submission completely; restart fresh at attempt #1
          try {
            if (storageKey) localStorage.removeItem(storageKey);
            if (pendingBackupKey) localStorage.removeItem(pendingBackupKey);
          } catch {
            // ignore storage errors
          }
          setSubmittedRecord(null);
          prevCount = 0;
        } else if (freshSub) {
          const syncedAttempts = getSubmissionAttempts(freshSub);
          const syncedCount = getSubmissionAttemptCount(freshSub);
          prevCount = syncedCount;
          setSubmittedRecord({
            studentName: freshSub.studentName,
            studentClass: freshSub.studentClass,
            answers: freshSub.answers,
            attempts: syncedAttempts,
            attemptCount: syncedCount,
            ...(freshSub.antiCheatReport ? { antiCheatReport: freshSub.antiCheatReport } : {}),
            syncedToTeacher: true,
            syncStatus: 'synced',
          });
        }
      } catch {
        // fallback to cached state
      }
      if (onlineExam.locked) {
        onNotify('Link làm bài hiện đang khóa.');
        return;
      }
    }

    if (!isOwnerPreview && allowedMax > 0 && prevCount >= allowedMax) {
      onNotify(`Em đã sử dụng hết ${allowedMax} lượt làm bài cho đề thi này.`);
      return;
    }
    if (!isOwnerPreview && prevCount >= FIELD_LIMITS.MAX_ATTEMPTS_MAX) {
      onNotify(`Đã đạt giới hạn tối đa ${FIELD_LIMITS.MAX_ATTEMPTS_MAX} lượt làm bài.`);
      return;
    }

    try {
      if (storageKey) localStorage.removeItem(storageKey);
    } catch {
      // ignore storage errors
    }

    const nextAttemptNum = Math.min(FIELD_LIMITS.MAX_ATTEMPTS_MAX, prevCount + 1);
    setCurrentAttemptNumber(nextAttemptNum);
    setAnswers(activeExam.qs.map(() => ''));
    setFlaggedMap({});
    setActiveQuestionIndex(0);
    setConfirmSubmit(false);
    setConfirmPortableReset(false);
    setReviewFilter('all');
    setStudentViewMode('details');
    setCelebrationKey(0);
    stopCelebrationSound();
    unlockCelebrationAudio();

    let camReady = webcamStreamRef.current;
    if (!previewSimulation && effectiveAntiCheat.enabled && effectiveAntiCheat.requireWebcam && !camReady) {
      camReady = await handleRequestEntryWebcam();
      if (!camReady) return;
    }
    antiCheatReportRef.current = createInitialAntiCheatReport(Boolean(camReady));

    if (studentName.trim() || submittedRecord?.studentName) {
      if (!studentName.trim() && submittedRecord?.studentName) {
        setStudentName(submittedRecord.studentName);
      }
      if (!studentClass.trim() && submittedRecord?.studentClass) {
        setStudentClass(submittedRecord.studentClass);
      }
      if (
        !previewSimulation &&
        effectiveAntiCheat.enabled &&
        effectiveAntiCheat.requireFullscreen &&
        document.documentElement.requestFullscreen &&
        !document.fullscreenElement
      ) {
        void document.documentElement.requestFullscreen().catch(() => {});
      }
      setStage('taking');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      setStage('entry');
    }
  };

  // Countdown timer (or elapsed stopwatch in untimed free mode) when taking exam
  useEffect(() => {
    if (stage !== 'taking' || !activeExam) return;
    const durationMins = effectiveExamMinutes;
    timeAlertedRef.current = { fiveMin: false, oneMin: false };

    if (durationMins === 0) {
      setSecondsLeft(0);
      setElapsedSeconds(0);
      try {
        if (storageKey) localStorage.removeItem(storageKey);
      } catch {
        // ignore
      }
      const startedAt = Date.now();
      const iv = setInterval(() => {
        setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
      }, 1000);
      return () => clearInterval(iv);
    }

    let endAt = Date.now() + durationMins * 60000;
    if (storageKey) {
      try {
        const saved = Number(localStorage.getItem(storageKey));
        if (saved && saved > Date.now() - 60000) {
          endAt = saved;
        } else {
          localStorage.setItem(storageKey, String(endAt));
        }
      } catch {
        // ignore
      }
    }
    if (roomOverride?.endAtMs && roomOverride.endAtMs > Date.now()) {
      endAt = Math.min(endAt, roomOverride.endAtMs);
    }

    const totalSecs = durationMins * 60;
    const tick = () => {
      const s = Math.max(0, Math.round((endAt - Date.now()) / 1000));
      setSecondsLeft(s);
      setElapsedSeconds(Math.max(0, totalSecs - s));

      if (durationMins >= 10 && s <= 300 && s > 60 && !timeAlertedRef.current.fiveMin) {
        timeAlertedRef.current.fiveMin = true;
        onNotify('Còn 5 phút làm bài. Em hãy rà soát lại các câu chưa trả lời.');
      }
      if (durationMins >= 2 && s <= 60 && s > 0 && !timeAlertedRef.current.oneMin) {
        timeAlertedRef.current.oneMin = true;
        onNotify('Chỉ còn 1 phút! Hệ thống sẽ tự động nộp bài khi hết giờ.');
      }
      if (s === 0) {
        clearInterval(iv);
        finishExam(true);
      }
    };
    const iv = setInterval(tick, 1000);
    tick();
    return () => clearInterval(iv);
  }, [stage, activeExam?.code, effectiveExamMinutes, currentAttemptNumber, roomOverride?.endAtMs]);

  // Keyboard arrow navigation when student is in Single-Question Focus Mode
  useEffect(() => {
    const isSingleMode =
      (effectiveAntiCheat.enabled && effectiveAntiCheat.forceSingleQuestion) ||
      effectivePrefs.examLayout === 'single';
    if (stage !== 'taking' || !isSingleMode || shuffledView.qs.length === 0) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setActiveQuestionIndex((prev) => Math.max(0, prev - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setActiveQuestionIndex((prev) => Math.min(shuffledView.qs.length - 1, prev + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    stage,
    effectivePrefs.examLayout,
    effectiveAntiCheat.enabled,
    effectiveAntiCheat.forceSingleQuestion,
    shuffledView.qs.length,
  ]);

  const answeredCount = useMemo(
    () =>
      shuffledView.qs.filter((q, idx) => {
        if (isAnswerFilled(answers[idx])) return true;
        if (q.type === 'tl') {
          const canonIdx = shuffledView.plan.questionOrder[idx] ?? idx;
          return Boolean(attachmentsByKey[`${currentAttemptNumber}:${canonIdx}`]);
        }
        return false;
      }).length,
    [shuffledView, answers, attachmentsByKey, currentAttemptNumber],
  );

  if (stage === 'loading') {
    return (
      <div className="max-w-2xl mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center text-sm text-[#546960] dark:text-[#98aea3]">
        Đang tải đề thi…
      </div>
    );
  }

  if (stage === 'not_found' || !activeExam) {
    return (
      <div className="max-w-md mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 space-y-3 text-center">
        <h2 className="text-lg font-bold text-[#17231e] dark:text-[#e6eee9]">
          Không tìm thấy đề thi
        </h2>
        <p className="text-sm text-[#546960] dark:text-[#98aea3]">
          Đường dẫn đề thi không hợp lệ hoặc đã bị giáo viên gỡ bỏ. Em hãy kiểm tra lại đúng link thi mà giáo viên đã gửi.
        </p>
      </div>
    );
  }

  if (stage === 'entry') {
    const isLinkLocked = mode === 'online' && Boolean(onlineExam?.locked);

    if (isLinkLocked && !isOwnerPreview) {
      const handleRecheckLock = async () => {
        if (!examCode || checkingLock) return;
        setCheckingLock(true);
        try {
          const fresh = await fetchPublishedExam(examCode.trim().toLowerCase(), {
            forceFresh: true,
          });
          if (!fresh) {
            setOnlineExam(null);
            setStage('not_found');
            return;
          }
          setOnlineExam(fresh);
          if (!fresh.locked) {
            setAnswers(fresh.qs.map(() => ''));
            onNotify('Giáo viên đã mở khóa link làm bài. Em có thể vào thi ngay!');
          } else {
            onNotify('Link làm bài hiện vẫn đang được giáo viên khóa.');
          }
        } catch {
          onNotify('Không thể kiểm tra trạng thái đề thi lúc này.');
        } finally {
          setCheckingLock(false);
        }
      };

      return (
        <div className="max-w-lg mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 sm:p-8 space-y-5 text-center">
          <div className="w-12 h-12 mx-auto rounded-full bg-[#fef2f2] dark:bg-[#2c1918] border border-[#f5c2c0] dark:border-[#5b2523] flex items-center justify-center text-[#b42318] dark:text-[#fda29b]">
            <Lock className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-xl font-bold text-[#17231e] dark:text-[#e6eee9]">
              Link làm bài hiện đang khóa
            </h2>
            <p className="text-sm font-semibold text-[#14503c] dark:text-[#8fd3b6]">
              {activeExam.name}
            </p>
            <p className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
              {[
                activeExam.school,
                activeExam.cls ? `Lớp ${activeExam.cls}` : '',
                `Mã đề ${activeExam.code}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <p className="text-sm text-[#4a5d54] dark:text-[#a2b5ab] leading-relaxed">
            Giáo viên đã tạm khóa đường dẫn làm bài này nên hiện tại không thể bắt đầu làm bài mới. Em hãy chờ giáo viên mở khóa hoặc liên hệ giáo viên nếu cần hỗ trợ.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={checkingLock}
              onClick={handleRecheckLock}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-sm font-semibold transition-colors disabled:opacity-60 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${checkingLock ? 'animate-spin' : ''}`} />
              <span>{checkingLock ? 'Đang kiểm tra...' : 'Kiểm tra lại'}</span>
            </button>
            {(onBackToClassroom || onGoToClassroomLogin) && (
              <button
                type="button"
                onClick={onBackToClassroom || onGoToClassroomLogin}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>
                  {classroomSession && onBackToClassroom
                    ? `Quay lại lớp ${classroomSession.classroom.name}`
                    : 'Về trang chủ'}
                </span>
              </button>
            )}
          </div>
        </div>
      );
    }

    const needsLoginToSubmit = mode === 'online' && !user && !classroomSession;
    const entryResultOpts = resolveExamResultOptions(activeExam, {
      defaultRequireLogin: mode === 'online',
    });
    return (
      <div className="max-w-2xl mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 sm:p-8 space-y-6">
        {isLinkLocked && isOwnerPreview && (
          <div className="rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] bg-[#fef2f2] dark:bg-[#2a1716] px-4 py-3 text-xs sm:text-sm text-[#912018] dark:text-[#fda29b] flex items-start gap-2.5">
            <Lock className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              <strong>Link đề thi này đang khóa đối với học sinh.</strong> Thầy/cô vẫn có thể mở thi thử vì đang đăng nhập bằng tài khoản tạo đề.
            </span>
          </div>
        )}
        {classroomSession && onBackToClassroom && (
          <button
            type="button"
            onClick={onBackToClassroom}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] hover:underline cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Quay lại lớp {classroomSession.classroom.name} ({classroomSession.classroom.code})</span>
          </button>
        )}

        <div className="space-y-1.5 border-b border-[#e5ede8] dark:border-[#26352e] pb-4">
          {roomOverride && (
            <p className="text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] uppercase tracking-wide">
              Phòng thi {roomOverride.roomCode} · {roomOverride.roomTitle} · Đề phát ngẫu nhiên: {activeExam.code}
            </p>
          )}
          <h2 className="text-2xl font-bold text-[#17231e] dark:text-[#e6eee9]">
            {activeExam.name}
          </h2>
          <p className="text-sm text-[#546960] dark:text-[#98aea3] tabular-nums">
            {[
              activeExam.school,
              activeExam.cls ? `Lớp ${activeExam.cls}` : '',
              effectiveExamMinutes > 0
                ? `Thời gian ${effectiveExamMinutes} phút`
                : formatExamMinutes(0, true),
              `${activeExam.qs.length} câu hỏi`,
              formatMaxAttempts(effectiveMaxAttempts, true),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <p className="text-xs text-[#14503c] dark:text-[#8fd3b6] font-medium pt-0.5">
            Sau khi nộp bài: {describeExamResultOptions(entryResultOpts)}
          </p>
          {(() => {
            const sectionCounts = (['mc', 'tf', 'sa', 'tl'] as const)
              .map((type) => ({
                type,
                count: shuffledView.qs.filter((q) => q.type === type).length,
              }))
              .filter((s) => s.count > 0);
            return (
              <div className="space-y-1 pt-0.5">
                {sectionCounts.length > 1 && (
                  <p className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                    Cấu trúc đề:{' '}
                    {sectionCounts
                      .map(
                        (s, idx) =>
                          `Phần ${ROMAN_NUMERALS[idx] || idx + 1}: ${s.count} câu ${SECTION_META[s.type].shortLabel}`,
                      )
                      .join(' · ')}
                  </p>
                )}
                {shuffledView.plan.isShuffled && (
                  <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#8a6108] dark:text-[#f7d277]">
                    <Shuffle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Hệ thống tự động trộn đề theo từng phần riêng cho em (giữ đúng thứ tự Phần I → II → III · Mã đề{' '}
                      {shuffledView.plan.variantCode})
                    </span>
                  </p>
                )}
              </div>
            );
          })()}
        </div>

        {needsLoginToSubmit && (
          <div className="rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#131c18] p-4 space-y-3">
            <p className="text-sm text-[#4a5d54] dark:text-[#a2b5ab]">
              Đăng nhập bằng <strong>Mã lớp (6 ký tự)</strong> hoặc tài khoản <strong>Google</strong> để bài làm được gửi về bảng điểm của giáo viên
              {hasAnyStudentResult(entryResultOpts) && entryResultOpts.requireLoginForResults
                ? ' và mở xem điểm, các câu đúng/sai, lời giải sau khi nộp bài.'
                : '.'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {onGoToClassroomLogin && (
                <button
                  type="button"
                  onClick={onGoToClassroomLogin}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#f2c14e] hover:bg-[#e5b33d] text-[#17231e] text-xs sm:text-sm font-bold transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Hash className="w-4 h-4" />
                  <span>Vào lớp bằng mã lớp</span>
                </button>
              )}
              <button
                type="button"
                onClick={onSignIn}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#14503c] text-white text-xs sm:text-sm font-semibold hover:bg-[#0f3f2f] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                <span>Đăng nhập Google</span>
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-semibold mb-1.5" htmlFor="student-name">
              Họ và tên
            </label>
            <input
              id="student-name"
              type="text"
              value={studentName}
              onChange={(e) => setStudentName(e.target.value)}
              placeholder="Nhập họ và tên của em"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          </div>
          <div>
            <label className="block text-sm font-semibold mb-1.5" htmlFor="student-class">
              Lớp
            </label>
            <input
              id="student-class"
              type="text"
              value={studentClass}
              onChange={(e) => setStudentClass(e.target.value)}
              placeholder="Ví dụ: 12A1"
              className="w-full px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          </div>
        </div>

        <AntiCheatPreExamNotice
          config={effectiveAntiCheat}
          webcamStream={webcamStream}
          webcamError={webcamError}
          requestingWebcam={requestingWebcam}
          onRequestWebcam={() => {
            void handleRequestEntryWebcam();
          }}
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={async () => {
              if (mode === 'online' && onlineExam?.locked && !isOwnerPreview) {
                onNotify('Link làm bài hiện đang khóa.');
                return;
              }
              if (!studentName.trim()) {
                onNotify('Em hãy nhập họ và tên trước khi bắt đầu.');
                return;
              }
              if (mode === 'online' && !user && !classroomSession && !activeExam.show) {
                onNotify('Đề thi yêu cầu đăng nhập (Mã lớp hoặc Google) để nộp bài cho giáo viên.');
                return;
              }
              let camReady = webcamStreamRef.current;
              if (!previewSimulation && effectiveAntiCheat.enabled && effectiveAntiCheat.requireWebcam && !camReady) {
                camReady = await handleRequestEntryWebcam();
                if (!camReady) return;
              }
              antiCheatReportRef.current = createInitialAntiCheatReport(Boolean(camReady));
              if (
                !previewSimulation &&
                effectiveAntiCheat.enabled &&
                effectiveAntiCheat.requireFullscreen &&
                document.documentElement.requestFullscreen &&
                !document.fullscreenElement
              ) {
                void document.documentElement.requestFullscreen().catch(() => {});
              }
              unlockCelebrationAudio();
              setActiveQuestionIndex(0);
              setFlaggedMap({});
              roomOverride?.onStarted?.();
              setStage('taking');
            }}
            className="px-6 py-2.5 rounded-lg bg-[var(--board)] text-white text-sm font-semibold hover:bg-[var(--board-hover)] transition-colors cursor-pointer whitespace-nowrap"
          >
            {needsLoginToSubmit && activeExam.show
              ? 'Làm thử tại máy (không gửi điểm)'
              : 'Bắt đầu làm bài'}
          </button>

          {onOpenAppearance && (
            <button
              type="button"
              onClick={onOpenAppearance}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-[var(--card-border)] text-xs sm:text-sm font-semibold text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer whitespace-nowrap"
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span>Tùy chỉnh giao diện làm bài</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  if (stage === 'taking') {
    const durationMins = effectiveExamMinutes;
    const totalQs = shuffledView.qs.length;
    const answeredFlags = shuffledView.qs.map((q, idx) => {
      if (isAnswerFilled(answers[idx])) return true;
      if (q.type === 'tl') {
        const canonIdx = shuffledView.plan.questionOrder[idx] ?? idx;
        return Boolean(attachmentsByKey[`${currentAttemptNumber}:${canonIdx}`]);
      }
      return false;
    });
    const flaggedFlags = shuffledView.qs.map((_, idx) => Boolean(flaggedMap[idx]));
    const flaggedCount = flaggedFlags.filter(Boolean).length;
    const safeActiveIdx = Math.min(Math.max(0, activeQuestionIndex), Math.max(0, totalQs - 1));
    const forcedSingleQuestion = effectiveAntiCheat.enabled && effectiveAntiCheat.forceSingleQuestion;
    const isSingleLayout = forcedSingleQuestion || effectivePrefs.examLayout === 'single';
    const hasMcQuestions = shuffledView.qs.some((q) => q.type === 'mc');
    const currentFontIndex = Math.max(0, EXAM_FONT_ORDER.indexOf(effectivePrefs.examFontSize));

    const toggleFlagQuestion = (qIdx: number) => {
      setFlaggedMap((prev) => ({ ...prev, [qIdx]: !prev[qIdx] }));
    };

    const handleJumpToTakingQuestion = (qIdx: number) => {
      if (isSingleLayout) {
        setActiveQuestionIndex(Math.min(Math.max(0, qIdx), Math.max(0, totalQs - 1)));
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      takingQuestionRefs.current[qIdx]?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    };

    const handleNextUnanswered = () => {
      if (totalQs === 0) return;
      for (let offset = 1; offset <= totalQs; offset++) {
        const candidate = (safeActiveIdx + offset) % totalQs;
        if (!answeredFlags[candidate]) {
          setActiveQuestionIndex(candidate);
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
      }
      onNotify('Em đã trả lời tất cả các câu hỏi trong đề!');
    };

    const handleStepFontSize = (delta: -1 | 1) => {
      if (!onUpdateUiPrefs) return;
      const nextIdx = Math.min(EXAM_FONT_ORDER.length - 1, Math.max(0, currentFontIndex + delta));
      onUpdateUiPrefs({ examFontSize: EXAM_FONT_ORDER[nextIdx] });
    };

    const handleSubmitAction = () => {
      unlockCelebrationAudio();
      if (confirmSubmit) {
        finishExam(false);
      } else {
        setConfirmSubmit(true);
      }
    };

    const sharedTimerProps = {
      totalMinutes: durationMins,
      secondsLeft,
      elapsedSeconds,
      answeredCount,
      totalQuestions: totalQs,
      examName: activeExam.name,
      attemptNumber: currentAttemptNumber,
      variantCode: shuffledView.plan.isShuffled ? shuffledView.plan.variantCode : undefined,
      timerStyle: effectivePrefs.timerStyle,
      onOpenAppearance,
    };

    // Build section grouping (used in both All-questions and Single-question context headers)
    const sections: Array<{
      type: 'mc' | 'tf' | 'sa' | 'tl';
      roman: string;
      items: Array<{ q: (typeof shuffledView.qs)[number]; idx: number }>;
    }> = [];
    for (const type of ['mc', 'tf', 'sa', 'tl'] as const) {
      const items = shuffledView.qs
        .map((q, idx) => ({ q, idx }))
        .filter((entry) => entry.q.type === type);
      if (items.length > 0) {
        sections.push({
          type,
          roman: ROMAN_NUMERALS[sections.length] || String(sections.length + 1),
          items,
        });
      }
    }

    const activeQuestion = shuffledView.qs[safeActiveIdx];
    const activeSection = activeQuestion
      ? sections.find((s) => s.type === activeQuestion.type)
      : undefined;

    return (
      <div className="space-y-5">
        <ExamAntiCheatRuntime
          active={stage === 'taking' && !previewSimulation}
          config={effectiveAntiCheat}
          studentName={studentName.trim() || classroomSession?.member.fullName || user?.displayName || 'Học sinh'}
          studentIdentifier={
            classroomSession?.member.accountId ||
            user?.email ||
            studentClass.trim() ||
            activeStudentUid.slice(0, 12)
          }
          examOrRoomCode={roomOverride?.roomCode || activeExam.code}
          webcamStream={webcamStream}
          onUpdateWebcamStream={setWebcamStream}
          reportRef={antiCheatReportRef}
          suspendFocusDetectionRef={suspendFocusDetectionRef}
          onAutoSubmitViolation={() => {
            void finishExam(false, true);
          }}
          onNotify={onNotify}
        />

        {/* Mobile & Tablet compact sticky countdown header (<= 15% mobile height cap) */}
        <div className="lg:hidden no-print">
          <StickyExamCountdownBar {...sharedTimerProps} />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_288px] gap-6 items-start">
          {/* Main Question Column */}
          <div className="min-w-0 space-y-4">
            {/* Desktop Exam Title Strip */}
            <div className="hidden lg:flex items-center justify-between gap-4 bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl px-5 py-3.5">
              <div className="min-w-0">
                <h2 className="text-base font-bold text-[var(--ink)] truncate">
                  {activeExam.name}
                </h2>
                <p className="text-xs text-[var(--muted)] mt-0.5 tabular-nums">
                  {[
                    studentName.trim() ? `Thí sinh: ${studentName.trim()}` : '',
                    studentClass.trim() ? `Lớp ${studentClass.trim()}` : '',
                    currentAttemptNumber > 1 ? `Lần làm thứ ${currentAttemptNumber}` : '',
                    shuffledView.plan.isShuffled ? `Mã đề ${shuffledView.plan.variantCode}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0 tabular-nums">
                {flaggedCount > 0 && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#b45309] dark:text-[#fcd34d] whitespace-nowrap">
                    <Flag className="w-3.5 h-3.5 fill-current" />
                    <span>{flaggedCount} đánh dấu</span>
                  </span>
                )}
                <span className="text-xs font-semibold text-[var(--accent)] whitespace-nowrap">
                  Đã làm {answeredCount}/{totalQs} câu
                </span>
              </div>
            </div>

            {/* Quick In-Exam Display Preferences Bar */}
            {(onUpdateUiPrefs || onOpenAppearance) && (
              <div className="no-print bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {onUpdateUiPrefs && (
                    <div
                      className="inline-flex items-center rounded-lg border border-[var(--card-border)] p-0.5 bg-[var(--canvas-bg)]"
                      role="group"
                      aria-label="Chế độ xem đề"
                    >
                      <button
                        type="button"
                        disabled={forcedSingleQuestion}
                        title={
                          forcedSingleQuestion
                            ? 'Chế độ chống gian lận đang khóa hiển thị từng câu một'
                            : 'Xem toàn bộ đề thi'
                        }
                        onClick={() => onUpdateUiPrefs({ examLayout: 'all' })}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-40 ${
                          forcedSingleQuestion ? 'cursor-not-allowed' : 'cursor-pointer'
                        } ${
                          !isSingleLayout
                            ? 'bg-[var(--board)] text-white'
                            : 'text-[var(--muted)] hover:text-[var(--ink)]'
                        }`}
                      >
                        <LayoutList className="w-3.5 h-3.5" />
                        <span>Toàn bộ</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdateUiPrefs({ examLayout: 'single' })}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                          isSingleLayout
                            ? 'bg-[var(--board)] text-white'
                            : 'text-[var(--muted)] hover:text-[var(--ink)]'
                        }`}
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                        <span>Từng câu</span>
                      </button>
                    </div>
                  )}

                  {onUpdateUiPrefs && (
                    <div
                      className="inline-flex items-center rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)]"
                      role="group"
                      aria-label="Cỡ chữ đề thi"
                    >
                      <button
                        type="button"
                        disabled={currentFontIndex === 0}
                        onClick={() => handleStepFontSize(-1)}
                        title="Giảm cỡ chữ đề thi"
                        className="px-2 py-1 text-xs font-bold text-[var(--ink)] hover:text-[var(--accent)] disabled:opacity-40 cursor-pointer"
                      >
                        A-
                      </button>
                      <span className="px-1.5 text-[11px] font-semibold text-[var(--muted)] border-x border-[var(--card-border)] select-none whitespace-nowrap">
                        {EXAM_FONT_SHORT_LABELS[effectivePrefs.examFontSize]}
                      </span>
                      <button
                        type="button"
                        disabled={currentFontIndex === EXAM_FONT_ORDER.length - 1}
                        onClick={() => handleStepFontSize(1)}
                        title="Tăng cỡ chữ đề thi"
                        className="px-2 py-1 text-xs font-bold text-[var(--ink)] hover:text-[var(--accent)] disabled:opacity-40 cursor-pointer"
                      >
                        A+
                      </button>
                    </div>
                  )}

                  {onUpdateUiPrefs && hasMcQuestions && (
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateUiPrefs({ mcColumns: effectivePrefs.mcColumns === 2 ? 1 : 2 })
                      }
                      title="Đổi bố cục đáp án A, B, C, D giữa 1 cột và 2 cột"
                      className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-xs font-semibold text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {effectivePrefs.mcColumns === 2 ? (
                        <Columns2 className="w-3.5 h-3.5" />
                      ) : (
                        <Rows2 className="w-3.5 h-3.5" />
                      )}
                      <span>{effectivePrefs.mcColumns === 2 ? '2 cột' : '1 cột'}</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {onUpdateUiPrefs && (
                    <button
                      type="button"
                      onClick={() => onUpdateUiPrefs({ focusMode: !effectivePrefs.focusMode })}
                      title={
                        effectivePrefs.focusMode
                          ? 'Hiện lại thanh đầu trang và chân trang'
                          : 'Ẩn thanh đầu trang để tập trung làm bài tối đa'
                      }
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                        effectivePrefs.focusMode
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)] text-[var(--accent)]'
                          : 'border-[var(--card-border)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                      }`}
                    >
                      {effectivePrefs.focusMode ? (
                        <Minimize2 className="w-3.5 h-3.5" />
                      ) : (
                        <Maximize2 className="w-3.5 h-3.5" />
                      )}
                      <span>{effectivePrefs.focusMode ? 'Thoát tập trung' : 'Tập trung'}</span>
                    </button>
                  )}

                  {onOpenAppearance && (
                    <button
                      type="button"
                      onClick={onOpenAppearance}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      <span>Giao diện</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Mobile & Tablet Visual Dial Overview Card (scrolls naturally above Phần I) */}
            <div className="lg:hidden">
              <LargeVisualCountdownCard
                {...sharedTimerProps}
                answeredFlags={answeredFlags}
                flaggedQuestions={flaggedFlags}
                activeQuestionIndex={isSingleLayout ? safeActiveIdx : null}
                compact={true}
              />
            </div>

            {isSingleLayout && activeQuestion ? (
              <div className="space-y-4">
                {activeSection && (
                  <div className="bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)] border border-[var(--accent-soft-border)] dark:border-[var(--accent-soft-border-dark)] rounded-xl px-4 py-3 flex flex-wrap items-baseline justify-between gap-2">
                    <div className="space-y-0.5">
                      <h3 className="text-sm sm:text-base font-bold text-[var(--accent)]">
                        PHẦN {activeSection.roman}. {SECTION_META[activeSection.type].title}
                      </h3>
                      <p className="text-xs text-[var(--muted)]">
                        {SECTION_META[activeSection.type].hint}
                      </p>
                    </div>
                    <span className="text-xs font-semibold text-[var(--accent)] tabular-nums shrink-0">
                      Câu {safeActiveIdx + 1} / {totalQs}
                    </span>
                  </div>
                )}

                {(() => {
                  const activeCanonIdx = shuffledView.plan.questionOrder[safeActiveIdx] ?? safeActiveIdx;
                  const activeAttKey = `${currentAttemptNumber}:${activeCanonIdx}`;
                  const activeAtt = attachmentsByKey[activeAttKey] || null;
                  return (
                    <QuestionCard
                      key={safeActiveIdx}
                      question={activeQuestion}
                      index={safeActiveIdx}
                      mode="take"
                      studentAnswer={answers[safeActiveIdx] || ''}
                      examFontSize={effectivePrefs.examFontSize}
                      mcColumns={effectivePrefs.mcColumns}
                      flagged={Boolean(flaggedMap[safeActiveIdx])}
                      onToggleFlag={() => toggleFlagQuestion(safeActiveIdx)}
                      onChange={(val) => {
                        setAnswers((prev) => {
                          const next = [...prev];
                          next[safeActiveIdx] = val;
                          return next;
                        });
                      }}
                      attachment={activeQuestion.type === 'tl' ? activeAtt : null}
                      attachmentBusy={activeQuestion.type === 'tl' ? Boolean(attachmentBusyByKey[activeAttKey]) : false}
                      attachmentError={activeQuestion.type === 'tl' ? attachmentErrByKey[activeAttKey] || '' : ''}
                      attachmentLocalOnly={activeAtt?.studentUid === 'local'}
                      onPrepareFilePicker={handlePrepareFilePicker}
                      onSubmitAttachment={
                        activeQuestion.type === 'tl'
                          ? (payload) =>
                              handleSubmitQuestionAttachment(
                                activeCanonIdx,
                                safeActiveIdx + 1,
                                currentAttemptNumber,
                                payload,
                              )
                          : undefined
                      }
                      onRemoveAttachment={
                        activeQuestion.type === 'tl'
                          ? () =>
                              handleRemoveQuestionAttachment(
                                activeCanonIdx,
                                safeActiveIdx + 1,
                                currentAttemptNumber,
                              )
                          : undefined
                      }
                      onNotify={onNotify}
                    />
                  );
                })()}

                {/* Single-question navigation footer */}
                <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2.5">
                  <button
                    type="button"
                    disabled={safeActiveIdx === 0}
                    onClick={() => {
                      setActiveQuestionIndex((prev) => Math.max(0, prev - 1));
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[var(--card-border)] text-sm font-semibold text-[var(--ink)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Câu trước</span>
                  </button>

                  {answeredCount < totalQs && (
                    <button
                      type="button"
                      onClick={handleNextUnanswered}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-[var(--accent)] hover:bg-[var(--accent-soft)] dark:hover:bg-[var(--accent-soft-dark)] transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <span>Câu chưa làm tiếp theo</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={safeActiveIdx >= totalQs - 1}
                    onClick={() => {
                      setActiveQuestionIndex((prev) => Math.min(totalQs - 1, prev + 1));
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--board)] hover:bg-[var(--board-hover)] text-white text-sm font-semibold disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <span>Câu tiếp theo</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                {/* Mobile quick question strip in Single-Question Mode */}
                <div className="lg:hidden bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs text-[var(--muted)] tabular-nums">
                    <span className="font-semibold text-[var(--ink)]">Chuyển nhanh câu hỏi</span>
                    <span>
                      {answeredCount}/{totalQs} đã làm
                      {flaggedCount > 0 ? ` · ${flaggedCount} đánh dấu` : ''}
                    </span>
                  </div>
                  <div className="grid grid-cols-7 sm:grid-cols-10 gap-1.5">
                    {answeredFlags.map((done, qIdx) => {
                      const isFlagged = Boolean(flaggedFlags[qIdx]);
                      const isCurrent = qIdx === safeActiveIdx;
                      return (
                        <button
                          key={qIdx}
                          type="button"
                          onClick={() => handleJumpToTakingQuestion(qIdx)}
                          className={`relative h-8 rounded-md text-xs font-mono font-bold tabular-nums transition-colors cursor-pointer ${
                            isFlagged
                              ? 'bg-[#fef3c7] dark:bg-[#3a280a] text-[#b45309] dark:text-[#fcd34d] border border-[#d97706]'
                              : done
                                ? 'bg-[var(--board)] text-white'
                                : 'bg-[var(--canvas-bg)] text-[var(--muted)] border border-[var(--card-border)]'
                          } ${isCurrent ? 'ring-2 ring-[var(--chalk)] ring-offset-1 ring-offset-[var(--card-bg)]' : ''}`}
                        >
                          {qIdx + 1}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-6">
                {sections.map((sec) => {
                  const meta = SECTION_META[sec.type];
                  const doneInSec = sec.items.filter((it) => Boolean(answeredFlags[it.idx])).length;
                  const firstNum = sec.items[0].idx + 1;
                  const lastNum = sec.items[sec.items.length - 1].idx + 1;
                  const rangeLabel =
                    firstNum === lastNum ? `Câu ${firstNum}` : `Câu ${firstNum} – ${lastNum}`;

                  return (
                    <section key={sec.type} className="space-y-3.5">
                      <div className="bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)] border border-[var(--accent-soft-border)] dark:border-[var(--accent-soft-border-dark)] rounded-xl px-4 py-3 flex flex-wrap items-baseline justify-between gap-2">
                        <div className="space-y-0.5">
                          <h3 className="text-sm sm:text-base font-bold text-[var(--accent)]">
                            PHẦN {sec.roman}. {meta.title}
                          </h3>
                          <p className="text-xs text-[var(--muted)]">{meta.hint}</p>
                        </div>
                        <span className="text-xs font-semibold text-[var(--accent)] tabular-nums shrink-0">
                          {rangeLabel} · Đã làm {doneInSec}/{sec.items.length}
                        </span>
                      </div>

                      <div className="space-y-4">
                        {sec.items.map(({ q, idx }) => {
                          const canonIdx = shuffledView.plan.questionOrder[idx] ?? idx;
                          const attKey = `${currentAttemptNumber}:${canonIdx}`;
                          const att = attachmentsByKey[attKey] || null;
                          return (
                            <div
                              key={idx}
                              ref={(el) => {
                                takingQuestionRefs.current[idx] = el;
                              }}
                              className="scroll-mt-24 lg:scroll-mt-6"
                            >
                              <QuestionCard
                                question={q}
                                index={idx}
                                mode="take"
                                studentAnswer={answers[idx] || ''}
                                examFontSize={effectivePrefs.examFontSize}
                                mcColumns={effectivePrefs.mcColumns}
                                flagged={Boolean(flaggedMap[idx])}
                                onToggleFlag={() => toggleFlagQuestion(idx)}
                                onChange={(val) => {
                                  setAnswers((prev) => {
                                    const next = [...prev];
                                    next[idx] = val;
                                    return next;
                                  });
                                }}
                                attachment={q.type === 'tl' ? att : null}
                                attachmentBusy={q.type === 'tl' ? Boolean(attachmentBusyByKey[attKey]) : false}
                                attachmentError={q.type === 'tl' ? attachmentErrByKey[attKey] || '' : ''}
                                attachmentLocalOnly={att?.studentUid === 'local'}
                                onPrepareFilePicker={handlePrepareFilePicker}
                                onSubmitAttachment={
                                  q.type === 'tl'
                                    ? (payload) =>
                                        handleSubmitQuestionAttachment(
                                          canonIdx,
                                          idx + 1,
                                          currentAttemptNumber,
                                          payload,
                                        )
                                    : undefined
                                }
                                onRemoveAttachment={
                                  q.type === 'tl'
                                    ? () =>
                                        handleRemoveQuestionAttachment(
                                          canonIdx,
                                          idx + 1,
                                          currentAttemptNumber,
                                        )
                                    : undefined
                                }
                                onNotify={onNotify}
                              />
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}

            <div className="no-print pt-2 pb-8 flex flex-wrap items-center justify-between gap-4">
              <span className="text-sm text-[var(--muted)] tabular-nums">
                Đã trả lời {answeredCount} / {activeExam.qs.length} câu hỏi
                {flaggedCount > 0 ? ` · ${flaggedCount} câu đánh dấu xem lại` : ''}
              </span>
              <button
                type="button"
                disabled={submitting}
                onClick={handleSubmitAction}
                className={`inline-flex items-center gap-2 px-6 py-3 rounded-lg text-sm font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                  confirmSubmit
                    ? 'bg-[var(--chalk)] text-[#17231e] hover:brightness-95'
                    : 'bg-[var(--board)] text-white hover:bg-[var(--board-hover)]'
                }`}
              >
                <Send className="w-4 h-4" />
                <span>
                  {submitting
                    ? 'Đang nộp bài...'
                    : confirmSubmit
                      ? 'Bấm lần nữa để xác nhận nộp bài'
                      : 'Nộp bài'}
                </span>
              </button>
            </div>
          </div>

          {/* Desktop Persistent Visual Countdown & Question Navigator Sidebar */}
          <aside className="exam-countdown-aside no-print hidden lg:block lg:sticky lg:top-4">
            <LargeVisualCountdownCard
              {...sharedTimerProps}
              answeredFlags={answeredFlags}
              flaggedQuestions={flaggedFlags}
              activeQuestionIndex={isSingleLayout ? safeActiveIdx : null}
              onJumpToQuestion={handleJumpToTakingQuestion}
              onSubmitClick={handleSubmitAction}
              confirmSubmit={confirmSubmit}
              submitting={submitting}
            />
          </aside>
        </div>
      </div>
    );
  }

  // Submitted / Graded Review screen
  const resultOpts = resolveExamResultOptions(activeExam, {
    defaultRequireLogin: mode === 'online',
  });
  const isStudentLoggedIn = mode === 'portable' || Boolean(user || classroomSession);
  const hasAnswerKeys = Boolean(activeExam.ans && activeExam.ans.length > 0);
  const anyResultAllowed = hasAnyStudentResult(resultOpts) && hasAnswerKeys;
  const blockedByLogin = Boolean(
    mode === 'online' && anyResultAllowed && resultOpts.requireLoginForResults && !isStudentLoggedIn,
  );
  const canViewResults = Boolean(anyResultAllowed && !blockedByLogin && submittedRecord);

  const attemptHistory = submittedRecord?.attempts || [];
  const totalAttemptCount = submittedRecord?.attemptCount || attemptHistory.length || 1;
  const effectiveSelectedAttemptNumber = selectedReviewAttemptNumber ?? totalAttemptCount;
  const reviewedAttempt =
    attemptHistory.find((a) => a.attemptNumber === effectiveSelectedAttemptNumber) ||
    attemptHistory[attemptHistory.length - 1] ||
    null;
  const reviewedCanonicalAnswers =
    reviewedAttempt?.answers || submittedRecord?.answers || [];

  const displayedSubmittedAnswers = submittedRecord
    ? mapCanonicalAnswersToShuffled(reviewedCanonicalAnswers, activeExam.qs, shuffledView.plan)
    : [];

  const finalScore =
    canViewResults && resultOpts.showScore && submittedRecord
      ? calculateExamScore(activeExam.qs, activeExam.ans, reviewedCanonicalAnswers)
      : null;

  const canonicalToDisplayNumber = new Map<number, number>();
  shuffledView.plan.questionOrder.forEach((canonIdx, displayIdx) => {
    canonicalToDisplayNumber.set(canonIdx, displayIdx + 1);
  });

  const performanceFeedback = analyzeStudentPerformance({
    questions: activeExam.qs,
    answerKey: activeExam.ans || [],
    selectedAnswers: reviewedCanonicalAnswers,
    attemptHistory,
    selectedAttemptNumber: effectiveSelectedAttemptNumber,
    canonicalToDisplayNumber,
    showScore: canViewResults && resultOpts.showScore,
    showCorrectWrong: canViewResults && resultOpts.showCorrectWrong,
  });

  const examMaxAttempts = effectiveMaxAttempts;
  const isExamLocked = mode === 'online' && Boolean(onlineExam?.locked);
  const canRetakeNow =
    isOwnerPreview ||
    (!isExamLocked &&
      (examMaxAttempts === 0 || totalAttemptCount < examMaxAttempts) &&
      totalAttemptCount < FIELD_LIMITS.MAX_ATTEMPTS_MAX);

  const questionSummaries =
    canViewResults && submittedRecord
      ? shuffledView.qs.map((q, idx) => {
          const [earned, maxPts] = gradeQuestionPart(
            q,
            shuffledView.ans[idx] || '',
            displayedSubmittedAnswers[idx] || '',
          );
          const isFullCredit = maxPts > 0 && earned === maxPts;
          const sol = shuffledView.sols[idx] || '';
          return {
            q,
            idx,
            earned,
            maxPts,
            isFullCredit,
            sol,
            hasSol: Boolean(sol.trim()),
          };
        })
      : [];

  const gradableSummaries = questionSummaries.filter((item) => item.maxPts > 0);
  const correctCount = gradableSummaries.filter((item) => item.isFullCredit).length;
  const wrongCount = gradableSummaries.length - correctCount;
  const availableSolutionCount = questionSummaries.filter((item) => item.hasSol).length;
  const canShowAnyDetails = Boolean(
    canViewResults &&
      (resultOpts.showCorrectWrong || resultOpts.showAnswerKey || resultOpts.showSolutions),
  );
  const effectiveViewMode: 'score_only' | 'details' = !canShowAnyDetails
    ? 'score_only'
    : !resultOpts.showScore
      ? 'details'
      : studentViewMode;

  const filteredQuestions = questionSummaries.filter((item) => {
    if (!resultOpts.showCorrectWrong || reviewFilter === 'all') return true;
    if (reviewFilter === 'correct') return item.maxPts > 0 && item.isFullCredit;
    return item.maxPts > 0 && !item.isFullCredit;
  });

  const unlockedFeaturesList = [
    resultOpts.showScore ? 'Điểm số (/10)' : '',
    resultOpts.showCorrectWrong ? 'Các câu đúng / sai' : '',
    resultOpts.showAnswerKey ? 'Đáp án đúng từng câu' : '',
    resultOpts.showSolutions ? 'Lời giải chi tiết' : '',
    safeSolutionVideoUrl ? 'Video bài giải' : '',
  ].filter(Boolean);

  const congratulationSubtitle =
    finalScore !== null
      ? finalScore >= 9
        ? 'Xuất sắc! Chúc mừng em đã đạt kết quả tuyệt vời!'
        : finalScore >= 8
          ? 'Chúc mừng em đã hoàn thành xuất sắc bài thi!'
          : finalScore >= 5
            ? 'Chúc mừng em đã hoàn thành bài thi!'
            : 'Em đã hoàn thành bài thi. Cố gắng hơn ở lần sau nhé!'
      : 'Chúc mừng em đã hoàn thành và nộp bài thi thành công!';

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <FireworksCelebration triggerKey={celebrationKey} score={celebrationScore} />

      <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 sm:p-8 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-2xl font-bold text-[#17231e] dark:text-[#e6eee9]">
              Đã hoàn thành bài thi
            </h2>
            <p className="text-sm font-semibold text-[#14503c] dark:text-[#8fd3b6]">
              {congratulationSubtitle}
            </p>
            <p className="text-sm text-[#546960] dark:text-[#98aea3]">
              {[
                submittedRecord?.studentName,
                submittedRecord?.studentClass ? `Lớp ${submittedRecord.studentClass}` : '',
                activeExam.name,
                `Lần làm thứ ${effectiveSelectedAttemptNumber}${totalAttemptCount > 1 ? ` / ${totalAttemptCount}` : ''}`,
                shuffledView.plan.isShuffled ? `Mã đề ${shuffledView.plan.variantCode}` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                unlockCelebrationAudio();
                triggerCelebration(finalScore);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#f2c14e] bg-[#fff9eb] hover:bg-[#fef2cf] dark:bg-[#2a2414] dark:border-[#b88c24] dark:hover:bg-[#382f18] text-[#8a6108] dark:text-[#f7d277] text-xs font-semibold transition-colors cursor-pointer"
              title="Phát lại hiệu ứng pháo hoa và âm thanh chúc mừng"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Pháo hoa</span>
            </button>
            <button
              type="button"
              onClick={toggleCelebrationSound}
              aria-label={soundMuted ? 'Bật âm thanh chúc mừng' : 'Tắt âm thanh chúc mừng'}
              title={soundMuted ? 'Bật âm thanh chúc mừng' : 'Tắt âm thanh chúc mừng'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                soundMuted
                  ? 'border-[#cdd9d2] dark:border-[#34463d] text-[#546960] dark:text-[#98aea3] hover:border-[#14503c]'
                  : 'border-[#14503c]/40 dark:border-[#8fd3b6]/40 bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
              }`}
            >
              {soundMuted ? (
                <VolumeX className="w-3.5 h-3.5" />
              ) : (
                <Volume2 className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">{soundMuted ? 'Đã tắt tiếng' : 'Âm thanh'}</span>
            </button>
          </div>
        </div>

        {!anyResultAllowed ? (
          <p className="text-sm text-[#17231e] dark:text-[#e6eee9]">
            Bài làm đã được ghi nhận. Giáo viên sẽ công bố điểm sau khi tổng hợp.
          </p>
        ) : blockedByLogin ? (
          <div className="rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 p-4 sm:p-5 space-y-3">
            <div className="flex items-start gap-2.5 text-amber-950 dark:text-amber-200">
              <Lock className="w-5 h-5 shrink-0 mt-0.5" />
              <div className="space-y-1 text-sm">
                <p className="font-bold">Đăng nhập để mở xem kết quả bài làm</p>
                <p className="text-xs sm:text-sm opacity-90">
                  Giáo viên cài đặt chỉ hiển thị{' '}
                  <strong>{unlockedFeaturesList.join(', ')}</strong> khi học sinh đã đăng nhập.
                  Hãy đăng nhập bằng <strong>Mã lớp</strong> hoặc tài khoản <strong>Google</strong> ngay bên dưới để xem kết quả.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              {onGoToClassroomLogin && (
                <button
                  type="button"
                  onClick={onGoToClassroomLogin}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#f2c14e] hover:bg-[#e5b33d] text-[#17231e] text-xs sm:text-sm font-bold transition-colors cursor-pointer"
                >
                  <Hash className="w-4 h-4" />
                  <span>Vào lớp bằng mã lớp</span>
                </button>
              )}
              <button
                type="button"
                onClick={onSignIn}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                <span>Đăng nhập Google</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {finalScore !== null && (
              <div className="pt-1 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <div className="text-xs text-[#546960] dark:text-[#98aea3]">Điểm số của em</div>
                  <div className="text-4xl font-bold font-mono tabular-nums text-[#14503c] dark:text-[#8fd3b6] mt-1">
                    {finalScore.toFixed(2)} / 10
                  </div>
                </div>
                {resultOpts.showCorrectWrong && gradableSummaries.length > 0 && (
                  <div className="flex flex-wrap items-center gap-4 text-sm tabular-nums">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[#0f6b4b] dark:text-[#7ee0b8]">
                      <CheckCircle2 className="w-4 h-4" />
                      Đúng trọn điểm: {correctCount}/{gradableSummaries.length}
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[#b42318] dark:text-[#fda29b]">
                      <XCircle className="w-4 h-4" />
                      Chưa trọn điểm: {wrongCount}/{gradableSummaries.length}
                    </span>
                  </div>
                )}
              </div>
            )}

            {!canShowAnyDetails && resultOpts.showScore && (
              <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                Giáo viên đang bật chế độ <strong>Chỉ biết điểm</strong> (ẩn chi tiết các câu đúng/sai, đáp án và lời giải).
              </p>
            )}
          </div>
        )}

        {submittedRecord?.syncStatus === 'syncing' && (
          <div className="inline-flex items-center gap-2 text-xs font-medium text-[#14503c] dark:text-[#8fd3b6]">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Đang lưu điểm và bài làm về bảng thống kê của giáo viên...</span>
          </div>
        )}

        {submittedRecord?.syncStatus === 'synced' && submittedRecord.syncedToTeacher && (
          <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0f6b4b] dark:text-[#7ee0b8]">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              Đã lưu điểm thành công về bảng thống kê của giáo viên
              {submittedRecord.syncMs ? ` (${(submittedRecord.syncMs / 1000).toFixed(2)}s)` : ''}.
            </span>
          </p>
        )}

        {submittedRecord?.antiCheatReport &&
          (submittedRecord.antiCheatReport.autoSubmitted ||
            submittedRecord.antiCheatReport.violationCount > 0) && (
            <div className="rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] bg-[#fef2f2] dark:bg-[#2a1716] px-3.5 py-2.5 text-xs text-[#912018] dark:text-[#fda29b] flex items-start gap-2 tabular-nums">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {submittedRecord.antiCheatReport.autoSubmitted
                  ? `Bài thi đã được hệ thống tự động thu do đạt giới hạn ${submittedRecord.antiCheatReport.violationCount} lần vi phạm quy chế`
                  : `Hệ thống giám sát ghi nhận ${submittedRecord.antiCheatReport.violationCount} lần vi phạm quy chế`}
                {submittedRecord.antiCheatReport.screenshotAttempts > 0
                  ? ` (${submittedRecord.antiCheatReport.screenshotAttempts} thao tác chụp màn hình)`
                  : ''}
                . Thông tin đã được gửi kèm bài làm tới giáo viên.
              </span>
            </div>
          )}

        {submittedRecord?.syncStatus === 'error' && (
          <div className="rounded-lg border border-[#f04438]/40 bg-[#fef3f2] dark:bg-[#2b1414] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs text-[#912018] dark:text-[#fda29b]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{submittedRecord.syncError || 'Chưa gửi được điểm về máy chủ (bài làm vẫn được giữ an toàn trên máy).'}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                if (!activeExam || !submittedRecord) return;
                unlockCelebrationAudio();
                void syncSubmissionToCloud(
                  activeExam.code,
                  submittedRecord.studentName,
                  submittedRecord.studentClass,
                  submittedRecord.answers,
                  isOwnerPreview,
                  finalScore,
                  finalScore,
                  effectiveMaxAttempts,
                  submittedRecord.antiCheatReport,
                );
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#b42318] hover:bg-[#912018] text-white font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Lưu điểm lại ngay</span>
            </button>
          </div>
        )}

        <div className="pt-2 flex flex-wrap items-center gap-2.5">
          {canRetakeNow && (
            <button
              type="button"
              onClick={handleStartRetake}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              <Repeat className="w-4 h-4" />
              <span>
                {isOwnerPreview
                  ? `Làm thử lần ${totalAttemptCount + 1} (giáo viên)`
                  : `Làm lại bài thi (Lần ${totalAttemptCount + 1})`}
              </span>
            </button>
          )}
          {mode === 'online' && !isOwnerPreview && !canRetakeNow && (
            <button
              type="button"
              disabled={recheckingRetake}
              onClick={() => void handleRecheckRetakeEligibility()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#dfeee6] dark:hover:bg-[#1c3d30] disabled:opacity-60 text-sm font-semibold transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${recheckingRetake ? 'animate-spin' : ''}`} />
              <span>
                {recheckingRetake ? 'Đang kiểm tra...' : 'Kiểm tra lại quyền làm bài'}
              </span>
            </button>
          )}
          {mode === 'portable' && (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  if (!confirmPortableReset) {
                    setConfirmPortableReset(true);
                    return;
                  }
                  handleResetPortableExam();
                }}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border text-sm font-semibold transition-colors cursor-pointer ${
                  confirmPortableReset
                    ? 'border-[#b42318] bg-[#b42318] text-white'
                    : 'border-[#cdd9d2] dark:border-[#34463d] text-[#17231e] dark:text-[#e6eee9] hover:border-[#b42318] hover:text-[#b42318]'
                }`}
              >
                <RotateCcw className="w-4 h-4" />
                <span>{confirmPortableReset ? 'Bấm xác nhận xóa & làm lại' : 'Xóa kết quả & Làm lại từ đầu'}</span>
              </button>
              {confirmPortableReset && (
                <button
                  type="button"
                  onClick={() => setConfirmPortableReset(false)}
                  className="px-2.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#546960] dark:text-[#98aea3] cursor-pointer"
                >
                  Hủy
                </button>
              )}
            </div>
          )}
          {classroomSession && onBackToClassroom && (
            <button
              type="button"
              onClick={onBackToClassroom}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Quay lại lớp {classroomSession.classroom.code}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setPrintOpen(true)}
            title="Xuất định dạng trang giấy A4 để in hoặc lưu file PDF"
            className="no-print inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>In đề / Xuất PDF</span>
          </button>
          {isOwnerPreview && (
            <button
              type="button"
              onClick={() => {
                setAnswers(activeExam.qs.map(() => ''));
                setConfirmSubmit(false);
                setReviewFilter('all');
                setStudentViewMode('details');
                setCelebrationKey(0);
                setPreviewShuffleNonce((n) => n + 1);
                stopCelebrationSound();
                setStage('entry');
              }}
              className="px-4 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors cursor-pointer"
            >
              Về màn hình vào thi
            </button>
          )}
        </div>
      </div>

      {!blockedByLogin && submittedRecord && (
        <StudentFeedbackPanel
          feedback={performanceFeedback}
          maxAttempts={examMaxAttempts}
          attemptCount={totalAttemptCount}
          canRetake={canRetakeNow}
          isLocked={isExamLocked}
          showScore={canViewResults && resultOpts.showScore}
          onSelectAttempt={(num) => {
            setSelectedReviewAttemptNumber(num);
            setReviewFilter('all');
          }}
          onStartRetake={handleStartRetake}
          onJumpToWrongQuestions={
            canShowAnyDetails && resultOpts.showCorrectWrong
              ? () => {
                  setStudentViewMode('details');
                  setReviewFilter('wrong');
                  window.setTimeout(() => {
                    reviewSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }, 50);
                }
              : undefined
          }
        />
      )}

      {safeSolutionVideoUrl && !blockedByLogin && (
        <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 sm:p-6 flex flex-col sm:flex-row items-center justify-between gap-5">
          <div className="min-w-0 flex-1 space-y-3 w-full">
            <div className="flex items-center gap-2">
              <div className="w-9 h-9 rounded-lg bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6] flex items-center justify-center shrink-0">
                <Video className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
                  Video bài giải chi tiết
                </h3>
                <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                  Xem hướng dẫn giải đề từ giáo viên hoặc dùng điện thoại quét mã QR bên cạnh.
                </p>
              </div>
            </div>

            <p className="text-xs font-mono text-[#546960] dark:text-[#98aea3] break-all line-clamp-2">
              {safeSolutionVideoUrl}
            </p>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <a
                href={safeSolutionVideoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-sm font-semibold transition-colors whitespace-nowrap"
              >
                <ExternalLink className="w-4 h-4" />
                <span>Xem video bài giải</span>
              </a>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(safeSolutionVideoUrl);
                    setCopiedVideoLink(true);
                    onNotify('Đã sao chép link video bài giải.');
                    window.setTimeout(() => setCopiedVideoLink(false), 1800);
                  } catch {
                    onNotify('Không sao chép được tự động.');
                  }
                }}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs sm:text-sm font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
              >
                {copiedVideoLink ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copiedVideoLink ? 'Đã chép link' : 'Sao chép link'}</span>
              </button>
              {solutionVideoQrUrl && (
                <button
                  type="button"
                  onClick={() => {
                    const a = document.createElement('a');
                    a.href = solutionVideoQrUrl;
                    a.download = `qr-video-giai-${slugifyFilename(activeExam.name || activeExam.code)}.png`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs sm:text-sm font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Tải mã QR</span>
                </button>
              )}
            </div>
          </div>

          <div className="shrink-0 flex flex-col items-center gap-1.5">
            {solutionVideoQrUrl ? (
              <img
                src={solutionVideoQrUrl}
                alt={`Mã QR video bài giải ${activeExam.name}`}
                className="w-36 h-36 rounded-xl border border-[#dde6e1] bg-white p-2"
              />
            ) : (
              <div className="w-36 h-36 rounded-xl border border-dashed border-[#cdd9d2] dark:border-[#34463d] flex items-center justify-center text-[#546960] dark:text-[#98aea3]">
                <QrCode className="w-8 h-8" />
              </div>
            )}
            <span className="text-[11px] font-medium text-[#546960] dark:text-[#98aea3]">
              Quét mã QR để xem video
            </span>
          </div>
        </div>
      )}

      {canShowAnyDetails && submittedRecord && (
        <div ref={reviewSectionRef} className="space-y-4">
          {/* Student Post-Submission Display Options Toolbar */}
          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
                Tùy chọn xem bài làm sau khi nộp
              </h3>
              {resultOpts.showScore && (
                <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#eef3f0] dark:bg-[#121a17]">
                  <button
                    type="button"
                    onClick={() => setStudentViewMode('score_only')}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      effectiveViewMode === 'score_only'
                        ? 'bg-white dark:bg-[#1d2b25] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                        : 'text-[#4a5d54] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                    }`}
                  >
                    Chỉ xem điểm
                  </button>
                  <button
                    type="button"
                    onClick={() => setStudentViewMode('details')}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      effectiveViewMode === 'details'
                        ? 'bg-white dark:bg-[#1d2b25] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                        : 'text-[#4a5d54] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                    }`}
                  >
                    Xem chi tiết từng câu
                  </button>
                </div>
              )}
            </div>

            {effectiveViewMode === 'details' && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#e5ede8] dark:border-[#26352e]">
                {resultOpts.showCorrectWrong && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setReviewFilter('all')}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
                        reviewFilter === 'all'
                          ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                          : 'border-[#cdd9d2] dark:border-[#34463d] text-[#4a5d54] dark:text-[#a2b5ab] hover:border-[#14503c]'
                      }`}
                    >
                      Tất cả ({activeExam.qs.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setReviewFilter('correct')}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
                        reviewFilter === 'correct'
                          ? 'border-[#0f6b4b] dark:border-[#7ee0b8] bg-[#edf6f1] dark:bg-[#142b22] text-[#0f6b4b] dark:text-[#7ee0b8]'
                          : 'border-[#cdd9d2] dark:border-[#34463d] text-[#4a5d54] dark:text-[#a2b5ab] hover:border-[#0f6b4b]'
                      }`}
                    >
                      Câu đúng ({correctCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setReviewFilter('wrong')}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
                        reviewFilter === 'wrong'
                          ? 'border-[#b42318] dark:border-[#fda29b] bg-[#fef3f2] dark:bg-[#2b1414] text-[#b42318] dark:text-[#fda29b]'
                          : 'border-[#cdd9d2] dark:border-[#34463d] text-[#4a5d54] dark:text-[#a2b5ab] hover:border-[#b42318]'
                      }`}
                    >
                      Câu sai ({wrongCount})
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  {resultOpts.showAnswerKey && (
                    <button
                      type="button"
                      onClick={() => setStudentShowAnswerKey((v) => !v)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                        studentShowAnswerKey
                          ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                          : 'border-[#cdd9d2] dark:border-[#34463d] text-[#4a5d54] dark:text-[#a2b5ab]'
                      }`}
                    >
                      {studentShowAnswerKey ? (
                        <Eye className="w-3.5 h-3.5" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5" />
                      )}
                      <span>{studentShowAnswerKey ? 'Đang hiện đáp án đúng' : 'Hiện đáp án đúng'}</span>
                    </button>
                  )}

                  {resultOpts.showSolutions && availableSolutionCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setStudentShowSolutions((v) => !v)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                        studentShowSolutions
                          ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026] text-[#14503c] dark:text-[#8fd3b6]'
                          : 'border-[#cdd9d2] dark:border-[#34463d] text-[#4a5d54] dark:text-[#a2b5ab]'
                      }`}
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>
                        {studentShowSolutions
                          ? `Đang hiện lời giải (${availableSolutionCount})`
                          : `Hiện lời giải (${availableSolutionCount})`}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {effectiveViewMode === 'details' && (
            filteredQuestions.length === 0 ? (
              <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 text-center text-sm text-[#546960] dark:text-[#98aea3]">
                {reviewFilter === 'wrong'
                  ? 'Tuyệt vời! Em không có câu nào làm sai.'
                  : 'Không có câu hỏi nào khớp với bộ lọc đang chọn.'}
              </div>
            ) : (
              (() => {
                const activeTypes = (['mc', 'tf', 'sa', 'tl'] as const).filter((type) =>
                  shuffledView.qs.some((q) => q.type === type),
                );
                const romanByType: Record<string, string> = {};
                activeTypes.forEach((type, i) => {
                  romanByType[type] = ROMAN_NUMERALS[i] || String(i + 1);
                });

                const grouped: Array<{
                  type: 'mc' | 'tf' | 'sa' | 'tl';
                  items: typeof filteredQuestions;
                }> = [];
                for (const type of activeTypes) {
                  const items = filteredQuestions.filter((entry) => entry.q.type === type);
                  if (items.length > 0) grouped.push({ type, items });
                }

                return (
                  <div className="space-y-6">
                    {grouped.map((sec) => (
                      <section key={sec.type} className="space-y-3.5">
                        <div className="bg-[var(--accent-soft)] dark:bg-[var(--accent-soft-dark)] border border-[var(--accent-soft-border)] dark:border-[var(--accent-soft-border-dark)] rounded-xl px-4 py-2.5 flex flex-wrap items-baseline justify-between gap-2">
                          <h4 className="text-sm font-bold text-[var(--accent)]">
                            PHẦN {romanByType[sec.type]}. {SECTION_META[sec.type].title}
                          </h4>
                          <span className="text-xs font-semibold text-[var(--accent)] tabular-nums">
                            {sec.items.length} câu
                          </span>
                        </div>
                        <div className="space-y-4">
                          {sec.items.map(({ q, idx, sol }) => {
                            const canonIdx = shuffledView.plan.questionOrder[idx] ?? idx;
                            const att =
                              attachmentsByKey[`${effectiveSelectedAttemptNumber}:${canonIdx}`] || null;
                            return (
                              <QuestionCard
                                key={idx}
                                question={q}
                                index={idx}
                                mode="review"
                                answerKey={shuffledView.ans[idx] || ''}
                                studentAnswer={displayedSubmittedAnswers[idx] || ''}
                                showCorrectWrong={resultOpts.showCorrectWrong}
                                showAnswerKey={resultOpts.showAnswerKey && studentShowAnswerKey}
                                solution={sol}
                                showSolution={resultOpts.showSolutions && studentShowSolutions}
                                examFontSize={effectivePrefs.examFontSize}
                                mcColumns={effectivePrefs.mcColumns}
                                attachment={att}
                                onNotify={onNotify}
                              />
                            );
                          })}
                        </div>
                      </section>
                    ))}
                  </div>
                );
              })()
            )
          )}
        </div>
      )}
      <PrintableExamModal
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title={activeExam.name}
        school={activeExam.school}
        cls={activeExam.cls}
        code={shuffledView.plan.isShuffled ? shuffledView.plan.variantCode : activeExam.code}
        minutes={effectiveExamMinutes}
        questions={shuffledView.qs}
        answerKeys={
          canViewResults && resultOpts.showAnswerKey ? shuffledView.ans : []
        }
        solutions={
          canViewResults && resultOpts.showSolutions ? shuffledView.sols : []
        }
        solutionVideoUrl={!blockedByLogin ? safeSolutionVideoUrl : ''}
        studentAnswers={
          canViewResults && !blockedByLogin ? displayedSubmittedAnswers : undefined
        }
        studentName={submittedRecord?.studentName}
        studentClass={submittedRecord?.studentClass}
        score={finalScore}
        attemptLabel={`Lần làm thứ ${effectiveSelectedAttemptNumber}${
          totalAttemptCount > 1 ? ` / ${totalAttemptCount}` : ''
        }`}
        allowAnswers={Boolean(canViewResults && resultOpts.showAnswerKey)}
        allowSolutions={Boolean(canViewResults && resultOpts.showSolutions)}
        allowCorrectWrong={Boolean(canViewResults && resultOpts.showCorrectWrong)}
        defaultMode={
          canViewResults && !blockedByLogin ? 'student_graded' : 'exam_only'
        }
      />
    </div>
  );
}
