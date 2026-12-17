import { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FolderKanban,
  Layers,
  Link2,
  Lock,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Shuffle,
  Sparkles,
  Trash2,
  Unlock,
  Users,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  DEFAULT_EXAM_ANTICHEAT_CONFIG,
  describeExamAntiCheatConfig,
  FIELD_LIMITS,
  formatExamMinutes,
  formatMaxAttempts,
  generateRoomCode,
  getExamRoomTimingState,
  getSubmissionAttemptCount,
  getSubmissionAttempts,
  normalizeExamMinutes,
  normalizeMaxAttempts,
  normalizeRoomCode,
  resolveExamAntiCheatConfig,
  type ClassroomMemberRecord,
  type ClassroomRecord,
  type ExamAntiCheatConfig,
  type ExamKeyRecord,
  type ExamRoomAssignmentRecord,
  type ExamRoomRecord,
  type ExamRoomStatus,
  type SubmissionRecord,
} from '../types/exam';
import {
  countClassroomsMembersBatch,
  deleteExamRoom,
  deleteSubmissionAttempt,
  distributeExamsToRoomClasses,
  fetchExamRoomSubmissionsMap,
  formatFirestoreErrorForUser,
  listClassroomMembers,
  listExamRoomAssignments,
  listTeacherClassrooms,
  listTeacherExamRooms,
  resetAllExamRoomParticipants,
  resetExamRoomParticipant,
  saveExamRoom,
  updateExamRoomStatus,
} from '../lib/firebase';
import {
  exportExamRoomResultsToExcel,
  type RoomExportClassSummaryRow,
  type RoomExportExamSummaryRow,
} from '../lib/excelExport';
import { calculateExamScore, parseLatexExam } from '../lib/mathParser';
import { slugifyFilename } from '../lib/webExport';
import { AntiCheatConfigPanel } from './AntiCheatConfigPanel';
import {
  StudentSubmissionDetailModal,
  type SubmissionRowWithScore,
} from './StudentSubmissionDetailModal';

interface ExamRoomsTabProps {
  user: User;
  cloudExams: ExamKeyRecord[];
  defaultSchool?: string;
  onOpenRoomInApp: (url: string) => void;
  onNotify: (msg: string) => void;
}

type WorkspaceView = 'setup' | 'stats';

function toLocalDateTimeInput(ms: number): string {
  if (!ms || ms <= 0) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalDateTimeInput(val: string): number {
  if (!val || !val.trim()) return 0;
  const parsed = new Date(val).getTime();
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function formatDateTimeShort(ms: number): string {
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

export function ExamRoomsTab({
  user,
  cloudExams,
  defaultSchool = '',
  onOpenRoomInApp,
  onNotify,
}: ExamRoomsTabProps) {
  const ownExams = useMemo(
    () => cloudExams.filter((e) => e.ownerId === user.uid),
    [cloudExams, user.uid],
  );
  const examByCode = useMemo(() => {
    const map: Record<string, ExamKeyRecord> = {};
    for (const ex of ownExams) map[ex.code] = ex;
    return map;
  }, [ownExams]);

  // Saved rooms & classrooms
  const [rooms, setRooms] = useState<ExamRoomRecord[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [classrooms, setClassrooms] = useState<ClassroomRecord[]>([]);
  const [classMemberCounts, setClassMemberCounts] = useState<Record<string, number>>({});

  // Sidebar filtering & mobile drawer state
  const [roomSearch, setRoomSearch] = useState('');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  // Selected room vs New room form state
  const [selectedRoomCode, setSelectedRoomCode] = useState<string>('');
  const [isCreatingNew, setIsCreatingNew] = useState<boolean>(false);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>('setup');

  // Form fields (Steps 1 -> 4)
  const [formRoomCode, setFormRoomCode] = useState<string>(() => generateRoomCode('PT'));
  const [formTitle, setFormTitle] = useState<string>('');
  const [formSchool, setFormSchool] = useState<string>(defaultSchool);
  const [formSubject, setFormSubject] = useState<string>('Toán học');
  const [formDescription, setFormDescription] = useState<string>('');
  const [formDurationMinutes, setFormDurationMinutes] = useState<number>(45);
  const [formMaxAttempts, setFormMaxAttempts] = useState<number>(1);
  const [formScheduleEnabled, setFormScheduleEnabled] = useState<boolean>(false);
  const [formStartLocal, setFormStartLocal] = useState<string>('');
  const [formEndLocal, setFormEndLocal] = useState<string>('');
  const [formExamCodes, setFormExamCodes] = useState<string[]>([]);
  const [formClassCodes, setFormClassCodes] = useState<string[]>([]);
  const [formAntiCheat, setFormAntiCheat] = useState<ExamAntiCheatConfig>(() => ({
    ...DEFAULT_EXAM_ANTICHEAT_CONFIG,
  }));
  const [examPickerSearch, setExamPickerSearch] = useState('');
  const [savingRoom, setSavingRoom] = useState(false);
  const [dealingExams, setDealingExams] = useState(false);
  const [confirmReshuffleAll, setConfirmReshuffleAll] = useState(false);
  const [confirmDeleteCode, setConfirmDeleteCode] = useState<string | null>(null);

  // Assignments & Live submissions for selected room
  const [assignments, setAssignments] = useState<ExamRoomAssignmentRecord[]>([]);
  const [loadingAssignments, setLoadingAssignments] = useState(false);
  const [submissionsByExam, setSubmissionsByExam] = useState<Record<string, SubmissionRecord[]>>({});

  // Stats filters & modals
  const [statsSearch, setStatsSearch] = useState('');
  const [statsClassFilter, setStatsClassFilter] = useState<string>('all');
  const [statsExamFilter, setStatsExamFilter] = useState<string>('all');
  const [statsStatusFilter, setStatsStatusFilter] = useState<
    'all' | 'submitted' | 'in_progress' | 'assigned'
  >('all');
  const [copiedKey, setCopiedKey] = useState<string>('');
  const [qrModalRoomCode, setQrModalRoomCode] = useState<string>('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [detailModalContext, setDetailModalContext] = useState<{
    examCode: string;
    studentUid: string;
  } | null>(null);
  const [confirmResetParticipantKey, setConfirmResetParticipantKey] = useState<string | null>(null);
  const [resettingParticipantKey, setResettingParticipantKey] = useState<string | null>(null);
  const [confirmResetAllRoom, setConfirmResetAllRoom] = useState(false);
  const [resettingAllRoom, setResettingAllRoom] = useState(false);

  const selectedRoom = useMemo(
    () =>
      !isCreatingNew && selectedRoomCode
        ? rooms.find((r) => r.roomCode === selectedRoomCode) || null
        : null,
    [isCreatingNew, selectedRoomCode, rooms],
  );

  const classroomByCode = useMemo(() => {
    const map: Record<string, ClassroomRecord> = {};
    for (const c of classrooms) map[c.code] = c;
    return map;
  }, [classrooms]);

  const loadInitialData = useCallback(
    async (keepRoomCode?: string) => {
      setLoadingRooms(true);
      try {
        const [roomList, classList] = await Promise.all([
          listTeacherExamRooms(user.uid),
          listTeacherClassrooms(user.uid),
        ]);
        setRooms(roomList);
        setClassrooms(classList);
        if (classList.length > 0) {
          const counts = await countClassroomsMembersBatch(classList.map((c) => c.code));
          setClassMemberCounts(counts);
        } else {
          setClassMemberCounts({});
        }
        if (keepRoomCode && roomList.some((r) => r.roomCode === keepRoomCode)) {
          setSelectedRoomCode(keepRoomCode);
          setIsCreatingNew(false);
        } else if (roomList.length > 0 && !selectedRoomCode && !isCreatingNew) {
          setSelectedRoomCode(roomList[0].roomCode);
        } else if (roomList.length === 0 && !isCreatingNew) {
          setIsCreatingNew(true);
        }
      } catch (err) {
        onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách phòng thi.'));
      } finally {
        setLoadingRooms(false);
      }
    },
    [user.uid, selectedRoomCode, isCreatingNew, onNotify],
  );

  useEffect(() => {
    void loadInitialData();
  }, [user.uid]);

  // Populate form when switching selected room
  useEffect(() => {
    if (isCreatingNew) return;
    if (!selectedRoom) return;
    setFormRoomCode(selectedRoom.roomCode);
    setFormTitle(selectedRoom.title);
    setFormSchool(selectedRoom.school || defaultSchool);
    setFormSubject(selectedRoom.subject || 'Toán học');
    setFormDescription(selectedRoom.description || '');
    setFormDurationMinutes(selectedRoom.durationMinutes);
    setFormMaxAttempts(selectedRoom.maxAttempts);
    const hasSchedule = selectedRoom.startAtMs > 0 || selectedRoom.endAtMs > 0;
    setFormScheduleEnabled(hasSchedule);
    setFormStartLocal(toLocalDateTimeInput(selectedRoom.startAtMs));
    setFormEndLocal(toLocalDateTimeInput(selectedRoom.endAtMs));
    setFormExamCodes(selectedRoom.examCodes || []);
    setFormClassCodes(selectedRoom.classCodes || []);
    setFormAntiCheat(resolveExamAntiCheatConfig(selectedRoom));
    setConfirmReshuffleAll(false);
    setConfirmDeleteCode(null);
  }, [isCreatingNew, selectedRoom?.roomCode, selectedRoom?.updatedAt, defaultSchool]);

  const loadRoomStatsData = useCallback(
    async (room: ExamRoomRecord | null) => {
      if (!room) {
        setAssignments([]);
        setSubmissionsByExam({});
        return;
      }
      setLoadingAssignments(true);
      try {
        const [assignList, subMap] = await Promise.all([
          listExamRoomAssignments(room.roomCode),
          fetchExamRoomSubmissionsMap(room.examCodes),
        ]);
        setAssignments(assignList);
        setSubmissionsByExam(subMap);
      } catch (err) {
        onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách thí sinh phòng thi.'));
      } finally {
        setLoadingAssignments(false);
      }
    },
    [onNotify],
  );

  useEffect(() => {
    if (!isCreatingNew && selectedRoom) {
      void loadRoomStatsData(selectedRoom);
    } else {
      setAssignments([]);
      setSubmissionsByExam({});
    }
  }, [isCreatingNew, selectedRoom?.roomCode, loadRoomStatsData]);

  // Pre-compute parsed Qs and answerKeys for every exam in cluster so scores match graded results accurately
  const parsedExamDataByCode = useMemo(() => {
    const out: Record<
      string,
      { parsedQs: ReturnType<typeof parseLatexExam>; answerKeys: string[] }
    > = {};
    for (const code of Object.keys(examByCode)) {
      const ex = examByCode[code];
      if (!ex) continue;
      const parsedQs = parseLatexExam(ex.src);
      out[code] = {
        parsedQs,
        answerKeys: parsedQs.map((q) => q.a),
      };
    }
    return out;
  }, [examByCode]);

  // Merge stored assignments + live submissions from /exams/{code}/submissions so scores/attempts are always up to date even for newly joined/open students
  const enrichedAssignments = useMemo(() => {
    const subLookup = new Map<string, Map<string, SubmissionRecord>>();
    for (const [code, list] of Object.entries(submissionsByExam)) {
      const inner = new Map<string, SubmissionRecord>();
      for (const s of list) {
        inner.set(s.studentUid, s);
      }
      subLookup.set(code, inner);
    }

    return assignments.map((item) => {
      const sub = subLookup.get(item.assignedExamCode)?.get(item.participantKey);
      if (!sub) return item;

      const parsed = parsedExamDataByCode[item.assignedExamCode];
      const attCount = Math.max(item.attemptCount || 0, getSubmissionAttemptCount(sub));
      const latestAttempts = getSubmissionAttempts(sub);
      const latestAns =
        latestAttempts.length > 0
          ? latestAttempts[latestAttempts.length - 1].answers
          : sub.answers;

      let computedScore = typeof item.score === 'number' ? item.score : undefined;
      if (parsed && parsed.answerKeys.length > 0) {
        computedScore = calculateExamScore(parsed.parsedQs, parsed.answerKeys, latestAns);
      }

      const subMs = sub.submittedAt?.toMillis?.() ?? 0;
      const latestAtt =
        latestAttempts.length > 0 ? latestAttempts[latestAttempts.length - 1] : undefined;
      const rep = sub.antiCheatReport ?? latestAtt?.antiCheatReport;
      const violationCount = Math.max(item.violationCount ?? 0, rep?.violationCount ?? 0);
      const screenshotAttempts = Math.max(
        item.screenshotAttempts ?? 0,
        rep?.screenshotAttempts ?? 0,
      );
      const autoSubmittedViolation = Boolean(
        item.autoSubmittedViolation || rep?.autoSubmitted,
      );
      return {
        ...item,
        status: 'submitted' as const,
        attemptCount: attCount,
        ...(computedScore !== undefined ? { score: computedScore } : {}),
        submittedAtMs: item.submittedAtMs > 0 ? item.submittedAtMs : subMs,
        ...(violationCount > 0 ? { violationCount } : {}),
        ...(screenshotAttempts > 0 ? { screenshotAttempts } : {}),
        ...(autoSubmittedViolation ? { autoSubmittedViolation } : {}),
      };
    });
  }, [assignments, submissionsByExam, parsedExamDataByCode]);

  // Generate QR data URL when modal opens
  const buildRoomShareUrl = useCallback((roomCode: string) => {
    if (typeof window === 'undefined') return `?phong=${roomCode}`;
    const url = new URL(window.location.href);
    url.search = `?phong=${encodeURIComponent(roomCode)}`;
    url.hash = '';
    return url.toString();
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!qrModalRoomCode) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(buildRoomShareUrl(qrModalRoomCode), {
      width: 300,
      margin: 2,
      color: { dark: '#14503c', light: '#ffffff' },
    })
      .then((data) => {
        if (!cancelled) setQrDataUrl(data);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [qrModalRoomCode, buildRoomShareUrl]);

  const handleCopyText = async (text: string, key: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotify(`Đã sao chép ${label}.`);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1800);
    } catch {
      onNotify('Không thể sao chép tự động. Em hãy chọn và Ctrl+C thủ công.');
    }
  };

  const handleStartNewRoom = () => {
    setIsCreatingNew(true);
    setSelectedRoomCode('');
    setWorkspaceView('setup');
    setFormRoomCode(generateRoomCode('PT'));
    setFormTitle('');
    setFormSchool(defaultSchool);
    setFormSubject('Toán học');
    setFormDescription('');
    setFormDurationMinutes(45);
    setFormMaxAttempts(1);
    setFormScheduleEnabled(false);
    setFormStartLocal('');
    setFormEndLocal('');
    setFormExamCodes([]);
    setFormClassCodes([]);
    setFormAntiCheat({ ...DEFAULT_EXAM_ANTICHEAT_CONFIG });
    setConfirmReshuffleAll(false);
    setConfirmDeleteCode(null);
    setMobileDetailOpen(true);
  };

  const handleSelectSavedRoom = (room: ExamRoomRecord) => {
    setIsCreatingNew(false);
    setSelectedRoomCode(room.roomCode);
    setMobileDetailOpen(true);
  };

  const toggleExamInCluster = (code: string) => {
    setFormExamCodes((prev) => {
      if (prev.includes(code)) return prev.filter((c) => c !== code);
      if (prev.length >= FIELD_LIMITS.ROOM_MAX_EXAMS) {
        onNotify(`Mỗi cụm đề trong phòng thi chọn tối đa ${FIELD_LIMITS.ROOM_MAX_EXAMS} đề.`);
        return prev;
      }
      return [...prev, code];
    });
  };

  const toggleClassInRoom = (classCode: string) => {
    setFormClassCodes((prev) => {
      if (prev.includes(classCode)) return prev.filter((c) => c !== classCode);
      if (prev.length >= FIELD_LIMITS.ROOM_MAX_CLASSES) {
        onNotify(`Mỗi phòng thi chọn tối đa ${FIELD_LIMITS.ROOM_MAX_CLASSES} lớp cùng lúc.`);
        return prev;
      }
      return [...prev, classCode];
    });
  };

  const selectedClassesTotalStudents = useMemo(() => {
    return formClassCodes.reduce((sum, code) => sum + (classMemberCounts[code] || 0), 0);
  }, [formClassCodes, classMemberCounts]);

  const buildExamNamesMap = useCallback(
    (codes: string[]) => {
      const names: Record<string, string> = {};
      for (const c of codes) {
        names[c] = examByCode[c]?.name || `Đề ${c}`;
      }
      return names;
    },
    [examByCode],
  );

  const handleSaveAndDistribute = async (opts: {
    targetStatus: ExamRoomStatus;
    distribute: boolean;
    reshuffleExisting?: boolean;
  }) => {
    if (savingRoom || dealingExams) return;

    const cleanCode = normalizeRoomCode(formRoomCode);
    if (!formTitle.trim()) {
      onNotify('Vui lòng nhập Tên kỳ thi ở Bước 2.');
      return;
    }
    if (formExamCodes.length === 0) {
      onNotify('Vui lòng chọn ít nhất 1 đề thi trong cụm đề ở Bước 1.');
      return;
    }

    const startAtMs = formScheduleEnabled ? fromLocalDateTimeInput(formStartLocal) : 0;
    const endAtMs = formScheduleEnabled ? fromLocalDateTimeInput(formEndLocal) : 0;
    if (formScheduleEnabled && startAtMs > 0 && endAtMs > 0 && endAtMs <= startAtMs) {
      onNotify('Thời gian đóng phòng phải lớn hơn thời gian mở phòng.');
      return;
    }

    setSavingRoom(true);
    try {
      const saved = await saveExamRoom({
        roomCode: cleanCode || undefined,
        isNew: isCreatingNew,
        title: formTitle,
        school: formSchool,
        subject: formSubject,
        description: formDescription,
        examCodes: formExamCodes,
        classCodes: formClassCodes,
        durationMinutes: formDurationMinutes,
        maxAttempts: formMaxAttempts,
        startAtMs,
        endAtMs,
        status: opts.targetStatus,
        antiCheat: formAntiCheat,
      });

      setRooms((prev) => [saved, ...prev.filter((r) => r.roomCode !== saved.roomCode)]);
      setIsCreatingNew(false);
      setSelectedRoomCode(saved.roomCode);

      if (opts.distribute) {
        setDealingExams(true);
        try {
          if (saved.classCodes.length > 0) {
            const classDataList = await Promise.all(
              saved.classCodes.map(async (clsCode) => {
                const members = await listClassroomMembers(clsCode);
                const classroom: ClassroomRecord = classroomByCode[clsCode] || {
                  code: clsCode,
                  ownerId: user.uid,
                  teacherName: user.displayName || '',
                  name: `Lớp ${clsCode}`,
                  grade: '',
                  school: '',
                  description: '',
                  examCodes: [],
                  active: true,
                };
                return { classroom, members };
              }),
            );
            const totalMembers = classDataList.reduce((acc, c) => acc + c.members.length, 0);
            if (totalMembers > 0) {
              const dealt = await distributeExamsToRoomClasses(
                saved,
                classDataList,
                buildExamNamesMap(saved.examCodes),
                { reshuffleExisting: opts.reshuffleExisting },
              );
              setAssignments(dealt);
              const subMap = await fetchExamRoomSubmissionsMap(saved.examCodes);
              setSubmissionsByExam(subMap);
              onNotify(
                opts.reshuffleExisting
                  ? `Đã xáo trộn và phát lại ngẫu nhiên ${saved.examCodes.length} đề cho ${dealt.length} thí sinh!`
                  : `Đã mở phòng "${saved.roomCode}" và phát ngẫu nhiên ${saved.examCodes.length} đề cho ${dealt.length} thí sinh!`,
              );
            } else {
              onNotify(
                `Đã mở phòng "${saved.roomCode}". Các lớp đã chọn chưa có học sinh tham gia; học sinh đăng nhập vào phòng sẽ được phát ngẫu nhiên 1 đề.`,
              );
            }
          } else {
            onNotify(
              `Đã mở phòng thi "${saved.roomCode}". Học sinh vào bằng link/mã phòng sẽ nhận ngẫu nhiên 1 trong ${saved.examCodes.length} đề.`,
            );
          }
          setConfirmReshuffleAll(false);
        } finally {
          setDealingExams(false);
        }
      } else {
        onNotify(`Đã lưu cấu hình phòng thi "${saved.roomCode}".`);
      }
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không lưu hoặc phát đề phòng thi được.'));
    } finally {
      setSavingRoom(false);
    }
  };

  const handleToggleRoomOpenClose = async (room: ExamRoomRecord) => {
    const nextStatus: ExamRoomStatus = room.status === 'open' ? 'closed' : 'open';
    try {
      await updateExamRoomStatus(room.roomCode, nextStatus);
      setRooms((prev) =>
        prev.map((r) => (r.roomCode === room.roomCode ? { ...r, status: nextStatus } : r)),
      );
      onNotify(
        nextStatus === 'open'
          ? `Đã mở lại phòng thi ${room.roomCode}.`
          : `Đã đóng phòng thi ${room.roomCode}.`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không đổi được trạng thái phòng thi.'));
    }
  };

  const handleDeleteRoom = async (roomCode: string) => {
    try {
      await deleteExamRoom(roomCode);
      const remaining = rooms.filter((r) => r.roomCode !== roomCode);
      setRooms(remaining);
      setConfirmDeleteCode(null);
      if (remaining.length > 0) {
        setSelectedRoomCode(remaining[0].roomCode);
        setIsCreatingNew(false);
      } else {
        handleStartNewRoom();
      }
      onNotify(`Đã xóa phòng thi ${roomCode}.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được phòng thi.'));
    }
  };

  const handleResetRoomParticipant = async (
    item: ExamRoomAssignmentRecord,
    reassignRandomExam: boolean,
  ) => {
    if (!selectedRoom || resettingParticipantKey) return;
    setResettingParticipantKey(item.participantKey);
    try {
      const updated = await resetExamRoomParticipant(selectedRoom, item, {
        reassignRandomExam,
        examNamesByCode: buildExamNamesMap(selectedRoom.examCodes),
      });
      setAssignments((prev) =>
        prev.map((a) => (a.participantKey === item.participantKey ? updated : a)),
      );
      setSubmissionsByExam((prev) => {
        const oldList = prev[item.assignedExamCode];
        if (!oldList) return prev;
        return {
          ...prev,
          [item.assignedExamCode]: oldList.filter((s) => s.studentUid !== item.participantKey),
        };
      });
      if (detailModalContext?.studentUid === item.participantKey) {
        setDetailModalContext(null);
      }
      setConfirmResetParticipantKey(null);
      onNotify(
        reassignRandomExam && updated.assignedExamCode !== item.assignedExamCode
          ? `Đã xóa điểm của ${item.studentName} và đổi sang mã đề ${updated.assignedExamCode}.`
          : `Đã xóa điểm & đặt lại bài thi cho ${item.studentName} làm lại từ đầu.`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không đặt lại được bài thi của thí sinh này.'));
    } finally {
      setResettingParticipantKey(null);
    }
  };

  const handleResetAllRoom = async (reassignRandomExams: boolean) => {
    if (!selectedRoom || resettingAllRoom || assignments.length === 0) return;
    setResettingAllRoom(true);
    try {
      const updatedList = await resetAllExamRoomParticipants(selectedRoom, assignments, {
        reassignRandomExams,
        examNamesByCode: buildExamNamesMap(selectedRoom.examCodes),
      });
      setAssignments(updatedList);
      setSubmissionsByExam({});
      setDetailModalContext(null);
      setConfirmResetParticipantKey(null);
      setConfirmResetAllRoom(false);
      onNotify(
        reassignRandomExams && selectedRoom.examCodes.length > 1
          ? `Đã xóa toàn bộ bài nộp và phát ngẫu nhiên mã đề mới cho ${updatedList.length} thí sinh.`
          : `Đã xóa toàn bộ điểm & bài nộp của ${updatedList.length} thí sinh trong phòng ${selectedRoom.roomCode}.`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không đặt lại được toàn bộ phòng thi.'));
    } finally {
      setResettingAllRoom(false);
    }
  };

  const handleDeleteRoomAttempt = async (
    row: SubmissionRowWithScore,
    attemptNumber: number,
  ) => {
    if (!selectedRoom || !detailModalContext) return;
    const targetAssignment = assignments.find((a) => a.participantKey === row.studentUid);
    try {
      const updatedSub = await deleteSubmissionAttempt(
        detailModalContext.examCode,
        row.studentUid,
        attemptNumber,
      );
      if (!updatedSub) {
        if (targetAssignment) {
          await handleResetRoomParticipant(targetAssignment, false);
        } else {
          setDetailModalContext(null);
          const subMap = await fetchExamRoomSubmissionsMap(selectedRoom.examCodes);
          setSubmissionsByExam(subMap);
        }
        return;
      }
      const subMap = await fetchExamRoomSubmissionsMap(selectedRoom.examCodes);
      setSubmissionsByExam(subMap);
      onNotify(`Đã xóa lần làm thứ ${attemptNumber} của ${row.studentName}.`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được lần làm bài này.'));
    }
  };

  // Filtered rooms for sidebar
  const filteredRooms = useMemo(() => {
    const q = roomSearch.trim().toLowerCase();
    if (!q) return rooms;
    return rooms.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.roomCode.toLowerCase().includes(q) ||
        r.subject.toLowerCase().includes(q),
    );
  }, [rooms, roomSearch]);

  // Filtered exams for Step 1 picker
  const filteredPickerExams = useMemo(() => {
    const q = examPickerSearch.trim().toLowerCase();
    if (!q) return ownExams;
    return ownExams.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.code.toLowerCase().includes(q) ||
        e.cls.toLowerCase().includes(q),
    );
  }, [ownExams, examPickerSearch]);

  // Analytics & Summaries for selectedRoom
  const roomStats = useMemo(() => {
    const total = enrichedAssignments.length;
    const submitted = enrichedAssignments.filter((a) => a.status === 'submitted');
    const inProgress = enrichedAssignments.filter((a) => a.status === 'in_progress');
    const notStarted = enrichedAssignments.filter((a) => a.status === 'assigned');
    const gradedScores = submitted
      .map((a) => a.score)
      .filter((s): s is number => typeof s === 'number' && Number.isFinite(s));

    const avgScore =
      gradedScores.length > 0
        ? gradedScores.reduce((sum, s) => sum + s, 0) / gradedScores.length
        : null;
    const maxScore = gradedScores.length > 0 ? Math.max(...gradedScores) : null;
    const minScore = gradedScores.length > 0 ? Math.min(...gradedScores) : null;
    const passCount = gradedScores.filter((s) => s >= 5).length;

    const buckets = [
      { label: '0 – < 2', count: gradedScores.filter((s) => s < 2).length },
      { label: '2 – < 5', count: gradedScores.filter((s) => s >= 2 && s < 5).length },
      { label: '5 – < 6.5', count: gradedScores.filter((s) => s >= 5 && s < 6.5).length },
      { label: '6.5 – < 8', count: gradedScores.filter((s) => s >= 6.5 && s < 8).length },
      { label: '8 – 10', count: gradedScores.filter((s) => s >= 8).length },
    ];
    const maxBucketCount = Math.max(1, ...buckets.map((b) => b.count));

    // Per-class summary
    const classKeys = Array.from(
      new Set([
        ...(selectedRoom?.classCodes || []),
        ...enrichedAssignments.map((a) => a.classCode || '__OPEN__'),
      ]),
    );
    const classSummaryRows: RoomExportClassSummaryRow[] = classKeys
      .map((clsKey) => {
        const list = enrichedAssignments.filter(
          (a) => (a.classCode || '__OPEN__') === clsKey,
        );
        if (list.length === 0 && clsKey === '__OPEN__') return null;
        const clsSubmitted = list.filter((a) => a.status === 'submitted');
        const clsInProg = list.filter((a) => a.status === 'in_progress');
        const clsNotStarted = list.filter((a) => a.status === 'assigned');
        const scores = clsSubmitted
          .map((a) => a.score)
          .filter((s): s is number => typeof s === 'number' && Number.isFinite(s));
        const clsRecord = clsKey !== '__OPEN__' ? classroomByCode[clsKey] : undefined;
        return {
          classCode: clsKey === '__OPEN__' ? '' : clsKey,
          className:
            clsKey === '__OPEN__'
              ? 'Thí sinh tự do / Google'
              : clsRecord?.name || list[0]?.className || `Lớp ${clsKey}`,
          totalStudents: list.length,
          submittedCount: clsSubmitted.length,
          inProgressCount: clsInProg.length,
          notStartedCount: clsNotStarted.length,
          averageScore:
            scores.length > 0 ? scores.reduce((sum, s) => sum + s, 0) / scores.length : null,
          maxScore: scores.length > 0 ? Math.max(...scores) : null,
          minScore: scores.length > 0 ? Math.min(...scores) : null,
          passCount: scores.filter((s) => s >= 5).length,
        };
      })
      .filter((row): row is RoomExportClassSummaryRow => Boolean(row));

    // Per-exam summary inside cluster
    const examKeys = Array.from(
      new Set([
        ...(selectedRoom?.examCodes || []),
        ...enrichedAssignments.map((a) => a.assignedExamCode),
      ]),
    );
    const examSummaryRows: RoomExportExamSummaryRow[] = examKeys.map((exCode) => {
      const list = enrichedAssignments.filter((a) => a.assignedExamCode === exCode);
      const exSubmitted = list.filter((a) => a.status === 'submitted');
      const scores = exSubmitted
        .map((a) => a.score)
        .filter((s): s is number => typeof s === 'number' && Number.isFinite(s));
      return {
        examCode: exCode,
        examName: examByCode[exCode]?.name || list[0]?.assignedExamName || `Đề ${exCode}`,
        assignedCount: list.length,
        submittedCount: exSubmitted.length,
        averageScore:
          scores.length > 0 ? scores.reduce((sum, s) => sum + s, 0) / scores.length : null,
        maxScore: scores.length > 0 ? Math.max(...scores) : null,
        minScore: scores.length > 0 ? Math.min(...scores) : null,
        passCount: scores.filter((s) => s >= 5).length,
      };
    });

    const flaggedCount = enrichedAssignments.filter(
      (a) => (a.violationCount ?? 0) > 0 || (a.screenshotAttempts ?? 0) > 0,
    ).length;

    return {
      total,
      submittedCount: submitted.length,
      inProgressCount: inProgress.length,
      notStartedCount: notStarted.length,
      avgScore,
      maxScore,
      minScore,
      passCount,
      gradedCount: gradedScores.length,
      flaggedCount,
      buckets,
      maxBucketCount,
      classSummaryRows,
      examSummaryRows,
    };
  }, [enrichedAssignments, selectedRoom, classroomByCode, examByCode]);

  const filteredRoster = useMemo(() => {
    const q = statsSearch.trim().toLowerCase();
    return enrichedAssignments.filter((item) => {
      if (statsClassFilter !== 'all') {
        const key = item.classCode || '__OPEN__';
        if (key !== statsClassFilter) return false;
      }
      if (statsExamFilter !== 'all' && item.assignedExamCode !== statsExamFilter) {
        return false;
      }
      if (statsStatusFilter !== 'all' && item.status !== statsStatusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.studentName.toLowerCase().includes(q) ||
        item.accountId.toLowerCase().includes(q) ||
        item.className.toLowerCase().includes(q) ||
        item.assignedExamCode.toLowerCase().includes(q)
      );
    });
  }, [
    enrichedAssignments,
    statsSearch,
    statsClassFilter,
    statsExamFilter,
    statsStatusFilter,
  ]);

  const handleExportExcel = () => {
    if (!selectedRoom) return;
    if (enrichedAssignments.length === 0) {
      onNotify('Chưa có dữ liệu thí sinh trong phòng thi để xuất Excel.');
      return;
    }
    try {
      const filename = exportExamRoomResultsToExcel({
        room: selectedRoom,
        assignments: enrichedAssignments,
        classSummaryRows: roomStats.classSummaryRows,
        examSummaryRows: roomStats.examSummaryRows,
      });
      onNotify(`Đã tải xuống báo cáo Excel: ${filename}`);
    } catch {
      onNotify('Không xuất được file Excel lúc này. Vui lòng thử lại.');
    }
  };

  // Detail modal payload when inspecting a submitted student paper
  const detailModalData = useMemo(() => {
    if (!detailModalContext) return null;
    const exam = examByCode[detailModalContext.examCode];
    if (!exam) return null;
    const parsed = parsedExamDataByCode[exam.code];
    const subs = submissionsByExam[exam.code] || [];
    const rows: SubmissionRowWithScore[] = subs.map((s) => {
      const attList = getSubmissionAttempts(s);
      const latestAns =
        attList.length > 0 ? attList[attList.length - 1].answers : s.answers;
      const latestScore =
        parsed && parsed.answerKeys.length > 0
          ? calculateExamScore(parsed.parsedQs, parsed.answerKeys, latestAns)
          : 0;
      const bestScore =
        parsed && parsed.answerKeys.length > 0 && attList.length > 0
          ? attList.reduce(
              (mx, att) =>
                Math.max(mx, calculateExamScore(parsed.parsedQs, parsed.answerKeys, att.answers)),
              0,
            )
          : latestScore;
      return {
        ...s,
        score: latestScore,
        latestScore,
        bestScore,
        attemptCount: getSubmissionAttemptCount(s),
      };
    });
    if (!rows.some((r) => r.studentUid === detailModalContext.studentUid)) {
      return null;
    }
    return {
      exam,
      parsedQs: parsed?.parsedQs || [],
      answerKeys: parsed?.answerKeys || [],
      rows,
    };
  }, [detailModalContext, examByCode, parsedExamDataByCode, submissionsByExam]);

  const activeRoomTiming = selectedRoom
    ? getExamRoomTimingState(selectedRoom)
    : null;
  const hasSubmittedStudents = enrichedAssignments.some((a) => a.status === 'submitted');

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 lg:grid-cols-[310px_minmax(0,1fr)] gap-6 items-start">
        {/* Left Sidebar: Saved Exam Rooms */}
        <aside
          className={`bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl overflow-hidden ${
            mobileDetailOpen ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="p-4 border-b border-[#e5ede8] dark:border-[#26352e] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9] flex items-center gap-2">
                  <FolderKanban className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
                  <span>Phòng thi ({rooms.length})</span>
                </h2>
                <p className="text-[11px] text-[#546960] dark:text-[#98aea3]">
                  Cụm đề · Nhiều lớp · Phát ngẫu nhiên
                </p>
              </div>
              <button
                type="button"
                onClick={() => loadInitialData(selectedRoomCode)}
                title="Làm mới danh sách phòng thi"
                className="p-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-[#4a5d54] dark:text-[#a2b5ab] hover:border-[#14503c] hover:text-[#14503c] transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${loadingRooms ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <button
              type="button"
              onClick={handleStartNewRoom}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs sm:text-sm font-bold transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Tạo phòng thi mới</span>
            </button>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={roomSearch}
                onChange={(e) => setRoomSearch(e.target.value)}
                placeholder="Tìm tên kỳ thi hoặc mã phòng..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs focus:outline-none focus:ring-2 focus:ring-[#14503c]"
              />
            </div>
          </div>

          <div className="max-h-[540px] overflow-y-auto divide-y divide-[#eef3f0] dark:divide-[#24322b]">
            {loadingRooms && rooms.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#546960] dark:text-[#98aea3]">
                Đang tải danh sách phòng thi...
              </div>
            ) : filteredRooms.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#546960] dark:text-[#98aea3] space-y-1">
                <p>
                  {rooms.length === 0
                    ? 'Chưa có phòng thi nào.'
                    : 'Không tìm thấy phòng thi phù hợp.'}
                </p>
                {rooms.length === 0 && (
                  <p className="text-[11px] opacity-80">
                    Bấm &ldquo;Tạo phòng thi mới&rdquo; để gộp cụm đề và phát ngẫu nhiên cho nhiều lớp.
                  </p>
                )}
              </div>
            ) : (
              filteredRooms.map((r) => {
                const isSelected = !isCreatingNew && selectedRoomCode === r.roomCode;
                const timing = getExamRoomTimingState(r);
                return (
                  <button
                    key={r.roomCode}
                    type="button"
                    onClick={() => handleSelectSavedRoom(r)}
                    className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#edf6f1] dark:bg-[#192b23]'
                        : 'hover:bg-[#f7faf8] dark:hover:bg-[#1b2722]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`text-sm font-bold line-clamp-1 ${
                          isSelected
                            ? 'text-[#14503c] dark:text-[#8fd3b6]'
                            : 'text-[#17231e] dark:text-[#e6eee9]'
                        }`}
                      >
                        {r.title}
                      </span>
                      <span
                        className={`text-[10px] font-bold shrink-0 ${
                          timing.phase === 'active'
                            ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                            : timing.phase === 'scheduled'
                              ? 'text-[#b45309] dark:text-[#fcd34d]'
                              : timing.phase === 'closed' || timing.phase === 'expired'
                                ? 'text-[#b42318] dark:text-[#fda29b]'
                                : 'text-[#546960] dark:text-[#98aea3]'
                        }`}
                      >
                        {timing.phase === 'active'
                          ? 'Đang mở'
                          : timing.phase === 'scheduled'
                            ? 'Hẹn giờ'
                            : timing.phase === 'closed'
                              ? 'Đã đóng'
                              : timing.phase === 'expired'
                                ? 'Hết hạn'
                                : 'Nháp'}
                      </span>
                    </div>
                    <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-1 font-mono tabular-nums truncate">
                      {r.roomCode} · {r.examCodes.length} đề · {r.classCodes.length} lớp ·{' '}
                      {formatExamMinutes(r.durationMinutes)}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Main Workspace */}
        <section
          className={`space-y-5 min-w-0 ${!mobileDetailOpen ? 'hidden lg:block' : 'block'}`}
        >
          {/* Mobile back button */}
          <button
            type="button"
            onClick={() => setMobileDetailOpen(false)}
            className="lg:hidden inline-flex items-center gap-1.5 text-xs font-bold text-[#14503c] dark:text-[#8fd3b6]"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Quay lại danh sách phòng thi</span>
          </button>

          {/* Workspace Header Card */}
          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs font-bold uppercase tracking-wide text-[#14503c] dark:text-[#8fd3b6] mb-1">
                  {isCreatingNew
                    ? 'Tạo phòng thi trực tuyến mới'
                    : `Phòng thi · Mã ${selectedRoom?.roomCode || formRoomCode}`}
                </div>
                <h1 className="text-xl font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
                  {isCreatingNew
                    ? formTitle.trim() || 'Thiết lập phòng thi cụm nhiều đề'
                    : selectedRoom?.title || 'Phòng thi'}
                </h1>
                {!isCreatingNew && selectedRoom && activeRoomTiming && (
                  <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-1 tabular-nums">
                    {[
                      activeRoomTiming.label,
                      `${selectedRoom.examCodes.length} đề trong cụm`,
                      selectedRoom.classCodes.length > 0
                        ? `${selectedRoom.classCodes.length} lớp tham gia`
                        : 'Phòng mở theo mã/link',
                      formatExamMinutes(selectedRoom.durationMinutes),
                      formatMaxAttempts(selectedRoom.maxAttempts),
                      describeExamAntiCheatConfig(resolveExamAntiCheatConfig(selectedRoom)),
                    ].join(' · ')}
                  </p>
                )}
              </div>

              {!isCreatingNew && selectedRoom && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      handleCopyText(
                        buildRoomShareUrl(selectedRoom.roomCode),
                        'header-link',
                        'link phòng thi',
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copiedKey === 'header-link' ? (
                      <Check className="w-3.5 h-3.5 text-[#14503c]" />
                    ) : (
                      <Link2 className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedKey === 'header-link' ? 'Đã chép link' : 'Chép link phòng'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setQrModalRoomCode(selectedRoom.roomCode)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    <span>Mã QR</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleToggleRoomOpenClose(selectedRoom)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      selectedRoom.status === 'open'
                        ? 'border-[#b42318]/40 text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef2f2] dark:hover:bg-[#2a1716]'
                        : 'border-[#14503c] text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#edf6f1] dark:hover:bg-[#192b23]'
                    }`}
                  >
                    {selectedRoom.status === 'open' ? (
                      <>
                        <Lock className="w-3.5 h-3.5" />
                        <span>Đóng phòng</span>
                      </>
                    ) : (
                      <>
                        <Unlock className="w-3.5 h-3.5" />
                        <span>Mở phòng</span>
                      </>
                    )}
                  </button>

                  {confirmDeleteCode === selectedRoom.roomCode ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleDeleteRoom(selectedRoom.roomCode)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#b42318] text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                      >
                        Xác nhận xóa
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteCode(null)}
                        className="px-2 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold cursor-pointer"
                      >
                        Hủy
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteCode(selectedRoom.roomCode)}
                      title="Xóa phòng thi"
                      className="p-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-[#546960] hover:text-[#b42318] hover:border-[#b42318]/50 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Workspace Mode Tabs (Setup vs Live Stats & Excel) */}
            {!isCreatingNew && selectedRoom && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#e5ede8] dark:border-[#26352e]">
                <div className="inline-flex items-center rounded-lg bg-[#eef3f0] dark:bg-[#121a17] p-1">
                  <button
                    type="button"
                    onClick={() => setWorkspaceView('setup')}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                      workspaceView === 'setup'
                        ? 'bg-white dark:bg-[#1d2b25] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                        : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span>Thiết lập &amp; Phát đề</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setWorkspaceView('stats');
                      void loadRoomStatsData(selectedRoom);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-bold transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                      workspaceView === 'stats'
                        ? 'bg-white dark:bg-[#1d2b25] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                        : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-white'
                    }`}
                  >
                    <BarChart3 className="w-3.5 h-3.5" />
                    <span>
                      Theo dõi, Thống kê &amp; Excel ({roomStats.submittedCount}/{roomStats.total})
                    </span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenRoomInApp(buildRoomShareUrl(selectedRoom.roomCode))}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#f2c14e] hover:bg-[#e5b33d] text-[#17231e] text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Mở màn hình vào thi</span>
                  </button>
                  {enrichedAssignments.length > 0 && (
                    <button
                      type="button"
                      onClick={handleExportExcel}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      <span>Xuất Excel</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* VIEW 1: SETUP & RANDOM DISTRIBUTION (5 sequential steps) */}
          {(isCreatingNew || workspaceView === 'setup') && (
            <div className="space-y-5">
              {/* Step 1: Chọn cụm đề (1 hoặc nhiều đề) */}
              <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#14503c] dark:text-[#8fd3b6]">
                      Bước 1 · Chọn cụm đề thi
                    </span>
                    <h2 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
                      Chọn 1 hoặc nhiều đề trong cụm ({formExamCodes.length}/{FIELD_LIMITS.ROOM_MAX_EXAMS} đề)
                    </h2>
                    <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                      Hệ thống sẽ phát ngẫu nhiên 1 đề trong cụm cho mỗi thí sinh (mỗi bạn một mã đề đều nhau).
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setFormExamCodes(
                          filteredPickerExams
                            .slice(0, FIELD_LIMITS.ROOM_MAX_EXAMS)
                            .map((e) => e.code),
                        )
                      }
                      className="px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] cursor-pointer"
                    >
                      Chọn tất cả ({filteredPickerExams.length})
                    </button>
                    {formExamCodes.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setFormExamCodes([])}
                        className="px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#546960] hover:text-[#b42318] cursor-pointer"
                      >
                        Bỏ chọn
                      </button>
                    )}
                  </div>
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#546960] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={examPickerSearch}
                    onChange={(e) => setExamPickerSearch(e.target.value)}
                    placeholder="Tìm đề thi đã lưu theo tên, mã đề hoặc khối lớp..."
                    className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                  />
                </div>

                {ownExams.length === 0 ? (
                  <div className="p-5 rounded-lg border border-dashed border-[#cdd9d2] dark:border-[#34463d] text-center text-xs text-[#546960] dark:text-[#98aea3]">
                    Thầy/cô chưa có đề thi nào trên đám mây. Hãy vào tab &ldquo;Kho đề của tôi&rdquo; hoặc &ldquo;Xuất link web&rdquo; để lưu ít nhất 1 đề thi trước.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-64 overflow-y-auto pr-1">
                    {filteredPickerExams.map((ex) => {
                      const checked = formExamCodes.includes(ex.code);
                      return (
                        <label
                          key={ex.code}
                          className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer transition-colors ${
                            checked
                              ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#182c23]'
                              : 'border-[#dde6e1] dark:border-[#2a3932] hover:border-[#14503c]/60'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleExamInCluster(ex.code)}
                            className="mt-0.5 accent-[#14503c] w-4 h-4 shrink-0 cursor-pointer"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold text-[#17231e] dark:text-[#e6eee9] line-clamp-1">
                              {ex.name}
                            </div>
                            <div className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5 font-mono tabular-nums">
                              {ex.code} · {ex.questionCount} câu · {formatExamMinutes(ex.minutes)}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Step 2 & Step 3: Thông tin kỳ thi + Thời gian */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                {/* Step 2: Thông tin kỳ thi */}
                <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-3.5">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#14503c] dark:text-[#8fd3b6]">
                      Bước 2 · Thông tin kỳ thi
                    </span>
                    <h2 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
                      Tên kỳ thi, mã phòng &amp; số lần làm
                    </h2>
                  </div>

                  <div>
                    <label
                      htmlFor="room-title"
                      className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                    >
                      Tên kỳ thi / Phòng thi <span className="text-red-600">*</span>
                    </label>
                    <input
                      id="room-title"
                      type="text"
                      value={formTitle}
                      onChange={(e) => setFormTitle(e.target.value)}
                      placeholder="VD: Kiểm tra Giữa kỳ I - Khối 12"
                      className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="room-code"
                        className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                      >
                        Mã phòng thi (4–16 ký tự)
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          id="room-code"
                          type="text"
                          disabled={!isCreatingNew}
                          value={formRoomCode}
                          onChange={(e) => setFormRoomCode(normalizeRoomCode(e.target.value))}
                          placeholder="PT12A1"
                          className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] font-mono text-sm font-bold uppercase tracking-wider disabled:opacity-65 focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                        />
                        {isCreatingNew && (
                          <button
                            type="button"
                            onClick={() => setFormRoomCode(generateRoomCode('PT'))}
                            title="Tạo mã phòng ngẫu nhiên"
                            className="px-2.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] cursor-pointer"
                          >
                            <Shuffle className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="room-max-attempts"
                        className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                      >
                        Số lần làm bài mỗi thí sinh
                      </label>
                      <select
                        id="room-max-attempts"
                        value={formMaxAttempts}
                        onChange={(e) => setFormMaxAttempts(normalizeMaxAttempts(e.target.value))}
                        className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      >
                        <option value={1}>Chỉ làm 1 lần (Thi nghiêm túc)</option>
                        <option value={2}>Tối đa 2 lần</option>
                        <option value={3}>Tối đa 3 lần</option>
                        <option value={5}>Tối đa 5 lần</option>
                        <option value={0}>Không giới hạn (Ôn tập)</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="room-subject"
                        className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                      >
                        Môn học
                      </label>
                      <input
                        id="room-subject"
                        type="text"
                        value={formSubject}
                        onChange={(e) => setFormSubject(e.target.value)}
                        placeholder="Toán học"
                        className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="room-school"
                        className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                      >
                        Trường / Đơn vị
                      </label>
                      <input
                        id="room-school"
                        type="text"
                        value={formSchool}
                        onChange={(e) => setFormSchool(e.target.value)}
                        placeholder="VD: THPT Chi Lăng"
                        className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="room-desc"
                      className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                    >
                      Dặn dò thí sinh (tùy chọn)
                    </label>
                    <textarea
                      id="room-desc"
                      rows={2}
                      value={formDescription}
                      onChange={(e) => setFormDescription(e.target.value)}
                      placeholder="VD: Mỗi thí sinh nhận ngẫu nhiên 1 đề trong cụm, không thoát khỏi tab khi đang thi..."
                      className="w-full px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                    />
                  </div>
                </div>

                {/* Step 3: Thời gian */}
                <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-4">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#14503c] dark:text-[#8fd3b6]">
                      Bước 3 · Thời gian thi &amp; Khung giờ phòng
                    </span>
                    <h2 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9] flex items-center gap-2">
                      <Clock className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
                      <span>Cài đặt thời lượng &amp; giờ mở phòng</span>
                    </h2>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label
                        htmlFor="room-duration"
                        className="text-xs font-semibold text-[#546960] dark:text-[#98aea3]"
                      >
                        Thời lượng làm bài (phút · 0 = không giới hạn)
                      </label>
                      <span className="text-xs font-bold text-[#14503c] dark:text-[#8fd3b6] tabular-nums">
                        {formatExamMinutes(formDurationMinutes)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mb-2">
                      {[15, 30, 45, 60, 90, 0].map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setFormDurationMinutes(m)}
                          className={`px-2.5 py-1 rounded-lg border text-xs font-semibold tabular-nums transition-colors cursor-pointer ${
                            formDurationMinutes === m
                              ? 'border-[#14503c] bg-[#14503c] text-white'
                              : 'border-[#cdd9d2] dark:border-[#34463d] text-[#4a5d54] dark:text-[#a2b5ab] hover:border-[#14503c]'
                          }`}
                        >
                          {m === 0 ? 'Tự do' : `${m}p`}
                        </button>
                      ))}
                      <input
                        id="room-duration"
                        type="number"
                        min={0}
                        max={FIELD_LIMITS.MINUTES_MAX}
                        value={formDurationMinutes}
                        onChange={(e) => setFormDurationMinutes(normalizeExamMinutes(e.target.value))}
                        className="w-20 px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>
                  </div>

                  <div className="pt-2 border-t border-[#e5ede8] dark:border-[#26352e] space-y-3">
                    <span className="block text-xs font-semibold text-[#546960] dark:text-[#98aea3]">
                      Khung giờ mở – đóng phòng thi
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setFormScheduleEnabled(false)}
                        className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                          !formScheduleEnabled
                            ? 'border-[#14503c] bg-[#edf6f1] dark:bg-[#182c23]'
                            : 'border-[#cdd9d2] dark:border-[#34463d]'
                        }`}
                      >
                        <div className="text-xs font-bold text-[#17231e] dark:text-[#e6eee9]">
                          Mở linh hoạt
                        </div>
                        <div className="text-[11px] text-[#546960] dark:text-[#98aea3]">
                          Học sinh vào thi bất kỳ lúc nào khi phòng đang mở
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setFormScheduleEnabled(true)}
                        className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                          formScheduleEnabled
                            ? 'border-[#14503c] bg-[#edf6f1] dark:bg-[#182c23]'
                            : 'border-[#cdd9d2] dark:border-[#34463d]'
                        }`}
                      >
                        <div className="text-xs font-bold text-[#17231e] dark:text-[#e6eee9]">
                          Hẹn khung giờ thi
                        </div>
                        <div className="text-[11px] text-[#546960] dark:text-[#98aea3]">
                          Chỉ cho vào phòng giữa thời điểm mở và đóng
                        </div>
                      </button>
                    </div>

                    {formScheduleEnabled && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                        <div>
                          <label
                            htmlFor="room-start-time"
                            className="block text-[11px] font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                          >
                            Bắt đầu mở phòng (tùy chọn)
                          </label>
                          <input
                            id="room-start-time"
                            type="datetime-local"
                            value={formStartLocal}
                            onChange={(e) => setFormStartLocal(e.target.value)}
                            className="w-full px-2.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="room-end-time"
                            className="block text-[11px] font-semibold text-[#546960] dark:text-[#98aea3] mb-1"
                          >
                            Thời điểm đóng phòng (tùy chọn)
                          </label>
                          <input
                            id="room-end-time"
                            type="datetime-local"
                            value={formEndLocal}
                            onChange={(e) => setFormEndLocal(e.target.value)}
                            className="w-full px-2.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Anti-cheat room override */}
              <AntiCheatConfigPanel
                value={formAntiCheat}
                onChange={setFormAntiCheat}
                title="Chế độ chống gian lận của phòng thi"
                compact
              />

              {/* Step 4: Chọn lớp (1 hoặc nhiều lớp cùng lúc) */}
              <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#14503c] dark:text-[#8fd3b6]">
                      Bước 4 · Chọn lớp tham gia (1 hoặc nhiều lớp cùng lúc)
                    </span>
                    <h2 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9] flex items-center gap-2">
                      <Users className="w-4 h-4 text-[#14503c] dark:text-[#8fd3b6]" />
                      <span>
                        Đã chọn {formClassCodes.length} lớp · {selectedClassesTotalStudents} thí sinh dự kiến
                      </span>
                    </h2>
                    <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                      Chọn nhiều lớp để phát đề đồng loạt một lần. Nếu bỏ trống tất cả lớp, mọi học sinh có mã phòng/link đều vào thi được.
                    </p>
                  </div>
                  {classrooms.length > 0 && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setFormClassCodes(
                            classrooms.slice(0, FIELD_LIMITS.ROOM_MAX_CLASSES).map((c) => c.code),
                          )
                        }
                        className="px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] cursor-pointer"
                      >
                        Chọn tất cả ({classrooms.length})
                      </button>
                      {formClassCodes.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setFormClassCodes([])}
                          className="px-2.5 py-1 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#546960] hover:text-[#b42318] cursor-pointer"
                        >
                          Bỏ chọn
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {classrooms.length === 0 ? (
                  <div className="p-4 rounded-lg border border-dashed border-[#cdd9d2] dark:border-[#34463d] text-xs text-[#546960] dark:text-[#98aea3]">
                    Chưa có lớp học nào trong tab &ldquo;Lớp học&rdquo;. Thầy/cô vẫn có thể mở phòng thi tự do theo link/mã phòng, hoặc sang tab &ldquo;Lớp học&rdquo; tạo danh sách lớp trước.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                    {classrooms.map((cls) => {
                      const checked = formClassCodes.includes(cls.code);
                      const count = classMemberCounts[cls.code] ?? 0;
                      return (
                        <label
                          key={cls.code}
                          className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer transition-colors ${
                            checked
                              ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#182c23]'
                              : 'border-[#dde6e1] dark:border-[#2a3932] hover:border-[#14503c]/60'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleClassInRoom(cls.code)}
                            className="mt-0.5 accent-[#14503c] w-4 h-4 shrink-0 cursor-pointer"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold text-[#17231e] dark:text-[#e6eee9] truncate">
                              {cls.name}
                            </div>
                            <div className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5 font-mono tabular-nums">
                              Mã {cls.code} · {count} học sinh
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Step 5: Phát đề (mỗi thí sinh 1 đề ngẫu nhiên) + Share Link */}
              <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#14503c] dark:text-[#8fd3b6]">
                      Bước 5 · Phát đề ngẫu nhiên &amp; Mở phòng thi
                    </span>
                    <h2 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9] flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-[#f2c14e]" />
                      <span>Mỗi thí sinh nhận ngẫu nhiên 1 đề trong cụm</span>
                    </h2>
                    <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-1 tabular-nums">
                      {formExamCodes.length === 0
                        ? 'Hãy chọn ít nhất 1 đề thi ở Bước 1.'
                        : formClassCodes.length > 0
                          ? `Sẽ xáo trộn và phát đều ${formExamCodes.length} đề cho ${selectedClassesTotalStudents} thí sinh thuộc ${formClassCodes.length} lớp đã chọn. Học sinh vào phòng sau cũng tự động nhận ngẫu nhiên 1 đề cố định.`
                          : `Phòng thi tự do theo link: mỗi thí sinh đăng nhập vào phòng sẽ được hệ thống phát ngẫu nhiên 1 trong ${formExamCodes.length} đề và khóa cố định đề đó cho em.`}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={savingRoom || dealingExams || formExamCodes.length === 0 || !formTitle.trim()}
                    onClick={() =>
                      handleSaveAndDistribute({
                        targetStatus: 'open',
                        distribute: true,
                        reshuffleExisting: false,
                      })
                    }
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] disabled:opacity-55 text-white text-sm font-bold transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Shuffle className="w-4 h-4" />
                    <span>
                      {savingRoom || dealingExams
                        ? 'Đang lưu & phát đề...'
                        : !isCreatingNew && enrichedAssignments.length > 0
                          ? 'Cập nhật phòng & Phát đề cho HS mới'
                          : 'Phát đề ngẫu nhiên & Mở phòng'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={savingRoom || dealingExams || formExamCodes.length === 0 || !formTitle.trim()}
                    onClick={() =>
                      handleSaveAndDistribute({
                        targetStatus: isCreatingNew ? 'draft' : selectedRoom?.status || 'draft',
                        distribute: false,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs sm:text-sm font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] disabled:opacity-55 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <span>Lưu cấu hình (Chưa phát đề)</span>
                  </button>

                  {!isCreatingNew && selectedRoom && formClassCodes.length > 0 && (
                    confirmReshuffleAll ? (
                      <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[#b42318]/40 bg-[#fef2f2] dark:bg-[#2a1716]">
                        <AlertTriangle className="w-4 h-4 text-[#b42318] dark:text-[#fda29b] shrink-0" />
                        <span className="text-xs text-[#912018] dark:text-[#fda29b] font-semibold">
                          {hasSubmittedStudents
                            ? 'Đã có HS nộp bài! Vẫn đổi lại toàn bộ đề?'
                            : 'Xáo trộn lại mã đề cho tất cả HS?'}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            handleSaveAndDistribute({
                              targetStatus: 'open',
                              distribute: true,
                              reshuffleExisting: true,
                            })
                          }
                          className="px-2.5 py-1 rounded bg-[#b42318] text-white text-xs font-bold cursor-pointer"
                        >
                          Đồng ý phát lại
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmReshuffleAll(false)}
                          className="px-2 py-1 rounded border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold cursor-pointer"
                        >
                          Hủy
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={savingRoom || dealingExams}
                        onClick={() => setConfirmReshuffleAll(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#546960] dark:text-[#98aea3] hover:border-[#b45309] hover:text-[#b45309] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Xáo trộn &amp; Phát lại toàn bộ</span>
                      </button>
                    )
                  )}
                </div>

                {/* Share Room Code & Link Panel after saving */}
                {!isCreatingNew && selectedRoom && (
                  <div className="p-4 rounded-xl bg-[#f7faf8] dark:bg-[#121a16] border border-[#dce6e0] dark:border-[#26352e] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <div className="text-xs font-bold text-[#14503c] dark:text-[#8fd3b6]">
                        Link &amp; Mã vào phòng thi gửi học sinh
                      </div>
                      <p className="text-xs font-mono text-[#17231e] dark:text-[#e6eee9] break-all">
                        {buildRoomShareUrl(selectedRoom.roomCode)}
                      </p>
                      <p className="text-[11px] text-[#546960] dark:text-[#98aea3]">
                        Học sinh có thể bấm trực tiếp link trên hoặc nhập mã phòng{' '}
                        <strong className="font-mono text-[#17231e] dark:text-white">
                          {selectedRoom.roomCode}
                        </strong>{' '}
                        tại cổng Học sinh.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyText(
                            selectedRoom.roomCode,
                            'panel-code',
                            'mã phòng thi',
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-white dark:bg-[#18221e] text-xs font-bold cursor-pointer"
                      >
                        {copiedKey === 'panel-code' ? (
                          <Check className="w-3.5 h-3.5 text-[#14503c]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{selectedRoom.roomCode}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setQrModalRoomCode(selectedRoom.roomCode)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-bold cursor-pointer"
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        <span>Hiện QR phòng</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setWorkspaceView('stats')}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#f2c14e] hover:bg-[#e5b33d] text-[#17231e] text-xs font-bold cursor-pointer"
                      >
                        <BarChart3 className="w-3.5 h-3.5" />
                        <span>Xem thí sinh &amp; thống kê</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* VIEW 2: LIVE TRACKING, STATS & EXCEL EXPORT */}
          {!isCreatingNew && selectedRoom && workspaceView === 'stats' && (
            <div className="space-y-5">
              {/* Top Action & KPI Strip */}
              <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
                      Thống kê kết quả phòng thi
                    </h2>
                    <p className="text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                      {selectedRoom.startAtMs > 0 || selectedRoom.endAtMs > 0
                        ? `Khung giờ: ${formatDateTimeShort(selectedRoom.startAtMs)} → ${formatDateTimeShort(selectedRoom.endAtMs)}`
                        : 'Phòng thi không giới hạn khung giờ mở – đóng'}
                      {roomStats.flaggedCount > 0 && (
                        <span className="ml-2 font-semibold text-[#b42318] dark:text-[#fda29b]">
                          · Cảnh báo giám sát: {roomStats.flaggedCount} thí sinh có vi phạm
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={loadingAssignments}
                      onClick={() => loadRoomStatsData(selectedRoom)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold hover:border-[#14503c] transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loadingAssignments ? 'animate-spin' : ''}`} />
                      <span>Cập nhật điểm</span>
                    </button>
                    {assignments.length > 0 && (
                      confirmResetAllRoom ? (
                        <div className="inline-flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#b42318]/40 bg-[#fef2f2] dark:bg-[#2b1414]">
                          <button
                            type="button"
                            disabled={resettingAllRoom}
                            onClick={() => void handleResetAllRoom(false)}
                            className="px-2 py-1 rounded bg-[#b42318] text-white text-xs font-bold disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          >
                            {resettingAllRoom ? 'Đang đặt lại...' : 'Xóa điểm (Giữ mã đề)'}
                          </button>
                          {selectedRoom.examCodes.length > 1 && (
                            <button
                              type="button"
                              disabled={resettingAllRoom}
                              onClick={() => void handleResetAllRoom(true)}
                              className="px-2 py-1 rounded border border-[#b42318] text-[#b42318] dark:text-[#fda29b] text-xs font-bold disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              Xóa &amp; Phát đề mới
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={resettingAllRoom}
                            onClick={() => setConfirmResetAllRoom(false)}
                            className="px-1.5 py-1 text-xs font-semibold text-[#546960] dark:text-[#98aea3] hover:underline cursor-pointer"
                          >
                            Hủy
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmResetAllRoom(true)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef2f2] dark:hover:bg-[#2b1414] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Cho cả phòng làm lại</span>
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      onClick={handleExportExcel}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#14503c] hover:bg-[#0f3f2f] text-white text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <FileSpreadsheet className="w-4 h-4" />
                      <span>Xuất Excel (.xlsx)</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3 tabular-nums">
                  <div className="p-3 rounded-lg bg-[#f7faf8] dark:bg-[#121a16] border border-[#e5ede8] dark:border-[#26352e]">
                    <div className="text-[11px] font-semibold text-[#546960] dark:text-[#98aea3]">
                      Sĩ số phòng
                    </div>
                    <div className="text-xl font-bold text-[#17231e] dark:text-[#e6eee9] mt-0.5">
                      {roomStats.total}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-[#f7faf8] dark:bg-[#121a16] border border-[#e5ede8] dark:border-[#26352e]">
                    <div className="text-[11px] font-semibold text-[#546960] dark:text-[#98aea3]">
                      Đã nộp bài
                    </div>
                    <div className="text-xl font-bold text-[#0f6b4b] dark:text-[#7ee0b8] mt-0.5">
                      {roomStats.submittedCount}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-[#f7faf8] dark:bg-[#121a16] border border-[#e5ede8] dark:border-[#26352e]">
                    <div className="text-[11px] font-semibold text-[#546960] dark:text-[#98aea3]">
                      Đang làm / Chưa vào
                    </div>
                    <div className="text-xl font-bold text-[#17231e] dark:text-[#e6eee9] mt-0.5">
                      {roomStats.inProgressCount} / {roomStats.notStartedCount}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-[#f7faf8] dark:bg-[#121a16] border border-[#e5ede8] dark:border-[#26352e]">
                    <div className="text-[11px] font-semibold text-[#546960] dark:text-[#98aea3]">
                      Điểm trung bình
                    </div>
                    <div className="text-xl font-bold text-[#14503c] dark:text-[#8fd3b6] mt-0.5">
                      {roomStats.avgScore !== null ? roomStats.avgScore.toFixed(2) : '—'}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-[#f7faf8] dark:bg-[#121a16] border border-[#e5ede8] dark:border-[#26352e]">
                    <div className="text-[11px] font-semibold text-[#546960] dark:text-[#98aea3]">
                      Cao / Thấp nhất
                    </div>
                    <div className="text-xl font-bold text-[#17231e] dark:text-[#e6eee9] mt-0.5">
                      {roomStats.maxScore !== null && roomStats.minScore !== null
                        ? `${roomStats.maxScore.toFixed(1)} / ${roomStats.minScore.toFixed(1)}`
                        : '—'}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-[#f7faf8] dark:bg-[#121a16] border border-[#e5ede8] dark:border-[#26352e]">
                    <div className="text-[11px] font-semibold text-[#546960] dark:text-[#98aea3]">
                      Tỉ lệ đạt (≥ 5.0)
                    </div>
                    <div className="text-xl font-bold text-[#14503c] dark:text-[#8fd3b6] mt-0.5">
                      {roomStats.gradedCount > 0
                        ? `${Math.round((roomStats.passCount / roomStats.gradedCount) * 100)}%`
                        : '—'}
                    </div>
                  </div>
                </div>

                {/* Score distribution bar chart */}
                {roomStats.gradedCount > 0 && (
                  <div className="pt-2 border-t border-[#e5ede8] dark:border-[#26352e] space-y-2">
                    <div className="text-xs font-bold text-[#17231e] dark:text-[#e6eee9]">
                      Phổ điểm phòng thi ({roomStats.gradedCount} bài đã chấm)
                    </div>
                    <div className="grid grid-cols-5 gap-2 items-end h-24 pt-2 tabular-nums">
                      {roomStats.buckets.map((b) => {
                        const pctHeight = Math.round((b.count / roomStats.maxBucketCount) * 100);
                        return (
                          <div key={b.label} className="flex flex-col items-center justify-end h-full gap-1">
                            <span className="text-[11px] font-bold text-[#17231e] dark:text-[#e6eee9]">
                              {b.count}
                            </span>
                            <div className="w-full max-w-[44px] bg-[#edf3ef] dark:bg-[#111916] rounded-t-md flex items-end h-14 overflow-hidden">
                              <div
                                className="w-full bg-[#14503c] dark:bg-[#49a37f] rounded-t-md transition-all"
                                style={{ height: `${b.count > 0 ? Math.max(10, pctHeight) : 0}%` }}
                              />
                            </div>
                            <span className="text-[10px] font-semibold text-[#546960] dark:text-[#98aea3] whitespace-nowrap">
                              {b.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Per-Class & Per-Exam Breakdown Tables */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                {/* Per-Class */}
                <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                    Thống kê theo Lớp ({roomStats.classSummaryRows.length})
                  </h3>
                  {roomStats.classSummaryRows.length === 0 ? (
                    <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                      Chưa có dữ liệu thí sinh theo lớp.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs tabular-nums">
                        <thead>
                          <tr className="border-b border-[#e5ede8] dark:border-[#26352e] text-[#546960] dark:text-[#98aea3] text-left">
                            <th className="py-2 pr-3 font-semibold">Lớp</th>
                            <th className="py-2 px-2 font-semibold text-right">Đã nộp</th>
                            <th className="py-2 px-2 font-semibold text-right">TB</th>
                            <th className="py-2 pl-2 font-semibold text-right">Đạt ≥ 5</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#eef3f0] dark:divide-[#24322b]">
                          {roomStats.classSummaryRows.map((c) => (
                            <tr key={c.classCode || 'open'}>
                              <td className="py-2 pr-3 font-semibold text-[#17231e] dark:text-[#e6eee9]">
                                {c.className}
                                {c.classCode ? (
                                  <span className="ml-1.5 font-mono text-[10px] text-[#546960]">
                                    ({c.classCode})
                                  </span>
                                ) : null}
                              </td>
                              <td className="py-2 px-2 text-right">
                                {c.submittedCount}/{c.totalStudents}
                              </td>
                              <td className="py-2 px-2 text-right font-bold text-[#14503c] dark:text-[#8fd3b6]">
                                {c.averageScore !== null ? c.averageScore.toFixed(2) : '—'}
                              </td>
                              <td className="py-2 pl-2 text-right">
                                {c.submittedCount > 0
                                  ? `${Math.round((c.passCount / c.submittedCount) * 100)}%`
                                  : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Per-Exam Cluster Analysis */}
                <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                    Phân tích theo Đề trong cụm ({roomStats.examSummaryRows.length})
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs tabular-nums">
                      <thead>
                        <tr className="border-b border-[#e5ede8] dark:border-[#26352e] text-[#546960] dark:text-[#98aea3] text-left">
                          <th className="py-2 pr-3 font-semibold">Đề thi</th>
                          <th className="py-2 px-2 font-semibold text-right">HS nhận</th>
                          <th className="py-2 px-2 font-semibold text-right">Đã nộp</th>
                          <th className="py-2 pl-2 font-semibold text-right">TB</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#eef3f0] dark:divide-[#24322b]">
                        {roomStats.examSummaryRows.map((ex) => (
                          <tr key={ex.examCode}>
                            <td className="py-2 pr-3">
                              <div className="font-semibold text-[#17231e] dark:text-[#e6eee9] line-clamp-1">
                                {ex.examName}
                              </div>
                              <div className="text-[10px] font-mono text-[#546960] dark:text-[#98aea3]">
                                {ex.examCode}
                              </div>
                            </td>
                            <td className="py-2 px-2 text-right font-semibold">{ex.assignedCount}</td>
                            <td className="py-2 px-2 text-right">{ex.submittedCount}</td>
                            <td className="py-2 pl-2 text-right font-bold text-[#14503c] dark:text-[#8fd3b6]">
                              {ex.averageScore !== null ? ex.averageScore.toFixed(2) : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Examinee Roster & Detailed Status Table */}
              <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                    Danh sách thí sinh &amp; Mã đề được phát ({filteredRoster.length})
                  </h3>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[#546960] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={statsSearch}
                        onChange={(e) => setStatsSearch(e.target.value)}
                        placeholder="Tìm họ tên, tài khoản..."
                        className="pl-7 pr-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs focus:outline-none focus:ring-2 focus:ring-[#14503c]"
                      />
                    </div>

                    <select
                      value={statsClassFilter}
                      onChange={(e) => setStatsClassFilter(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs"
                    >
                      <option value="all">Tất cả lớp</option>
                      {roomStats.classSummaryRows.map((c) => (
                        <option key={c.classCode || '__OPEN__'} value={c.classCode || '__OPEN__'}>
                          {c.className}
                        </option>
                      ))}
                    </select>

                    <select
                      value={statsExamFilter}
                      onChange={(e) => setStatsExamFilter(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs"
                    >
                      <option value="all">Tất cả đề trong cụm</option>
                      {roomStats.examSummaryRows.map((ex) => (
                        <option key={ex.examCode} value={ex.examCode}>
                          {ex.examCode} · {ex.examName}
                        </option>
                      ))}
                    </select>

                    <select
                      value={statsStatusFilter}
                      onChange={(e) =>
                        setStatsStatusFilter(
                          e.target.value as 'all' | 'submitted' | 'in_progress' | 'assigned',
                        )
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs"
                    >
                      <option value="all">Mọi trạng thái</option>
                      <option value="submitted">Đã nộp bài</option>
                      <option value="in_progress">Đang làm bài</option>
                      <option value="assigned">Chưa vào thi</option>
                    </select>
                  </div>
                </div>

                {loadingAssignments && filteredRoster.length === 0 ? (
                  <div className="py-10 text-center text-xs text-[#546960] dark:text-[#98aea3]">
                    Đang tải danh sách thí sinh và điểm số...
                  </div>
                ) : filteredRoster.length === 0 ? (
                  <div className="py-10 text-center rounded-lg border border-dashed border-[#cdd9d2] dark:border-[#34463d] text-xs text-[#546960] dark:text-[#98aea3]">
                    {enrichedAssignments.length === 0
                      ? 'Chưa có thí sinh nào được phát đề trong phòng này. Hãy chọn lớp và bấm "Phát đề ngẫu nhiên & Mở phòng" hoặc gửi link phòng cho học sinh.'
                      : 'Không có thí sinh nào khớp với bộ lọc hiện tại.'}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs tabular-nums">
                      <thead>
                        <tr className="border-b border-[#e5ede8] dark:border-[#26352e] text-[#546960] dark:text-[#98aea3] text-left">
                          <th className="py-2.5 pr-2 font-semibold w-10">STT</th>
                          <th className="py-2.5 px-2 font-semibold">Thí sinh</th>
                          <th className="py-2.5 px-2 font-semibold">Lớp</th>
                          <th className="py-2.5 px-2 font-semibold">Đề được phát</th>
                          <th className="py-2.5 px-2 font-semibold">Trạng thái</th>
                          <th className="py-2.5 px-2 font-semibold text-right">Lần</th>
                          <th className="py-2.5 px-2 font-semibold text-right">Giám sát</th>
                          <th className="py-2.5 px-2 font-semibold text-right">Điểm</th>
                          <th className="py-2.5 pl-2 font-semibold text-right">Chi tiết</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#eef3f0] dark:divide-[#24322b]">
                        {filteredRoster.map((item, idx) => {
                          const hasSub =
                            item.status === 'submitted' &&
                            Boolean(
                              (submissionsByExam[item.assignedExamCode] || []).some(
                                (s) => s.studentUid === item.participantKey,
                              ),
                            );
                          const vCount = item.violationCount ?? 0;
                          const sCount = item.screenshotAttempts ?? 0;
                          return (
                            <tr
                              key={item.participantKey}
                              className="hover:bg-[#f8fbf9] dark:hover:bg-[#1a2520]"
                            >
                              <td className="py-2.5 pr-2 text-[#546960] dark:text-[#98aea3]">
                                {idx + 1}
                              </td>
                              <td className="py-2.5 px-2">
                                <div className="font-bold text-[#17231e] dark:text-[#e6eee9]">
                                  {item.studentName}
                                </div>
                                <div className="text-[11px] text-[#546960] dark:text-[#98aea3] font-mono">
                                  {item.accountId || item.participantKey.slice(0, 10)}
                                </div>
                              </td>
                              <td className="py-2.5 px-2 text-[#17231e] dark:text-[#e6eee9]">
                                {item.className || (item.classCode ? `Lớp ${item.classCode}` : 'Tự do')}
                              </td>
                              <td className="py-2.5 px-2">
                                <div className="font-semibold text-[#17231e] dark:text-[#e6eee9] line-clamp-1 max-w-[200px]">
                                  {item.assignedExamName || `Đề ${item.assignedExamCode}`}
                                </div>
                                <div className="text-[10px] font-mono text-[#14503c] dark:text-[#8fd3b6]">
                                  Mã: {item.assignedExamCode}
                                </div>
                              </td>
                              <td className="py-2.5 px-2">
                                {item.status === 'submitted' ? (
                                  <span className="inline-flex items-center gap-1 text-[#0f6b4b] dark:text-[#7ee0b8] font-semibold">
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>Đã nộp</span>
                                  </span>
                                ) : item.status === 'in_progress' ? (
                                  <span className="text-[#b45309] dark:text-[#fcd34d] font-semibold">
                                    Đang làm bài
                                  </span>
                                ) : (
                                  <span className="text-[#546960] dark:text-[#98aea3]">
                                    Chưa vào
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-2 text-right">{item.attemptCount || 0}</td>
                              <td className="py-2.5 px-2 text-right">
                                {vCount > 0 || sCount > 0 ? (
                                  <span
                                    className="font-semibold text-[#b42318] dark:text-[#fda29b]"
                                    title={`${vCount} lần vi phạm${sCount > 0 ? `, ${sCount} lần chụp màn hình` : ''}${item.autoSubmittedViolation ? ' (Tự động thu bài)' : ''}`}
                                  >
                                    {vCount} VP{sCount > 0 ? ` · ${sCount} chụp` : ''}
                                    {item.autoSubmittedViolation ? ' · Thu' : ''}
                                  </span>
                                ) : item.status === 'submitted' ? (
                                  <span className="text-[#0f6b4b] dark:text-[#7ee0b8]">Tốt</span>
                                ) : (
                                  <span className="text-[#546960] dark:text-[#98aea3]">—</span>
                                )}
                              </td>
                              <td className="py-2.5 px-2 text-right font-bold text-sm text-[#14503c] dark:text-[#8fd3b6]">
                                {typeof item.score === 'number' && Number.isFinite(item.score)
                                  ? item.score.toFixed(2)
                                  : '—'}
                              </td>
                              <td className="py-2.5 pl-2 text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  {hasSub && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setDetailModalContext({
                                          examCode: item.assignedExamCode,
                                          studentUid: item.participantKey,
                                        })
                                      }
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#cdd9d2] dark:border-[#34463d] text-[11px] font-semibold hover:border-[#14503c] text-[#14503c] dark:text-[#8fd3b6] cursor-pointer"
                                    >
                                      <Eye className="w-3 h-3" />
                                      <span>Xem bài</span>
                                    </button>
                                  )}
                                  {(item.status !== 'assigned' || hasSub || (item.attemptCount || 0) > 0) && (
                                    confirmResetParticipantKey === item.participantKey ? (
                                      <span className="inline-flex items-center gap-1">
                                        <button
                                          type="button"
                                          disabled={resettingParticipantKey === item.participantKey}
                                          onClick={() => void handleResetRoomParticipant(item, false)}
                                          className="px-2 py-1 rounded bg-[#b42318] text-white text-[11px] font-bold disabled:opacity-50 cursor-pointer"
                                        >
                                          {selectedRoom.examCodes.length > 1 ? 'Giữ mã đề' : 'Xác nhận xóa'}
                                        </button>
                                        {selectedRoom.examCodes.length > 1 && (
                                          <button
                                            type="button"
                                            disabled={resettingParticipantKey === item.participantKey}
                                            onClick={() => void handleResetRoomParticipant(item, true)}
                                            className="px-2 py-1 rounded border border-[#b42318] text-[#b42318] dark:text-[#fda29b] text-[11px] font-bold disabled:opacity-50 cursor-pointer"
                                          >
                                            Đổi đề khác
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => setConfirmResetParticipantKey(null)}
                                          className="px-1.5 py-1 text-[11px] text-[#546960] dark:text-[#98aea3] hover:underline cursor-pointer"
                                        >
                                          Hủy
                                        </button>
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmResetParticipantKey(item.participantKey)}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#f5c2c0] dark:border-[#5b2523] text-[11px] font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef2f2] dark:hover:bg-[#2b1414] cursor-pointer"
                                      >
                                        <RotateCcw className="w-3 h-3" />
                                        <span>Cho làm lại</span>
                                      </button>
                                    )
                                  )}
                                  {!hasSub && item.status === 'assigned' && (item.attemptCount || 0) === 0 && (
                                    <span className="text-[11px] text-[#546960] dark:text-[#98aea3]">
                                      —
                                    </span>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Room QR Share Modal */}
      {qrModalRoomCode && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setQrModalRoomCode('')}
        >
          <div
            className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-2xl max-w-sm w-full p-6 space-y-4 text-center shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
                Mã QR vào phòng thi {qrModalRoomCode}
              </h3>
              <button
                type="button"
                onClick={() => setQrModalRoomCode('')}
                className="p-1 rounded-lg text-[#546960] hover:text-[#17231e] dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`QR phòng thi ${qrModalRoomCode}`}
                className="w-56 h-56 mx-auto rounded-xl border border-[#dde6e1] bg-white p-2"
              />
            ) : (
              <div className="w-56 h-56 mx-auto rounded-xl border border-dashed border-[#cdd9d2] flex items-center justify-center">
                <QrCode className="w-8 h-8 text-[#546960]" />
              </div>
            )}
            <p className="text-xs font-mono text-[#546960] dark:text-[#98aea3] break-all">
              {buildRoomShareUrl(qrModalRoomCode)}
            </p>
            <div className="flex items-center justify-center gap-2">
              {qrDataUrl && (
                <button
                  type="button"
                  onClick={() => {
                    const a = document.createElement('a');
                    a.href = qrDataUrl;
                    a.download = `qr-phong-thi-${slugifyFilename(qrModalRoomCode)}.png`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#14503c] text-white text-xs font-bold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Tải ảnh QR</span>
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  handleCopyText(
                    buildRoomShareUrl(qrModalRoomCode),
                    'qr-modal-link',
                    'link phòng thi',
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-bold cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Chép link</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inspect Individual Student Submission Detail Modal */}
      {detailModalContext && detailModalData && (
        <StudentSubmissionDetailModal
          exam={detailModalData.exam}
          parsedQs={detailModalData.parsedQs}
          answerKeys={detailModalData.answerKeys}
          rows={detailModalData.rows}
          selectedStudentUid={detailModalContext.studentUid}
          onSelectStudentUid={(uid) =>
            setDetailModalContext((prev) => (prev ? { ...prev, studentUid: uid } : null))
          }
          onDeleteSubmission={(row) => {
            const target = assignments.find((a) => a.participantKey === row.studentUid);
            if (target) {
              return handleResetRoomParticipant(target, false);
            }
          }}
          onDeleteAttempt={(row, attemptNumber) => handleDeleteRoomAttempt(row, attemptNumber)}
          onClose={() => setDetailModalContext(null)}
        />
      )}
    </div>
  );
}
