import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Clock, Hash, LogIn, Send } from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  formatExamMinutes,
  normalizeExamMinutes,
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
import { calculateExamScore } from '../lib/mathParser';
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
  } | null>(null);

  const answersRef = useRef<string[]>([]);
  answersRef.current = answers;

  const activeExam = mode === 'portable' ? portableExam : onlineExam;
  const activeStudentUid = user?.uid || classroomSession?.member.authKey || '';
  const isOwnerPreview = Boolean(
    mode === 'online' && onlineExam && user && onlineExam.ownerId === user.uid,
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

  // Load exam (online or portable)
  useEffect(() => {
    let cancelled = false;
    setConfirmSubmit(false);
    setSubmittedRecord(null);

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
    fetchPublishedExam(examCode)
      .then(async (exam) => {
        if (cancelled) return;
        if (!exam) {
          setOnlineExam(null);
          setStage('not_found');
          return;
        }
        setOnlineExam(exam);
        setStudentClass((prev) => prev || exam.cls || '');
        setAnswers(exam.qs.map(() => ''));

        if (activeStudentUid && exam.ownerId !== user?.uid) {
          try {
            const prev: SubmissionRecord | null = await fetchMySubmission(exam.code, activeStudentUid);
            if (!cancelled && prev) {
              setSubmittedRecord({
                studentName: prev.studentName,
                studentClass: prev.studentClass,
                answers: prev.answers,
                syncedToTeacher: true,
              });
              setStage('submitted');
              return;
            }
          } catch {
            // Proceed to entry if no prior submission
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
  }, [mode, examCode, portableExam, activeStudentUid, user?.uid]);

  const storageKey = activeExam ? `math_exam_end_${mode}_${activeExam.code}` : '';

  const finishExam = async (autoTimeUp = false) => {
    if (!activeExam || submitting) return;
    setSubmitting(true);
    const currentAns = answersRef.current;

    try {
      let synced = false;
      if (mode === 'online' && (user || classroomSession)) {
        await submitExamAnswers(
          activeExam.code,
          studentName.trim() || classroomSession?.member.fullName || 'Học sinh',
          studentClass.trim(),
          currentAns,
          isOwnerPreview,
          classroomSession,
        );
        synced = true;
      }

      try {
        if (storageKey) localStorage.removeItem(storageKey);
      } catch {
        // ignore storage restrictions
      }

      const record = {
        studentName: studentName.trim() || 'Học sinh',
        studentClass: studentClass.trim(),
        answers: currentAns,
        syncedToTeacher: synced,
      };
      if (mode === 'portable') {
        try {
          const key = `math_exam_portable_done_${window.location.hash.slice(0, 64)}`;
          sessionStorage.setItem(key, JSON.stringify(record));
        } catch {
          // ignore storage restrictions
        }
      }
      setSubmittedRecord(record);
      setStage('submitted');
      if (autoTimeUp) {
        onNotify('Đã hết thời gian làm bài. Hệ thống đã tự động nộp bài.');
      }
    } catch (err) {
      onNotify(
        formatFirestoreErrorForUser(err, 'Chưa nộp được bài. Vui lòng thử lại.'),
      );
      setConfirmSubmit(false);
    } finally {
      setSubmitting(false);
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
    const needsLoginToSubmit = mode === 'online' && !user && !classroomSession;
    return (
      <div className="max-w-2xl mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 sm:p-8 space-y-6">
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
        </div>

        {needsLoginToSubmit && (
          <div className="rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#131c18] p-4 space-y-3">
            <p className="text-sm text-[#4a5d54] dark:text-[#a2b5ab]">
              Đăng nhập bằng <strong>Mã lớp (6 ký tự)</strong> hoặc tài khoản <strong>Google</strong> để bài làm của em được gửi thẳng vào bảng điểm của giáo viên.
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
              if (!studentName.trim()) {
                onNotify('Em hãy nhập họ và tên trước khi bắt đầu.');
                return;
              }
              if (mode === 'online' && !user && !classroomSession && !activeExam.show) {
                onNotify('Đề thi yêu cầu đăng nhập (Mã lớp hoặc Google) để nộp bài cho giáo viên.');
                return;
              }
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
              Đã làm {answeredCount}/{activeExam.qs.length} câu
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

        <div className="space-y-4">
          {activeExam.qs.map((q, idx) => (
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

        <div className="pt-2 pb-8 flex flex-wrap items-center justify-between gap-4">
          <span className="text-sm text-[#546960] dark:text-[#98aea3] tabular-nums">
            Đã trả lời {answeredCount} / {activeExam.qs.length} câu hỏi
          </span>
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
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
  const hasAnswers = Boolean(activeExam.show && activeExam.ans && activeExam.ans.length > 0);
  const finalScore =
    hasAnswers && submittedRecord
      ? calculateExamScore(activeExam.qs, activeExam.ans, submittedRecord.answers)
      : null;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 sm:p-8 space-y-4">
        <h2 className="text-2xl font-bold text-[#17231e] dark:text-[#e6eee9]">
          Đã hoàn thành bài thi
        </h2>
        <p className="text-sm text-[#546960] dark:text-[#98aea3]">
          {[
            submittedRecord?.studentName,
            submittedRecord?.studentClass ? `Lớp ${submittedRecord.studentClass}` : '',
            activeExam.name,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>

        {finalScore !== null ? (
          <div className="pt-2">
            <div className="text-xs text-[#546960] dark:text-[#98aea3]">Điểm số của em</div>
            <div className="text-4xl font-bold font-mono tabular-nums text-[#14503c] dark:text-[#8fd3b6] mt-1">
              {finalScore.toFixed(2)} / 10
            </div>
          </div>
        ) : (
          <p className="text-sm text-[#17231e] dark:text-[#e6eee9]">
            Bài làm đã được ghi nhận. Giáo viên sẽ công bố điểm sau khi tổng hợp.
          </p>
        )}

        {submittedRecord?.syncedToTeacher && (
          <p className="text-xs font-medium text-[#0f6b4b] dark:text-[#7ee0b8]">
            Bài làm đã được gửi thành công về bảng thống kê của giáo viên.
          </p>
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
                setStage('entry');
              }}
              className="px-4 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors cursor-pointer"
            >
              Làm thử lại (chế độ giáo viên)
            </button>
          )}
        </div>
      </div>

      {hasAnswers && submittedRecord && (
        <div className="space-y-4">
          <h3 className="text-lg font-bold">Chi tiết đáp án và bài làm</h3>
          {activeExam.qs.map((q, idx) => (
            <QuestionCard
              key={idx}
              question={q}
              index={idx}
              mode="review"
              answerKey={activeExam.ans[idx] || ''}
              studentAnswer={submittedRecord.answers[idx] || ''}
            />
          ))}
        </div>
      )}
    </div>
  );
}
