import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  Link2,
  Lock,
  Plus,
  RefreshCw,
  Shuffle,
  Trash2,
  Unlock,
  Users,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { ClassroomMemberRecord, ClassroomRecord, ExamKeyRecord } from '../types/exam';
import {
  countClassroomsMembersBatch,
  createClassroom,
  deleteClassroom,
  formatFirestoreErrorForUser,
  generateClassCode,
  listClassroomMembers,
  listTeacherClassrooms,
  normalizeClassCode,
  removeClassroomMember,
  updateClassroom,
} from '../lib/firebase';

interface ClassroomsTabProps {
  user: User;
  cloudExams: ExamKeyRecord[];
  defaultSchool: string;
  onOpenClassStats?: (classCode: string) => void;
  onNotify: (msg: string) => void;
}

export function ClassroomsTab({
  user,
  cloudExams,
  defaultSchool,
  onOpenClassStats,
  onNotify,
}: ClassroomsTabProps) {
  const [classrooms, setClassrooms] = useState<ClassroomRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [selectedCode, setSelectedCode] = useState<string>('');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const detailContainerRef = useRef<HTMLDivElement>(null);

  // Create form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newCode, setNewCode] = useState(() => generateClassCode('CL'));
  const [newName, setNewName] = useState('');
  const [newGrade, setNewGrade] = useState('');
  const [newSchool, setNewSchool] = useState(defaultSchool || '');
  const [newDesc, setNewDesc] = useState('');
  const [creating, setCreating] = useState(false);

  // Selected class members & actions
  const [members, setMembers] = useState<ClassroomMemberRecord[]>([]);
  const [memberCounts, setMemberCounts] = useState<Record<string, number>>({});
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [savingExams, setSavingExams] = useState(false);
  const [confirmDeleteClass, setConfirmDeleteClass] = useState(false);
  const [confirmRemoveMemberKey, setConfirmRemoveMemberKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string>('');

  const loadClassrooms = useCallback(async () => {
    setLoadingList(true);
    try {
      const items = await listTeacherClassrooms(user.uid);
      setClassrooms(items);
      setSelectedCode((prev) => {
        if (prev && items.some((c) => c.code === prev)) return prev;
        return items[0]?.code || '';
      });
      if (items.length > 0) {
        countClassroomsMembersBatch(items.map((c) => c.code))
          .then((counts) => {
            setMemberCounts((prev) => ({ ...prev, ...counts }));
          })
          .catch(() => {
            // ignore non-critical badge count failure
          });
      }
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách lớp học.'));
    } finally {
      setLoadingList(false);
    }
  }, [user.uid, onNotify]);

  useEffect(() => {
    loadClassrooms();
  }, [loadClassrooms]);

  const selectedClassroom = classrooms.find((c) => c.code === selectedCode) || null;

  const loadMembers = useCallback(
    async (code: string) => {
      if (!code) {
        setMembers([]);
        return;
      }
      setLoadingMembers(true);
      try {
        const list = await listClassroomMembers(code);
        setMembers(list);
        setMemberCounts((prev) => ({ ...prev, [code]: list.length }));
      } catch (err) {
        onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách học sinh trong lớp.'));
      } finally {
        setLoadingMembers(false);
      }
    },
    [onNotify],
  );

  useEffect(() => {
    setConfirmDeleteClass(false);
    setConfirmRemoveMemberKey(null);
    if (selectedCode) {
      loadMembers(selectedCode);
    } else {
      setMembers([]);
    }
  }, [selectedCode, loadMembers]);

  const handleSelectClassroom = (code: string) => {
    const isSame = code === selectedCode;
    setSelectedCode(code);
    setMobileDetailOpen(true);
    if (isSame) {
      void loadMembers(code);
    }
    requestAnimationFrame(() => {
      if (detailContainerRef.current && window.innerWidth < 1024) {
        detailContainerRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  };

  const copyText = async (text: string, id: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(''), 1800);
      onNotify(`Đã sao chép ${label}.`);
    } catch {
      onNotify(`Không thể tự sao chép. ${label}: ${text}`);
    }
  };

  const handleCreateClassroom = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const created = await createClassroom({
        code: newCode,
        name: newName,
        grade: newGrade,
        school: newSchool,
        description: newDesc,
        examCodes: [],
      });
      setClassrooms((prev) => [created, ...prev.filter((c) => c.code !== created.code)]);
      setMemberCounts((prev) => ({ ...prev, [created.code]: 0 }));
      setSelectedCode(created.code);
      setMobileDetailOpen(true);
      setNewName('');
      setNewGrade('');
      setNewDesc('');
      setNewCode(generateClassCode('CL'));
      setShowCreateForm(false);
      onNotify(`Đã tạo lớp "${created.name}" với mã lớp ${created.code}!`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không thể tạo lớp học.'));
    } finally {
      setCreating(false);
    }
  };

  const handleToggleExamAssignment = async (examCode: string) => {
    if (!selectedClassroom || savingExams) return;
    const current = selectedClassroom.examCodes || [];
    const next = current.includes(examCode)
      ? current.filter((c) => c !== examCode)
      : [...current, examCode];

    setSavingExams(true);
    try {
      await updateClassroom(selectedClassroom.code, { examCodes: next });
      setClassrooms((prev) =>
        prev.map((c) => (c.code === selectedClassroom.code ? { ...c, examCodes: next } : c)),
      );
      onNotify(
        next.includes(examCode)
          ? `Đã giao đề ${examCode.toUpperCase()} cho lớp ${selectedClassroom.code}.`
          : `Đã gỡ đề ${examCode.toUpperCase()} khỏi lớp ${selectedClassroom.code}.`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không cập nhật được danh sách đề giao cho lớp.'));
    } finally {
      setSavingExams(false);
    }
  };

  const handleToggleClassActive = async () => {
    if (!selectedClassroom) return;
    const nextActive = !selectedClassroom.active;
    try {
      await updateClassroom(selectedClassroom.code, { active: nextActive });
      setClassrooms((prev) =>
        prev.map((c) => (c.code === selectedClassroom.code ? { ...c, active: nextActive } : c)),
      );
      onNotify(
        nextActive
          ? `Đã mở lại lớp ${selectedClassroom.code}.`
          : `Đã tạm khóa lớp ${selectedClassroom.code} (học sinh mới không thể vào).`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không cập nhật được trạng thái lớp.'));
    }
  };

  const handleDeleteClassroom = async () => {
    if (!selectedClassroom) return;
    const targetCode = selectedClassroom.code;
    try {
      await deleteClassroom(targetCode);
      setConfirmDeleteClass(false);
      setClassrooms((prev) => {
        const remaining = prev.filter((c) => c.code !== targetCode);
        setSelectedCode(remaining[0]?.code || '');
        if (remaining.length === 0) {
          setMobileDetailOpen(false);
        }
        return remaining;
      });
      setMemberCounts((prev) => {
        const next = { ...prev };
        delete next[targetCode];
        return next;
      });
      onNotify(`Đã xóa lớp ${targetCode}.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được lớp học này.'));
    }
  };

  const handleRemoveMember = async (member: ClassroomMemberRecord) => {
    if (!selectedClassroom) return;
    try {
      await removeClassroomMember(selectedClassroom.code, member);
      setConfirmRemoveMemberKey(null);
      setMembers((prev) => {
        const next = prev.filter((m) => m.authKey !== member.authKey);
        setMemberCounts((counts) => ({ ...counts, [selectedClassroom.code]: next.length }));
        return next;
      });
      onNotify(`Đã xóa ${member.fullName} khỏi lớp ${selectedClassroom.code} (học sinh có thể đăng ký mật khẩu mới).`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được học sinh khỏi lớp.'));
    }
  };

  const buildJoinUrl = (code: string) =>
    typeof window !== 'undefined' ? `${window.location.origin}/?lop=${code}` : `?lop=${code}`;

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#17231e] dark:text-[#e6eee9]">
            Quản lý Lớp học
          </h1>
          <p className="text-xs sm:text-sm text-[#546960] dark:text-[#98aea3] mt-0.5">
            Tạo lớp với <strong>mã lớp 6 ký tự</strong> (VD: <span className="font-mono font-bold">CL11A7</span>) để học sinh tự nhập thông tin &amp; mật khẩu vào lớp làm bài mà không cần xác thực Gmail.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loadingList}
            onClick={loadClassrooms}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#17211d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#f3f6f4] dark:hover:bg-[#1e2c26] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`} />
            <span>Làm mới</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowCreateForm((v) => !v);
              setNewCode(generateClassCode('CL'));
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#104130] text-white text-xs font-bold transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{showCreateForm ? 'Đóng biểu mẫu' : 'Tạo lớp mới'}</span>
          </button>
        </div>
      </div>

      {/* Create Classroom Form */}
      {(showCreateForm || classrooms.length === 0) && (
        <form
          onSubmit={handleCreateClassroom}
          className="bg-white dark:bg-[#17211d] border-2 border-[#14503c]/30 dark:border-[#2a7259]/50 rounded-2xl p-5 sm:p-6 space-y-4 shadow-sm"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#e5ede8] dark:border-[#24322b] pb-3">
            <h2 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
              Tạo lớp học mới (Mã lớp 6 ký tự)
            </h2>
            <span className="text-[11px] font-semibold text-[#546960] dark:text-[#98aea3]">
              Chữ in hoa &amp; số · Ví dụ: CL11A7
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label
                htmlFor="new-class-code"
                className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
              >
                Mã lớp (đúng 6 ký tự) <span className="text-red-600">*</span>
              </label>
              <div className="flex gap-1.5">
                <input
                  id="new-class-code"
                  type="text"
                  required
                  maxLength={6}
                  value={newCode}
                  onChange={(e) => setNewCode(normalizeClassCode(e.target.value))}
                  placeholder="CL11A7"
                  className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-[#fafcfb] dark:bg-[#101714] font-mono text-sm font-bold tracking-widest uppercase focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                />
                <button
                  type="button"
                  onClick={() => setNewCode(generateClassCode('CL'))}
                  title="Tạo mã ngẫu nhiên"
                  className="px-2.5 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] hover:bg-[#f3f6f4] dark:hover:bg-[#1e2c26] text-[#14503c] dark:text-[#8fd3b6] cursor-pointer shrink-0"
                >
                  <Shuffle className="w-4 h-4" />
                </button>
              </div>
              <p className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-1">
                {newCode.length}/6 ký tự (VD: CL11A7, 12A101)
              </p>
            </div>

            <div className="sm:col-span-1 lg:col-span-2">
              <label
                htmlFor="new-class-name"
                className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
              >
                Tên lớp học <span className="text-red-600">*</span>
              </label>
              <input
                id="new-class-name"
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="VD: Lớp 11A7 - Toán học kỳ 1"
                className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-[#fafcfb] dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
              />
            </div>

            <div>
              <label
                htmlFor="new-class-grade"
                className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
              >
                Khối / Tên lớp ngắn
              </label>
              <input
                id="new-class-grade"
                type="text"
                value={newGrade}
                onChange={(e) => setNewGrade(e.target.value)}
                placeholder="VD: 11A7"
                className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-[#fafcfb] dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
              />
            </div>

            <div className="sm:col-span-1 lg:col-span-2">
              <label
                htmlFor="new-class-school"
                className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
              >
                Trường / Đơn vị
              </label>
              <input
                id="new-class-school"
                type="text"
                value={newSchool}
                onChange={(e) => setNewSchool(e.target.value)}
                placeholder="VD: THPT Chi Lăng"
                className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-[#fafcfb] dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
              />
            </div>

            <div className="sm:col-span-1 lg:col-span-2">
              <label
                htmlFor="new-class-desc"
                className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
              >
                Ghi chú cho học sinh (tùy chọn)
              </label>
              <input
                id="new-class-desc"
                type="text"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="VD: Học sinh dùng SĐT và tự đặt mật khẩu để vào lớp làm bài"
                className="w-full px-3 py-2 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-[#fafcfb] dark:bg-[#101714] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {classrooms.length > 0 && (
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="px-4 py-2 rounded-lg text-xs font-semibold text-[#546960] hover:underline cursor-pointer"
              >
                Hủy
              </button>
            )}
            <button
              type="submit"
              disabled={creating || newCode.length !== 6 || !newName.trim()}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-[#14503c] hover:bg-[#104130] disabled:opacity-50 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{creating ? 'Đang tạo lớp...' : `Tạo lớp với mã ${newCode || '......'}`}</span>
            </button>
          </div>
        </form>
      )}

      {/* Classrooms List & Detail Split */}
      {classrooms.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Classroom selector (hidden on mobile while inspecting a class so student list appears immediately) */}
          <div
            className={`lg:col-span-4 space-y-2.5 ${
              mobileDetailOpen && selectedClassroom ? 'hidden lg:block' : 'block'
            }`}
          >
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#546960] dark:text-[#98aea3] px-1">
              Danh sách lớp ({classrooms.length})
            </h3>
            <div className="space-y-2">
              {classrooms.map((cls) => {
                const isSelected = cls.code === selectedClassroom?.code;
                return (
                  <button
                    key={cls.code}
                    type="button"
                    onClick={() => handleSelectClassroom(cls.code)}
                    className={`w-full text-left p-4 rounded-xl border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#eef6f2] dark:bg-[#14271f] border-[#14503c] dark:border-[#8fd3b6]'
                        : 'bg-white dark:bg-[#17211d] border-[#dde6e1] dark:border-[#24322b] hover:border-[#14503c]/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-bold tracking-wider px-2 py-0.5 rounded bg-[#14503c] text-[#f2c14e]">
                        {cls.code}
                      </span>
                      <span
                        className={`text-[11px] font-semibold ${
                          cls.active
                            ? 'text-[#14503c] dark:text-[#8fd3b6]'
                            : 'text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {cls.active ? 'Đang mở' : 'Tạm khóa'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-bold text-sm text-[#17231e] dark:text-[#e6eee9] truncate">
                          {cls.name}
                        </span>
                        {memberCounts[cls.code] !== undefined && (
                          <span
                            title={`${memberCounts[cls.code]} học sinh đã tham gia lớp`}
                            aria-label={`${memberCounts[cls.code]} học sinh đã tham gia lớp`}
                            className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-600 text-white text-[11px] font-bold leading-none tabular-nums shadow-xs shrink-0"
                          >
                            {memberCounts[cls.code]}
                          </span>
                        )}
                      </div>
                      <ChevronRight className="w-4 h-4 text-[#546960] dark:text-[#98aea3] shrink-0 lg:hidden" />
                    </div>
                    <div className="text-xs text-[#546960] dark:text-[#98aea3] mt-0.5 flex items-center justify-between gap-2">
                      <span className="truncate">{cls.school || cls.grade || 'Chưa ghi trường'}</span>
                      <span className="shrink-0 font-semibold tabular-nums">
                        {(cls.examCodes || []).length} đề
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right: Selected classroom management */}
          {selectedClassroom && (
            <div
              ref={detailContainerRef}
              className={`lg:col-span-8 space-y-5 scroll-mt-4 ${
                mobileDetailOpen ? 'block' : 'hidden lg:block'
              }`}
            >
              {/* Mobile back to classroom list button */}
              <button
                type="button"
                onClick={() => setMobileDetailOpen(false)}
                className="lg:hidden inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] bg-white dark:bg-[#17211d] text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#eef6f2] dark:hover:bg-[#14271f] cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Quay lại danh sách lớp ({classrooms.length})</span>
              </button>

              {/* Overview & Share Card */}
              <div className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-lg font-bold tracking-widest px-3 py-1 rounded-lg bg-[#14503c] text-[#f2c14e]">
                        {selectedClassroom.code}
                      </span>
                      <div className="inline-flex items-center gap-2 min-w-0">
                        <h2 className="text-lg font-bold text-[#17231e] dark:text-[#e6eee9]">
                          {selectedClassroom.name}
                        </h2>
                        <span
                          title={`${memberCounts[selectedClassroom.code] ?? members.length} học sinh đã tham gia lớp`}
                          aria-label={`${memberCounts[selectedClassroom.code] ?? members.length} học sinh đã tham gia lớp`}
                          className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded-full bg-red-600 text-white text-xs font-bold leading-none tabular-nums shadow-xs shrink-0"
                        >
                          {memberCounts[selectedClassroom.code] ?? members.length}
                        </span>
                      </div>
                    </div>
                    <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-1.5">
                      {[
                        selectedClassroom.grade ? `Lớp ${selectedClassroom.grade}` : '',
                        selectedClassroom.school,
                        selectedClassroom.description,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Học sinh nhập mã lớp 6 ký tự cùng thông tin và mật khẩu để vào lớp.'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        copyText(selectedClassroom.code, `code-${selectedClassroom.code}`, `mã lớp ${selectedClassroom.code}`)
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#f2c14e] hover:bg-[#e5b33d] text-[#17231e] text-xs font-bold cursor-pointer"
                    >
                      {copiedId === `code-${selectedClassroom.code}` ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>Copy mã lớp</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        copyText(
                          buildJoinUrl(selectedClassroom.code),
                          `link-${selectedClassroom.code}`,
                          `link vào lớp ${selectedClassroom.code}`,
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#f3f6f4] dark:hover:bg-[#1e2c26] cursor-pointer"
                    >
                      {copiedId === `link-${selectedClassroom.code}` ? (
                        <Check className="w-3.5 h-3.5 text-[#14503c]" />
                      ) : (
                        <Link2 className="w-3.5 h-3.5" />
                      )}
                      <span>Copy link vào lớp</span>
                    </button>

                    {onOpenClassStats && (
                      <button
                        type="button"
                        onClick={() => onOpenClassStats(selectedClassroom.code)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                      >
                        <BarChart3 className="w-3.5 h-3.5" />
                        <span>Thống kê điểm lớp</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleToggleClassActive}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#ccd8d2] dark:border-[#2c3d35] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:bg-[#f3f6f4] dark:hover:bg-[#1e2c26] cursor-pointer"
                    >
                      {selectedClassroom.active ? (
                        <Lock className="w-3.5 h-3.5" />
                      ) : (
                        <Unlock className="w-3.5 h-3.5" />
                      )}
                      <span>{selectedClassroom.active ? 'Tạm khóa lớp' : 'Mở lại lớp'}</span>
                    </button>

                    {confirmDeleteClass ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleDeleteClassroom}
                          className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
                        >
                          Xác nhận xóa lớp
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteClass(false)}
                          className="px-2 py-1.5 text-xs text-[#546960] hover:underline cursor-pointer"
                        >
                          Hủy
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteClass(true)}
                        title="Xóa lớp học"
                        className="p-1.5 rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Enrolled Students Roster (shown immediately right below class header) */}
              <div className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
                    <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                      Danh sách học sinh đã tham gia ({members.length})
                    </h3>
                  </div>
                  <button
                    type="button"
                    disabled={loadingMembers}
                    onClick={() => loadMembers(selectedClassroom.code)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:underline cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingMembers ? 'animate-spin' : ''}`} />
                    <span>Tải lại</span>
                  </button>
                </div>

                {loadingMembers ? (
                  <p className="text-xs text-[#546960] dark:text-[#98aea3] py-6 text-center">
                    Đang tải danh sách học sinh...
                  </p>
                ) : members.length === 0 ? (
                  <p className="text-xs text-[#546960] dark:text-[#98aea3] py-6 px-4 text-center border border-dashed border-[#ccd8d2] dark:border-[#2c3d35] rounded-xl">
                    Chưa có học sinh nào vào lớp <strong className="font-mono">{selectedClassroom.code}</strong>. Hãy gửi mã lớp hoặc link vào lớp cho học sinh.
                  </p>
                ) : (
                  <div className="divide-y divide-[#dde6e1] dark:divide-[#24322b] border border-[#dde6e1] dark:border-[#24322b] rounded-xl overflow-hidden">
                    {members.map((m, idx) => (
                      <div
                        key={m.authKey}
                        className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-bold text-sm text-[#17231e] dark:text-[#e6eee9]">
                            {idx + 1}. {m.fullName}
                          </div>
                          <div className="text-[#546960] dark:text-[#98aea3] flex flex-wrap gap-x-3 gap-y-0.5">
                            <span>
                              Tài khoản: <strong className="font-mono text-[#17231e] dark:text-[#e6eee9]">{m.accountId}</strong>
                            </span>
                            {m.phone && m.phone !== m.accountId && (
                              <span className="font-mono">SĐT: {m.phone}</span>
                            )}
                            {m.email && m.email !== m.accountId && (
                              <span className="font-mono">{m.email}</span>
                            )}
                            {m.school && <span>· {m.school}</span>}
                          </div>
                        </div>

                        <div className="shrink-0">
                          {confirmRemoveMemberKey === m.authKey ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleRemoveMember(m)}
                                className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
                              >
                                Xóa / Đặt lại MK
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRemoveMemberKey(null)}
                                className="px-2 py-1 text-xs text-[#546960] hover:underline cursor-pointer"
                              >
                                Hủy
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveMemberKey(m.authKey)}
                              title="Xóa học sinh khỏi lớp hoặc cho phép đặt lại mật khẩu"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 font-semibold cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Xóa / Đặt lại MK</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Assigned Exams Section */}
              <div className="bg-white dark:bg-[#17211d] border border-[#dde6e1] dark:border-[#24322b] rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
                    <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                      Đề thi giao cho lớp ({(selectedClassroom.examCodes || []).length})
                    </h3>
                  </div>
                  <span className="text-[11px] text-[#546960] dark:text-[#98aea3]">
                    Chọn đề để học sinh trong lớp thấy ngay khi đăng nhập
                  </span>
                </div>

                {cloudExams.length === 0 ? (
                  <p className="text-xs text-[#546960] dark:text-[#98aea3] py-4 text-center border border-dashed border-[#ccd8d2] dark:border-[#2c3d35] rounded-xl">
                    Bạn chưa có đề thi nào trên đám mây. Hãy lưu đề ở mục &quot;Kho đề của tôi&quot; rồi quay lại giao cho lớp.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-64 overflow-y-auto pr-1">
                    {cloudExams.map((ex) => {
                      const assigned = (selectedClassroom.examCodes || []).includes(ex.code);
                      return (
                        <label
                          key={ex.code}
                          className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs cursor-pointer transition-colors ${
                            assigned
                              ? 'bg-[#eef6f2] dark:bg-[#14271f] border-[#14503c] dark:border-[#8fd3b6]'
                              : 'bg-[#fafcfb] dark:bg-[#121a16] border-[#dde6e1] dark:border-[#24322b] hover:border-[#14503c]/50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={assigned}
                            disabled={savingExams}
                            onChange={() => handleToggleExamAssignment(ex.code)}
                            className="mt-0.5 accent-[#14503c] cursor-pointer"
                          />
                          <div className="min-w-0">
                            <div className="font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
                              {ex.name}
                            </div>
                            <div className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5">
                              Mã: <span className="font-mono font-semibold">{ex.code}</span> · {ex.questionCount} câu ·{' '}
                              {ex.minutes > 0 ? `${ex.minutes} phút` : 'Làm tự do'}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
