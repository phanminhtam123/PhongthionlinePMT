import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Building2,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  GraduationCap,
  Hash,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  Mail,
  Phone,
  ScanLine,
  ShieldCheck,
  User,
  UserCheck,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  formatExamMinutes,
  formatMaxAttempts,
  type ClassroomRecord,
  type ClassroomStudentSession,
  type PublishedExam,
  type StudentRegistrationRecord,
  type StudentRegistrationSettings,
  type UserProfile,
} from '../types/exam';
import {
  DEFAULT_STUDENT_REG_SETTINGS,
  detectInAppBrowserName,
  fetchClassroomAssignedExams,
  fetchClassroomByCode,
  fetchMyStudentRegistration,
  fetchStudentRegistrationSettings,
  formatFirestoreErrorForUser,
  loginToClassroom,
  normalizeClassCode,
  normalizeVietnamPhone,
  registerAndEnterClassroom,
  submitStudentRegistration,
} from '../lib/firebase';
import {
  buildReturnedEssayUrl,
  listStudentEssayScoreNotices,
  markEssayScoreNoticeSeen,
} from '../lib/essayFirebase';
import { formatVnScore } from '../lib/essayPaperExport';
import type { EssayScoreNoticeRecord } from '../types/essay';
import { DocumentScannerModal } from './DocumentScannerModal';

interface RolePortalViewProps {
  user: FirebaseUser | null;
  profile: UserProfile | null;
  profileLoading: boolean;
  pendingTeacherVerify: boolean;
  authBusy: boolean;
  verifyError: string;
  classroomSession: ClassroomStudentSession | null;
  initialClassCode?: string;
  onClassroomLoginSuccess: (session: ClassroomStudentSession) => void;
  onClassroomLogout: () => void;
  onLoginAsTeacher: (phoneInput: string) => Promise<void>;
  onLoginAsStudent: () => Promise<void>;
  onVerifyTeacherPhone: (phoneInput: string) => Promise<void>;
  onSwitchToStudentRole: () => Promise<void>;
  onStartTeacherActivation: () => void;
  onSignOut: () => Promise<void>;
  onEnterExamCode: (rawInput: string) => void;
  onEnterRoomCode?: (rawInput: string) => void;
  onNotify?: (msg: string) => void;
}

type StudentCardTab = 'classroom' | 'google' | 'register';

export function RolePortalView({
  user,
  profile,
  profileLoading,
  pendingTeacherVerify,
  authBusy,
  verifyError,
  classroomSession,
  initialClassCode = '',
  onClassroomLoginSuccess,
  onClassroomLogout,
  onLoginAsTeacher,
  onLoginAsStudent,
  onVerifyTeacherPhone,
  onSwitchToStudentRole,
  onStartTeacherActivation,
  onSignOut,
  onEnterExamCode,
  onEnterRoomCode,
  onNotify,
}: RolePortalViewProps) {
  const [teacherPhone, setTeacherPhone] = useState('');
  const [examInput, setExamInput] = useState('');
  const [roomInput, setRoomInput] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);

  // Student Card Tab (default to Classroom Code login so students can enter immediately without Google email verification)
  const [studentCardMode, setStudentCardMode] = useState<StudentCardTab>('classroom');

  // Remember non-sensitive last classroom code & accountId (NEVER password/tokens) for 1-step returning login
  const [savedClassHint] = useState<{ classCode: string; accountId: string } | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = localStorage.getItem('math_exam_last_classroom_hint');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { classCode?: string; accountId?: string };
      const code = normalizeClassCode(parsed.classCode || '');
      const acc = String(parsed.accountId || '').trim();
      if (code.length === 6 && acc.length >= 3) {
        return { classCode: code, accountId: acc };
      }
    } catch {
      // ignore storage errors
    }
    return null;
  });

  // Classroom Code Join / Login State
  const [classAuthAction, setClassAuthAction] = useState<'join' | 'login'>(() =>
    !normalizeClassCode(initialClassCode) && savedClassHint ? 'login' : 'join',
  );
  const [classCodeInput, setClassCodeInput] = useState(
    () => normalizeClassCode(initialClassCode) || savedClassHint?.classCode || '',
  );
  const [previewClassroom, setPreviewClassroom] = useState<ClassroomRecord | null>(null);
  const [previewChecking, setPreviewChecking] = useState(false);
  const [previewNotFound, setPreviewNotFound] = useState(false);
  const [classAccountId, setClassAccountId] = useState(() => savedClassHint?.accountId || '');
  const [classFullName, setClassFullName] = useState('');
  const [classSchool, setClassSchool] = useState('');
  const [classPassword, setClassPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [classSubmitting, setClassSubmitting] = useState(false);
  const [classError, setClassError] = useState('');

  // Assigned exams inside active Classroom Student Session
  const [classExams, setClassExams] = useState<PublishedExam[]>([]);
  const [loadingClassExams, setLoadingClassExams] = useState(false);

  // Returned Essay Score Notices ("Báo điểm Tự luận cho HS")
  const [essayNotices, setEssayNotices] = useState<EssayScoreNoticeRecord[]>([]);
  const [loadingEssayNotices, setLoadingEssayNotices] = useState(false);

  // Student Registration (Auto-approved by default until locked by Admin)
  const [regSettings, setRegSettings] = useState<StudentRegistrationSettings>(DEFAULT_STUDENT_REG_SETTINGS);
  const [regEmail, setRegEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regFullName, setRegFullName] = useState('');
  const [regCls, setRegCls] = useState('');
  const [regSchool, setRegSchool] = useState('');
  const [regSubmitting, setRegSubmitting] = useState(false);
  const [regError, setRegError] = useState('');
  const [regSuccess, setRegSuccess] = useState<StudentRegistrationRecord | null>(null);

  // Logged-in Google student registration status
  const [myRegistration, setMyRegistration] = useState<StudentRegistrationRecord | null>(null);
  const [showSignedInRegForm, setShowSignedInRegForm] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchStudentRegistrationSettings().then((settings) => {
      if (!cancelled) {
        setRegSettings(settings);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const clean = normalizeClassCode(initialClassCode);
    if (clean) {
      setClassCodeInput(clean);
      setStudentCardMode('classroom');
    }
  }, [initialClassCode]);

  // Live lookup of 6-char classroom code so student immediately sees the class name
  useEffect(() => {
    const clean = normalizeClassCode(classCodeInput);
    if (clean.length !== 6) {
      setPreviewClassroom(null);
      setPreviewNotFound(false);
      setPreviewChecking(false);
      return;
    }
    let cancelled = false;
    setPreviewChecking(true);
    setPreviewNotFound(false);
    fetchClassroomByCode(clean)
      .then((found) => {
        if (cancelled) return;
        setPreviewClassroom(found);
        setPreviewNotFound(!found);
        if (found?.school) {
          setClassSchool((prev) => prev || found.school);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPreviewClassroom(null);
          setPreviewNotFound(false);
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [classCodeInput]);

  // Load assigned exams & returned essay score notices when student is inside a classroom session
  useEffect(() => {
    if (!classroomSession) {
      setClassExams([]);
      return;
    }
    let cancelled = false;
    setLoadingClassExams(true);
    fetchClassroomAssignedExams(classroomSession.classroom.examCodes || [])
      .then((list) => {
        if (!cancelled) setClassExams(list);
      })
      .finally(() => {
        if (!cancelled) setLoadingClassExams(false);
      });

    setLoadingEssayNotices(true);
    listStudentEssayScoreNotices(
      classroomSession.member.authKey,
      classroomSession.classroom.code,
    )
      .then((notices) => {
        if (!cancelled) setEssayNotices(notices);
      })
      .catch(() => {
        if (!cancelled) setEssayNotices([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingEssayNotices(false);
      });

    return () => {
      cancelled = true;
    };
  }, [classroomSession]);

  useEffect(() => {
    let cancelled = false;
    if (user && profile?.role === 'student' && user.email) {
      setRegEmail((prev) => prev || user.email || '');
      setRegFullName((prev) => prev || user.displayName || '');
      fetchMyStudentRegistration(user.email).then((rec) => {
        if (!cancelled) {
          setMyRegistration(rec);
        }
      });
    } else {
      setMyRegistration(null);
      setShowSignedInRegForm(false);
    }

    if (!classroomSession && user && profile?.role === 'student') {
      setLoadingEssayNotices(true);
      listStudentEssayScoreNotices(user.uid)
        .then((notices) => {
          if (!cancelled) setEssayNotices(notices);
        })
        .catch(() => {
          if (!cancelled) setEssayNotices([]);
        })
        .finally(() => {
          if (!cancelled) setLoadingEssayNotices(false);
        });
    } else if (!classroomSession) {
      setEssayNotices([]);
    }
    return () => {
      cancelled = true;
    };
  }, [user?.uid, user?.email, user?.displayName, profile?.role, classroomSession]);

  const handleOpenEssayScoreNotice = (notice: EssayScoreNoticeRecord) => {
    if (!notice.seenByStudent) {
      setEssayNotices((prev) =>
        prev.map((n) => (n.noticeId === notice.noticeId ? { ...n, seenByStudent: true } : n)),
      );
      void markEssayScoreNoticeSeen(notice.submitterUid, notice.noticeId).catch(() => {});
    }
    onEnterExamCode(buildReturnedEssayUrl(notice.examCode, notice.submissionId));
  };

  const handleTeacherLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await onLoginAsTeacher(teacherPhone);
  };

  const handleVerifyPhoneSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await onVerifyTeacherPhone(teacherPhone);
  };

  const handleExamEnterSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!examInput.trim()) return;
    onEnterExamCode(examInput.trim());
  };

  const handleRoomEnterSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!roomInput.trim()) return;
    if (onEnterRoomCode) {
      onEnterRoomCode(roomInput.trim());
    } else {
      onEnterExamCode(`?phong=${encodeURIComponent(roomInput.trim().toUpperCase())}`);
    }
  };

  const handleClassroomSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setClassError('');
    setClassSubmitting(true);
    try {
      const session =
        classAuthAction === 'join'
          ? await registerAndEnterClassroom({
              classCode: classCodeInput,
              accountId: classAccountId,
              fullName: classFullName,
              school: classSchool,
              password: classPassword,
            })
          : await loginToClassroom({
              classCode: classCodeInput,
              accountId: classAccountId,
              password: classPassword,
            });
      setClassPassword('');
      try {
        localStorage.setItem(
          'math_exam_last_classroom_hint',
          JSON.stringify({
            classCode: session.classroom.code,
            accountId: session.member.accountId,
          }),
        );
      } catch {
        // ignore storage errors
      }
      onClassroomLoginSuccess(session);
      onNotify?.(`Đã vào lớp ${session.classroom.name} (${session.classroom.code})!`);
    } catch (err) {
      const msg = formatFirestoreErrorForUser(err, 'Không thể vào lớp học. Vui lòng kiểm tra lại thông tin.');
      setClassError(msg);
      onNotify?.(msg);
    } finally {
      setClassSubmitting(false);
    }
  };

  const handleStudentRegisterSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setRegError('');
    setRegSubmitting(true);
    try {
      const saved = await submitStudentRegistration({
        email: regEmail,
        phone: regPhone,
        fullName: regFullName,
        cls: regCls,
        school: regSchool,
      });
      setRegSuccess(saved);
      if (user && user.email?.toLowerCase() === saved.email) {
        setMyRegistration(saved);
        setShowSignedInRegForm(false);
      }
      setRegEmail('');
      setRegPhone('');
      setRegFullName('');
      setRegCls('');
      setRegSchool('');
      onNotify?.(
        saved.status === 'approved'
          ? 'Đã đăng ký & xác nhận tài khoản Học sinh thành công!'
          : 'Đã gửi đăng ký tài khoản Học sinh vào trang quản trị duyệt!',
      );
    } catch (err) {
      const msg = formatFirestoreErrorForUser(err, 'Không thể gửi đăng ký lúc này. Vui lòng thử lại.');
      setRegError(msg);
      onNotify?.(msg);
      fetchStudentRegistrationSettings().then(setRegSettings).catch(() => {});
    } finally {
      setRegSubmitting(false);
    }
  };

  const regPhonePreview = normalizeVietnamPhone(regPhone);

  if (profileLoading) {
    return (
      <div className="max-w-lg mx-auto my-12 bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-2xl p-8 text-center">
        <div className="w-8 h-8 border-2 border-[#14503c] border-t-transparent rounded-full animate-spin mx-auto mb-3" />
        <p className="text-sm font-medium text-[#546960] dark:text-[#98aea3]">
          Đang kiểm tra vai trò tài khoản...
        </p>
      </div>
    );
  }

  const scannerQuickCard = (
    <div className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-xl px-5 py-4 flex flex-wrap items-center justify-between gap-3 shadow-xs">
      <div className="flex items-start gap-3 min-w-0 flex-1">
        <div className="w-10 h-10 rounded-xl bg-[#eef7f2] dark:bg-[#162921] text-[#14503c] dark:text-[#8fd3b6] flex items-center justify-center shrink-0">
          <ScanLine className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
            Máy quét bài tập &amp; Ghép nhiều ảnh thành 1 PDF
          </h3>
          <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-0.5">
            Chụp từ camera điện thoại, cắt 4 góc, lọc trắng đen tiết kiệm dung lượng, chèn chữ rồi lưu ảnh hoặc ghép PDF.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => setScannerOpen(true)}
          className="min-h-[42px] inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#104130] text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
        >
          <ScanLine className="w-4 h-4" />
          <span>Mở máy quét Scanner</span>
        </button>
        <a
          href="/scanner/"
          className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#eef7f2] hover:bg-[#dfeee6] dark:bg-[#1b2f27] dark:hover:bg-[#233d33] border border-[#c7dfd2] dark:border-[#2e4d41] text-[#14503c] dark:text-[#9ddac0] text-xs font-bold transition-colors shrink-0"
          title="Mở app Quét & Chỉnh Ảnh độc lập để cài trên điện thoại hoặc PC"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          <span>Mở app riêng / Cài máy</span>
        </a>
      </div>
    </div>
  );

  const scannerModalEl = (
    <DocumentScannerModal
      open={scannerOpen}
      initialMode="camera"
      maxPages={20}
      contextTitle="Máy quét bài tập & Ghép PDF"
      submitMode="export_only"
      defaultPdfFileName="Bai-scan-bai-lam.pdf"
      onNotify={onNotify}
      onClose={() => setScannerOpen(false)}
    />
  );

  // State 0: Active Classroom Student Session (entered via 6-char class code + info + password)
  if (classroomSession) {
    const { classroom, member } = classroomSession;
    return (
      <div className="max-w-3xl mx-auto my-4 space-y-6">
        <div className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-2xl overflow-hidden shadow-sm">
          <div className="bg-[#14503c] text-white px-6 py-5 border-b-4 border-[#f2c14e] flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#f2c14e] mb-1">
                <Users className="w-4 h-4" />
                <span>Lớp học · Mã {classroom.code}</span>
              </div>
              <h1 className="text-xl font-bold tracking-tight">{classroom.name}</h1>
              <p className="text-xs text-white/85 mt-1">
                Học sinh: <strong>{member.fullName}</strong> ({member.accountId})
                {classroom.teacherName ? ` · GV: ${classroom.teacherName}` : ''}
                {classroom.school ? ` · ${classroom.school}` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={onClassroomLogout}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Rời lớp</span>
            </button>
          </div>

          <div className="p-6 space-y-6">
            {classroom.description && (
              <div className="p-3.5 rounded-xl bg-[#f3f6f4] dark:bg-[#111916] border border-[#dde6e1] dark:border-[#24322b] text-xs text-[#546960] dark:text-[#98aea3]">
                {classroom.description}
              </div>
            )}

            {/* Assigned Exams in this Class */}
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
                <h2 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                  Bài thi / Đề luyện tập trong lớp ({classExams.length})
                </h2>
              </div>

              {loadingClassExams ? (
                <div className="py-8 text-center text-xs text-[#546960] dark:text-[#98aea3]">
                  Đang tải danh sách bài thi của lớp...
                </div>
              ) : classExams.length === 0 ? (
                <div className="py-8 px-4 text-center rounded-xl border border-dashed border-[#ccd8d2] dark:border-[#2c3d35] text-xs text-[#546960] dark:text-[#98aea3]">
                  Giáo viên chưa giao đề thi nào trong lớp này. Em có thể nhập trực tiếp mã đề thi ở ô bên dưới nếu giáo viên gửi riêng.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {classExams.map((ex) => {
                    const isLocked = Boolean(ex.locked);
                    return (
                      <div
                        key={ex.code}
                        className={`p-4 rounded-xl border flex flex-col justify-between gap-3 ${
                          isLocked
                            ? 'border-[#f0cfce] dark:border-[#4b2625] bg-[#fdf9f9] dark:bg-[#191414]'
                            : 'border-[#dde6e1] dark:border-[#24322b] bg-[#fafcfb] dark:bg-[#121a16]'
                        }`}
                      >
                        <div>
                          <div className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                            {ex.name}
                          </div>
                          <div className="text-xs text-[#546960] dark:text-[#98aea3] mt-1 tabular-nums">
                            {ex.qs.length} câu · {formatExamMinutes(ex.minutes)} · {formatMaxAttempts(ex.maxAttempts)}
                            {isLocked && (
                              <span className="text-[#b42318] dark:text-[#fda29b] font-semibold">
                                {' '}· Link đang khóa
                              </span>
                            )}
                          </div>
                        </div>
                        {isLocked ? (
                          <button
                            type="button"
                            disabled
                            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg border border-[#e5c2c0] dark:border-[#4f2a29] bg-[#fef2f2] dark:bg-[#2a1716] text-[#b42318] dark:text-[#fda29b] text-xs font-bold opacity-85 cursor-not-allowed"
                          >
                            <Lock className="w-3.5 h-3.5" />
                            <span>Link đang khóa</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onEnterExamCode(ex.code)}
                            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#104130] text-white text-xs font-bold transition-colors cursor-pointer"
                          >
                            <span>Vào làm bài</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Returned Essay Score Notifications in Classroom */}
            {(loadingEssayNotices || essayNotices.length > 0) && (
              <div className="pt-4 border-t border-[#dde6e1] dark:border-[#24322b] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9] flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-[#0f6b4b]" />
                    <span>Điểm &amp; Phiếu trả bài Tự luận ({essayNotices.length})</span>
                  </h2>
                </div>
                {loadingEssayNotices && essayNotices.length === 0 ? (
                  <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                    Đang kiểm tra điểm tự luận được trả...
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {essayNotices.map((notice) => (
                      <div
                        key={notice.noticeId}
                        className="p-3.5 rounded-xl border border-[#cde0d6] dark:border-[#294438] bg-[#f4faf7] dark:bg-[#12201b] flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9] flex flex-wrap items-center gap-2">
                            <span>{notice.examTitle}</span>
                            {!notice.seenByStudent && (
                              <span className="text-[11px] font-bold text-[#c81e1e] dark:text-[#fda29b]">
                                · Điểm mới
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                            {notice.subject || 'Toán học'} · GV: {notice.teacherName} · Trả bài lúc{' '}
                            {new Date(notice.returnedAtMs || notice.gradedAtMs).toLocaleString('vi-VN')}
                          </div>
                          {notice.teacherNote && (
                            <p className="text-xs text-[#17231e] dark:text-[#d7e5de] pt-0.5">
                              Nhận xét: {notice.teacherNote}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <div className="text-right tabular-nums">
                            <div className="text-[10px] font-semibold uppercase text-[#546960] dark:text-[#98aea3]">
                              Điểm
                            </div>
                            <div className="text-lg font-extrabold text-[#c81e1e] dark:text-[#fda29b]">
                              {formatVnScore(notice.totalScore, true)}/{formatVnScore(notice.maxScore)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleOpenEssayScoreNotice(notice)}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                          >
                            <span>Xem phiếu trả bài</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Room Code Entry & Direct Exam Code Entry */}
            <div className="pt-4 border-t border-[#dde6e1] dark:border-[#24322b] grid grid-cols-1 md:grid-cols-2 gap-4">
              <form onSubmit={handleRoomEnterSubmit} className="space-y-2">
                <label
                  htmlFor="classroom-direct-room"
                  className="block text-xs font-bold text-[#17231e] dark:text-[#e6eee9]"
                >
                  Vào phòng thi (nhận ngẫu nhiên 1 đề):
                </label>
                <div className="flex gap-2">
                  <input
                    id="classroom-direct-room"
                    type="text"
                    value={roomInput}
                    onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
                    placeholder="Mã phòng (VD: PT4K9M)..."
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] font-mono text-sm uppercase focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                  />
                  <button
                    type="submit"
                    disabled={!roomInput.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-50 text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
                  >
                    <span>Vào phòng</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </form>

              <form onSubmit={handleExamEnterSubmit} className="space-y-2">
                <label
                  htmlFor="classroom-direct-exam"
                  className="block text-xs font-bold text-[#17231e] dark:text-[#e6eee9]"
                >
                  Hoặc nhập mã đề / link thi riêng:
                </label>
                <div className="flex gap-2">
                  <input
                    id="classroom-direct-exam"
                    type="text"
                    value={examInput}
                    onChange={(e) => setExamInput(e.target.value)}
                    placeholder="Mã đề (ab12cd) hoặc link..."
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                  />
                  <button
                    type="submit"
                    disabled={!examInput.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#f2c14e] hover:bg-[#e5b33d] disabled:opacity-50 text-[#17231e] text-xs font-bold transition-colors cursor-pointer shrink-0"
                  >
                    <span>Vào thi</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
        {scannerQuickCard}
        {scannerModalEl}
      </div>
    );
  }

  // State B: Signed in with Google, completing first-time Teacher Email + SĐT verification
  if (user && pendingTeacherVerify) {
    const normalizedPreview = normalizeVietnamPhone(teacherPhone);
    return (
      <div className="max-w-xl mx-auto my-6">
        <div className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-2xl overflow-hidden shadow-sm">
          <div className="bg-[#14503c] text-white px-6 py-5 border-b-4 border-[#f2c14e]">
            <div className="flex items-center gap-2 text-[#f2c14e] text-xs font-bold uppercase tracking-wider mb-1">
              <ShieldCheck className="w-4 h-4" />
              <span>Vai trò: Giáo viên · Kích hoạt lần đầu</span>
            </div>
            <h1 className="text-xl font-bold tracking-tight">
              Xác thực Mail &amp; SĐT giáo viên đã cấp quyền
            </h1>
            <p className="text-xs text-white/80 mt-1">
              Chỉ cần xác thực SĐT một lần đầu tiên. Các lần đăng nhập sau sẽ tự động mở toàn bộ chức năng Giáo viên.
            </p>
          </div>

          <form onSubmit={handleVerifyPhoneSubmit} className="p-6 space-y-5">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-[#546960] dark:text-[#98aea3] mb-1.5">
                Email Google đã đăng nhập
              </label>
              <div className="px-3.5 py-2.5 rounded-lg bg-[#f3f6f4] dark:bg-[#101714] border border-[#dde6e1] dark:border-[#24322b] text-sm font-semibold text-[#17231e] dark:text-[#e6eee9]">
                {user.email}
              </div>
            </div>

            <div>
              <label
                htmlFor="teacher-verify-phone"
                className="block text-xs font-semibold uppercase tracking-wide text-[#546960] dark:text-[#98aea3] mb-1.5"
              >
                Số điện thoại (SĐT) đã được cấp quyền <span className="text-red-600">*</span>
              </label>
              <div className="relative">
                <Phone className="w-4 h-4 text-[#546960] dark:text-[#98aea3] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="teacher-verify-phone"
                  type="tel"
                  required
                  value={teacherPhone}
                  onChange={(e) => setTeacherPhone(e.target.value)}
                  placeholder="Nhập SĐT đã đăng ký (VD: 0912345678)"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm font-medium focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                />
              </div>
              {teacherPhone.trim() && normalizedPreview && (
                <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-1">
                  Định dạng chuẩn hóa: <span className="font-mono font-semibold">{normalizedPreview}</span>
                </p>
              )}
            </div>

            {verifyError && (
              <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300 leading-relaxed">
                {verifyError}
              </div>
            )}

            <button
              type="submit"
              disabled={authBusy || !teacherPhone.trim()}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#14503c] hover:bg-[#104130] disabled:opacity-60 text-white text-sm font-bold transition-colors cursor-pointer"
            >
              <KeyRound className="w-4 h-4" />
              <span>{authBusy ? 'Đang xác thực...' : 'Xác nhận & Mở toàn bộ chức năng Giáo viên'}</span>
            </button>

            <div className="pt-3 border-t border-[#dde6e1] dark:border-[#24322b] flex flex-wrap items-center justify-between gap-3 text-xs">
              <button
                type="button"
                disabled={authBusy}
                onClick={onSwitchToStudentRole}
                className="font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:underline cursor-pointer"
              >
                Tiếp tục với vai trò Học sinh
              </button>
              <button
                type="button"
                disabled={authBusy}
                onClick={onSignOut}
                className="inline-flex items-center gap-1.5 font-semibold text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Đổi tài khoản Google khác</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // State C: Signed in explicitly with Google as Student (can also enter a classroom by code)
  if (user && profile?.role === 'student') {
    return (
      <div className="max-w-2xl mx-auto my-6 space-y-6">
        <div className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-2xl overflow-hidden shadow-sm">
          <div className="px-6 py-5 bg-[#f8faf9] dark:bg-[#141d19] border-b border-[#dde6e1] dark:border-[#24322b] flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#14503c] dark:text-[#8fd3b6] mb-1">
                <GraduationCap className="w-4 h-4" />
                <span>Vai trò hiện tại: Học sinh</span>
              </div>
              <h1 className="text-xl font-bold text-[#17231e] dark:text-[#e6eee9]">
                Xin chào, {myRegistration?.fullName || user.displayName || 'Học sinh'}
              </h1>
              <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-0.5">
                {user.email || 'Tài khoản Học sinh'}
                {myRegistration?.cls ? ` · Lớp ${myRegistration.cls}` : ''}
                {myRegistration?.school ? ` · ${myRegistration.school}` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] text-xs font-semibold text-[#546960] dark:text-[#98aea3] hover:bg-[#f3f6f4] dark:hover:bg-[#1c2823] cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Đăng xuất</span>
            </button>
          </div>

          {/* Student Registration Status Banner */}
          <div className="px-6 pt-5">
            {myRegistration ? (
              <div
                className={`rounded-xl border px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2 ${
                  myRegistration.status === 'approved'
                    ? 'bg-[#eef6f2] dark:bg-[#14271f] border-[#b7d8c9] dark:border-[#284f3f] text-[#14503c] dark:text-[#8fd3b6]'
                    : myRegistration.status === 'rejected'
                      ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-300'
                      : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/50 text-amber-800 dark:text-amber-200'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold">
                  {myRegistration.status === 'approved' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : myRegistration.status === 'rejected' ? (
                    <XCircle className="w-4 h-4 shrink-0" />
                  ) : (
                    <Clock className="w-4 h-4 shrink-0" />
                  )}
                  <span>
                    {myRegistration.status === 'approved'
                      ? myRegistration.reviewedBy === 'auto'
                        ? 'Tài khoản Học sinh đã được xác nhận tự động'
                        : 'Tài khoản Học sinh đã được quản trị duyệt'
                      : myRegistration.status === 'rejected'
                        ? 'Yêu cầu đăng ký tài khoản Học sinh chưa được duyệt'
                        : 'Đã gửi đăng ký tài khoản Học sinh · Đang chờ quản trị duyệt'}
                  </span>
                </div>
                <span className="font-mono text-[11px] opacity-85">SĐT: {myRegistration.phone}</span>
              </div>
            ) : !regSettings.registrationOpen ? (
              <div className="rounded-xl border border-[#dde6e1] dark:border-[#24322b] bg-[#f8faf9] dark:bg-[#131c18] px-4 py-3 flex items-center gap-2 text-xs text-[#546960] dark:text-[#98aea3]">
                <Lock className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>Chức năng đăng ký hồ sơ Học sinh mới hiện đã được quản trị viên khóa.</span>
              </div>
            ) : !showSignedInRegForm ? (
              <div className="rounded-xl border border-[#dde6e1] dark:border-[#24322b] bg-[#f8faf9] dark:bg-[#131c18] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                  {regSettings.autoApprove
                    ? 'Em có thể đăng ký hồ sơ Học sinh (SĐT, Họ tên, Lớp, Trường) — tài khoản sẽ được xác nhận tự động ngay.'
                    : 'Em có thể gửi hồ sơ đăng ký tài khoản Học sinh (SĐT, Họ tên, Lớp, Trường) về trang quản trị duyệt.'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setRegEmail(user.email || '');
                    setRegFullName(user.displayName || '');
                    setRegError('');
                    setShowSignedInRegForm(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] hover:bg-[#104130] text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Đăng ký hồ sơ Học sinh</span>
                </button>
              </div>
            ) : (
              <form
                onSubmit={handleStudentRegisterSubmit}
                className="rounded-xl border border-[#ccd8d2] dark:border-[#2c3d35] bg-[#f8faf9] dark:bg-[#131c18] p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[#14503c] dark:text-[#8fd3b6]">
                    {regSettings.autoApprove
                      ? 'Đăng ký hồ sơ Học sinh (xác nhận tự động)'
                      : 'Đăng ký tài khoản Học sinh gửi quản trị duyệt'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowSignedInRegForm(false)}
                    className="text-xs text-[#546960] hover:underline cursor-pointer"
                  >
                    Thu gọn
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="email"
                    required
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    placeholder="Email (VD: hocsinh@gmail.com)"
                    className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                  />
                  <input
                    type="tel"
                    required
                    value={regPhone}
                    onChange={(e) => setRegPhone(e.target.value)}
                    placeholder="Số điện thoại (VD: 0912345678)"
                    className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                  />
                  <input
                    type="text"
                    required
                    value={regFullName}
                    onChange={(e) => setRegFullName(e.target.value)}
                    placeholder="Họ và tên"
                    className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                  />
                  <input
                    type="text"
                    required
                    value={regCls}
                    onChange={(e) => setRegCls(e.target.value)}
                    placeholder="Lớp (VD: 12A1)"
                    className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                  />
                  <input
                    type="text"
                    required
                    value={regSchool}
                    onChange={(e) => setRegSchool(e.target.value)}
                    placeholder="Trường (VD: THPT Chi Lăng)"
                    className="sm:col-span-2 w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                  />
                </div>
                {regError && (
                  <p className="text-xs text-red-600 dark:text-red-300">{regError}</p>
                )}
                <button
                  type="submit"
                  disabled={regSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#104130] disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>
                    {regSubmitting
                      ? 'Đang xử lý...'
                      : regSettings.autoApprove
                        ? 'Đăng ký & Xác nhận ngay'
                        : 'Đăng ký gửi quản trị duyệt'}
                  </span>
                </button>
              </form>
            )}
          </div>

          <div className="p-6 space-y-5">
            <form onSubmit={handleRoomEnterSubmit} className="space-y-2.5">
              <label
                htmlFor="student-room-code"
                className="block text-sm font-bold text-[#17231e] dark:text-[#e6eee9]"
              >
                Vào phòng thi (mã phòng do giáo viên cấp)
              </label>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  id="student-room-code"
                  type="text"
                  value={roomInput}
                  onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
                  placeholder="Nhập mã phòng (VD: PT4K9M) hoặc dán link phòng..."
                  className="flex-1 px-3.5 py-2.5 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] font-mono text-sm uppercase focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                />
                <button
                  type="submit"
                  disabled={!roomInput.trim()}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#f2c14e] hover:bg-[#e5b33d] disabled:opacity-50 text-[#17231e] text-sm font-bold transition-colors cursor-pointer shrink-0"
                >
                  <span>Vào phòng thi</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </form>

            <form onSubmit={handleExamEnterSubmit} className="pt-4 border-t border-[#dde6e1] dark:border-[#24322b] space-y-2.5">
              <div>
                <label
                  htmlFor="student-exam-code"
                  className="block text-sm font-bold text-[#17231e] dark:text-[#e6eee9] mb-1"
                >
                  Hoặc vào bằng mã đề / đường link thi lẻ
                </label>
                <p className="text-xs text-[#546960] dark:text-[#98aea3] mb-3">
                  Tài khoản Học sinh chỉ dùng để làm bài thi, nộp bài và xem kết quả (nếu giáo viên cho phép).
                </p>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    id="student-exam-code"
                    type="text"
                    value={examInput}
                    onChange={(e) => setExamInput(e.target.value)}
                    placeholder="Nhập mã đề (VD: ab12cd) hoặc dán link thi..."
                    className="flex-1 px-3.5 py-2.5 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                  />
                  <button
                    type="submit"
                    disabled={!examInput.trim()}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#14503c] hover:bg-[#104130] disabled:opacity-50 text-white text-sm font-bold transition-colors cursor-pointer shrink-0"
                  >
                    <span>Vào làm bài</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </form>

            {/* Returned Essay Score Notifications for Google Student */}
            {(loadingEssayNotices || essayNotices.length > 0) && (
              <div className="pt-4 border-t border-[#dde6e1] dark:border-[#24322b] space-y-3">
                <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#0f6b4b]" />
                  <span>Thông báo điểm &amp; Phiếu trả bài Tự luận ({essayNotices.length})</span>
                </h3>
                {loadingEssayNotices && essayNotices.length === 0 ? (
                  <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                    Đang tải danh sách điểm tự luận...
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {essayNotices.map((notice) => (
                      <div
                        key={notice.noticeId}
                        className="p-3.5 rounded-xl border border-[#cde0d6] dark:border-[#294438] bg-[#f4faf7] dark:bg-[#12201b] flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                            {notice.examTitle}
                            {!notice.seenByStudent && (
                              <span className="ml-2 text-xs font-bold text-[#c81e1e] dark:text-[#fda29b]">
                                · Mới
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                            {notice.subject || 'Toán học'} · GV: {notice.teacherName} · Trả bài{' '}
                            {new Date(notice.returnedAtMs || notice.gradedAtMs).toLocaleString('vi-VN')}
                          </div>
                          {notice.teacherNote && (
                            <p className="text-xs text-[#17231e] dark:text-[#d7e5de]">
                              Nhận xét: {notice.teacherNote}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <div className="text-right tabular-nums">
                            <div className="text-[10px] font-semibold uppercase text-[#546960] dark:text-[#98aea3]">
                              Điểm
                            </div>
                            <div className="text-lg font-extrabold text-[#c81e1e] dark:text-[#fda29b]">
                              {formatVnScore(notice.totalScore, true)}/{formatVnScore(notice.maxScore)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleOpenEssayScoreNotice(notice)}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                          >
                            <span>Xem phiếu trả bài</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-xl px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-[#546960] dark:text-[#98aea3]">
            <span className="font-semibold text-[#17231e] dark:text-[#e6eee9]">Bạn là Giáo viên?</span>{' '}
            Nếu Gmail này đã được cấp quyền kèm SĐT, hãy kích hoạt tài khoản Giáo viên để mở toàn bộ chức năng soạn đề.
          </div>
          <button
            type="button"
            onClick={onStartTeacherActivation}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#f2c14e] hover:bg-[#e5b33d] text-[#17231e] text-xs font-bold transition-colors cursor-pointer shrink-0"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>Kích hoạt Giáo viên bằng SĐT</span>
          </button>
        </div>
        {scannerQuickCard}
        {scannerModalEl}
      </div>
    );
  }

  // State A: Signed out — Role Selection Screen (Giáo viên vs Học sinh: Vào lớp bằng Mã lớp 6 ký tự / Google / Đăng ký duyệt)
  const inAppName = detectInAppBrowserName();
  const handleCopyPortalLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      onNotify?.('Đã sao chép link! Em hãy mở Chrome hoặc Safari rồi dán link này để đăng nhập Google.');
    } catch {
      onNotify?.('Hãy bấm nút ⋮ hoặc ••• ở góc trên → chọn "Mở bằng trình duyệt".');
    }
  };

  return (
    <div className="max-w-4xl mx-auto py-4 sm:py-8 space-y-6">
      <div className="text-center max-w-2xl mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#17231e] dark:text-[#e6eee9]">
          Đăng nhập theo vai trò
        </h1>
        <p className="text-sm text-[#546960] dark:text-[#98aea3] mt-2">
          Chọn đúng vai trò <strong className="text-[#17231e] dark:text-[#e6eee9]">Giáo viên</strong> hoặc{' '}
          <strong className="text-[#17231e] dark:text-[#e6eee9]">Học sinh</strong> để tiếp tục.
        </p>
      </div>

      {inAppName && (
        <div className="max-w-2xl mx-auto p-3.5 rounded-xl bg-[#fffbeb] dark:bg-[#2a220e] border border-[#f59e0b]/40 text-xs text-[#92400e] dark:text-[#fde68a] flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-start gap-2 flex-1 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#d97706]" />
            <span>
              Đang mở trong <strong>{inAppName}</strong>: Học sinh nên dùng tab <strong>Vào lớp (Mã lớp 6 ký tự)</strong> không cần Google, hoặc bấm <strong>⋮ / •••</strong> chọn <strong>Mở bằng trình duyệt (Chrome / Safari)</strong> nếu cần đăng nhập Google.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyPortalLink()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#d97706] text-white font-bold text-[11px] hover:brightness-95 shrink-0 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Sao chép link</span>
          </button>
        </div>
      )}

      {verifyError && (
        <div className="max-w-2xl mx-auto p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300 text-center">
          {verifyError}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
        {/* Card 1: Teacher Role */}
        <section className="bg-white dark:bg-[#17211d] border-2 border-[#14503c] dark:border-[#2a7259] rounded-2xl overflow-hidden flex flex-col shadow-sm">
          <div className="bg-[#14503c] text-white px-6 py-4 border-b-4 border-[#f2c14e]">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#f2c14e]">
                <UserCheck className="w-4 h-4" />
                <span>Vai trò: Giáo viên</span>
              </span>
              <span className="text-[11px] font-semibold text-white/80">Toàn bộ chức năng</span>
            </div>
            <h2 className="text-lg font-bold mt-1.5">Dành cho Giáo viên soạn đề &amp; quản lý lớp</h2>
          </div>

          <form onSubmit={handleTeacherLoginSubmit} className="p-6 flex-1 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <p className="text-xs text-[#546960] dark:text-[#98aea3] leading-relaxed">
                Nhập đề từ file Word / PDF / LaTeX, tạo lớp học với mã 6 ký tự (VD: <span className="font-mono font-bold">CL11A7</span>), giao đề thi trực tuyến và xem bảng điểm thống kê lớp.
              </p>

              <div className="p-3.5 rounded-xl bg-[#f3f6f4] dark:bg-[#101714] border border-[#dde6e1] dark:border-[#24322b] space-y-2">
                <label
                  htmlFor="login-teacher-phone"
                  className="block text-xs font-bold text-[#17231e] dark:text-[#e6eee9]"
                >
                  SĐT đã cấp quyền (cho giáo viên đăng nhập lần đầu)
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-[#546960] dark:text-[#98aea3] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="login-teacher-phone"
                    type="tel"
                    value={teacherPhone}
                    onChange={(e) => setTeacherPhone(e.target.value)}
                    placeholder="VD: 0912345678 (bỏ trống nếu đã kích hoạt)"
                    className="w-full pl-9 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#17211d] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                  />
                </div>
                <p className="text-[11px] text-[#546960] dark:text-[#98aea3] leading-relaxed">
                  Lần đầu đăng nhập, hệ thống đối chiếu đúng <strong>Email Google + SĐT</strong> đã được cấp để mở full chức năng.
                </p>
              </div>
            </div>

            <button
              type="submit"
              disabled={authBusy}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#14503c] hover:bg-[#104130] disabled:opacity-60 text-white text-sm font-bold transition-colors cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              <span>{authBusy ? 'Đang đăng nhập...' : 'Đăng nhập Google — Giáo viên'}</span>
            </button>
          </form>
        </section>

        {/* Card 2: Student Role (Classroom Code Login + Google Login + Admin-Approved Registration) */}
        <section className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-2xl overflow-hidden flex flex-col shadow-sm">
          <div className="bg-[#f8faf9] dark:bg-[#141d19] px-6 py-4 border-b border-[#dde6e1] dark:border-[#24322b]">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#14503c] dark:text-[#8fd3b6]">
                <GraduationCap className="w-4 h-4" />
                <span>Vai trò: Học sinh</span>
              </span>
              <span className="text-[11px] font-semibold text-[#546960] dark:text-[#98aea3]">
                Vào lớp &amp; làm bài
              </span>
            </div>
            <h2 className="text-lg font-bold text-[#17231e] dark:text-[#e6eee9] mt-1.5">
              Dành cho Học sinh dự thi
            </h2>
          </div>

          {/* 3-mode Tabs: Vào lớp (Mã lớp) | Google | Đăng ký duyệt */}
          <div className="grid grid-cols-3 border-b border-[#dde6e1] dark:border-[#24322b] bg-[#f8faf9] dark:bg-[#131b18] text-[11px] sm:text-xs font-bold">
            <button
              type="button"
              onClick={() => {
                setStudentCardMode('classroom');
                setClassError('');
              }}
              className={`py-2.5 px-1 inline-flex items-center justify-center gap-1 border-b-2 transition-colors cursor-pointer ${
                studentCardMode === 'classroom'
                  ? 'border-[#14503c] text-[#14503c] dark:border-[#8fd3b6] dark:text-[#8fd3b6] bg-white dark:bg-[#17211d]'
                  : 'border-transparent text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white'
              }`}
            >
              <Hash className="w-3.5 h-3.5 shrink-0" />
              <span>Vào lớp</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setStudentCardMode('google');
                setRegError('');
              }}
              className={`py-2.5 px-1 inline-flex items-center justify-center gap-1 border-b-2 transition-colors cursor-pointer ${
                studentCardMode === 'google'
                  ? 'border-[#14503c] text-[#14503c] dark:border-[#8fd3b6] dark:text-[#8fd3b6] bg-white dark:bg-[#17211d]'
                  : 'border-transparent text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white'
              }`}
            >
              <LogIn className="w-3.5 h-3.5 shrink-0" />
              <span>Google</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setStudentCardMode('register');
                setRegError('');
              }}
              className={`py-2.5 px-1 inline-flex items-center justify-center gap-1 border-b-2 transition-colors cursor-pointer ${
                studentCardMode === 'register'
                  ? 'border-[#14503c] text-[#14503c] dark:border-[#8fd3b6] dark:text-[#8fd3b6] bg-white dark:bg-[#17211d]'
                  : 'border-transparent text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white'
              }`}
            >
              {regSettings.registrationOpen ? (
                <UserPlus className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Lock className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{regSettings.registrationOpen ? 'Đăng ký TK' : 'Đăng ký (Khóa)'}</span>
            </button>
          </div>

          {/* Tab 1: Classroom Code (6-char e.g. CL11A7) + Info + Password */}
          {studentCardMode === 'classroom' && (
            <form onSubmit={handleClassroomSubmit} className="p-6 flex-1 flex flex-col justify-between gap-4">
              <div className="space-y-3.5">
                {/* Sub-toggle: First-time join vs Returning login */}
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[#f3f6f4] dark:bg-[#101714] border border-[#dde6e1] dark:border-[#24322b] text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => {
                      setClassAuthAction('join');
                      setClassError('');
                    }}
                    className={`py-1.5 rounded-md transition-colors cursor-pointer ${
                      classAuthAction === 'join'
                        ? 'bg-[#14503c] text-white'
                        : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white'
                    }`}
                  >
                    Lần đầu vào lớp
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setClassAuthAction('login');
                      setClassError('');
                    }}
                    className={`py-1.5 rounded-md transition-colors cursor-pointer ${
                      classAuthAction === 'login'
                        ? 'bg-[#14503c] text-white'
                        : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white'
                    }`}
                  >
                    Đã có tài khoản
                  </button>
                </div>

                <p className="text-xs text-[#546960] dark:text-[#98aea3] leading-relaxed">
                  {classAuthAction === 'join'
                    ? 'Nhập đúng mã lớp 6 ký tự từ giáo viên (VD: CL11A7), thông tin và mật khẩu tự đặt để vào lớp ngay.'
                    : 'Nhập mã lớp 6 ký tự, tài khoản (SĐT/Email) và mật khẩu em đã đặt trước đó để vào lớp.'}
                </p>

                {/* 6-char Class Code */}
                <div>
                  <label
                    htmlFor="student-class-code"
                    className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                  >
                    Mã lớp (6 ký tự chữ &amp; số) <span className="text-red-600">*</span>
                  </label>
                  <div className="relative">
                    <Hash className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="student-class-code"
                      type="text"
                      required
                      maxLength={6}
                      value={classCodeInput}
                      onChange={(e) => setClassCodeInput(normalizeClassCode(e.target.value))}
                      placeholder="VD: CL11A7"
                      className="w-full pl-8 pr-12 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] font-mono text-sm font-bold tracking-widest uppercase focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-mono text-[#546960] dark:text-[#98aea3]">
                      {classCodeInput.length}/6
                    </span>
                  </div>
                  {previewChecking && (
                    <p className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-1">
                      Đang kiểm tra mã lớp...
                    </p>
                  )}
                  {!previewChecking && previewClassroom && (
                    <p className="text-[11px] font-semibold text-[#14503c] dark:text-[#8fd3b6] mt-1 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {previewClassroom.name}
                        {previewClassroom.school ? ` · ${previewClassroom.school}` : ''}
                        {!previewClassroom.active ? ' (đang tạm khóa)' : ''}
                      </span>
                    </p>
                  )}
                  {!previewChecking && previewNotFound && (
                    <p className="text-[11px] font-semibold text-red-600 dark:text-red-400 mt-1">
                      Không tìm thấy lớp với mã &quot;{classCodeInput}&quot;. Hãy kiểm tra lại mã từ giáo viên.
                    </p>
                  )}
                </div>

                {/* Full Name (first-time join) */}
                {classAuthAction === 'join' && (
                  <div>
                    <label
                      htmlFor="student-class-fullname"
                      className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                    >
                      Họ và tên <span className="text-red-600">*</span>
                    </label>
                    <div className="relative">
                      <User className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="student-class-fullname"
                        type="text"
                        required
                        value={classFullName}
                        onChange={(e) => setClassFullName(e.target.value)}
                        placeholder="VD: Nguyễn Minh Anh"
                        className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>
                  </div>
                )}

                {/* Account Identifier (Phone, Email, or Username) */}
                <div>
                  <label
                    htmlFor="student-class-account"
                    className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                  >
                    SĐT, Email hoặc Tên đăng nhập <span className="text-red-600">*</span>
                  </label>
                  <div className="relative">
                    <Phone className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="student-class-account"
                      type="text"
                      required
                      value={classAccountId}
                      onChange={(e) => setClassAccountId(e.target.value)}
                      placeholder="VD: 0912345678 hoặc an11a7@gmail.com"
                      className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                    />
                  </div>
                </div>

                {/* School (optional on first-time join) */}
                {classAuthAction === 'join' && (
                  <div>
                    <label
                      htmlFor="student-class-school"
                      className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                    >
                      Trường (tùy chọn)
                    </label>
                    <div className="relative">
                      <Building2 className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="student-class-school"
                        type="text"
                        value={classSchool}
                        onChange={(e) => setClassSchool(e.target.value)}
                        placeholder="VD: THPT Chi Lăng"
                        className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>
                  </div>
                )}

                {/* Password */}
                <div>
                  <label
                    htmlFor="student-class-password"
                    className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                  >
                    {classAuthAction === 'join' ? 'Mật khẩu tự đặt (tối thiểu 6 ký tự)' : 'Mật khẩu'}{' '}
                    <span className="text-red-600">*</span>
                  </label>
                  <div className="relative">
                    <Lock className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="student-class-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={classAuthAction === 'join' ? 6 : 1}
                      value={classPassword}
                      onChange={(e) => setClassPassword(e.target.value)}
                      placeholder={classAuthAction === 'join' ? 'Tạo mật khẩu dễ nhớ (≥ 6 ký tự)' : 'Nhập mật khẩu của em'}
                      className="w-full pl-8 pr-10 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#546960] hover:text-[#17231e] dark:hover:text-white cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {classError && (
                  <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300 leading-relaxed">
                    {classError}
                  </div>
                )}
              </div>

              <div className="space-y-3">
                <button
                  type="submit"
                  disabled={classSubmitting || classCodeInput.length !== 6}
                  className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#f2c14e] hover:bg-[#e5b33d] disabled:opacity-55 text-[#17231e] text-sm font-bold transition-colors cursor-pointer"
                >
                  <ArrowRight className="w-4 h-4" />
                  <span>
                    {classSubmitting
                      ? 'Đang vào lớp...'
                      : classAuthAction === 'join'
                        ? 'Đăng ký & Vào lớp ngay'
                        : 'Đăng nhập vào lớp'}
                  </span>
                </button>

                {/* Quick exam code entry */}
                <div className="pt-3 border-t border-[#dde6e1] dark:border-[#24322b] flex items-center justify-between text-[11px] text-[#546960] dark:text-[#98aea3]">
                  <span>Hoặc vào nhanh bằng link thi / Google</span>
                  <button
                    type="button"
                    onClick={() => setStudentCardMode('google')}
                    className="font-bold text-[#14503c] dark:text-[#8fd3b6] hover:underline cursor-pointer"
                  >
                    Dùng Google / Mã đề
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Tab 2: Google Login + Direct Exam Code */}
          {studentCardMode === 'google' && (
            <div className="p-6 flex-1 flex flex-col justify-between gap-5">
              <div className="space-y-4">
                <p className="text-xs text-[#546960] dark:text-[#98aea3] leading-relaxed">
                  Đăng nhập bằng tài khoản Google với vai trò Học sinh để làm bài, lưu kết quả nộp bài về cho giáo viên và xem điểm (hỗ trợ cả tài khoản email trường/chưa xác thực).
                </p>

                <button
                  type="button"
                  disabled={authBusy}
                  onClick={onLoginAsStudent}
                  className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#f2c14e] hover:bg-[#e7b540] disabled:opacity-60 text-[#17231e] text-sm font-bold transition-colors cursor-pointer"
                >
                  <LogIn className="w-4 h-4" />
                  <span>{authBusy ? 'Đang đăng nhập...' : 'Đăng nhập Google — Học sinh'}</span>
                </button>

                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => setStudentCardMode('classroom')}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:underline cursor-pointer"
                  >
                    <Hash className="w-3.5 h-3.5" />
                    <span>Không dùng Google? Vào lớp bằng mã lớp 6 ký tự</span>
                  </button>
                </div>
              </div>

              <div className="pt-4 border-t border-[#dde6e1] dark:border-[#24322b] space-y-3">
                <form onSubmit={handleRoomEnterSubmit} className="space-y-1.5">
                  <label
                    htmlFor="quick-student-room"
                    className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3]"
                  >
                    Vào phòng thi theo mã phòng giáo viên gửi:
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="quick-student-room"
                      type="text"
                      value={roomInput}
                      onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
                      placeholder="Mã phòng (VD: PT4K9M)..."
                      className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] font-mono text-sm uppercase focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                    />
                    <button
                      type="submit"
                      disabled={!roomInput.trim()}
                      className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg bg-[#14503c] text-white hover:bg-[#0f3f2f] disabled:opacity-40 text-xs font-bold whitespace-nowrap cursor-pointer"
                    >
                      <span>Vào phòng</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </form>

                <form onSubmit={handleExamEnterSubmit} className="space-y-1.5">
                  <label
                    htmlFor="quick-student-exam"
                    className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3]"
                  >
                    Hoặc vào thẳng bài thi lẻ bằng mã đề / link:
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="quick-student-exam"
                      type="text"
                      value={examInput}
                      onChange={(e) => setExamInput(e.target.value)}
                      placeholder="Mã đề (VD: ab12cd) hoặc link..."
                      className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                    />
                    <button
                      type="submit"
                      disabled={!examInput.trim()}
                      className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg border border-[#14503c] text-[#14503c] dark:border-[#8fd3b6] dark:text-[#8fd3b6] hover:bg-[#14503c]/5 disabled:opacity-40 text-xs font-bold whitespace-nowrap cursor-pointer"
                    >
                      <span>Vào thi</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Tab 3: Student Account Registration (Auto-approved by default until locked by Admin) */}
          {studentCardMode === 'register' && (
            !regSettings.registrationOpen ? (
              <div className="p-6 flex-1 flex flex-col justify-between gap-5">
                <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 p-5 space-y-2.5 text-center">
                  <div className="w-10 h-10 rounded-full bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 flex items-center justify-center mx-auto">
                    <Lock className="w-5 h-5" />
                  </div>
                  <h3 className="text-sm font-bold text-amber-900 dark:text-amber-200">
                    Chức năng đăng ký tài khoản hiện đang khóa
                  </h3>
                  <p className="text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                    Quản trị viên đã tạm khóa nhận đăng ký tài khoản Học sinh mới. Em vẫn có thể vào lớp bằng mã lớp 6 ký tự hoặc đăng nhập Google để làm bài thi.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setStudentCardMode('classroom')}
                  className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#14503c] hover:bg-[#104130] text-white text-sm font-bold transition-colors cursor-pointer"
                >
                  <Hash className="w-4 h-4" />
                  <span>Vào lớp bằng mã lớp 6 ký tự</span>
                </button>
              </div>
            ) : (
              <form onSubmit={handleStudentRegisterSubmit} className="p-6 flex-1 flex flex-col justify-between gap-4">
                <div className="space-y-3">
                  <p className="text-xs text-[#546960] dark:text-[#98aea3] leading-relaxed">
                    {regSettings.autoApprove ? (
                      <>
                        Điền đầy đủ thông tin bên dưới để đăng ký tài khoản Học sinh. Tài khoản sẽ được{' '}
                        <strong className="text-[#14503c] dark:text-[#8fd3b6]">xác nhận tự động ngay</strong> sau khi đăng ký.
                      </>
                    ) : (
                      <>
                        Điền đầy đủ thông tin bên dưới để gửi yêu cầu đăng ký tài khoản Học sinh vào{' '}
                        <strong>trang quản trị duyệt</strong>.
                      </>
                    )}
                  </p>

                  {regSuccess && (
                    <div className="p-3.5 rounded-xl bg-[#eef6f2] dark:bg-[#14271f] border border-[#b7d8c9] dark:border-[#284f3f] text-xs text-[#14503c] dark:text-[#8fd3b6] space-y-1">
                      <div className="flex items-center gap-1.5 font-bold">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>
                          {regSuccess.status === 'approved'
                            ? 'Đăng ký & xác nhận tài khoản thành công!'
                            : 'Đã gửi đăng ký thành công!'}
                        </span>
                      </div>
                      <p className="leading-relaxed">
                        Hồ sơ của <strong>{regSuccess.fullName}</strong> ({regSuccess.email} · Lớp {regSuccess.cls} ·{' '}
                        {regSuccess.school}){' '}
                        {regSuccess.status === 'approved'
                          ? 'đã được xác nhận tự động. Em có thể đăng nhập để làm bài thi ngay.'
                          : 'đã được chuyển vào trang quản trị chờ duyệt.'}
                      </p>
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="student-reg-email"
                      className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                    >
                      Tài khoản Email (Gmail) <span className="text-red-600">*</span>
                    </label>
                    <div className="relative">
                      <Mail className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="student-reg-email"
                        type="email"
                        required
                        value={regEmail}
                        onChange={(e) => setRegEmail(e.target.value)}
                        placeholder="hocsinh@gmail.com"
                        className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="student-reg-phone"
                      className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                    >
                      Số điện thoại <span className="text-red-600">*</span>
                    </label>
                    <div className="relative">
                      <Phone className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="student-reg-phone"
                        type="tel"
                        required
                        value={regPhone}
                        onChange={(e) => setRegPhone(e.target.value)}
                        placeholder="VD: 0912345678"
                        className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>
                    {regPhone.trim() && regPhonePreview && (
                      <p className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5">
                        Chuẩn hóa: <span className="font-mono font-semibold">{regPhonePreview}</span>
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="student-reg-name"
                      className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                    >
                      Họ và tên <span className="text-red-600">*</span>
                    </label>
                    <div className="relative">
                      <User className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="student-reg-name"
                        type="text"
                        required
                        value={regFullName}
                        onChange={(e) => setRegFullName(e.target.value)}
                        placeholder="VD: Nguyễn Văn An"
                        className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="student-reg-cls"
                        className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                      >
                        Lớp <span className="text-red-600">*</span>
                      </label>
                      <input
                        id="student-reg-cls"
                        type="text"
                        required
                        value={regCls}
                        onChange={(e) => setRegCls(e.target.value)}
                        placeholder="VD: 12A1"
                        className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="student-reg-school"
                        className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                      >
                        Trường <span className="text-red-600">*</span>
                      </label>
                      <div className="relative">
                        <Building2 className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          id="student-reg-school"
                          type="text"
                          required
                          value={regSchool}
                          onChange={(e) => setRegSchool(e.target.value)}
                          placeholder="VD: THPT Chi Lăng"
                          className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                        />
                      </div>
                    </div>
                  </div>

                  {regError && (
                    <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300 leading-relaxed">
                      {regError}
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={regSubmitting}
                  className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#14503c] hover:bg-[#104130] disabled:opacity-60 text-white text-sm font-bold transition-colors cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>
                    {regSubmitting
                      ? 'Đang xử lý...'
                      : regSettings.autoApprove
                        ? 'Đăng ký & Xác nhận ngay'
                        : 'Đăng ký gửi quản trị duyệt'}
                  </span>
                </button>
              </form>
            )
          )}
        </section>
      </div>

      {scannerQuickCard}
      {scannerModalEl}
    </div>
  );
}
