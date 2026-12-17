import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Clock,
  Eye,
  EyeOff,
  Hash,
  Layers,
  Lock,
  LogIn,
  LogOut,
  Phone,
  RefreshCw,
  Shuffle,
  User as UserIcon,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  formatExamMinutes,
  formatMaxAttempts,
  getExamRoomTimingState,
  normalizeRoomCode,
  type ClassroomStudentSession,
  type ExamRoomAssignmentRecord,
  type ExamRoomRecord,
} from '../types/exam';
import {
  ensureMyRoomAssignment,
  fetchExamRoomByCode,
  formatFirestoreErrorForUser,
  loginToClassroom,
  normalizeClassCode,
  registerAndEnterClassroom,
  syncRoomAssignmentProgress,
} from '../lib/firebase';
import type { UiPreferences } from '../lib/uiPreferences';
import { StudentExamView } from './StudentExamView';

interface StudentExamRoomViewProps {
  roomCode: string;
  user: User | null;
  classroomSession: ClassroomStudentSession | null;
  uiPrefs?: UiPreferences;
  onUpdateUiPrefs?: (patch: Partial<UiPreferences>) => void;
  onOpenAppearance?: () => void;
  onTakingStageChange?: (isTaking: boolean) => void;
  onClassroomLoginSuccess: (session: ClassroomStudentSession) => void;
  onClassroomLogout?: () => void;
  onSignIn: () => Promise<void>;
  onGoHome: () => void;
  onNotify: (msg: string) => void;
}

function formatDateTimeVn(ms: number): string {
  if (!ms || ms <= 0) return '—';
  try {
    return new Date(ms).toLocaleString('vi-VN', {
      hour12: false,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

export function StudentExamRoomView({
  roomCode,
  user,
  classroomSession,
  uiPrefs,
  onUpdateUiPrefs,
  onOpenAppearance,
  onTakingStageChange,
  onClassroomLoginSuccess,
  onClassroomLogout,
  onSignIn,
  onGoHome,
  onNotify,
}: StudentExamRoomViewProps) {
  const [loadingRoom, setLoadingRoom] = useState(true);
  const [room, setRoom] = useState<ExamRoomRecord | null>(null);
  const [assignment, setAssignment] = useState<ExamRoomAssignmentRecord | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState('');

  // Teacher preview selector when room owner enters
  const [teacherSelectedExamCode, setTeacherSelectedExamCode] = useState('');

  // Inline Classroom Login inside Room
  const [classAuthMode, setClassAuthMode] = useState<'login' | 'join'>('login');
  const [selectedClassCode, setSelectedClassCode] = useState('');
  const [accountIdInput, setAccountIdInput] = useState('');
  const [fullNameInput, setFullNameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState('');

  const cleanRoomCode = normalizeRoomCode(roomCode);

  const loadRoom = useCallback(async () => {
    if (!cleanRoomCode) {
      setRoom(null);
      setLoadingRoom(false);
      return;
    }
    setLoadingRoom(true);
    try {
      const found = await fetchExamRoomByCode(cleanRoomCode, { forceFresh: true });
      setRoom(found);
      if (found) {
        if (found.classCodes.length > 0) {
          setSelectedClassCode((prev) =>
            prev && found.classCodes.includes(prev) ? prev : found.classCodes[0],
          );
        }
        if (found.examCodes.length > 0) {
          setTeacherSelectedExamCode((prev) =>
            prev && found.examCodes.includes(prev) ? prev : found.examCodes[0],
          );
        }
      }
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không tải được thông tin phòng thi.'));
      setRoom(null);
    } finally {
      setLoadingRoom(false);
    }
  }, [cleanRoomCode, onNotify]);

  useEffect(() => {
    setAssignment(null);
    setAssignError('');
    void loadRoom();
  }, [cleanRoomCode, loadRoom]);

  const isTeacherOwner = Boolean(room && user && room.ownerId === user.uid);
  const timingState = room ? getExamRoomTimingState(room) : null;

  const classRestricted = Boolean(room && room.classCodes.length > 0);
  const isClassroomMemberEligible = Boolean(
    room &&
      classroomSession &&
      (!classRestricted || room.classCodes.includes(classroomSession.classroom.code)),
  );
  const isGoogleEligible = Boolean(room && user && !classRestricted);
  const isStudentEligible = Boolean(isClassroomMemberEligible || isGoogleEligible);

  const activeParticipantKey = isClassroomMemberEligible
    ? classroomSession!.member.authKey
    : isGoogleEligible
      ? user!.uid
      : '';

  // Ensure student receives a sticky random exam from room.examCodes once authenticated & eligible
  useEffect(() => {
    if (!room || !timingState?.canEnter || isTeacherOwner || !isStudentEligible || !activeParticipantKey) {
      return;
    }
    let cancelled = false;
    setAssigning(true);
    setAssignError('');

    const participant = isClassroomMemberEligible
      ? {
          participantKey: classroomSession!.member.authKey,
          participantType: 'classroom' as const,
          classCode: classroomSession!.classroom.code,
          className: classroomSession!.classroom.name,
          studentName: classroomSession!.member.fullName,
          accountId: classroomSession!.member.accountId,
        }
      : {
          participantKey: user!.uid,
          participantType: 'google' as const,
          classCode: '',
          className: 'Thí sinh Google',
          studentName: user!.displayName || user!.email || 'Học sinh',
          accountId: user!.email || user!.uid,
        };

    ensureMyRoomAssignment(room, participant, {})
      .then((res) => {
        if (!cancelled) setAssignment(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setAssignError(
            formatFirestoreErrorForUser(err, 'Không thể nhận mã đề ngẫu nhiên từ phòng thi.'),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setAssigning(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    room,
    timingState?.canEnter,
    isTeacherOwner,
    isStudentEligible,
    activeParticipantKey,
    isClassroomMemberEligible,
    classroomSession,
    user,
  ]);

  const recheckRoomEligibility = useCallback(async (): Promise<{
    examCode: string;
    maxAttempts: number;
  } | null> => {
    if (!cleanRoomCode || isTeacherOwner) return null;
    const freshRoom = await fetchExamRoomByCode(cleanRoomCode, { forceFresh: true });
    if (!freshRoom) {
      setRoom(null);
      return null;
    }
    setRoom(freshRoom);

    const freshTiming = getExamRoomTimingState(freshRoom);
    if (!freshTiming.canEnter) {
      return null;
    }

    const freshClassRestricted = freshRoom.classCodes.length > 0;
    const freshClassEligible = Boolean(
      classroomSession &&
        (!freshClassRestricted || freshRoom.classCodes.includes(classroomSession.classroom.code)),
    );
    const freshGoogleEligible = Boolean(user && !freshClassRestricted);
    if (!freshClassEligible && !freshGoogleEligible) {
      return null;
    }

    const participant = freshClassEligible
      ? {
          participantKey: classroomSession!.member.authKey,
          participantType: 'classroom' as const,
          classCode: classroomSession!.classroom.code,
          className: classroomSession!.classroom.name,
          studentName: classroomSession!.member.fullName,
          accountId: classroomSession!.member.accountId,
        }
      : {
          participantKey: user!.uid,
          participantType: 'google' as const,
          classCode: '',
          className: 'Thí sinh Google',
          studentName: user!.displayName || user!.email || 'Học sinh',
          accountId: user!.email || user!.uid,
        };

    const freshAssignment = await ensureMyRoomAssignment(freshRoom, participant, {});
    setAssignment(freshAssignment);
    return {
      examCode: freshAssignment.assignedExamCode,
      maxAttempts: freshRoom.maxAttempts,
    };
  }, [cleanRoomCode, isTeacherOwner, classroomSession, user]);

  const handleRoomClassSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!room) return;
    setAuthError('');
    setAuthSubmitting(true);
    try {
      const targetClassCode =
        room.classCodes.length > 0 ? selectedClassCode : normalizeClassCode(selectedClassCode);
      const session =
        classAuthMode === 'join'
          ? await registerAndEnterClassroom({
              classCode: targetClassCode,
              accountId: accountIdInput,
              fullName: fullNameInput,
              school: room.school,
              password: passwordInput,
            })
          : await loginToClassroom({
              classCode: targetClassCode,
              accountId: accountIdInput,
              password: passwordInput,
            });
      setPasswordInput('');
      onClassroomLoginSuccess(session);
      onNotify(`Đã xác nhận thí sinh ${session.member.fullName} (Lớp ${session.classroom.code}).`);
    } catch (err) {
      setAuthError(
        formatFirestoreErrorForUser(err, 'Không thể đăng nhập vào lớp học của phòng thi.'),
      );
    } finally {
      setAuthSubmitting(false);
    }
  };

  if (loadingRoom) {
    return (
      <div className="max-w-lg mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center space-y-3">
        <div className="w-7 h-7 border-2 border-[#14503c] border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="text-sm text-[#546960] dark:text-[#98aea3]">
          Đang tải thông tin phòng thi {cleanRoomCode}...
        </p>
      </div>
    );
  }

  if (!room || !timingState) {
    return (
      <div className="max-w-md mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 space-y-4 text-center">
        <h2 className="text-lg font-bold text-[#17231e] dark:text-[#e6eee9]">
          Không tìm thấy phòng thi
        </h2>
        <p className="text-sm text-[#546960] dark:text-[#98aea3]">
          Mã phòng &ldquo;{cleanRoomCode || roomCode}&rdquo; không tồn tại hoặc đã bị giáo viên xóa. Em hãy kiểm tra lại link/mã phòng từ giáo viên.
        </p>
        <button
          type="button"
          onClick={onGoHome}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] text-white text-xs font-bold cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Về trang chính</span>
        </button>
      </div>
    );
  }

  // Teacher owner preview mode: launch directly into StudentExamView with any exam in cluster
  if (isTeacherOwner) {
    const chosenTeacherCode = teacherSelectedExamCode || room.examCodes[0];
    return (
      <div className="space-y-4">
        <div className="no-print max-w-4xl mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-[#17231e] dark:text-[#e6eee9]">
            <strong>Chế độ xem thử của Giáo viên</strong> · Phòng{' '}
            <span className="font-mono font-bold">{room.roomCode}</span> ({room.examCodes.length} đề trong cụm)
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="teacher-room-preview-exam" className="text-xs text-[#546960] dark:text-[#98aea3]">
              Xem đề:
            </label>
            <select
              id="teacher-room-preview-exam"
              value={chosenTeacherCode}
              onChange={(e) => setTeacherSelectedExamCode(e.target.value)}
              className="px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs font-mono"
            >
              {room.examCodes.map((code, idx) => (
                <option key={code} value={code}>
                  Đề {idx + 1}: {code}
                </option>
              ))}
            </select>
          </div>
        </div>

        <StudentExamView
          mode="online"
          examCode={chosenTeacherCode}
          roomOverride={{
            roomCode: room.roomCode,
            roomTitle: room.title,
            durationMinutes: room.durationMinutes,
            maxAttempts: room.maxAttempts,
            endAtMs: room.endAtMs || undefined,
            antiCheat: room.antiCheat,
          }}
          user={user}
          classroomSession={classroomSession}
          uiPrefs={uiPrefs}
          onUpdateUiPrefs={onUpdateUiPrefs}
          onOpenAppearance={onOpenAppearance}
          onTakingStageChange={onTakingStageChange}
          onSignIn={onSignIn}
          onGoToClassroomLogin={onGoHome}
          onBackToClassroom={onGoHome}
          onNotify={onNotify}
        />
      </div>
    );
  }

  // Room timing or lock gate
  if (!timingState.canEnter) {
    return (
      <div className="max-w-lg mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 sm:p-8 space-y-5 text-center">
        <div className="w-12 h-12 mx-auto rounded-full bg-[#fef2f2] dark:bg-[#2c1918] border border-[#f5c2c0] dark:border-[#5b2523] flex items-center justify-center text-[#b42318] dark:text-[#fda29b]">
          {timingState.phase === 'scheduled' ? (
            <Clock className="w-5 h-5" />
          ) : (
            <Lock className="w-5 h-5" />
          )}
        </div>
        <div className="space-y-1.5">
          <p className="text-xs font-bold uppercase tracking-wider text-[#14503c] dark:text-[#8fd3b6] font-mono">
            Phòng thi {room.roomCode}
          </p>
          <h2 className="text-xl font-bold text-[#17231e] dark:text-[#e6eee9]">{room.title}</h2>
          <p className="text-sm font-semibold text-[#b42318] dark:text-[#fda29b]">
            {timingState.label}
          </p>
          <p className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
            {[
              room.school,
              room.subject,
              formatExamMinutes(room.durationMinutes),
              formatMaxAttempts(room.maxAttempts),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>

        {(room.startAtMs > 0 || room.endAtMs > 0) && (
          <div className="p-3.5 rounded-lg bg-[#f7faf8] dark:bg-[#121a16] border border-[#e5ede8] dark:border-[#26352e] text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
            {room.startAtMs > 0 && <div>Giờ mở phòng: {formatDateTimeVn(room.startAtMs)}</div>}
            {room.endAtMs > 0 && <div>Giờ đóng phòng: {formatDateTimeVn(room.endAtMs)}</div>}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadRoom()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] text-white text-xs font-bold cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Kiểm tra lại trạng thái</span>
          </button>
          <button
            type="button"
            onClick={onGoHome}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-bold cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Về trang chủ</span>
          </button>
        </div>
      </div>
    );
  }

  // Student not eligible or not logged in -> show Room Entry Auth Gate
  if (!isStudentEligible) {
    const wrongClassSession = Boolean(
      classRestricted && classroomSession && !room.classCodes.includes(classroomSession.classroom.code),
    );

    return (
      <div className="max-w-xl mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-2xl overflow-hidden shadow-sm">
        <div className="bg-[#14503c] text-white px-6 py-5 border-b-4 border-[#f2c14e]">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#f2c14e] mb-1">
            <Layers className="w-4 h-4" />
            <span>Phòng thi · Mã {room.roomCode}</span>
          </div>
          <h1 className="text-xl font-bold tracking-tight">{room.title}</h1>
          <p className="text-xs text-white/85 mt-1 tabular-nums">
            {[
              room.school,
              room.subject,
              formatExamMinutes(room.durationMinutes),
              formatMaxAttempts(room.maxAttempts),
              `${room.examCodes.length} mã đề phát ngẫu nhiên`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>

        <div className="p-6 space-y-5">
          {room.description && (
            <div className="p-3.5 rounded-xl bg-[#f7faf8] dark:bg-[#121a16] border border-[#e5ede8] dark:border-[#26352e] text-xs text-[#546960] dark:text-[#98aea3]">
              {room.description}
            </div>
          )}

          {wrongClassSession && classroomSession && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-2">
              <p>
                Em đang đăng nhập lớp <strong>{classroomSession.classroom.name}</strong> ({classroomSession.classroom.code}), nhưng phòng thi này chỉ dành cho các lớp:{' '}
                <strong className="font-mono">{room.classCodes.join(', ')}</strong>.
              </p>
              {onClassroomLogout && (
                <button
                  type="button"
                  onClick={onClassroomLogout}
                  className="inline-flex items-center gap-1 font-bold underline cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Rời lớp hiện tại để đăng nhập đúng lớp</span>
                </button>
              )}
            </div>
          )}

          <form onSubmit={handleRoomClassSubmit} className="space-y-4">
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[#eef3f0] dark:bg-[#121a17] text-xs font-bold">
              <button
                type="button"
                onClick={() => {
                  setClassAuthMode('login');
                  setAuthError('');
                }}
                className={`py-1.5 rounded-md transition-colors cursor-pointer ${
                  classAuthMode === 'login'
                    ? 'bg-[#14503c] text-white'
                    : 'text-[#546960] dark:text-[#98aea3]'
                }`}
              >
                Đã có tài khoản lớp
              </button>
              <button
                type="button"
                onClick={() => {
                  setClassAuthMode('join');
                  setAuthError('');
                }}
                className={`py-1.5 rounded-md transition-colors cursor-pointer ${
                  classAuthMode === 'join'
                    ? 'bg-[#14503c] text-white'
                    : 'text-[#546960] dark:text-[#98aea3]'
                }`}
              >
                Vào lớp lần đầu
              </button>
            </div>

            <div>
              <label
                htmlFor="room-entry-class"
                className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
              >
                {room.classCodes.length > 0 ? 'Chọn lớp tham gia kỳ thi' : 'Mã lớp 6 ký tự (do giáo viên cấp)'}
              </label>
              {room.classCodes.length > 0 ? (
                <select
                  id="room-entry-class"
                  value={selectedClassCode}
                  onChange={(e) => setSelectedClassCode(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] font-mono text-sm font-bold"
                >
                  {room.classCodes.map((code) => (
                    <option key={code} value={code}>
                      Lớp mã {code}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="relative">
                  <Hash className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="room-entry-class"
                    type="text"
                    required
                    maxLength={6}
                    value={selectedClassCode}
                    onChange={(e) => setSelectedClassCode(normalizeClassCode(e.target.value))}
                    placeholder="VD: CL11A7"
                    className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] font-mono text-sm font-bold uppercase"
                  />
                </div>
              )}
            </div>

            {classAuthMode === 'join' && (
              <div>
                <label
                  htmlFor="room-entry-fullname"
                  className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                >
                  Họ và tên <span className="text-red-600">*</span>
                </label>
                <div className="relative">
                  <UserIcon className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="room-entry-fullname"
                    type="text"
                    required
                    value={fullNameInput}
                    onChange={(e) => setFullNameInput(e.target.value)}
                    placeholder="VD: Nguyễn Minh Anh"
                    className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm"
                  />
                </div>
              </div>
            )}

            <div>
              <label
                htmlFor="room-entry-account"
                className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
              >
                SĐT, Email hoặc Tên đăng nhập trong lớp <span className="text-red-600">*</span>
              </label>
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="room-entry-account"
                  type="text"
                  required
                  value={accountIdInput}
                  onChange={(e) => setAccountIdInput(e.target.value)}
                  placeholder="VD: 0912345678 hoặc an11a7@gmail.com"
                  className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="room-entry-password"
                className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
              >
                Mật khẩu <span className="text-red-600">*</span>
              </label>
              <div className="relative">
                <Lock className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="room-entry-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={classAuthMode === 'join' ? 6 : 1}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Nhập mật khẩu của em"
                  className="w-full pl-8 pr-10 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#546960] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {authError && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300">
                {authError}
              </div>
            )}

            <button
              type="submit"
              disabled={authSubmitting || !selectedClassCode}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#f2c14e] hover:bg-[#e5b33d] disabled:opacity-55 text-[#17231e] text-sm font-bold transition-colors cursor-pointer"
            >
              <ArrowRight className="w-4 h-4" />
              <span>{authSubmitting ? 'Đang xác nhận vào phòng...' : 'Vào phòng thi & Nhận đề ngẫu nhiên'}</span>
            </button>
          </form>

          {!classRestricted && !user && (
            <div className="pt-4 border-t border-[#e5ede8] dark:border-[#26352e] space-y-2.5 text-center">
              <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                Phòng thi này cho phép thí sinh tự do đăng nhập bằng Google:
              </p>
              <button
                type="button"
                onClick={onSignIn}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-bold cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                <span>Đăng nhập Google để vào phòng thi</span>
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Assigning sticky random exam
  if (assigning || (!assignment && !assignError)) {
    return (
      <div className="max-w-lg mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center space-y-3">
        <Shuffle className="w-7 h-7 text-[#14503c] dark:text-[#8fd3b6] mx-auto animate-pulse" />
        <p className="text-sm font-semibold text-[#17231e] dark:text-[#e6eee9]">
          Đang bốc thăm và phát đề ngẫu nhiên cho em trong phòng {room.roomCode}...
        </p>
      </div>
    );
  }

  if (assignError || !assignment) {
    return (
      <div className="max-w-md mx-auto bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-6 text-center space-y-4">
        <h2 className="text-base font-bold text-[#b42318] dark:text-[#fda29b]">
          Chưa nhận được đề từ phòng thi
        </h2>
        <p className="text-xs text-[#546960] dark:text-[#98aea3]">
          {assignError || 'Không xác định được mã đề được phát.'}
        </p>
        <button
          type="button"
          onClick={() => void loadRoom()}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] text-white text-xs font-bold cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Thử lại</span>
        </button>
      </div>
    );
  }

  return (
    <StudentExamView
      mode="online"
      examCode={assignment.assignedExamCode}
      roomOverride={{
        roomCode: room.roomCode,
        roomTitle: room.title,
        durationMinutes: room.durationMinutes,
        maxAttempts: room.maxAttempts,
        endAtMs: room.endAtMs || undefined,
        antiCheat: room.antiCheat,
        onStarted: () => {
          void syncRoomAssignmentProgress(room.roomCode, assignment.participantKey, {
            status: 'in_progress',
            startedAtMs: Date.now(),
          });
        },
        onSubmitted: (score, attemptCount, antiCheatReport) => {
          void syncRoomAssignmentProgress(room.roomCode, assignment.participantKey, {
            status: 'submitted',
            attemptCount,
            score,
            submittedAtMs: Date.now(),
            ...(antiCheatReport
              ? {
                  violationCount: antiCheatReport.violationCount,
                  screenshotAttempts: antiCheatReport.screenshotAttempts,
                  autoSubmittedViolation: antiCheatReport.autoSubmitted,
                }
              : {}),
          });
        },
        onRecheckEligibility: recheckRoomEligibility,
        onBackToRoom: onGoHome,
      }}
      user={user}
      classroomSession={classroomSession}
      uiPrefs={uiPrefs}
      onUpdateUiPrefs={onUpdateUiPrefs}
      onOpenAppearance={onOpenAppearance}
      onTakingStageChange={onTakingStageChange}
      onSignIn={onSignIn}
      onGoToClassroomLogin={onGoHome}
      onBackToClassroom={onGoHome}
      onNotify={onNotify}
    />
  );
}
