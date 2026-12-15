import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Clock,
  GraduationCap,
  Lock,
  Mail,
  Phone,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unlock,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import type {
  StudentRegistrationRecord,
  StudentRegistrationSettings,
  StudentRegistrationStatus,
  TeacherAllowlistEntry,
} from '../types/exam';
import {
  DEFAULT_STUDENT_REG_SETTINGS,
  deleteStudentRegistration,
  fetchStudentRegistrationSettings,
  formatFirestoreErrorForUser,
  grantTeacherAccess,
  listStudentRegistrations,
  listTeacherAllowlist,
  normalizeVietnamPhone,
  reviewStudentRegistration,
  revokeTeacherAllowlist,
  toggleTeacherAllowlistActive,
  updateStudentRegistrationSettings,
} from '../lib/firebase';

interface TeacherAccessManagerModalProps {
  open: boolean;
  onClose: () => void;
  onNotify: (msg: string) => void;
  onPendingStudentCountChange?: (count: number) => void;
}

type AdminModalTab = 'students' | 'teachers';
type StudentFilter = 'all' | StudentRegistrationStatus;

export function TeacherAccessManagerModal({
  open,
  onClose,
  onNotify,
  onPendingStudentCountChange,
}: TeacherAccessManagerModalProps) {
  const [activeTab, setActiveTab] = useState<AdminModalTab>('students');

  // Teacher allowlist state
  const [entries, setEntries] = useState<TeacherAllowlistEntry[]>([]);
  const [loadingTeachers, setLoadingTeachers] = useState(false);
  const [savingTeacher, setSavingTeacher] = useState(false);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [fullName, setFullName] = useState('');
  const [school, setSchool] = useState('');
  const [confirmDeleteEmail, setConfirmDeleteEmail] = useState<string | null>(null);

  // Student registration approval & settings state
  const [students, setStudents] = useState<StudentRegistrationRecord[]>([]);
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [studentFilter, setStudentFilter] = useState<StudentFilter>('all');
  const [busyStudentEmail, setBusyStudentEmail] = useState<string | null>(null);
  const [confirmDeleteStudentEmail, setConfirmDeleteStudentEmail] = useState<string | null>(null);
  const [regSettings, setRegSettings] = useState<StudentRegistrationSettings>(DEFAULT_STUDENT_REG_SETTINGS);
  const [savingSettings, setSavingSettings] = useState(false);

  const loadTeachers = useCallback(async () => {
    setLoadingTeachers(true);
    try {
      const data = await listTeacherAllowlist();
      setEntries(data);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách Giáo viên đã cấp quyền.'));
    } finally {
      setLoadingTeachers(false);
    }
  }, [onNotify]);

  const loadStudents = useCallback(async () => {
    setLoadingStudents(true);
    try {
      const data = await listStudentRegistrations();
      setStudents(data);
      const pending = data.filter((s) => s.status === 'pending').length;
      onPendingStudentCountChange?.(pending);
      return pending;
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách đăng ký Học sinh.'));
      return 0;
    } finally {
      setLoadingStudents(false);
    }
  }, [onNotify, onPendingStudentCountChange]);

  const loadRegSettings = useCallback(async () => {
    try {
      const settings = await fetchStudentRegistrationSettings();
      setRegSettings(settings);
    } catch {
      // Keep current/default settings on transient error
    }
  }, []);

  useEffect(() => {
    if (open) {
      setConfirmDeleteEmail(null);
      setConfirmDeleteStudentEmail(null);
      loadTeachers();
      loadRegSettings();
      loadStudents().then((pending) => {
        if (pending > 0) {
          setActiveTab('students');
        }
      });
    }
  }, [open, loadTeachers, loadStudents, loadRegSettings]);

  const pendingStudentCount = useMemo(
    () => students.filter((s) => s.status === 'pending').length,
    [students],
  );
  const approvedStudentCount = useMemo(
    () => students.filter((s) => s.status === 'approved').length,
    [students],
  );
  const rejectedStudentCount = useMemo(
    () => students.filter((s) => s.status === 'rejected').length,
    [students],
  );

  const filteredStudents = useMemo(() => {
    if (studentFilter === 'all') return students;
    return students.filter((s) => s.status === studentFilter);
  }, [students, studentFilter]);

  if (!open) return null;

  const handleGrant = async (e: FormEvent) => {
    e.preventDefault();
    setSavingTeacher(true);
    try {
      const saved = await grantTeacherAccess({
        email,
        phone,
        fullName,
        school,
        active: true,
      });
      setEmail('');
      setPhone('');
      setFullName('');
      setSchool('');
      await loadTeachers();
      onNotify(`Đã cấp quyền Giáo viên cho ${saved.email} (SĐT: ${saved.phone}).`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không thể cấp quyền Giáo viên.'));
    } finally {
      setSavingTeacher(false);
    }
  };

  const handleToggleActive = async (entry: TeacherAllowlistEntry) => {
    try {
      await toggleTeacherAllowlistActive(entry.email, !entry.active);
      await loadTeachers();
      onNotify(
        !entry.active
          ? `Đã mở lại quyền cho ${entry.email}.`
          : `Đã tạm khóa quyền kích hoạt của ${entry.email}.`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không cập nhật được trạng thái tài khoản.'));
    }
  };

  const handleDeleteTeacher = async (targetEmail: string) => {
    try {
      await revokeTeacherAllowlist(targetEmail);
      setConfirmDeleteEmail(null);
      await loadTeachers();
      onNotify(`Đã xóa ${targetEmail} khỏi danh sách cấp quyền.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được mục này.'));
    }
  };

  const handleReviewStudent = async (
    student: StudentRegistrationRecord,
    nextStatus: StudentRegistrationStatus,
  ) => {
    setBusyStudentEmail(student.email);
    try {
      await reviewStudentRegistration(student.email, nextStatus);
      await loadStudents();
      onNotify(
        nextStatus === 'approved'
          ? `Đã duyệt tài khoản Học sinh: ${student.fullName} (${student.email}).`
          : `Đã từ chối đăng ký của ${student.fullName} (${student.email}).`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không cập nhật được trạng thái duyệt Học sinh.'));
    } finally {
      setBusyStudentEmail(null);
    }
  };

  const handleUpdateRegSettings = async (patch: Partial<Pick<StudentRegistrationSettings, 'autoApprove' | 'registrationOpen'>>) => {
    const next = {
      autoApprove: patch.autoApprove ?? regSettings.autoApprove,
      registrationOpen: patch.registrationOpen ?? regSettings.registrationOpen,
    };
    setSavingSettings(true);
    try {
      const saved = await updateStudentRegistrationSettings(next);
      setRegSettings(saved);
      if (patch.registrationOpen !== undefined) {
        onNotify(
          saved.registrationOpen
            ? 'Đã mở lại chức năng đăng ký tài khoản Học sinh.'
            : 'Đã khóa chức năng đăng ký tài khoản Học sinh.',
        );
      } else if (patch.autoApprove !== undefined) {
        onNotify(
          saved.autoApprove
            ? 'Đã bật chế độ xác nhận tự động khi Học sinh đăng ký.'
            : 'Đã chuyển sang chế độ Quản trị duyệt thủ công.',
        );
      }
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không cập nhật được cài đặt đăng ký Học sinh.'));
    } finally {
      setSavingSettings(false);
    }
  };

  const handleDeleteStudent = async (targetEmail: string) => {
    setBusyStudentEmail(targetEmail);
    try {
      await deleteStudentRegistration(targetEmail);
      setConfirmDeleteStudentEmail(null);
      await loadStudents();
      onNotify(`Đã xóa hồ sơ đăng ký ${targetEmail}.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được hồ sơ đăng ký này.'));
    } finally {
      setBusyStudentEmail(null);
    }
  };

  const phonePreview = normalizeVietnamPhone(phone);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Trang quản trị tài khoản"
    >
      <div className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden shadow-xl">
        {/* Header */}
        <div className="bg-[#14503c] text-white px-6 py-4 border-b-4 border-[#f2c14e] flex items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#f2c14e]">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Trang Quản trị hệ thống</span>
            </div>
            <h2 className="text-lg font-bold mt-0.5">
              Duyệt đăng ký Học sinh & Cấp quyền Giáo viên
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Admin Section Tabs */}
        <div className="grid grid-cols-2 border-b border-[#dde6e1] dark:border-[#24322b] bg-[#f8faf9] dark:bg-[#121a16] text-xs font-bold shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('students')}
            className={`py-3 px-4 inline-flex items-center justify-center gap-2 border-b-2 transition-colors cursor-pointer ${
              activeTab === 'students'
                ? 'border-[#14503c] text-[#14503c] dark:border-[#8fd3b6] dark:text-[#8fd3b6] bg-white dark:bg-[#17211d]'
                : 'border-transparent text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white'
            }`}
          >
            <GraduationCap className="w-4 h-4" />
            <span>Duyệt Học sinh ({students.length})</span>
            {pendingStudentCount > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-[#f2c14e] text-[#17231e] text-[10px] font-bold tabular-nums">
                {pendingStudentCount} chờ
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('teachers')}
            className={`py-3 px-4 inline-flex items-center justify-center gap-2 border-b-2 transition-colors cursor-pointer ${
              activeTab === 'teachers'
                ? 'border-[#14503c] text-[#14503c] dark:border-[#8fd3b6] dark:text-[#8fd3b6] bg-white dark:bg-[#17211d]'
                : 'border-transparent text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white'
            }`}
          >
            <UserCheck className="w-4 h-4" />
            <span>Cấp quyền Giáo viên ({entries.length})</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-6">
          {activeTab === 'students' ? (
            <div className="space-y-4">
              {/* Student Registration Mode & Lock Settings */}
              <div className="bg-[#f8faf9] dark:bg-[#111916] border border-[#dde6e1] dark:border-[#24322b] rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                        Cài đặt đăng ký Học sinh
                      </h3>
                      {regSettings.registrationOpen ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#14503c] dark:text-[#8fd3b6]">
                          <Unlock className="w-3 h-3" />
                          Đang mở đăng ký
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-red-600 dark:text-red-400">
                          <Lock className="w-3 h-3" />
                          Đã khóa đăng ký
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                      {!regSettings.registrationOpen
                        ? 'Học sinh hiện không thể đăng ký tài khoản mới cho đến khi bạn mở khóa lại.'
                        : regSettings.autoApprove
                          ? 'Mặc định xác nhận tự động ngay khi Học sinh đăng ký cho đến khi bạn bấm Khóa đăng ký.'
                          : 'Học sinh đăng ký mới sẽ ở trạng thái Chờ duyệt để quản trị viên duyệt thủ công.'}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={() => handleUpdateRegSettings({ registrationOpen: !regSettings.registrationOpen })}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors disabled:opacity-60 cursor-pointer shrink-0 ${
                      regSettings.registrationOpen
                        ? 'bg-red-600 hover:bg-red-700 text-white'
                        : 'bg-[#14503c] hover:bg-[#104130] text-white'
                    }`}
                  >
                    {regSettings.registrationOpen ? (
                      <>
                        <Lock className="w-3.5 h-3.5" />
                        <span>Khóa đăng ký</span>
                      </>
                    ) : (
                      <>
                        <Unlock className="w-3.5 h-3.5" />
                        <span>Mở lại đăng ký</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="pt-2.5 border-t border-[#dde6e1] dark:border-[#24322b] flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#546960] dark:text-[#98aea3]">
                    Chế độ xác nhận khi mở đăng ký:
                  </span>
                  <div className="inline-flex rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#17211d] p-0.5 text-xs font-bold">
                    <button
                      type="button"
                      disabled={savingSettings}
                      onClick={() => handleUpdateRegSettings({ autoApprove: true })}
                      className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                        regSettings.autoApprove
                          ? 'bg-[#14503c] text-white'
                          : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white'
                      }`}
                    >
                      Xác nhận tự động (Mặc định)
                    </button>
                    <button
                      type="button"
                      disabled={savingSettings}
                      onClick={() => handleUpdateRegSettings({ autoApprove: false })}
                      className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                        !regSettings.autoApprove
                          ? 'bg-[#14503c] text-white'
                          : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white'
                      }`}
                    >
                      Duyệt thủ công
                    </button>
                  </div>
                </div>
              </div>

              {/* Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {(
                    [
                      ['all', `Tất cả (${students.length})`],
                      ['pending', `Chờ duyệt (${pendingStudentCount})`],
                      ['approved', `Đã duyệt (${approvedStudentCount})`],
                      ['rejected', `Từ chối (${rejectedStudentCount})`],
                    ] as Array<[StudentFilter, string]>
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setStudentFilter(key)}
                      className={`px-3 py-1.5 rounded-lg border font-semibold transition-colors cursor-pointer ${
                        studentFilter === key
                          ? 'bg-[#14503c] text-white border-[#14503c]'
                          : 'bg-white dark:bg-[#111916] text-[#546960] dark:text-[#98aea3] border-[#ccd8d2] dark:border-[#2c3d35] hover:border-[#14503c]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={loadingStudents}
                  onClick={() => loadStudents()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#f3f6f4] dark:hover:bg-[#1e2c26] cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingStudents ? 'animate-spin' : ''}`} />
                  <span>Làm mới</span>
                </button>
              </div>

              {loadingStudents ? (
                <div className="py-10 text-center text-xs text-[#546960] dark:text-[#98aea3]">
                  Đang tải danh sách đăng ký Học sinh...
                </div>
              ) : filteredStudents.length === 0 ? (
                <div className="py-10 px-4 text-center rounded-xl border border-dashed border-[#ccd8d2] dark:border-[#2c3d35] text-xs text-[#546960] dark:text-[#98aea3]">
                  {studentFilter === 'all'
                    ? 'Chưa có học sinh nào gửi đăng ký tài khoản.'
                    : 'Không có hồ sơ học sinh nào trong mục lọc này.'}
                </div>
              ) : (
                <div className="divide-y divide-[#dde6e1] dark:divide-[#24322b] border border-[#dde6e1] dark:border-[#24322b] rounded-xl overflow-hidden">
                  {filteredStudents.map((st) => {
                    const isBusy = busyStudentEmail === st.email;
                    const createdLabel = st.createdAt?.toDate
                      ? st.createdAt.toDate().toLocaleString('vi-VN')
                      : '';
                    return (
                      <div
                        key={st.email}
                        className="px-4 py-3.5 bg-white dark:bg-[#17211d] flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                              {st.fullName}
                            </span>
                            {st.status === 'pending' && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                                <Clock className="w-3 h-3" />
                                Chờ duyệt
                              </span>
                            )}
                            {st.status === 'approved' && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#14503c] dark:text-[#8fd3b6]">
                                <CheckCircle2 className="w-3 h-3" />
                                {st.reviewedBy === 'auto' ? 'Tự động xác nhận' : 'Đã duyệt'}
                              </span>
                            )}
                            {st.status === 'rejected' && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-red-600 dark:text-red-400">
                                <XCircle className="w-3 h-3" />
                                Đã từ chối
                              </span>
                            )}
                          </div>

                          <div className="text-xs text-[#546960] dark:text-[#98aea3] flex flex-wrap gap-x-3 gap-y-0.5">
                            <span className="font-mono">{st.email}</span>
                            <span className="font-mono font-semibold text-[#17231e] dark:text-[#e6eee9]">
                              SĐT: {st.phone}
                            </span>
                          </div>

                          <div className="text-xs text-[#546960] dark:text-[#98aea3] flex flex-wrap gap-x-3 gap-y-0.5">
                            <span>
                              Lớp: <strong className="text-[#17231e] dark:text-[#e6eee9]">{st.cls}</strong>
                            </span>
                            <span>
                              Trường: <strong className="text-[#17231e] dark:text-[#e6eee9]">{st.school}</strong>
                            </span>
                            {createdLabel && <span className="opacity-75">· {createdLabel}</span>}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {st.status !== 'approved' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleReviewStudent(st, 'approved')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#14503c] hover:bg-[#104130] disabled:opacity-50 text-white text-xs font-bold transition-colors cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Duyệt</span>
                            </button>
                          )}

                          {st.status !== 'rejected' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleReviewStudent(st, 'rejected')}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#f3f6f4] dark:hover:bg-[#1e2c26] disabled:opacity-50 cursor-pointer"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Từ chối</span>
                            </button>
                          )}

                          {confirmDeleteStudentEmail === st.email ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDeleteStudent(st.email)}
                                className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
                              >
                                Xác nhận xóa
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteStudentEmail(null)}
                                className="px-2 py-1.5 rounded-lg text-xs text-[#546960] hover:underline cursor-pointer"
                              >
                                Hủy
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteStudentEmail(st.email)}
                              className="p-1.5 rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                              title="Xóa hồ sơ đăng ký"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Add Teacher Form */}
              <form
                onSubmit={handleGrant}
                className="bg-[#f8faf9] dark:bg-[#111916] border border-[#dde6e1] dark:border-[#24322b] rounded-xl p-4 space-y-3"
              >
                <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                  Thêm hoặc cập nhật Giáo viên được cấp quyền
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1">
                      Email Gmail giáo viên <span className="text-red-600">*</span>
                    </label>
                    <div className="relative">
                      <Mail className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="giaovien@gmail.com"
                        className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#17211d] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1">
                      Số điện thoại (SĐT) <span className="text-red-600">*</span>
                    </label>
                    <div className="relative">
                      <Phone className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="tel"
                        required
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="0912345678"
                        className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#17211d] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>
                    {phone.trim() && phonePreview && (
                      <p className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5">
                        Chuẩn hóa: <span className="font-mono font-semibold">{phonePreview}</span>
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1">
                      Họ và tên (tùy chọn)
                    </label>
                    <input
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="VD: Nguyễn Văn A"
                      className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#17211d] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1">
                      Trường / Đơn vị (tùy chọn)
                    </label>
                    <input
                      type="text"
                      value={school}
                      onChange={(e) => setSchool(e.target.value)}
                      placeholder="VD: THPT Nguyễn Hiền"
                      className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#17211d] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <p className="text-[11px] text-[#546960] dark:text-[#98aea3]">
                    Giáo viên đăng nhập lần đầu bằng đúng Gmail + SĐT này sẽ được dùng full chức năng.
                  </p>
                  <button
                    type="submit"
                    disabled={savingTeacher}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#104130] disabled:opacity-60 text-white text-xs font-bold transition-colors shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{savingTeacher ? 'Đang lưu...' : 'Cấp quyền GV'}</span>
                  </button>
                </div>
              </form>

              {/* Granted Teachers List */}
              <div>
                <div className="flex items-center justify-between mb-2.5">
                  <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                    Giáo viên đã cấp quyền ({entries.length})
                  </h3>
                </div>

                {loadingTeachers ? (
                  <div className="py-8 text-center text-xs text-[#546960] dark:text-[#98aea3]">
                    Đang tải danh sách...
                  </div>
                ) : entries.length === 0 ? (
                  <div className="py-8 px-4 text-center rounded-xl border border-dashed border-[#ccd8d2] dark:border-[#2c3d35] text-xs text-[#546960] dark:text-[#98aea3]">
                    Chưa có giáo viên nào trong danh sách. Hãy nhập Email Gmail và SĐT ở biểu mẫu phía trên để cấp quyền.
                  </div>
                ) : (
                  <div className="divide-y divide-[#dde6e1] dark:divide-[#24322b] border border-[#dde6e1] dark:border-[#24322b] rounded-xl overflow-hidden">
                    {entries.map((item) => (
                      <div
                        key={item.email}
                        className="px-4 py-3 bg-white dark:bg-[#17211d] flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
                              {item.fullName || item.email}
                            </span>
                            {item.active ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                                <CheckCircle2 className="w-3 h-3" />
                                Đang cấp quyền
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                                <Lock className="w-3 h-3" />
                                Tạm khóa
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[#546960] dark:text-[#98aea3] mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">
                            <span className="font-mono">{item.email}</span>
                            <span className="font-mono font-semibold text-[#17231e] dark:text-[#e6eee9]">
                              SĐT: {item.phone}
                            </span>
                            {item.school && <span>· {item.school}</span>}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleToggleActive(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#f3f6f4] dark:hover:bg-[#1e2c26] cursor-pointer"
                          >
                            {item.active ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                            <span>{item.active ? 'Tạm khóa' : 'Mở lại'}</span>
                          </button>

                          {confirmDeleteEmail === item.email ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleDeleteTeacher(item.email)}
                                className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
                              >
                                Xác nhận xóa
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteEmail(null)}
                                className="px-2.5 py-1.5 rounded-lg text-xs text-[#546960] hover:underline cursor-pointer"
                              >
                                Hủy
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteEmail(item.email)}
                              className="p-1.5 rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                              title="Xóa khỏi danh sách"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
