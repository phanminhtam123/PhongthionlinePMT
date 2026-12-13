import { useCallback, useEffect, useMemo, useState } from 'react';
import { LogIn, LogOut, Moon, Sun } from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  ExamDraft,
  ExamKeyRecord,
  FileImportSummary,
  PortableExamPayload,
} from './types/exam';
import {
  deleteExamFromCloud,
  listTeacherExams,
  loginWithGoogle,
  logoutUser,
  saveExamToCloud,
  subscribeAuth,
} from './lib/firebase';
import {
  auditExam,
  DEFAULT_EXAM_SRC,
  extractLatexMetadata,
  parsePlainTextExam,
} from './lib/mathParser';
import { decodePortableExamFromHash } from './lib/webExport';
import { ExamInfoTab } from './components/ExamInfoTab';
import { ExamEditorTab } from './components/ExamEditorTab';
import { ExamAuditTab, questionFingerprint } from './components/ExamAuditTab';
import { WebLinkExporter } from './components/WebLinkExporter';
import { StatsTab } from './components/StatsTab';
import { StudentExamView } from './components/StudentExamView';

type TeacherTab = 0 | 1 | 2 | 3 | 4;

interface RouteState {
  view: 'teacher' | 'student_online' | 'student_portable';
  examCode?: string;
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

  const hashDe = hash.match(/^#de-([a-z0-9_-]+)$/i);
  if (hashDe) {
    return { view: 'student_online', examCode: hashDe[1].toLowerCase() };
  }

  const params = new URLSearchParams(window.location.search);
  const queryDe = params.get('de');
  if (queryDe && queryDe.trim()) {
    return { view: 'student_online', examCode: queryDe.trim().toLowerCase() };
  }

  return { view: 'teacher' };
}

function createInitialDraft(): ExamDraft {
  return {
    code: '',
    name: 'Kiểm tra 15 phút',
    school: '',
    cls: '',
    minutes: 15,
    show: true,
    src: DEFAULT_EXAM_SRC,
  };
}

export default function App() {
  const [route, setRoute] = useState<RouteState>(() => parseCurrentRoute());
  const [openedFromTeacher, setOpenedFromTeacher] = useState(false);
  const [tab, setTab] = useState<TeacherTab>(0);
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [draft, setDraft] = useState<ExamDraft>(() => createInitialDraft());
  const [lastImport, setLastImport] = useState<FileImportSummary | null>(null);
  const [verifiedMap, setVerifiedMap] = useState<Record<number, string>>({});
  const [focusLine, setFocusLine] = useState<{ line: number; seq: number } | null>(null);
  const [cloudExams, setCloudExams] = useState<ExamKeyRecord[]>([]);
  const [loadingExams, setLoadingExams] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const stored = localStorage.getItem('math_exam_theme');
      if (stored === 'dark') return true;
      if (stored === 'light') return false;
    } catch {
      // ignore
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  // Sync dark mode class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      localStorage.setItem('math_exam_theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [darkMode]);

  const notify = useCallback((message: string) => {
    setToast(message);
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
            minutes: meta.minutes || prev.minutes,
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
    const onNav = () => setRoute(parseCurrentRoute());
    window.addEventListener('hashchange', onNav);
    window.addEventListener('popstate', onNav);
    return () => {
      window.removeEventListener('hashchange', onNav);
      window.removeEventListener('popstate', onNav);
    };
  }, []);

  // Auth subscription
  useEffect(() => {
    return subscribeAuth((u) => {
      setUser(u);
      setAuthReady(true);
    });
  }, []);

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

  useEffect(() => {
    if (authReady && user) {
      refreshCloudExams(user.uid);
    } else if (authReady && !user) {
      setCloudExams([]);
    }
  }, [authReady, user, refreshCloudExams]);

  const draftAudit = useMemo(() => auditExam(draft), [draft]);

  const handleSignIn = async () => {
    try {
      await loginWithGoogle();
      notify('Đã đăng nhập tài khoản Google.');
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      const msg = err instanceof Error ? err.message : '';
      if (code === 'auth/popup-closed-by-user' || msg.includes('popup-closed-by-user')) {
        return;
      }
      if (code === 'auth/unauthorized-domain') {
        notify('Tên miền hiện tại chưa được cấp quyền đăng nhập Firebase Auth.');
      } else if (code === 'auth/popup-blocked') {
        notify('Trình duyệt đã chặn cửa sổ đăng nhập. Hãy cho phép popup hoặc mở link bằng Chrome / Safari.');
      } else {
        notify('Không đăng nhập được (nếu đang mở trong Zalo/Messenger, hãy chọn "Mở bằng trình duyệt Chrome/Safari").');
      }
    }
  };

  const handleSignOut = async () => {
    try {
      await logoutUser();
      notify('Đã đăng xuất.');
    } catch {
      notify('Không thể đăng xuất lúc này.');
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

    if (!user) {
      notify('Hãy đăng nhập Google để lưu đề lên đám mây, hoặc xuất Link web độc lập ngay ở tab Xuất link web.');
      setTab(3);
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
      notify(err instanceof Error ? err.message : 'Không lưu được kỳ thi.');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCloudExam = async (code: string) => {
    if (!user) return;
    try {
      await deleteExamFromCloud(code);
      if (draft.code === code) {
        setDraft((prev) => ({ ...prev, code: '' }));
      }
      await refreshCloudExams(user.uid);
      notify(`Đã xóa đề thi mã ${code}.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không xóa được kỳ thi.');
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

  const teacherNavItems: Array<{ id: TeacherTab; label: string }> = [
    { id: 0, label: 'Thông tin đề' },
    { id: 1, label: 'Nội dung đề' },
    { id: 2, label: 'Kiểm duyệt đề' },
    { id: 3, label: 'Xuất link web' },
    { id: 4, label: 'Thống kê' },
  ];

  const isStudentRoute = route.view !== 'teacher';
  const showTeacherBackButton = isStudentRoute && openedFromTeacher;
  const showAuthControl = route.view !== 'student_portable';

  return (
    <div className="min-h-screen flex flex-col bg-[#f3f6f4] dark:bg-[#101714] text-[#17231e] dark:text-[#e6eee9]">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="bg-[#14503c] text-white border-b-4 border-[#f2c14e]">
        <div className="max-w-6xl mx-auto px-5 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-element Brand Wordmark (non-navigable in strict student exam mode) */}
          {!isStudentRoute || showTeacherBackButton ? (
            <button
              type="button"
              onClick={navigateToTeacher}
              className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              Phòng thi Toán online
            </button>
          ) : (
            <span className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 select-none">
              Phòng thi Toán online
            </span>
          )}

          {/* Zone 2: Navigation (Teacher studio only; hidden from students) */}
          <nav className="hidden md:flex items-center gap-6" aria-label="Điều hướng chính">
            {route.view === 'teacher' ? (
              teacherNavItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`py-1.5 text-sm font-semibold whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                    tab === item.id
                      ? 'text-[#f2c14e] border-[#f2c14e]'
                      : 'text-white/85 border-transparent hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              ))
            ) : showTeacherBackButton ? (
              <button
                type="button"
                onClick={navigateToTeacher}
                className="py-1.5 text-sm font-semibold text-white/90 hover:text-[#f2c14e] whitespace-nowrap shrink-0 transition-colors"
              >
                Quay lại trang giáo viên
              </button>
            ) : null}
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="shrink-0">
            {showAuthControl ? (
              user ? (
                <button
                  type="button"
                  onClick={handleSignOut}
                  title={user.email || 'Đăng xuất'}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white/12 hover:bg-white/20 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                >
                  <span className="max-w-[120px] truncate hidden sm:inline">
                    {user.displayName || (isStudentRoute ? 'Học sinh' : 'Giáo viên')}
                  </span>
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#f2c14e] text-[#17231e] hover:bg-[#e7b540] text-xs font-bold transition-colors whitespace-nowrap shrink-0"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Đăng nhập</span>
                </button>
              )
            ) : null}
          </div>
        </div>

        {/* Mobile navigation row (Teacher studio or teacher preview only; completely hidden for students) */}
        {(route.view === 'teacher' || showTeacherBackButton) && (
          <nav
            className="md:hidden border-t border-white/15 px-4 py-2 flex items-center gap-4 overflow-x-auto"
            aria-label="Điều hướng di động"
          >
            {route.view === 'teacher' ? (
              teacherNavItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`text-xs font-semibold whitespace-nowrap shrink-0 pb-1 border-b-2 ${
                    tab === item.id
                      ? 'text-[#f2c14e] border-[#f2c14e]'
                      : 'text-white/80 border-transparent'
                  }`}
                >
                  {item.label}
                </button>
              ))
            ) : (
              <button
                type="button"
                onClick={navigateToTeacher}
                className="text-xs font-semibold text-[#f2c14e] whitespace-nowrap shrink-0"
              >
                Quay lại trang giáo viên
              </button>
            )}
          </nav>
        )}
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-5 py-6 sm:py-8">
        {route.view === 'teacher' && tab === 0 && (
          <ExamInfoTab
            draft={draft}
            audit={draftAudit}
            lastImport={lastImport}
            saving={saving}
            onUpdateDraft={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
            onImportComplete={(summary) => {
              setLastImport(summary);
              setDraft((prev) => ({
                ...prev,
                src: summary.latex,
                code: '',
                name: summary.detectedMeta?.name || prev.name,
                school: summary.detectedMeta?.school || prev.school,
                cls: summary.detectedMeta?.cls || prev.cls,
                minutes: summary.detectedMeta?.minutes || prev.minutes,
              }));
              setVerifiedMap({});
              // Word / PDF / plain text -> LaTeX ex_test -> open Exam Editor & Live Exam UI (Tab 1) directly
              setTab(summary.convertedToExTest ? 1 : 2);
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
            onNotify={notify}
          />
        )}

        {route.view === 'teacher' && tab === 1 && (
          <ExamEditorTab
            draft={draft}
            audit={draftAudit}
            lastImport={lastImport}
            focusLine={focusLine}
            saving={saving}
            onChangeSrc={(src) => setDraft((prev) => ({ ...prev, src }))}
            onSave={async () => {
              await handleSaveExam();
            }}
            onGoToAudit={() => setTab(2)}
            onGoToExport={() => setTab(3)}
            onNotify={notify}
          />
        )}

        {route.view === 'teacher' && tab === 2 && (
          <ExamAuditTab
            draft={draft}
            audit={draftAudit}
            verifiedMap={verifiedMap}
            onToggleVerifyQuestion={handleToggleVerifyQuestion}
            onVerifyAllClean={handleVerifyAllClean}
            onJumpToLine={jumpToEditorLine}
            onProceedToExport={() => setTab(3)}
          />
        )}

        {route.view === 'teacher' && tab === 3 && (
          <WebLinkExporter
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
                show: ex.show,
                src: ex.src,
              });
              setVerifiedMap({});
              setTab(1);
            }}
            onDeleteCloudExam={handleDeleteCloudExam}
            onOpenExamInApp={(url) => navigateToExamUrl(url, true)}
            onGoToAudit={(examToLoad) => {
              if (examToLoad) {
                setDraft({
                  code: examToLoad.code,
                  name: examToLoad.name,
                  school: examToLoad.school,
                  cls: examToLoad.cls,
                  minutes: examToLoad.minutes,
                  show: examToLoad.show,
                  src: examToLoad.src,
                });
                setVerifiedMap({});
              }
              setTab(2);
            }}
            onSignIn={handleSignIn}
            onNotify={notify}
          />
        )}

        {route.view === 'teacher' && tab === 4 && (
          <StatsTab
            user={user}
            cloudExams={cloudExams}
            onSignIn={handleSignIn}
            onNotify={notify}
          />
        )}

        {route.view === 'student_online' && (
          <StudentExamView
            mode="online"
            examCode={route.examCode}
            user={user}
            onSignIn={handleSignIn}
            onNotify={notify}
          />
        )}

        {route.view === 'student_portable' && (
          <StudentExamView
            mode="portable"
            portableExam={route.portableExam}
            user={user}
            onSignIn={handleSignIn}
            onNotify={notify}
          />
        )}
      </main>

      {/* Quiet Footer with Theme Switch */}
      <footer className="border-t border-[#dde6e1] dark:border-[#24322b] py-4 px-5">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-4 text-xs text-[#546960] dark:text-[#98aea3]">
          <span>
            {isStudentRoute
              ? 'Phòng thi Toán online · Khu vực làm bài trực tuyến'
              : 'Phòng thi Toán online · Nhận diện chính xác, kiểm duyệt chi tiết và xuất link web'}
          </span>
          <button
            type="button"
            onClick={() => setDarkMode((v) => !v)}
            className="inline-flex items-center gap-1.5 font-medium text-[#17231e] dark:text-[#e6eee9] hover:text-[#14503c] dark:hover:text-[#8fd3b6] transition-colors"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{darkMode ? 'Giao diện sáng' : 'Giao diện tối'}</span>
          </button>
        </div>
      </footer>

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-50 bg-[#f2c14e] text-[#17231e] px-4 py-3 rounded-lg text-sm font-semibold shadow-md"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
