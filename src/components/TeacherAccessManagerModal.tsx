import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Lock, Mail, Phone, Plus, ShieldCheck, Trash2, Unlock, X } from 'lucide-react';
import type { TeacherAllowlistEntry } from '../types/exam';
import {
  formatFirestoreErrorForUser,
  grantTeacherAccess,
  listTeacherAllowlist,
  normalizeVietnamPhone,
  revokeTeacherAllowlist,
  toggleTeacherAllowlistActive,
} from '../lib/firebase';

interface TeacherAccessManagerModalProps {
  open: boolean;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function TeacherAccessManagerModal({
  open,
  onClose,
  onNotify,
}: TeacherAccessManagerModalProps) {
  const [entries, setEntries] = useState<TeacherAllowlistEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [fullName, setFullName] = useState('');
  const [school, setSchool] = useState('');
  const [confirmDeleteEmail, setConfirmDeleteEmail] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const data = await listTeacherAllowlist();
      setEntries(data);
    } catch {
      onNotify('Không tải được danh sách Giáo viên đã cấp quyền.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (open) {
      loadList();
      setConfirmDeleteEmail(null);
    }
  }, [open, loadList]);

  if (!open) return null;

  const handleGrant = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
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
      await loadList();
      onNotify(`Đã cấp quyền Giáo viên cho ${saved.email} (SĐT: ${saved.phone}).`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không thể cấp quyền Giáo viên.'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (entry: TeacherAllowlistEntry) => {
    try {
      await toggleTeacherAllowlistActive(entry.email, !entry.active);
      await loadList();
      onNotify(
        !entry.active
          ? `Đã mở lại quyền cho ${entry.email}.`
          : `Đã tạm khóa quyền kích hoạt của ${entry.email}.`,
      );
    } catch {
      onNotify('Không cập nhật được trạng thái tài khoản.');
    }
  };

  const handleDelete = async (targetEmail: string) => {
    try {
      await revokeTeacherAllowlist(targetEmail);
      setConfirmDeleteEmail(null);
      await loadList();
      onNotify(`Đã xóa ${targetEmail} khỏi danh sách cấp quyền.`);
    } catch {
      onNotify('Không xóa được mục này.');
    }
  };

  const phonePreview = normalizeVietnamPhone(phone);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Cấp quyền Giáo viên"
    >
      <div className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden shadow-xl">
        {/* Header */}
        <div className="bg-[#14503c] text-white px-6 py-4 border-b-4 border-[#f2c14e] flex items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#f2c14e]">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Quản trị viên · Cấp quyền Giáo viên</span>
            </div>
            <h2 className="text-lg font-bold mt-0.5">Danh sách Mail & SĐT Giáo viên được cấp quyền</h2>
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

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-6">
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
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#104130] disabled:opacity-60 text-white text-xs font-bold transition-colors shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{saving ? 'Đang lưu...' : 'Cấp quyền GV'}</span>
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

            {loading ? (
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
                            onClick={() => handleDelete(item.email)}
                            className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
                          >
                            Xác nhận xóa
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteEmail(null)}
                            className="px-2 py-1.5 rounded-lg text-xs text-[#546960] hover:underline cursor-pointer"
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
        </div>
      </div>
    </div>
  );
}
