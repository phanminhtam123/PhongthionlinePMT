import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  GraduationCap,
  KeyRound,
  LogIn,
  LogOut,
  Phone,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { UserProfile } from '../types/exam';
import { normalizeVietnamPhone } from '../lib/firebase';

interface RolePortalViewProps {
  user: User | null;
  profile: UserProfile | null;
  profileLoading: boolean;
  pendingTeacherVerify: boolean;
  authBusy: boolean;
  verifyError: string;
  onLoginAsTeacher: (phoneInput: string) => Promise<void>;
  onLoginAsStudent: () => Promise<void>;
  onVerifyTeacherPhone: (phoneInput: string) => Promise<void>;
  onSwitchToStudentRole: () => Promise<void>;
  onStartTeacherActivation: () => void;
  onSignOut: () => Promise<void>;
  onEnterExamCode: (rawInput: string) => void;
}

export function RolePortalView({
  user,
  profile,
  profileLoading,
  pendingTeacherVerify,
  authBusy,
  verifyError,
  onLoginAsTeacher,
  onLoginAsStudent,
  onVerifyTeacherPhone,
  onSwitchToStudentRole,
  onStartTeacherActivation,
  onSignOut,
  onEnterExamCode,
}: RolePortalViewProps) {
  const [teacherPhone, setTeacherPhone] = useState('');
  const [examInput, setExamInput] = useState('');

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
              Xác thực Mail & SĐT giáo viên đã cấp quyền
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

  // State C: Signed in explicitly as Student (cannot access Teacher studio)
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
                Xin chào, {user.displayName || 'Học sinh'}
              </h1>
              <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-0.5">{user.email}</p>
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

          <form onSubmit={handleExamEnterSubmit} className="p-6 space-y-4">
            <div>
              <label
                htmlFor="student-exam-code"
                className="block text-sm font-bold text-[#17231e] dark:text-[#e6eee9] mb-1"
              >
                Vào phòng thi bằng mã đề hoặc đường link giáo viên gửi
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
      </div>
    );
  }

  // State A: Signed out — Role Selection Screen (Giáo viên vs Học sinh)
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
            <h2 className="text-lg font-bold mt-1.5">Dành cho Giáo viên soạn đề</h2>
          </div>

          <form onSubmit={handleTeacherLoginSubmit} className="p-6 flex-1 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <p className="text-xs text-[#546960] dark:text-[#98aea3] leading-relaxed">
                Nhập đề từ file Word / PDF / LaTeX, kiểm duyệt câu hỏi, xuất link thi trực tuyến và xem bảng điểm thống kê lớp.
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

        {/* Card 2: Student Role */}
        <section className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-2xl overflow-hidden flex flex-col shadow-sm">
          <div className="bg-[#f8faf9] dark:bg-[#141d19] px-6 py-4 border-b border-[#dde6e1] dark:border-[#24322b]">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#14503c] dark:text-[#8fd3b6]">
                <GraduationCap className="w-4 h-4" />
                <span>Vai trò: Học sinh</span>
              </span>
              <span className="text-[11px] font-semibold text-[#546960] dark:text-[#98aea3]">
                Làm bài & nộp bài
              </span>
            </div>
            <h2 className="text-lg font-bold text-[#17231e] dark:text-[#e6eee9] mt-1.5">
              Dành cho Học sinh dự thi
            </h2>
          </div>

          <div className="p-6 flex-1 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <p className="text-xs text-[#546960] dark:text-[#98aea3] leading-relaxed">
                Đăng nhập tài khoản Google với vai trò Học sinh để làm bài, lưu kết quả nộp bài về cho giáo viên và xem điểm (nếu được phép).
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
            </div>

            <form
              onSubmit={handleExamEnterSubmit}
              className="pt-4 border-t border-[#dde6e1] dark:border-[#24322b] space-y-2"
            >
              <label
                htmlFor="quick-student-exam"
                className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3]"
              >
                Hoặc vào thẳng phòng thi bằng mã đề / link giáo viên gửi:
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
        </section>
      </div>
    </div>
  );
}
