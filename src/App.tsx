import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, LogIn, LogOut, Moon, Palette, ShieldCheck, Sun } from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  DEFAULT_EXAM_ANTICHEAT_CONFIG,
  DEFAULT_EXAM_RESULT_OPTIONS,
  resolveExamAntiCheatConfig,
  resolveExamResultOptions,
  resolveExamShuffleConfig,
  type ClassroomStudentSession,
  type ExamDraft,
  type ExamKeyRecord,
  type ExamResultOptions,
  type FileImportSummary,
  type ParsedQuestion,
  type PortableExamPayload,
  type UserProfile,
} from './types/exam';
import {
  activateTeacherWithPhone,
  clearPendingAuthIntent,
  deleteExamFromCloud,
  ensureAdminProfile,
  ensureStudentProfile,
  fetchUserProfile,
  formatFirestoreErrorForUser,
  isAdminEmail,
  isStandalonePWA,
  listStudentRegistrations,
  listTeacherExams,
  loginWithGoogle,
  logoutUser,
  normalizeClassCode,
  peekPendingAuthIntent,
  resolveGoogleRedirectResult,
  saveExamToCloud,
  setExamLinkLocked,
  setExamMaxAttempts,
  setExamSolutionVideoUrl,
  subscribeAuth,
  updateExamResultOptions,
} from './lib/firebase';
import { normalizeRoomCode } from './types/exam';
import {
  auditExam,
  DEFAULT_EXAM_SRC,
  extractLatexMetadata,
  parsePlainTextExam,
} from './lib/mathParser';
import { decodePortableExamFromHash } from './lib/webExport';
import {
  recreateQuestionFromImageInExam,
  rescanSingleQuestionInExam,
} from './lib/wordQuestionPipeline';
import {
  DEFAULT_UI_PREFERENCES,
  applyUiPreferencesToDom,
  loadUiPreferences,
  saveUiPreferences,
  type AppSurfaceMode,
  type UiPreferences,
} from './lib/uiPreferences';
import { ExamInfoTab } from './components/ExamInfoTab';
import { ExamEditorTab } from './components/ExamEditorTab';
import { ExamAuditTab, questionFingerprint } from './components/ExamAuditTab';
import { WebLinkExporter } from './components/WebLinkExporter';
import { StatsTab } from './components/StatsTab';
import { StudentExamView } from './components/StudentExamView';
import { StudentExamRoomView } from './components/StudentExamRoomView';
import { RolePortalView } from './components/RolePortalView';
import { TeacherAccessManagerModal } from './components/TeacherAccessManagerModal';
import { AppearanceSettingsModal } from './components/AppearanceSettingsModal';
import { LogoutConfirmModal } from './components/LogoutConfirmModal';
import { MyExamsTab } from './components/MyExamsTab';
import { ClassroomsTab } from './components/ClassroomsTab';
import { ExamRoomsTab } from './components/ExamRoomsTab';
import { EssayExamsTab } from './components/EssayExamsTab';
import { EssayGradingTab } from './components/EssayGradingTab';
import { VideoLibraryTab } from './components/VideoLibraryTab';
import { StudentEssayView } from './components/StudentEssayView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import { StudentViewPreviewModal } from './components/StudentViewPreviewModal';
import { normalizeEssayCode } from './types/essay';

type TeacherTab = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

interface RouteState {
  view: 'teacher' | 'student_online' | 'student_room' | 'student_portable' | 'student_essay';
  examCode?: string;
  submissionId?: string;
  roomCode?: string;
  portableExam?: PortableExamPayload;
}

function parseCurrentRoute(): RouteState {
  if (typeof window === 'undefined') return { view: 'teacher' };

  const hash = window.location.hash || '';
  if (hash.startsWith('#web=')) {
    const decoded = decodePortableExamFromHash(hash);
    if (decoded) {
      return { view: 'student_portable', portableExam: decoded };
    }
  }

  const hashPhong = hash.match(/^#phong-([a-z0-9_-]+)$/i);
  if (hashPhong) {
    return { view: 'student_room', roomCode: normalizeRoomCode(hashPhong[1]) };
  }

  const hashTuLuan = hash.match(/^#tuluan-([a-z0-9_-]+)$/i);
  if (hashTuLuan) {
    return { view: 'student_essay', examCode: normalizeEssayCode(hashTuLuan[1]) };
  }

  const hashDe = hash.match(/^#de-([a-z0-9_-]+)$/i);
  if (hashDe) {
    return { view: 'student_online', examCode: hashDe[1].toLowerCase() };
  }

  const params = new URLSearchParams(window.location.search);
  const queryPhong = params.get('phong');
  if (queryPhong && queryPhong.trim()) {
    return { view: 'student_room', roomCode: normalizeRoomCode(queryPhong) };
  }

  const queryTuLuan = params.get('tuluan');
  if (queryTuLuan && queryTuLuan.trim()) {
    const queryTraBai = params.get('traba');
    return {
      view: 'student_essay',
      examCode: normalizeEssayCode(queryTuLuan),
      ...(queryTraBai && queryTraBai.trim() ? { submissionId: queryTraBai.trim() } : {}),
    };
  }

  const queryDe = params.get('de');
  if (queryDe && queryDe.trim()) {
    return { view: 'student_online', examCode: queryDe.trim().toLowerCase() };
  }

  return { view: 'teacher' };
}

function parseInitialClassCode(): string {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  const queryLop = params.get('lop');
  if (queryLop && queryLop.trim()) {
    return normalizeClassCode(queryLop);
  }
  const hashLop = (window.location.hash || '').match(/^#lop-([a-z0-9]{6})$/i);
  if (hashLop) {
    return normalizeClassCode(hashLop[1]);
  }
  return '';
}

function createInitialDraft(): ExamDraft {
  return {
    code: '',
    name: 'Kiểm tra 15 phút',
    school: '',
    cls: '',
    minutes: 0,
    maxAttempts: 0,
    show: true,
    solutionVideoUrl: '',
    resultOptions: { ...DEFAULT_EXAM_RESULT_OPTIONS },
    antiCheat: { ...DEFAULT_EXAM_ANTICHEAT_CONFIG },
    src: DEFAULT_EXAM_SRC,
  };
}

function formatGoogleAuthError(err: unknown): string | null {
  const code = (err as { code?: string })?.code || '';
  const msg = err instanceof Error ? err.message : '';
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    code === 'auth/redirect-cancelled-by-user' ||
    msg.includes('popup-closed-by-user')
  ) {
    return null;
  }
  if (code === 'auth/webview-unsupported') {
    return 'Trình duyệt trong Zalo / Messenger không hỗ trợ đăng nhập Google. Hãy bấm ⋮ / ••• chọn "Mở bằng trình duyệt" (Chrome / Safari), hoặc chọn tab "Vào lớp" bằng Mã lớp 6 ký tự (không cần Google).';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'Tên miền hiện tại chưa được cấp quyền đăng nhập Firebase Auth.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Trình duyệt trên điện thoại đang chặn cửa sổ đăng nhập Google. Hãy bật cho phép cửa sổ bật lên (Popup), mở bằng Chrome / Safari, hoặc đăng nhập bằng Mã lớp 6 ký tự.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Lỗi kết nối mạng khi đăng nhập Google. Hãy kiểm tra Wi-Fi/4G và thử lại.';
  }
  if (
    code === 'auth/missing-initial-state' ||
    code === 'auth/web-storage-unsupported' ||
    code === 'auth/operation-not-supported-in-this-environment'
  ) {
    return isStandalonePWA()
      ? 'Trình duyệt chặn cookie/cửa sổ đăng nhập trong app. Hãy mở trực tiếp bằng Chrome / Safari, hoặc dùng Mã lớp 6 ký tự.'
      : 'Trình duyệt đang chặn đăng nhập Google (thường gặp trên Zalo/ẩn danh). Hãy mở bằng Chrome / Safari thường hoặc dùng Mã lớp 6 ký tự.';
  }
  if (code === 'auth/user-disabled') {
    return 'Tài khoản Google này đang bị vô hiệu hóa trên hệ thống.';
  }
  if (code === 'auth/internal-error') {
    return isStandalonePWA()
      ? 'Không mở được cửa sổ đăng nhập Google trong ứng dụng. Hãy thử bấm đăng nhập lại hoặc mở link trực tiếp trên Chrome / Safari.'
      : 'Không mở được cửa sổ đăng nhập Google. Hãy tải lại trang hoặc mở bằng trình duyệt Chrome / Safari.';
  }
  if (code) {
    return `Không đăng nhập được (${code}). Hãy thử mở bằng trình duyệt Chrome / Safari hoặc dùng Mã lớp 6 ký tự.`;
  }
  return 'Không đăng nhập được (nếu đang mở trong Zalo/Messenger, hãy chọn "Mở bằng trình duyệt Chrome/Safari" hoặc dùng Mã lớp 6 ký tự).';
}

export default function App() {
  const [route, setRoute] = useState<RouteState>(() => parseCurrentRoute());
  const [openedFromTeacher, setOpenedFromTeacher] = useState(false);
  const [tab, setTab] = useState<TeacherTab>(5);
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [pendingTeacherVerify, setPendingTeacherVerify] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [verifyError, setVerifyError] = useState('');
  const [accessManagerOpen, setAccessManagerOpen] = useState(false);
  const [pendingStudentCount, setPendingStudentCount] = useState(0);
  const [classroomSession, setClassroomSession] = useState<ClassroomStudentSession | null>(null);
  const [initialClassCode, setInitialClassCode] = useState<string>(() => parseInitialClassCode());

  const handlingExplicitLoginRef = useRef(false);
  const activeAccountUidRef = useRef<string | null>(null);

  const [draft, setDraft] = useState<ExamDraft>(() => createInitialDraft());
  const [lastImport, setLastImport] = useState<FileImportSummary | null>(null);
  const [verifiedMap, setVerifiedMap] = useState<Record<number, string>>({});
  const [focusLine, setFocusLine] = useState<{ line: number; seq: number } | null>(null);
  const [openShuffleSignal, setOpenShuffleSignal] = useState(0);
  const [pendingBatchFiles, setPendingBatchFiles] = useState<File[] | null>(null);
  const [statsSelectedCode, setStatsSelectedCode] = useState<string>('');
  const [statsInitialMode, setStatsInitialMode] = useState<'exam' | 'class'>('exam');
  const [statsSelectedClassCode, setStatsSelectedClassCode] = useState<string>('');
  const [essayGradingExamCode, setEssayGradingExamCode] = useState<string>('');
  const [cloudExams, setCloudExams] = useState<ExamKeyRecord[]>([]);
  const [loadingExams, setLoadingExams] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rescanningIndices, setRescanningIndices] = useState<number[]>([]);
  const [rescanningAll, setRescanningAll] = useState(false);
  const [toast, setToast] = useState('');
  const [uiPrefs, setUiPrefs] = useState<UiPreferences>(() => loadUiPreferences());
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [appearancePrioritizeExam, setAppearancePrioritizeExam] = useState(false);
  const [isStudentTaking, setIsStudentTaking] = useState(false);
  const [logoutConfirmMode, setLogoutConfirmMode] = useState<null | 'google' | 'classroom'>(null);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [studentPreviewTarget, setStudentPreviewTarget] = useState<{
    exam: ExamDraft;
    questions?: ParsedQuestion[];
  } | null>(null);

  const handleOpenStudentViewPreview = useCallback(
    (targetExam: ExamDraft, targetQuestions?: ParsedQuestion[]) => {
      setStudentPreviewTarget({ exam: targetExam, questions: targetQuestions });
    },
    [],
  );

  // Sync full UI & exam appearance preferences to <html> and localStorage
  useEffect(() => {
    applyUiPreferencesToDom(uiPrefs);
    saveUiPreferences(uiPrefs);
  }, [uiPrefs]);

  const notify = useCallback((message: string) => {
    setToast(message);
  }, []);

  const handleUpdateUiPrefs = useCallback((patch: Partial<UiPreferences>) => {
    setUiPrefs((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetUiPrefs = useCallback(() => {
    setUiPrefs({ ...DEFAULT_UI_PREFERENCES });
    notify('Đã khôi phục giao diện mặc định.');
  }, [notify]);

  const openAppearanceModal = useCallback((prioritizeExam = false) => {
    setAppearancePrioritizeExam(prioritizeExam);
    setAppearanceOpen(true);
  }, []);

  const cycleSurfaceMode = useCallback(() => {
    setUiPrefs((prev) => {
      const order: AppSurfaceMode[] = ['light', 'sepia', 'dark'];
      const next = order[(order.indexOf(prev.surface) + 1) % order.length];
      return { ...prev, surface: next };
    });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 5200);
    return () => clearTimeout(t);
  }, [toast]);

  // Auto-load the attached 22-question sample exam (De_Cum1_Bangoc) cleanly on initial open
  useEffect(() => {
    if (route.view !== 'teacher') return;
    let cancelled = false;
    fetch('/assets/aistudio/De_Cum1_Bangoc_ab74443d.txt')
      .then((res) => (res.ok ? res.text() : ''))
      .then((raw) => {
        if (cancelled || !raw.trim()) return;
        const parsed = parsePlainTextExam(raw);
        if (parsed.questionCount === 0) return;
        const meta = extractLatexMetadata(raw);
        setDraft((prev) => {
          if (prev.src !== DEFAULT_EXAM_SRC) return prev;
          return {
            ...prev,
            name: meta.name || prev.name,
            school: meta.school || prev.school,
            cls: meta.cls || prev.cls,
            minutes: meta.minutes ?? prev.minutes,
            src: parsed.latex,
          };
        });
        setLastImport({
          fileName: 'De_Cum1_Bangoc.tex (Đề mẫu 22 câu)',
          fileType: 'tex',
          latex: parsed.latex,
          questionCount: parsed.questionCount,
          detectedAnswerCount: parsed.detectedAnswerCount,
          extractedImages: 0,
          extractedTables: 0,
          notes: parsed.notes,
          detectedMeta: Object.keys(meta).length > 0 ? meta : undefined,
        });
      })
      .catch(() => {
        // Fallback silently to DEFAULT_EXAM_SRC
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Listen for browser URL hash/popstate changes
  useEffect(() => {
    const onNav = () => {
      setRoute(parseCurrentRoute());
      const nextCls = parseInitialClassCode();
      if (nextCls) setInitialClassCode(nextCls);
    };
    window.addEventListener('hashchange', onNav);
    window.addEventListener('popstate', onNav);
    return () => {
      window.removeEventListener('hashchange', onNav);
      window.removeEventListener('popstate', onNav);
    };
  }, []);

  // Complete any pending Google signInWithRedirect flow (used on installed PWAs / mobile browsers)
  useEffect(() => {
    let cancelled = false;
    resolveGoogleRedirectResult().then(({ error }) => {
      if (cancelled || !error) return;
      const friendly = formatGoogleAuthError(error);
      if (friendly) {
        setVerifyError(friendly);
        notify(friendly);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [notify]);

  // Auth subscription & automatic role profile restoration (also completes redirect login intents)
  useEffect(() => {
    return subscribeAuth(async (u) => {
      setUser(u);
      setAuthReady(true);
      if (u) {
        setClassroomSession(null);
      }

      if (!u) {
        setUserProfile(null);
        setPendingTeacherVerify(false);
        setVerifyError('');
        setProfileLoading(false);
        return;
      }

      if (handlingExplicitLoginRef.current) {
        return;
      }

      const pendingIntent = peekPendingAuthIntent();
      setProfileLoading(true);
      try {
        if (isAdminEmail(u.email)) {
          clearPendingAuthIntent();
          const adminProf = await ensureAdminProfile(u);
          setUserProfile(adminProf);
          setPendingTeacherVerify(false);
          if (pendingIntent) {
            notify('Đã đăng nhập với vai trò Quản trị viên (Giáo viên toàn quyền).');
          }
          return;
        }

        if (pendingIntent?.role === 'student') {
          clearPendingAuthIntent();
          const studentProf = await ensureStudentProfile(u);
          setUserProfile(studentProf);
          setPendingTeacherVerify(false);
          notify(
            studentProf.role === 'teacher' || studentProf.role === 'admin'
              ? 'Đã đăng nhập tài khoản Giáo viên.'
              : 'Đã đăng nhập với vai trò Học sinh.',
          );
          return;
        }

        const existing = await fetchUserProfile(u.uid);

        if (pendingIntent?.role === 'teacher') {
          clearPendingAuthIntent();
          if (existing && (existing.role === 'teacher' || existing.role === 'admin') && existing.verifiedTeacher) {
            setUserProfile(existing);
            setPendingTeacherVerify(false);
            notify('Đã đăng nhập thành công với vai trò Giáo viên.');
            return;
          }
          if (pendingIntent.phone?.trim()) {
            const result = await activateTeacherWithPhone(u, pendingIntent.phone);
            if (result.status === 'verified' && result.profile) {
              setUserProfile(result.profile);
              setPendingTeacherVerify(false);
              setVerifyError('');
              notify('Kích hoạt Giáo viên thành công! Bạn đã có toàn bộ chức năng.');
              return;
            }
            setUserProfile(existing);
            setPendingTeacherVerify(true);
            setVerifyError(result.message || 'Không thể xác thực thông tin Giáo viên.');
            return;
          }
          setUserProfile(existing);
          setPendingTeacherVerify(true);
          notify('Vui lòng nhập SĐT giáo viên đã được cấp quyền để hoàn tất kích hoạt lần đầu.');
          return;
        }

        if (existing) {
          setUserProfile(existing);
          setPendingTeacherVerify(false);
        } else if (parseCurrentRoute().view !== 'teacher') {
          const studentProf = await ensureStudentProfile(u);
          setUserProfile(studentProf);
          setPendingTeacherVerify(false);
        } else {
          // Existing Google session without role profile yet -> prompt first-time verification or student choice
          setUserProfile(null);
          setPendingTeacherVerify(true);
        }
      } catch (err) {
        setUserProfile(null);
        if (pendingIntent) {
          notify(formatFirestoreErrorForUser(err, 'Không thể tải hồ sơ tài khoản sau khi đăng nhập.'));
        }
      } finally {
        setProfileLoading(false);
      }
    });
  }, [notify]);

  const isVerifiedTeacher = Boolean(
    user &&
      userProfile &&
      (userProfile.role === 'admin' ||
        (userProfile.role === 'teacher' && userProfile.verifiedTeacher)),
  );
  const isAdmin = Boolean(user && userProfile?.role === 'admin');

  const refreshCloudExams = useCallback(
    async (uid: string) => {
      setLoadingExams(true);
      try {
        const items = await listTeacherExams(uid);
        setCloudExams(items);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.toLowerCase().includes('quota')) {
          notify('Hệ thống đã chạm giới hạn hạn mức cơ sở dữ liệu hôm nay.');
        }
      } finally {
        setLoadingExams(false);
      }
    },
    [notify],
  );

  // Strict per-account workspace isolation: wipe all working state whenever the signed-in account changes
  useEffect(() => {
    const nextUid = user?.uid ?? null;
    if (activeAccountUidRef.current === nextUid) return;
    activeAccountUidRef.current = nextUid;
    setCloudExams([]);
    setDraft(createInitialDraft());
    setLastImport(null);
    setVerifiedMap({});
    setFocusLine(null);
    setPendingBatchFiles(null);
    setStatsSelectedCode('');
    setEssayGradingExamCode('');
    setTab(5);
  }, [user?.uid]);

  useEffect(() => {
    if (authReady && user && isVerifiedTeacher) {
      refreshCloudExams(user.uid);
    } else if (authReady) {
      setCloudExams([]);
    }
  }, [authReady, user, isVerifiedTeacher, refreshCloudExams]);

  useEffect(() => {
    if (!authReady || !isAdmin) {
      setPendingStudentCount(0);
      return;
    }
    let cancelled = false;
    listStudentRegistrations()
      .then((items) => {
        if (!cancelled) {
          setPendingStudentCount(items.filter((it) => it.status === 'pending').length);
        }
      })
      .catch(() => {
        // Ignore transient badge fetch errors; Admin modal shows explicit errors on open
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, isAdmin]);

  const draftAudit = useMemo(() => auditExam(draft), [draft]);

  // Explicit Teacher Login (Google + first-time Email & SĐT verification)
  const handleLoginAsTeacher = async (phoneInput: string) => {
    setVerifyError('');
    setAuthBusy(true);
    handlingExplicitLoginRef.current = true;
    let signedInUser: User;
    try {
      signedInUser = await loginWithGoogle({ role: 'teacher', phone: phoneInput.trim() });
    } catch (err) {
      const friendly = formatGoogleAuthError(err);
      if (friendly) {
        setVerifyError(friendly);
        notify(friendly);
      }
      handlingExplicitLoginRef.current = false;
      setAuthBusy(false);
      setProfileLoading(false);
      return;
    }

    try {
      setUser(signedInUser);

      if (isAdminEmail(signedInUser.email)) {
        const adminProf = await ensureAdminProfile(signedInUser);
        setUserProfile(adminProf);
        setPendingTeacherVerify(false);
        notify('Đã đăng nhập với vai trò Quản trị viên (Giáo viên toàn quyền).');
        return;
      }

      const existing = await fetchUserProfile(signedInUser.uid);
      if (existing && (existing.role === 'teacher' || existing.role === 'admin') && existing.verifiedTeacher) {
        setUserProfile(existing);
        setPendingTeacherVerify(false);
        notify('Đã đăng nhập thành công với vai trò Giáo viên.');
        return;
      }

      // First-time Teacher activation
      if (!phoneInput.trim()) {
        setUserProfile(existing);
        setPendingTeacherVerify(true);
        setVerifyError('');
        notify('Vui lòng nhập SĐT giáo viên đã được cấp quyền để hoàn tất kích hoạt lần đầu.');
        return;
      }

      const result = await activateTeacherWithPhone(signedInUser, phoneInput);
      if (result.status === 'verified' && result.profile) {
        setUserProfile(result.profile);
        setPendingTeacherVerify(false);
        setVerifyError('');
        notify('Kích hoạt Giáo viên thành công! Bạn đã có toàn bộ chức năng.');
      } else {
        setUserProfile(existing);
        setPendingTeacherVerify(true);
        setVerifyError(result.message || 'Không thể xác thực thông tin Giáo viên.');
      }
    } catch (err) {
      const msg = formatFirestoreErrorForUser(err, 'Đã đăng nhập Google nhưng chưa thể tải hồ sơ Giáo viên.');
      setVerifyError(msg);
      notify(msg);
    } finally {
      handlingExplicitLoginRef.current = false;
      setAuthBusy(false);
      setProfileLoading(false);
    }
  };

  // Complete first-time Teacher verification after already signed in with Google
  const handleVerifyTeacherPhone = async (phoneInput: string) => {
    if (!user) return;
    setVerifyError('');
    setAuthBusy(true);
    try {
      const result = await activateTeacherWithPhone(user, phoneInput);
      if (result.status === 'verified' && result.profile) {
        setUserProfile(result.profile);
        setPendingTeacherVerify(false);
        setVerifyError('');
        notify('Xác thực Giáo viên thành công! Toàn bộ chức năng đã được mở.');
      } else {
        setVerifyError(result.message || 'Email hoặc SĐT chưa khớp với danh sách đã cấp quyền.');
      }
    } catch (err) {
      setVerifyError(formatFirestoreErrorForUser(err, 'Không thể xác thực lúc này.'));
    } finally {
      setAuthBusy(false);
    }
  };

  // Explicit Student Login (from Role Portal or Student Exam Link)
  const handleLoginAsStudent = async () => {
    setVerifyError('');
    setAuthBusy(true);
    handlingExplicitLoginRef.current = true;
    let signedInUser: User;
    try {
      signedInUser = await loginWithGoogle({ role: 'student' });
    } catch (err) {
      const friendly = formatGoogleAuthError(err);
      if (friendly) {
        setVerifyError(friendly);
        notify(friendly);
      }
      handlingExplicitLoginRef.current = false;
      setAuthBusy(false);
      setProfileLoading(false);
      return;
    }

    try {
      setUser(signedInUser);
      const isAdminAccount = signedInUser.emailVerified && isAdminEmail(signedInUser.email);
      if (!isAdminAccount) {
        // Optimistically unlock Student UI immediately (<10ms) while Firestore profile sync completes
        const optimisticProfile: UserProfile = {
          uid: signedInUser.uid,
          email: (signedInUser.email || '').toLowerCase(),
          displayName: signedInUser.displayName || 'Học sinh',
          phone: '',
          role: 'student',
          verifiedTeacher: false,
        };
        setUserProfile((prev) => prev || optimisticProfile);
        setPendingTeacherVerify(false);
        setAuthBusy(false);
        setProfileLoading(false);
        notify('Đã đăng nhập với vai trò Học sinh.');

        void ensureStudentProfile(signedInUser)
          .then((prof) => {
            setUserProfile(prof);
            if (prof.role === 'teacher' || prof.role === 'admin') {
              notify('Đã đăng nhập tài khoản Giáo viên.');
            }
          })
          .catch((err) => {
            console.warn('Background student profile sync warning:', err);
          })
          .finally(() => {
            handlingExplicitLoginRef.current = false;
          });
        return;
      }

      const prof = await ensureStudentProfile(signedInUser);
      setUserProfile(prof);
      setPendingTeacherVerify(false);
      notify('Đã đăng nhập tài khoản Giáo viên.');
    } catch (err) {
      const msg = formatFirestoreErrorForUser(err, 'Đã đăng nhập Google nhưng chưa thể tạo hồ sơ Học sinh.');
      setVerifyError(msg);
      notify(msg);
    } finally {
      handlingExplicitLoginRef.current = false;
      setAuthBusy(false);
      setProfileLoading(false);
    }
  };

  // Switch a currently signed-in unverified user to Student role
  const handleSwitchToStudentRole = async () => {
    if (!user) return;
    setVerifyError('');
    setAuthBusy(true);
    try {
      const prof = await ensureStudentProfile(user);
      setUserProfile(prof);
      setPendingTeacherVerify(false);
      notify('Đã chuyển sang vai trò Học sinh.');
    } catch (err) {
      notify(formatFirestoreErrorForUser(err, 'Không thể chuyển vai trò.'));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleRequestSignOut = async () => {
    setLogoutConfirmMode('google');
  };

  const handleRequestClassroomLogout = () => {
    setLogoutConfirmMode('classroom');
  };

  const handleConfirmLogout = async () => {
    if (logoutBusy || !logoutConfirmMode) return;
    if (logoutConfirmMode === 'classroom') {
      setClassroomSession(null);
      setLogoutConfirmMode(null);
      notify('Đã rời khỏi lớp học.');
      return;
    }

    setLogoutBusy(true);
    try {
      await logoutUser();
      setUserProfile(null);
      setPendingTeacherVerify(false);
      setVerifyError('');
      setAccessManagerOpen(false);
      setLogoutConfirmMode(null);
      notify('Đã đăng xuất.');
    } catch {
      notify('Không thể đăng xuất lúc này.');
    } finally {
      setLogoutBusy(false);
    }
  };

  const handleSaveExam = async (): Promise<ExamKeyRecord | null> => {
    if (!draftAudit.canExport) {
      const firstErr = draftAudit.errors[0];
      notify(
        firstErr
          ? `Không thể lưu đề (${draftAudit.errors.length} lỗi): ${firstErr.title}`
          : 'Đề thi còn lỗi nghiêm trọng. Hãy kiểm duyệt trước khi lưu.',
      );
      setTab(2);
      return null;
    }

    if (!user || !isVerifiedTeacher) {
      notify('Chỉ tài khoản Giáo viên đã xác thực mới có thể lưu đề lên đám mây.');
      return null;
    }

    setSaving(true);
    try {
      const saved = await saveExamToCloud(draft, draftAudit.questions);
      setDraft((prev) => ({ ...prev, code: saved.code }));
      await refreshCloudExams(user.uid);
      notify(`Đã lưu kỳ thi trực tuyến, mã đề: ${saved.code}`);
      return saved;
    } catch (err) {
      notify(formatFirestoreErrorForUser(err, 'Không lưu được kỳ thi.'));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCloudExam = async (code: string) => {
    if (!user || !isVerifiedTeacher) return;
    try {
      await deleteExamFromCloud(code);
      if (draft.code === code) {
        setDraft((prev) => ({ ...prev, code: '', locked: false }));
      }
      await refreshCloudExams(user.uid);
      notify(`Đã xóa đề thi mã ${code}.`);
    } catch (err) {
      notify(formatFirestoreErrorForUser(err, 'Không xóa được kỳ thi.'));
    }
  };

  const handleToggleExamLock = async (exam: ExamKeyRecord) => {
    if (!user || !isVerifiedTeacher) return;
    const nextLocked = !exam.locked;
    try {
      await setExamLinkLocked(exam.code, nextLocked);
      setCloudExams((prev) =>
        prev.map((e) => (e.code === exam.code ? { ...e, locked: nextLocked } : e)),
      );
      setDraft((prev) => (prev.code === exam.code ? { ...prev, locked: nextLocked } : prev));
      notify(
        nextLocked
          ? `Đã khóa link làm bài "${exam.name}" (${exam.code}).`
          : `Đã mở khóa link làm bài "${exam.name}" (${exam.code}).`,
      );
    } catch (err) {
      notify(formatFirestoreErrorForUser(err, 'Không thể thay đổi trạng thái khóa link đề thi.'));
    }
  };

  const handleUpdateExamVideoUrl = async (exam: ExamKeyRecord, videoUrl: string) => {
    if (!user || !isVerifiedTeacher) return;
    try {
      const savedUrl = await setExamSolutionVideoUrl(exam.code, videoUrl);
      setCloudExams((prev) =>
        prev.map((e) => (e.code === exam.code ? { ...e, solutionVideoUrl: savedUrl } : e)),
      );
      setDraft((prev) =>
        prev.code === exam.code ? { ...prev, solutionVideoUrl: savedUrl } : prev,
      );
      notify(
        savedUrl
          ? `Đã lưu link video bài giải cho đề "${exam.name}" (${exam.code}).`
          : `Đã gỡ link video bài giải của đề "${exam.name}" (${exam.code}).`,
      );
    } catch (err) {
      const msg = formatFirestoreErrorForUser(err, 'Không thể lưu link video bài giải.');
      notify(msg);
      throw new Error(msg);
    }
  };

  const handleBatchUpdateExamResultOptions = async (
    targetExams: ExamKeyRecord[],
    nextOptions: ExamResultOptions,
  ): Promise<{ updatedCodes: string[]; failed: Array<{ code: string; name: string; reason: string }> }> => {
    if (!user || !isVerifiedTeacher) {
      return { updatedCodes: [], failed: [] };
    }
    const updatedCodes: string[] = [];
    const failed: Array<{ code: string; name: string; reason: string }> = [];
    const resultsByCode = new Map<string, { show: boolean; resultOptions: ExamResultOptions }>();

    for (const ex of targetExams) {
      try {
        const parsedAudit = auditExam({
          name: ex.name,
          minutes: ex.minutes,
          src: ex.src,
        });
        const saved = await updateExamResultOptions(ex.code, nextOptions, parsedAudit.questions);
        updatedCodes.push(ex.code);
        resultsByCode.set(ex.code, saved);
      } catch (err) {
        failed.push({
          code: ex.code,
          name: ex.name,
          reason: formatFirestoreErrorForUser(err, 'Không thể cập nhật tùy chọn hiển thị.'),
        });
      }
    }

    if (resultsByCode.size > 0) {
      setCloudExams((prev) =>
        prev.map((e) => {
          const r = resultsByCode.get(e.code);
          return r ? { ...e, show: r.show, resultOptions: r.resultOptions } : e;
        }),
      );
      setDraft((prev) => {
        const r = resultsByCode.get(prev.code);
        return r ? { ...prev, show: r.show, resultOptions: r.resultOptions } : prev;
      });
    }

    if (failed.length === 0 && updatedCodes.length > 0) {
      notify(`Đã áp dụng tùy chọn hiển thị kết quả cho ${updatedCodes.length} đề thi.`);
    } else if (updatedCodes.length > 0 && failed.length > 0) {
      notify(`Đã cập nhật ${updatedCodes.length} đề · ${failed.length} đề lỗi.`);
    } else if (failed.length > 0) {
      notify(`Không cập nhật được đề nào (${failed[0].reason}).`);
    }

    return { updatedCodes, failed };
  };

  const handleUpdateExamMaxAttempts = async (exam: ExamKeyRecord, maxAttempts: number) => {
    if (!user || !isVerifiedTeacher) return;
    try {
      const saved = await setExamMaxAttempts(exam.code, maxAttempts);
      setCloudExams((prev) =>
        prev.map((e) => (e.code === exam.code ? { ...e, maxAttempts: saved } : e)),
      );
      setDraft((prev) => (prev.code === exam.code ? { ...prev, maxAttempts: saved } : prev));
      notify(
        saved === 0
          ? `Đã mở cho học sinh làm nhiều lần với đề "${exam.name}".`
          : `Đã cập nhật giới hạn tối đa ${saved} lần làm bài cho đề "${exam.name}".`,
      );
    } catch (err) {
      notify(formatFirestoreErrorForUser(err, 'Không thể cập nhật số lần làm bài cho phép.'));
    }
  };

  const navigateToTeacher = () => {
    const cleanUrl = `${window.location.pathname}`;
    window.history.pushState({}, '', cleanUrl);
    setOpenedFromTeacher(false);
    setRoute({ view: 'teacher' });
  };

  const navigateToExamUrl = (targetUrl: string, fromTeacher = false) => {
    try {
      const parsed = new URL(targetUrl, window.location.origin);
      const nextRelative = `${window.location.pathname}${parsed.search}${parsed.hash}`;
      window.history.pushState({}, '', nextRelative);
      setOpenedFromTeacher(fromTeacher);
      setRoute(parseCurrentRoute());
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      notify('Đường dẫn đề thi không hợp lệ.');
    }
  };

  const handleEnterExamCode = (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) return;
    if (
      trimmed.includes('#web=') ||
      trimmed.includes('?de=') ||
      trimmed.includes('#de-') ||
      trimmed.includes('?phong=') ||
      trimmed.includes('#phong-') ||
      trimmed.includes('?tuluan=') ||
      trimmed.includes('#tuluan-')
    ) {
      navigateToExamUrl(trimmed, false);
      return;
    }
    const cleanCode = trimmed.toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (cleanCode.length < 4) {
      notify('Mã đề thi không hợp lệ (tối thiểu 4 ký tự).');
      return;
    }
    if (cleanCode.startsWith('tl-')) {
      navigateToExamUrl(`${window.location.pathname}?tuluan=${encodeURIComponent(cleanCode)}`, false);
      return;
    }
    navigateToExamUrl(`${window.location.pathname}?de=${encodeURIComponent(cleanCode)}`, false);
  };

  const handleEnterRoomCode = (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) return;
    if (trimmed.includes('?phong=') || trimmed.includes('#phong-')) {
      navigateToExamUrl(trimmed, false);
      return;
    }
    const cleanCode = normalizeRoomCode(trimmed);
    if (cleanCode.length < 4) {
      notify('Mã phòng thi không hợp lệ (tối thiểu 4 ký tự).');
      return;
    }
    navigateToExamUrl(`${window.location.pathname}?phong=${encodeURIComponent(cleanCode)}`, false);
  };

  const jumpToEditorLine = (line: number) => {
    setTab(1);
    setFocusLine({ line, seq: Date.now() });
  };

  const handleToggleVerifyQuestion = (index: number, fingerprint: string) => {
    setVerifiedMap((prev) => {
      if (prev[index] === fingerprint) {
        const next = { ...prev };
        delete next[index];
        return next;
      }
      return { ...prev, [index]: fingerprint };
    });
  };

  const handleVerifyAllClean = () => {
    const next: Record<number, string> = { ...verifiedMap };
    let added = 0;
    draftAudit.questions.forEach((q, idx) => {
      const hasErr = (draftAudit.issuesByQuestion[idx] || []).some((i) => i.severity === 'error');
      if (!hasErr) {
        const fp = questionFingerprint(q.rawBlock, idx);
        if (next[idx] !== fp) added++;
        next[idx] = fp;
      }
    });
    setVerifiedMap(next);
    notify(
      added > 0
        ? `Đã xác nhận ${added} câu hỏi không có lỗi.`
        : 'Tất cả câu không lỗi đã được xác nhận.',
    );
  };

  const handleRescanQuestion = async (questionIndex: number) => {
    if (rescanningAll || rescanningIndices.includes(questionIndex)) return;
    setRescanningIndices((prev) => [...prev, questionIndex]);
    try {
      const currentIssues = (draftAudit.issuesByQuestion[questionIndex] || []).map(
        (iss) => `${iss.title}: ${iss.detail}`,
      );
      const res = await rescanSingleQuestionInExam(
        draft.src,
        questionIndex,
        currentIssues,
        lastImport?.wordContext,
      );
      setDraft((prev) => ({ ...prev, src: res.latex }));
      setVerifiedMap((prev) => {
        const next = { ...prev };
        delete next[questionIndex];
        return next;
      });
      if (res.remainingDefects.length === 0) {
        notify(`Đã quét lại Câu ${questionIndex + 1}: nội dung, phương án và hình vẽ đã đầy đủ.`);
      } else {
        notify(
          `Đã quét lại Câu ${questionIndex + 1}, còn ${res.remainingDefects.length} lưu ý cần kiểm tra thêm.`,
        );
      }
    } catch (err) {
      notify(
        err instanceof Error
          ? err.message
          : `Không thể quét lại Câu ${questionIndex + 1} lúc này.`,
      );
    } finally {
      setRescanningIndices((prev) => prev.filter((i) => i !== questionIndex));
    }
  };

  const handleRescanAllIncomplete = async (indices: number[]) => {
    if (rescanningAll || indices.length === 0) return;
    setRescanningAll(true);
    let workingLatex = draft.src;
    let successCount = 0;
    let failCount = 0;

    try {
      for (const idx of indices) {
        setRescanningIndices([idx]);
        try {
          const currentAudit = auditExam({ ...draft, src: workingLatex });
          const currentIssues = (currentAudit.issuesByQuestion[idx] || []).map(
            (iss) => `${iss.title}: ${iss.detail}`,
          );
          const res = await rescanSingleQuestionInExam(
            workingLatex,
            idx,
            currentIssues,
            lastImport?.wordContext,
          );
          workingLatex = res.latex;
          setDraft((prev) => ({ ...prev, src: workingLatex }));
          setVerifiedMap((prev) => {
            const next = { ...prev };
            delete next[idx];
            return next;
          });
          successCount++;
        } catch {
          failCount++;
        }
      }
      if (successCount > 0) {
        notify(
          failCount > 0
            ? `Đã quét lại ${successCount}/${indices.length} câu chưa đầy đủ (${failCount} câu cần sửa tay).`
            : `Đã quét lại xong toàn bộ ${successCount} câu chưa đầy đủ. Hãy kiểm tra lại trước khi xuất bản.`,
        );
      } else {
        notify('Chưa thể quét lại các câu hỏi lúc này. Hãy thử lại sau vài giây.');
      }
    } finally {
      setRescanningIndices([]);
      setRescanningAll(false);
    }
  };

  const handleRecreateQuestionFromImage = async (
    questionIndex: number,
    imageDataUrl: string,
    attachImageAsFigure: boolean,
  ) => {
    if (rescanningAll || rescanningIndices.includes(questionIndex)) return;
    setRescanningIndices((prev) => [...prev, questionIndex]);
    try {
      const currentIssues = (draftAudit.issuesByQuestion[questionIndex] || []).map(
        (iss) => `${iss.title}: ${iss.detail}`,
      );
      const res = await recreateQuestionFromImageInExam(
        draft.src,
        questionIndex,
        imageDataUrl,
        {
          attachImageAsFigure,
          currentIssues,
          wordContext: lastImport?.wordContext,
        },
      );
      setDraft((prev) => ({ ...prev, src: res.latex }));
      setVerifiedMap((prev) => {
        const next = { ...prev };
        delete next[questionIndex];
        return next;
      });
      if (res.remainingDefects.length === 0) {
        notify(`Đã tạo lại Câu ${questionIndex + 1} từ ảnh: đầy đủ câu dẫn, phương án và hình vẽ.`);
      } else {
        notify(
          `Đã tạo lại Câu ${questionIndex + 1} từ ảnh, còn ${res.remainingDefects.length} lưu ý cần rà soát thêm.`,
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : `Không thể tạo lại Câu ${questionIndex + 1} từ ảnh lúc này.`;
      notify(msg);
      throw err;
    } finally {
      setRescanningIndices((prev) => prev.filter((i) => i !== questionIndex));
    }
  };

  const teacherNavItems: Array<{ id: TeacherTab; label: string }> = [
    { id: 5, label: 'Kho đề của tôi' },
    { id: 10, label: 'Kho Video' },
    { id: 6, label: 'Lớp học' },
    { id: 7, label: 'Phòng thi' },
    { id: 8, label: 'Thi tự luận' },
    { id: 9, label: 'Chấm tự luận' },
    { id: 0, label: 'Thông tin đề' },
    { id: 1, label: 'Nội dung đề' },
    { id: 2, label: 'Kiểm duyệt đề' },
    { id: 3, label: 'Xuất link web' },
    { id: 4, label: 'Thống kê' },
  ];

  const isStudentRoute = route.view !== 'teacher';
  const showTeacherStudio = route.view === 'teacher' && isVerifiedTeacher;
  const showTeacherBackButton = isStudentRoute && openedFromTeacher && isVerifiedTeacher;
  const showAuthControl = route.view !== 'student_portable';
  const hideChromeForFocus = isStudentRoute && isStudentTaking && uiPrefs.focusMode;
  const containerWidthClass = uiPrefs.widthMode === 'wide' ? 'max-w-[1440px]' : 'max-w-7xl';

  const roleLabel =
    userProfile?.role === 'admin'
      ? 'Quản trị · GV'
      : userProfile?.role === 'teacher' && userProfile.verifiedTeacher
        ? 'Giáo viên'
        : userProfile?.role === 'student'
          ? 'Học sinh'
          : isStudentRoute
            ? 'Học sinh'
            : 'Chờ xác thực';

  return (
    <div className="min-h-screen flex flex-col overflow-x-clip bg-[var(--canvas-bg)] text-[var(--ink)] transition-colors">
      {/* Strict 3-zone Top Bar Contract (auto-hidden when student enables Focus Mode during an active exam) */}
      {!hideChromeForFocus && (
        <header className="app-top-bar no-print bg-[var(--board)] text-white border-b-4 border-[var(--chalk)] transition-colors">
          <div
            className={`${containerWidthClass} mx-auto px-3 sm:px-5 h-14 flex items-center justify-between gap-2 sm:gap-3`}
          >
            {/* Zone 1: Brand Wordmark + Optional Teacher Return Link */}
            <div className="flex-1 flex items-center gap-2 sm:gap-4 min-w-0">
              {!isStudentRoute || showTeacherBackButton ? (
                <button
                  type="button"
                  onClick={navigateToTeacher}
                  title="Phòng thi Toán online"
                  className="text-sm sm:text-lg font-bold tracking-tight text-white truncate text-left min-w-0 cursor-pointer"
                >
                  <span className="sm:hidden">Thi Toán</span>
                  <span className="hidden sm:inline">Phòng thi Toán online</span>
                </button>
              ) : (
                <span className="text-sm sm:text-lg font-bold tracking-tight text-white truncate min-w-0 select-none">
                  <span className="sm:hidden">Thi Toán</span>
                  <span className="hidden sm:inline">Phòng thi Toán online</span>
                </span>
              )}

              {showTeacherBackButton && (
                <button
                  type="button"
                  onClick={navigateToTeacher}
                  className="hidden sm:inline-flex items-center py-1 text-xs sm:text-sm font-semibold text-[var(--chalk)] hover:underline whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                >
                  ← Quay lại trang giáo viên
                </button>
              )}
            </div>

            {/* Zone 3: Appearance + PWA Install + Role-labeled Auth Control (+ Admin Teacher Grant button) */}
            <div className="shrink-0 flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => openAppearanceModal(isStudentRoute)}
                title="Tùy chỉnh giao diện ứng dụng và giao diện làm bài"
                aria-label="Tùy chỉnh giao diện"
                className="inline-flex items-center justify-center gap-1.5 w-9 h-9 sm:w-auto sm:h-auto sm:px-2.5 sm:py-1.5 rounded-lg bg-white/12 hover:bg-white/22 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Palette className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-[var(--chalk)]" />
                <span className="hidden md:inline">Giao diện</span>
              </button>

              <PWAInstallButton variant="header" onNotify={notify} />

              {isAdmin && showTeacherStudio && (
                <button
                  type="button"
                  onClick={() => setAccessManagerOpen(true)}
                  title="Trang Quản trị: Duyệt đăng ký Học sinh & Cấp quyền Giáo viên"
                  aria-label="Trang Quản trị"
                  className="inline-flex items-center justify-center gap-1.5 min-w-[36px] h-9 px-2 sm:h-auto sm:px-3 sm:py-1.5 rounded-lg bg-[var(--chalk)] hover:brightness-95 text-[#17231e] text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                  <span className="hidden sm:inline">Quản trị</span>
                  {pendingStudentCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-[#b5382a] text-white text-[10px] font-bold leading-none tabular-nums">
                      {pendingStudentCount}
                    </span>
                  )}
                </button>
              )}

              {showAuthControl ? (
                user ? (
                  <button
                    type="button"
                    onClick={handleRequestSignOut}
                    title={`${roleLabel} · ${user.email || ''} (Bấm để đăng xuất)`}
                    className="inline-flex items-center gap-1.5 sm:gap-2 h-9 px-2 sm:h-auto sm:px-3 sm:py-1.5 rounded-lg bg-white/12 hover:bg-white/20 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span className="px-1.5 py-0.5 rounded bg-white/15 text-[var(--chalk)] text-[10px] font-bold uppercase tracking-wide max-w-[92px] sm:max-w-none truncate">
                      {roleLabel}
                    </span>
                    <span className="max-w-[120px] truncate hidden sm:inline">
                      {user.displayName || user.email}
                    </span>
                    <LogOut className="w-3.5 h-3.5 shrink-0" />
                  </button>
                ) : classroomSession ? (
                  <button
                    type="button"
                    onClick={handleRequestClassroomLogout}
                    title={`Lớp ${classroomSession.classroom.code} · ${classroomSession.member.fullName} (Bấm để rời lớp)`}
                    className="inline-flex items-center gap-1.5 sm:gap-2 h-9 px-2 sm:h-auto sm:px-3 sm:py-1.5 rounded-lg bg-white/12 hover:bg-white/20 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span className="px-1.5 py-0.5 rounded bg-white/15 text-[var(--chalk)] text-[10px] font-bold font-mono uppercase tracking-wide">
                      {classroomSession.classroom.code}
                    </span>
                    <span className="max-w-[120px] truncate hidden sm:inline">
                      {classroomSession.member.fullName}
                    </span>
                    <LogOut className="w-3.5 h-3.5 shrink-0" />
                  </button>
                ) : isStudentRoute ? (
                  <button
                    type="button"
                    onClick={handleLoginAsStudent}
                    disabled={authBusy}
                    className="inline-flex items-center gap-1.5 sm:gap-2 h-9 px-2.5 sm:h-auto sm:px-3.5 sm:py-1.5 rounded-lg bg-[var(--chalk)] text-[#17231e] hover:brightness-95 text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <LogIn className="w-3.5 h-3.5 shrink-0" />
                    <span className="sm:hidden">Đăng nhập</span>
                    <span className="hidden sm:inline">Đăng nhập (Học sinh)</span>
                  </button>
                ) : null
              ) : null}
            </div>
          </div>

          {/* Dedicated Teacher Studio Navigation Row (clean horizontal swipe without scrollbar clutter) */}
          {showTeacherStudio ? (
            <div className="border-t border-white/15 bg-black/15">
              <nav
                className={`${containerWidthClass} mx-auto px-3 sm:px-5 py-1.5 flex items-center gap-1 sm:gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden`}
                aria-label="Điều hướng chính"
              >
                {teacherNavItems.slice(0, 6).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs sm:text-[13px] whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      tab === item.id
                        ? 'bg-white/16 text-[var(--chalk)] font-bold shadow-xs'
                        : 'text-white/85 font-medium hover:text-white hover:bg-white/8'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
                <span className="h-4 w-px bg-white/20 mx-1 shrink-0" aria-hidden="true" />
                {teacherNavItems.slice(6).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs sm:text-[13px] whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      tab === item.id
                        ? 'bg-white/16 text-[var(--chalk)] font-bold shadow-xs'
                        : 'text-white/85 font-medium hover:text-white hover:bg-white/8'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </nav>
            </div>
          ) : showTeacherBackButton ? (
            <div className="sm:hidden border-t border-white/15 px-3 py-2">
              <button
                type="button"
                onClick={navigateToTeacher}
                className="text-xs font-semibold text-[var(--chalk)] whitespace-nowrap shrink-0 cursor-pointer"
              >
                ← Quay lại trang giáo viên
              </button>
            </div>
          ) : null}
        </header>
      )}

      {/* Main Content */}
      <main
        className={`flex-1 min-w-0 ${containerWidthClass} w-full mx-auto px-4 sm:px-6 ${
          hideChromeForFocus ? 'py-4 sm:py-5' : 'py-5 sm:py-7'
        }`}
      >
        {route.view === 'teacher' && !showTeacherStudio && (
          <RolePortalView
            user={user}
            profile={userProfile}
            profileLoading={!authReady || profileLoading}
            pendingTeacherVerify={pendingTeacherVerify}
            authBusy={authBusy}
            verifyError={verifyError}
            classroomSession={classroomSession}
            initialClassCode={initialClassCode}
            onClassroomLoginSuccess={(session) => {
              setClassroomSession(session);
              setVerifyError('');
            }}
            onClassroomLogout={handleRequestClassroomLogout}
            onLoginAsTeacher={handleLoginAsTeacher}
            onLoginAsStudent={handleLoginAsStudent}
            onVerifyTeacherPhone={handleVerifyTeacherPhone}
            onSwitchToStudentRole={handleSwitchToStudentRole}
            onStartTeacherActivation={() => {
              setVerifyError('');
              setPendingTeacherVerify(true);
            }}
            onSignOut={handleRequestSignOut}
            onEnterExamCode={handleEnterExamCode}
            onEnterRoomCode={handleEnterRoomCode}
            onNotify={notify}
          />
        )}

        {showTeacherStudio && user && tab === 6 && (
          <ClassroomsTab
            key={user.uid}
            user={user}
            cloudExams={cloudExams}
            defaultSchool={draft.school}
            onOpenClassStats={(classCode) => {
              setStatsInitialMode('class');
              setStatsSelectedClassCode(classCode);
              setTab(4);
            }}
            onNotify={notify}
          />
        )}

        {showTeacherStudio && user && tab === 7 && (
          <ExamRoomsTab
            key={user.uid}
            user={user}
            cloudExams={cloudExams}
            defaultSchool={draft.school}
            onOpenRoomInApp={(url) => navigateToExamUrl(url, true)}
            onNotify={notify}
          />
        )}

        {showTeacherStudio && user && tab === 8 && (
          <EssayExamsTab
            key={user.uid}
            user={user}
            defaultSchool={draft.school}
            onOpenStudentEssayInApp={(url) => navigateToExamUrl(url, true)}
            onOpenGradingHub={(examCode) => {
              setEssayGradingExamCode(examCode);
              setTab(9);
            }}
            onNotify={notify}
          />
        )}

        {showTeacherStudio && user && tab === 9 && (
          <EssayGradingTab
            key={user.uid}
            user={user}
            initialExamCode={essayGradingExamCode}
            onGoToComposer={() => setTab(8)}
            onNotify={notify}
          />
        )}

        {showTeacherStudio && user && tab === 10 && (
          <VideoLibraryTab
            key={user.uid}
            user={user}
            onNotify={notify}
          />
        )}

        {showTeacherStudio && user && (
          <div className={tab === 5 ? '' : 'hidden'}>
            <MyExamsTab
              key={user.uid}
              user={user}
              profile={userProfile}
              cloudExams={cloudExams}
              loadingExams={loadingExams}
              defaultSchool={draft.school}
              defaultCls={draft.cls}
              defaultMinutes={draft.minutes}
              defaultShow={draft.show}
              defaultResultOptions={resolveExamResultOptions(draft)}
              pendingBatchFiles={pendingBatchFiles}
              onConsumePendingBatchFiles={() => setPendingBatchFiles(null)}
              onRefreshExams={() => refreshCloudExams(user.uid)}
              onExamSavedToCloud={(saved) => {
                setCloudExams((prev) => [saved, ...prev.filter((e) => e.code !== saved.code)]);
              }}
              onSelectExamForEdit={(ex) => {
                setDraft({
                  code: ex.code,
                  name: ex.name,
                  school: ex.school,
                  cls: ex.cls,
                  minutes: ex.minutes,
                  maxAttempts: ex.maxAttempts ?? 0,
                  show: ex.show,
                  locked: ex.locked,
                  solutionVideoUrl: ex.solutionVideoUrl || '',
                  resultOptions: resolveExamResultOptions(ex),
                  shuffleOptions: resolveExamShuffleConfig(ex),
                  antiCheat: resolveExamAntiCheatConfig(ex),
                  src: ex.src,
                });
                setLastImport(null);
                setVerifiedMap({});
                setTab(1);
              }}
              onShuffleExam={(ex) => {
                setDraft({
                  code: ex.code,
                  name: ex.name,
                  school: ex.school,
                  cls: ex.cls,
                  minutes: ex.minutes,
                  maxAttempts: ex.maxAttempts ?? 0,
                  show: ex.show,
                  locked: ex.locked,
                  solutionVideoUrl: ex.solutionVideoUrl || '',
                  resultOptions: resolveExamResultOptions(ex),
                  shuffleOptions: resolveExamShuffleConfig(ex),
                  antiCheat: resolveExamAntiCheatConfig(ex),
                  src: ex.src,
                });
                setLastImport(null);
                setVerifiedMap({});
                setOpenShuffleSignal((s) => s + 1);
                setTab(1);
              }}
              onGoToAuditExam={(ex) => {
                setDraft({
                  code: ex.code,
                  name: ex.name,
                  school: ex.school,
                  cls: ex.cls,
                  minutes: ex.minutes,
                  maxAttempts: ex.maxAttempts ?? 0,
                  show: ex.show,
                  locked: ex.locked,
                  solutionVideoUrl: ex.solutionVideoUrl || '',
                  resultOptions: resolveExamResultOptions(ex),
                  shuffleOptions: resolveExamShuffleConfig(ex),
                  antiCheat: resolveExamAntiCheatConfig(ex),
                  src: ex.src,
                });
                setLastImport(null);
                setVerifiedMap({});
                setTab(2);
              }}
              onLoadBatchItemForReview={(itemDraft, summary) => {
                setDraft(itemDraft);
                setLastImport(summary);
                setVerifiedMap({});
                setTab(2);
                notify(`Đã mở "${itemDraft.name}" trong mục Kiểm duyệt đề để rà soát & quét lại câu lỗi.`);
              }}
              onGoToStatsForExam={(code) => {
                setStatsInitialMode('exam');
                setStatsSelectedCode(code);
                setTab(4);
              }}
              onToggleLockExam={handleToggleExamLock}
              onUpdateSolutionVideoUrl={handleUpdateExamVideoUrl}
              onBatchUpdateResultOptions={handleBatchUpdateExamResultOptions}
              onDeleteCloudExam={handleDeleteCloudExam}
              onOpenExamInApp={(url) => navigateToExamUrl(url, true)}
              onPreviewAsStudent={(ex) => handleOpenStudentViewPreview(ex)}
              onCreateNewExam={() => {
                setDraft(createInitialDraft());
                setLastImport(null);
                setVerifiedMap({});
                setTab(0);
              }}
              onNotify={notify}
            />
          </div>
        )}

        {showTeacherStudio && tab === 0 && (
          <ExamInfoTab
            draft={draft}
            audit={draftAudit}
            lastImport={lastImport}
            saving={saving}
            onUpdateDraft={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
            onImportComplete={(summary) => {
              setLastImport(summary);
              const nextDraft: ExamDraft = {
                ...draft,
                src: summary.latex,
                code: '',
                name: summary.detectedMeta?.name || draft.name,
                school: summary.detectedMeta?.school || draft.school,
                cls: summary.detectedMeta?.cls || draft.cls,
                minutes: summary.detectedMeta?.minutes ?? draft.minutes,
              };
              setDraft(nextDraft);
              setVerifiedMap({});
              // For Word imports or whenever issues exist, open Kiểm duyệt đề immediately so the teacher can verify completeness & rescan before publishing
              const nextAudit = auditExam(nextDraft);
              if (
                summary.fileType === 'docx' ||
                nextAudit.errors.length > 0 ||
                nextAudit.warnings.length > 0
              ) {
                setTab(2);
              } else {
                setTab(summary.convertedToExTest ? 1 : 2);
              }
            }}
            onBatchUploadFiles={(files) => {
              setPendingBatchFiles(files);
              setTab(5);
              notify(`Đã chuyển ${files.length} tệp vào hàng đợi tải lên nhiều đề cùng lúc.`);
            }}
            onResetDraft={() => {
              setDraft(createInitialDraft());
              setLastImport(null);
              setVerifiedMap({});
              notify('Đã tạo biểu mẫu đề thi mới.');
            }}
            onSaveAndExport={async () => {
              const saved = await handleSaveExam();
              if (saved) setTab(3);
            }}
            onGoToEditor={() => setTab(1)}
            onGoToAudit={() => setTab(2)}
            onPreviewAsStudent={() => handleOpenStudentViewPreview(draft, draftAudit.questions)}
            onNotify={notify}
          />
        )}

        {showTeacherStudio && tab === 1 && (
          <ExamEditorTab
            draft={draft}
            audit={draftAudit}
            lastImport={lastImport}
            focusLine={focusLine}
            openShuffleSignal={openShuffleSignal}
            saving={saving}
            rescanningIndices={rescanningIndices}
            rescanningAll={rescanningAll}
            onChangeSrc={(src) => setDraft((prev) => ({ ...prev, src }))}
            onUpdateShuffleOptions={(shuffleOptions) =>
              setDraft((prev) => ({ ...prev, shuffleOptions }))
            }
            onSave={async () => {
              await handleSaveExam();
            }}
            onGoToAudit={() => setTab(2)}
            onGoToExport={() => setTab(3)}
            onPreviewAsStudent={() => handleOpenStudentViewPreview(draft, draftAudit.questions)}
            onRescanQuestion={handleRescanQuestion}
            onRecreateQuestionFromImage={handleRecreateQuestionFromImage}
            onNotify={notify}
          />
        )}

        {showTeacherStudio && tab === 2 && (
          <ExamAuditTab
            draft={draft}
            audit={draftAudit}
            verifiedMap={verifiedMap}
            hasWordSource={Boolean(lastImport?.wordContext)}
            rescanningIndices={rescanningIndices}
            rescanningAll={rescanningAll}
            onToggleVerifyQuestion={handleToggleVerifyQuestion}
            onVerifyAllClean={handleVerifyAllClean}
            onJumpToLine={jumpToEditorLine}
            onProceedToExport={() => setTab(3)}
            onPreviewAsStudent={() => handleOpenStudentViewPreview(draft, draftAudit.questions)}
            onRescanQuestion={handleRescanQuestion}
            onRescanAllIncomplete={handleRescanAllIncomplete}
            onRecreateQuestionFromImage={handleRecreateQuestionFromImage}
          />
        )}

        {showTeacherStudio && tab === 3 && (
          <WebLinkExporter
            key={user?.uid || 'anon'}
            user={user}
            draft={draft}
            draftQuestions={draftAudit.questions}
            verifiedMap={verifiedMap}
            cloudExams={cloudExams}
            loadingExams={loadingExams}
            onSaveCurrentToCloud={handleSaveExam}
            onSelectExamForEdit={(ex) => {
              setDraft({
                code: ex.code,
                name: ex.name,
                school: ex.school,
                cls: ex.cls,
                minutes: ex.minutes,
                maxAttempts: ex.maxAttempts ?? 0,
                show: ex.show,
                locked: ex.locked,
                solutionVideoUrl: ex.solutionVideoUrl || '',
                resultOptions: resolveExamResultOptions(ex),
                shuffleOptions: resolveExamShuffleConfig(ex),
                antiCheat: resolveExamAntiCheatConfig(ex),
                src: ex.src,
              });
              setLastImport(null);
              setVerifiedMap({});
              setTab(1);
            }}
            onToggleLockExam={handleToggleExamLock}
            onUpdateSolutionVideoUrl={handleUpdateExamVideoUrl}
            onDeleteCloudExam={handleDeleteCloudExam}
            onOpenExamInApp={(url) => navigateToExamUrl(url, true)}
            onPreviewAsStudent={(ex, qs) => handleOpenStudentViewPreview(ex, qs)}
            onGoToAudit={(examToLoad) => {
              if (examToLoad) {
                setDraft({
                  code: examToLoad.code,
                  name: examToLoad.name,
                  school: examToLoad.school,
                  cls: examToLoad.cls,
                  minutes: examToLoad.minutes,
                  maxAttempts: examToLoad.maxAttempts ?? 0,
                  show: examToLoad.show,
                  locked: examToLoad.locked,
                  solutionVideoUrl: examToLoad.solutionVideoUrl || '',
                  resultOptions: resolveExamResultOptions(examToLoad),
                  shuffleOptions: resolveExamShuffleConfig(examToLoad),
                  antiCheat: resolveExamAntiCheatConfig(examToLoad),
                  src: examToLoad.src,
                });
                setLastImport(null);
                setVerifiedMap({});
              }
              setTab(2);
            }}
            onSignIn={async () => {
              await handleLoginAsTeacher('');
            }}
            onNotify={notify}
          />
        )}

        {showTeacherStudio && tab === 4 && (
          <StatsTab
            key={user?.uid || 'anon'}
            user={user}
            cloudExams={cloudExams}
            initialSelectedCode={statsSelectedCode}
            initialMode={statsInitialMode}
            initialClassCode={statsSelectedClassCode}
            onSignIn={async () => {
              await handleLoginAsTeacher('');
            }}
            onEditExam={(ex) => {
              setDraft({
                code: ex.code,
                name: ex.name,
                school: ex.school,
                cls: ex.cls,
                minutes: ex.minutes,
                maxAttempts: ex.maxAttempts ?? 0,
                show: ex.show,
                locked: ex.locked,
                solutionVideoUrl: ex.solutionVideoUrl || '',
                resultOptions: resolveExamResultOptions(ex),
                shuffleOptions: resolveExamShuffleConfig(ex),
                antiCheat: resolveExamAntiCheatConfig(ex),
                src: ex.src,
              });
              setLastImport(null);
              setVerifiedMap({});
              setTab(1);
            }}
            onShuffleExam={(ex) => {
              setDraft({
                code: ex.code,
                name: ex.name,
                school: ex.school,
                cls: ex.cls,
                minutes: ex.minutes,
                maxAttempts: ex.maxAttempts ?? 0,
                show: ex.show,
                locked: ex.locked,
                solutionVideoUrl: ex.solutionVideoUrl || '',
                resultOptions: resolveExamResultOptions(ex),
                shuffleOptions: resolveExamShuffleConfig(ex),
                antiCheat: resolveExamAntiCheatConfig(ex),
                src: ex.src,
              });
              setLastImport(null);
              setVerifiedMap({});
              setOpenShuffleSignal((s) => s + 1);
              setTab(1);
            }}
            onAuditExam={(ex) => {
              setDraft({
                code: ex.code,
                name: ex.name,
                school: ex.school,
                cls: ex.cls,
                minutes: ex.minutes,
                maxAttempts: ex.maxAttempts ?? 0,
                show: ex.show,
                locked: ex.locked,
                solutionVideoUrl: ex.solutionVideoUrl || '',
                resultOptions: resolveExamResultOptions(ex),
                shuffleOptions: resolveExamShuffleConfig(ex),
                antiCheat: resolveExamAntiCheatConfig(ex),
                src: ex.src,
              });
              setLastImport(null);
              setVerifiedMap({});
              setTab(2);
            }}
            onOpenExamInApp={(url) => navigateToExamUrl(url, true)}
            onPreviewAsStudent={(ex, qs) => handleOpenStudentViewPreview(ex, qs)}
            onToggleLockExam={handleToggleExamLock}
            onUpdateSolutionVideoUrl={handleUpdateExamVideoUrl}
            onUpdateMaxAttempts={handleUpdateExamMaxAttempts}
            onDeleteExam={handleDeleteCloudExam}
            onNotify={notify}
          />
        )}

        {route.view === 'student_online' && (
          <StudentExamView
            mode="online"
            examCode={route.examCode}
            user={user}
            classroomSession={classroomSession}
            uiPrefs={uiPrefs}
            onUpdateUiPrefs={handleUpdateUiPrefs}
            onOpenAppearance={() => openAppearanceModal(true)}
            onTakingStageChange={setIsStudentTaking}
            onSignIn={handleLoginAsStudent}
            onGoToClassroomLogin={navigateToTeacher}
            onBackToClassroom={classroomSession ? navigateToTeacher : undefined}
            onNotify={notify}
          />
        )}

        {route.view === 'student_room' && (
          <StudentExamRoomView
            roomCode={route.roomCode || ''}
            user={user}
            classroomSession={classroomSession}
            uiPrefs={uiPrefs}
            onUpdateUiPrefs={handleUpdateUiPrefs}
            onOpenAppearance={() => openAppearanceModal(true)}
            onTakingStageChange={setIsStudentTaking}
            onClassroomLoginSuccess={(session) => {
              setClassroomSession(session);
              setVerifyError('');
            }}
            onClassroomLogout={handleRequestClassroomLogout}
            onSignIn={handleLoginAsStudent}
            onGoHome={navigateToTeacher}
            onNotify={notify}
          />
        )}

        {route.view === 'student_essay' && (
          <StudentEssayView
            examCode={route.examCode || ''}
            returnedSubmissionId={route.submissionId || ''}
            user={user}
            classroomSession={classroomSession}
            onGoHome={navigateToTeacher}
            onNotify={notify}
          />
        )}

        {route.view === 'student_portable' && (
          <StudentExamView
            mode="portable"
            portableExam={route.portableExam}
            user={user}
            classroomSession={classroomSession}
            uiPrefs={uiPrefs}
            onUpdateUiPrefs={handleUpdateUiPrefs}
            onOpenAppearance={() => openAppearanceModal(true)}
            onTakingStageChange={setIsStudentTaking}
            onSignIn={handleLoginAsStudent}
            onGoToClassroomLogin={navigateToTeacher}
            onBackToClassroom={classroomSession ? navigateToTeacher : undefined}
            onNotify={notify}
          />
        )}
      </main>

      {/* Quiet Footer with Surface Cycle & Full Appearance Customization */}
      {!hideChromeForFocus && (
        <footer className="app-bottom-bar no-print border-t border-[var(--card-border)] py-4 px-5">
          <div
            className={`${containerWidthClass} mx-auto flex flex-wrap items-center justify-between gap-4 text-xs text-[var(--muted)]`}
          >
            <span>
              {isStudentRoute
                ? 'Phòng thi Toán online · Khu vực làm bài trực tuyến'
                : 'Phòng thi Toán online · Phân quyền Giáo viên / Học sinh'}
            </span>
            <div className="flex flex-wrap items-center gap-4">
              <PWAInstallButton variant="footer" onNotify={notify} />
              <button
                type="button"
                onClick={cycleSurfaceMode}
                title="Đổi nhanh chế độ nền: Sáng → Giấy dịu mắt → Tối"
                className="inline-flex items-center gap-1.5 font-medium text-[var(--ink)] hover:text-[var(--accent)] transition-colors whitespace-nowrap cursor-pointer"
              >
                {uiPrefs.surface === 'dark' ? (
                  <Moon className="w-3.5 h-3.5" />
                ) : uiPrefs.surface === 'sepia' ? (
                  <BookOpen className="w-3.5 h-3.5" />
                ) : (
                  <Sun className="w-3.5 h-3.5" />
                )}
                <span>
                  {uiPrefs.surface === 'dark'
                    ? 'Nền tối'
                    : uiPrefs.surface === 'sepia'
                      ? 'Giấy dịu mắt'
                      : 'Nền sáng'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => openAppearanceModal(isStudentRoute)}
                className="inline-flex items-center gap-1.5 font-semibold text-[var(--accent)] hover:underline whitespace-nowrap cursor-pointer"
              >
                <Palette className="w-3.5 h-3.5" />
                <span>Tùy chỉnh giao diện</span>
              </button>
            </div>
          </div>
        </footer>
      )}

      {/* Student View Preview Modal (for teachers testing any draft or saved exam) */}
      <StudentViewPreviewModal
        open={studentPreviewTarget !== null}
        exam={studentPreviewTarget?.exam || null}
        questions={studentPreviewTarget?.questions}
        uiPrefs={uiPrefs}
        onUpdateUiPrefs={handleUpdateUiPrefs}
        onOpenAppearance={() => openAppearanceModal(true)}
        onClose={() => setStudentPreviewTarget(null)}
        onNotify={notify}
      />

      {/* Appearance & Student Exam Display Customization Modal */}
      <AppearanceSettingsModal
        open={appearanceOpen}
        prefs={uiPrefs}
        onChange={handleUpdateUiPrefs}
        onReset={handleResetUiPrefs}
        onClose={() => setAppearanceOpen(false)}
        prioritizeExamSection={appearancePrioritizeExam}
      />

      {/* Sign-out / Leave Classroom Confirmation Modal */}
      <LogoutConfirmModal
        open={logoutConfirmMode !== null}
        mode={logoutConfirmMode || 'google'}
        accountLabel={
          logoutConfirmMode === 'classroom'
            ? classroomSession?.member.fullName || 'Học sinh'
            : user?.displayName || user?.email || 'Tài khoản hiện tại'
        }
        accountSubLabel={
          logoutConfirmMode === 'classroom'
            ? classroomSession
              ? `Lớp ${classroomSession.classroom.name} · Mã ${classroomSession.classroom.code}`
              : undefined
            : [roleLabel, user?.email || ''].filter(Boolean).join(' · ')
        }
        isTakingExam={isStudentRoute && isStudentTaking}
        busy={logoutBusy}
        onCancel={() => {
          if (!logoutBusy) setLogoutConfirmMode(null);
        }}
        onConfirm={handleConfirmLogout}
      />

      {/* Admin Modal for Student Registration Approvals & Teacher Allowlist */}
      {isAdmin && (
        <TeacherAccessManagerModal
          open={accessManagerOpen}
          onClose={() => setAccessManagerOpen(false)}
          onNotify={notify}
          onPendingStudentCountChange={setPendingStudentCount}
        />
      )}

      {/* Offline Connectivity Indicator */}
      <OfflineIndicator />

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="no-print fixed bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-50 bg-[var(--chalk)] text-[#17231e] px-4 py-3 rounded-lg text-sm font-semibold shadow-md break-words"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
