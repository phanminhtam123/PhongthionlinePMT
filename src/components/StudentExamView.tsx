import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Hash,
  Loader2,
  Lock,
  LogIn,
  QrCode,
  RefreshCw,
  Send,
  Shuffle,
  Sparkles,
  Video,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  describeExamResultOptions,
  formatExamMinutes,
  getSafeSolutionVideoUrl,
  hasAnyStudentResult,
  normalizeExamMinutes,
  resolveExamResultOptions,
  type ClassroomStudentSession,
  type PortableExamPayload,
  type PublishedExam,
  type SubmissionRecord,
} from '../types/exam';
import {
  fetchMyStudentRegistration,
  fetchMySubmission,
  fetchPublishedExam,
  formatFirestoreErrorForUser,
  submitExamAnswers,
} from '../lib/firebase';
import { slugifyFilename } from '../lib/webExport';
import { calculateExamScore, gradeQuestionPart } from '../lib/mathParser';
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
import { FireworksCelebration } from './FireworksCelebration';
import { QuestionCard } from './QuestionCard';

interface StudentExamViewProps {
  mode: 'online' | 'portable';
  examCode?: string;
  portableExam?: PortableExamPayload | null;
  user: User | null;
  classroomSession?: ClassroomStudentSession | null;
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
  user,
  classroomSession = null,
  onSignIn,
  onGoToClassroomLogin,
  onBackToClassroom,
  onNotify,
}: StudentExamViewProps) {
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
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submittedRecord, setSubmittedRecord] = useState<{
    studentName: string;
    studentClass: string;
    answers: string[];
    syncedToTeacher: boolean;
    syncStatus: 'idle' | 'syncing' | 'synced' | 'error';
    syncError?: string;
    syncMs?: number;
  } | null>(null);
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
  const fallbackShuffleSeedRef = useRef<string>(Math.random().toString(36).slice(2, 10));

  const answersRef = useRef<string[]>([]);
  answersRef.current = answers;
  const stageRef = useRef<Stage>(stage);
  stageRef.current = stage;
  const submittedRef = useRef(submittedRecord);
  submittedRef.current = submittedRecord;
  const syncingRef = useRef(false);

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
    };
  }, []);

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

  const studentShuffleSeed = useMemo(() => {
    if (!activeExam) return '';
    const nonceSuffix = isOwnerPreview && previewShuffleNonce > 0 ? `::p${previewShuffleNonce}` : '';
    if (activeStudentUid) {
      return `${activeExam.code}::${activeStudentUid}${nonceSuffix}`;
    }
    const seedStorageKey = `math_exam_shuffle_seed_${mode}_${activeExam.code}`;
    try {
      const existing = localStorage.getItem(seedStorageKey);
      if (existing) return `${activeExam.code}::${existing}${nonceSuffix}`;
      const generated = fallbackShuffleSeedRef.current;
      localStorage.setItem(seedStorageKey, generated);
      return `${activeExam.code}::${generated}${nonceSuffix}`;
    } catch {
      return `${activeExam.code}::${fallbackShuffleSeedRef.current}${nonceSuffix}`;
    }
  }, [activeExam?.code, activeStudentUid, isOwnerPreview, mode, previewShuffleNonce]);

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
              syncedToTeacher: false,
              syncStatus: 'syncing',
            },
      );

      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await submitExamAnswers(
            targetExamCode,
            recordName,
            recordClass,
            recordAnswers,
            ownerPreviewFlag,
            classroomSession,
          );
          const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
          try {
            localStorage.removeItem(`math_exam_pending_sub_${targetExamCode}`);
          } catch {
            // ignore storage errors
          }
          setSubmittedRecord((prev) =>
            prev
              ? {
                  ...prev,
                  syncedToTeacher: true,
                  syncStatus: 'synced',
                  syncError: undefined,
                  syncMs: elapsedMs,
                }
              : prev,
          );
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
    setSubmittedRecord(null);
    setReviewFilter('all');
    setStudentViewMode('details');
    setCelebrationKey(0);
    setCelebrationScore(null);

    if (mode === 'portable') {
      if (!portableExam) {
        setStage('not_found');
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
            setSubmittedRecord({
              studentName: String(parsed.studentName || 'Học sinh'),
              studentClass: String(parsed.studentClass || ''),
              answers: parsed.answers,
              syncedToTeacher: false,
              syncStatus: 'idle',
            });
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

    // Fetch exam (bypass cache so lock/unlock updates apply immediately) and prior submission in parallel!
    const examPromise = fetchPublishedExam(cleanCode, { forceFresh: true });
    const subPromise = initialUid
      ? fetchMySubmission(cleanCode, initialUid).catch(() => null)
      : Promise.resolve<SubmissionRecord | null>(null);

    Promise.all([examPromise, subPromise])
      .then(([exam, prevSub]) => {
        if (cancelled) return;
        if (!exam) {
          setOnlineExam(null);
          setStage('not_found');
          return;
        }
        setOnlineExam(exam);
        setStudentClass((prev) => prev || exam.cls || '');
        setAnswers(exam.qs.map(() => ''));

        if (prevSub && exam.ownerId !== user?.uid) {
          setSubmittedRecord({
            studentName: prevSub.studentName,
            studentClass: prevSub.studentClass,
            answers: prevSub.answers,
            syncedToTeacher: true,
            syncStatus: 'synced',
          });
          setStage('submitted');
          return;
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
  }, [mode, examCode, portableExam]);

  // Effect 2: React smoothly when student logs in AFTER the exam is already loaded —
  // never flashes loading or loses answers; auto-syncs an un-synced submission if student just logged in on the result screen!
  useEffect(() => {
    if (mode !== 'online' || !onlineExam || !activeStudentUid) return;
    const ownerPreview = Boolean(user && onlineExam.ownerId === user.uid);

    if (
      stageRef.current === 'submitted' &&
      submittedRef.current &&
      !submittedRef.current.syncedToTeacher &&
      submittedRef.current.syncStatus !== 'syncing'
    ) {
      const rec = submittedRef.current;
      void syncSubmissionToCloud(
        onlineExam.code,
        rec.studentName || classroomSession?.member.fullName || user?.displayName || 'Học sinh',
        rec.studentClass || classroomSession?.classroom.grade || classroomSession?.classroom.name || '',
        rec.answers,
        ownerPreview,
      );
      return;
    }

    if (stageRef.current !== 'entry' || ownerPreview) return;

    let cancelled = false;
    fetchMySubmission(onlineExam.code, activeStudentUid)
      .then((prev) => {
        if (cancelled || !prev || stageRef.current !== 'entry') return;
        setSubmittedRecord({
          studentName: prev.studentName,
          studentClass: prev.studentClass,
          answers: prev.answers,
          syncedToTeacher: true,
          syncStatus: 'synced',
        });
        setStage('submitted');
      })
      .catch(() => {
        // ignore if no prior submission
      });

    return () => {
      cancelled = true;
    };
  }, [mode, onlineExam?.code, onlineExam?.ownerId, activeStudentUid, user?.uid, classroomSession, syncSubmissionToCloud]);

  const storageKey = activeExam ? `math_exam_end_${mode}_${activeExam.code}` : '';

  const finishExam = async (autoTimeUp = false) => {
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

    try {
      if (storageKey) localStorage.removeItem(storageKey);
    } catch {
      // ignore storage restrictions
    }

    const record = {
      studentName: resolvedName,
      studentClass: resolvedClass,
      answers: canonicalAns,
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
            savedAt: Date.now(),
          }),
        );
      } catch {
        // ignore storage restrictions
      }
    } else if (mode === 'portable') {
      try {
        const key = `math_exam_portable_done_${window.location.hash.slice(0, 64)}`;
        sessionStorage.setItem(key, JSON.stringify(record));
      } catch {
        // ignore storage restrictions
      }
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
    const revealedScore = canRevealScoreNow
      ? calculateExamScore(activeExam.qs, activeExam.ans, canonicalAns)
      : null;

    // Show score & review instantaneously (<10ms) with celebratory fireworks + sound while saving to Firestore in parallel!
    setSubmittedRecord(record);
    setStage('submitted');
    setSubmitting(false);
    triggerCelebration(revealedScore);

    if (autoTimeUp) {
      onNotify('Đã hết thời gian làm bài. Hệ thống đã tự động nộp bài.');
    }

    if (canSyncNow) {
      void syncSubmissionToCloud(
        activeExam.code,
        resolvedName,
        resolvedClass,
        canonicalAns,
        isOwnerPreview,
      );
    }
  };

  // Countdown timer when taking exam (disabled when minutes === 0: untimed / free mode)
  useEffect(() => {
    if (stage !== 'taking' || !activeExam) return;
    const durationMins = normalizeExamMinutes(activeExam.minutes);
    if (durationMins === 0) {
      setSecondsLeft(0);
      try {
        if (storageKey) localStorage.removeItem(storageKey);
      } catch {
        // ignore
      }
      return;
    }

    let endAt = Date.now() + durationMins * 60000;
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

    const tick = () => {
      const s = Math.max(0, Math.round((endAt - Date.now()) / 1000));
      setSecondsLeft(s);
      if (s === 0) {
        clearInterval(iv);
        finishExam(true);
      }
    };
    const iv = setInterval(tick, 1000);
    tick();
    return () => clearInterval(iv);
  }, [stage, activeExam?.code, activeExam?.minutes]);

  const answeredCount = useMemo(
    () =>
      answers.filter((a) => {
        const clean = String(a || '').replace(/-/g, '').trim();
        return clean.length > 0;
      }).length,
    [answers],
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
          <h2 className="text-2xl font-bold text-[#17231e] dark:text-[#e6eee9]">
            {activeExam.name}
          </h2>
          <p className="text-sm text-[#546960] dark:text-[#98aea3] tabular-nums">
            {[
              activeExam.school,
              activeExam.cls ? `Lớp ${activeExam.cls}` : '',
              normalizeExamMinutes(activeExam.minutes) > 0
                ? `Thời gian ${normalizeExamMinutes(activeExam.minutes)} phút`
                : formatExamMinutes(0, true),
              `${activeExam.qs.length} câu hỏi`,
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

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => {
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
              unlockCelebrationAudio();
              setStage('taking');
            }}
            className="px-6 py-2.5 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] transition-colors cursor-pointer"
          >
            {needsLoginToSubmit && activeExam.show
              ? 'Làm thử tại máy (không gửi điểm)'
              : 'Bắt đầu làm bài'}
          </button>
        </div>
      </div>
    );
  }

  if (stage === 'taking') {
    const isUntimed = normalizeExamMinutes(activeExam.minutes) === 0;
    const mins = Math.floor(secondsLeft / 60);
    const secs = String(secondsLeft % 60).padStart(2, '0');
    const isUrgent = !isUntimed && secondsLeft <= 120;

    return (
      <div className="max-w-4xl mx-auto space-y-5">
        {/* Compact sticky bar obeying 15% mobile sticky height cap */}
        <div className="sticky top-0 z-20 bg-[#f3f6f4]/95 dark:bg-[#101714]/95 backdrop-blur-xs border-b border-[#cdd9d2] dark:border-[#34463d] py-3 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold truncate">{activeExam.name}</h2>
            <p className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
              Đã làm {answeredCount}/{shuffledView.qs.length} câu
              {shuffledView.plan.isShuffled ? ` · Mã đề ${shuffledView.plan.variantCode}` : ''}
            </p>
          </div>
          <div
            className={`inline-flex items-center gap-1.5 font-mono text-sm sm:text-base font-bold tabular-nums shrink-0 ${
              isUrgent
                ? 'text-[#b42318] dark:text-[#fda29b]'
                : 'text-[#14503c] dark:text-[#8fd3b6]'
            }`}
          >
            <Clock className="w-4 h-4" />
            <span>{isUntimed ? 'Làm tự do' : `${mins}:${secs}`}</span>
          </div>
        </div>

        <div className="space-y-6">
          {(() => {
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

            return sections.map((sec) => {
              const meta = SECTION_META[sec.type];
              const doneInSec = sec.items.filter((it) => isAnswerFilled(answers[it.idx])).length;
              const firstNum = sec.items[0].idx + 1;
              const lastNum = sec.items[sec.items.length - 1].idx + 1;
              const rangeLabel =
                firstNum === lastNum ? `Câu ${firstNum}` : `Câu ${firstNum} – ${lastNum}`;

              return (
                <section key={sec.type} className="space-y-3.5">
                  <div className="bg-[#edf6f1] dark:bg-[#142b22] border-l-4 border-[#14503c] dark:border-[#8fd3b6] rounded-r-xl px-4 py-3 flex flex-wrap items-baseline justify-between gap-2">
                    <div className="space-y-0.5">
                      <h3 className="text-sm sm:text-base font-bold text-[#14503c] dark:text-[#8fd3b6]">
                        PHẦN {sec.roman}. {meta.title}
                      </h3>
                      <p className="text-xs text-[#4a5d54] dark:text-[#98aea3]">{meta.hint}</p>
                    </div>
                    <span className="text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] tabular-nums shrink-0">
                      {rangeLabel} · Đã làm {doneInSec}/{sec.items.length}
                    </span>
                  </div>

                  <div className="space-y-4">
                    {sec.items.map(({ q, idx }) => (
                      <QuestionCard
                        key={idx}
                        question={q}
                        index={idx}
                        mode="take"
                        studentAnswer={answers[idx] || ''}
                        onChange={(val) => {
                          setAnswers((prev) => {
                            const next = [...prev];
                            next[idx] = val;
                            return next;
                          });
                        }}
                      />
                    ))}
                  </div>
                </section>
              );
            });
          })()}
        </div>

        <div className="pt-2 pb-8 flex flex-wrap items-center justify-between gap-4">
          <span className="text-sm text-[#546960] dark:text-[#98aea3] tabular-nums">
            Đã trả lời {answeredCount} / {activeExam.qs.length} câu hỏi
          </span>
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              unlockCelebrationAudio();
              if (confirmSubmit) {
                finishExam(false);
              } else {
                setConfirmSubmit(true);
              }
            }}
            className={`inline-flex items-center gap-2 px-6 py-3 rounded-lg text-sm font-semibold transition-colors ${
              confirmSubmit
                ? 'bg-[#f2c14e] text-[#17231e] hover:bg-[#e5b33d]'
                : 'bg-[#14503c] text-white hover:bg-[#0f3f2f]'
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

  const displayedSubmittedAnswers = submittedRecord
    ? mapCanonicalAnswersToShuffled(submittedRecord.answers, activeExam.qs, shuffledView.plan)
    : [];

  const finalScore =
    canViewResults && resultOpts.showScore && submittedRecord
      ? calculateExamScore(activeExam.qs, activeExam.ans, submittedRecord.answers)
      : null;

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
          {classroomSession && onBackToClassroom && (
            <button
              type="button"
              onClick={onBackToClassroom}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Quay lại lớp {classroomSession.classroom.code}</span>
            </button>
          )}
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
              Làm thử lại (chế độ giáo viên)
            </button>
          )}
        </div>
      </div>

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
        <div className="space-y-4">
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
                        <div className="bg-[#edf6f1] dark:bg-[#142b22] border-l-4 border-[#14503c] dark:border-[#8fd3b6] rounded-r-xl px-4 py-2.5 flex flex-wrap items-baseline justify-between gap-2">
                          <h4 className="text-sm font-bold text-[#14503c] dark:text-[#8fd3b6]">
                            PHẦN {romanByType[sec.type]}. {SECTION_META[sec.type].title}
                          </h4>
                          <span className="text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] tabular-nums">
                            {sec.items.length} câu
                          </span>
                        </div>
                        <div className="space-y-4">
                          {sec.items.map(({ q, idx, sol }) => (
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
                            />
                          ))}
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
    </div>
  );
}
