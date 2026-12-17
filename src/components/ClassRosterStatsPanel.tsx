import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  GraduationCap,
  RefreshCw,
  RotateCcw,
  Search,
  Table2,
  Users,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  getSubmissionAttemptCount,
  getSubmissionAttempts,
  type ClassroomMemberRecord,
  type ClassroomRecord,
  type ExamKeyRecord,
  type ParsedQuestion,
  type SubmissionRecord,
} from '../types/exam';
import {
  countClassroomsMembersBatch,
  deleteSubmission,
  deleteSubmissionAttempt,
  formatFirestoreErrorForUser,
  listClassroomMembers,
  listExamSubmissions,
  listTeacherClassrooms,
} from '../lib/firebase';
import { calculateExamScore, gradeQuestionPart, parseLatexExam } from '../lib/mathParser';
import { triggerFileDownload } from '../lib/webExport';
import {
  StudentSubmissionDetailModal,
  type SubmissionRowWithScore,
} from './StudentSubmissionDetailModal';

interface ClassRosterStatsPanelProps {
  user: User;
  ownExams: ExamKeyRecord[];
  initialClassCode?: string;
  onNotify: (msg: string) => void;
}

type RosterSubView = 'single_exam' | 'gradebook';
type ScoreBasis = 'best' | 'latest';
type StatusFilter = 'all' | 'submitted' | 'missing';
type SortMode = 'roster' | 'score_desc' | 'score_asc' | 'attempts_desc';

interface GradedAttemptSummary {
  submission: SubmissionRecord;
  attemptCount: number;
  attemptScores: number[];
  bestScore: number;
  latestScore: number;
  firstScore: number;
  deltaFromFirst: number | null;
  latestSubmittedMs: number;
}

interface RosterExamRow {
  rosterIndex: number;
  member: ClassroomMemberRecord;
  summary: GradedAttemptSummary | null;
  displayScore: number | null;
}

function normalizeVietnameseName(name: string): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function csvCell(val: unknown): string {
  return `"${String(val ?? '')
    .replace(/^[=+\-@]/, "'$&")
    .replace(/"/g, '""')}"`;
}

function matchMembersToSubmissions(
  members: ClassroomMemberRecord[],
  submissions: SubmissionRecord[],
  classroom: ClassroomRecord,
): Map<string, SubmissionRecord> {
  const result = new Map<string, SubmissionRecord>();
  const usedSubIds = new Set<string>();

  // Pass 1: exact cryptographic authKey match (authoritative for classroom login)
  const subByUid = new Map<string, SubmissionRecord>();
  for (const sub of submissions) {
    if (sub.studentUid) {
      subByUid.set(sub.studentUid, sub);
    }
  }
  for (const member of members) {
    const exact = subByUid.get(member.authKey);
    if (exact) {
      result.set(member.authKey, exact);
      usedSubIds.add(exact.studentUid);
    }
  }

  // Pass 2: safe fallback by normalized full name for remaining class members
  // who may have taken the same exam via Google login
  const classTokens = new Set(
    [classroom.code, classroom.name, classroom.grade]
      .map((s) => normalizeVietnameseName(s))
      .filter(Boolean),
  );

  for (const member of members) {
    if (result.has(member.authKey)) continue;
    const memberNormName = normalizeVietnameseName(member.fullName);
    if (!memberNormName) continue;

    const candidate = submissions.find((sub) => {
      if (usedSubIds.has(sub.studentUid)) return false;
      if (sub.classCode && sub.classCode !== classroom.code) return false;
      if (normalizeVietnameseName(sub.studentName) !== memberNormName) return false;
      const subCls = normalizeVietnameseName(sub.studentClass || '');
      if (!subCls) return true;
      for (const token of classTokens) {
        if (token.includes(subCls) || subCls.includes(token)) return true;
      }
      return false;
    });

    if (candidate) {
      result.set(member.authKey, candidate);
      usedSubIds.add(candidate.studentUid);
    }
  }

  return result;
}

function summarizeSubmission(
  sub: SubmissionRecord,
  parsedQs: ParsedQuestion[],
  answerKeys: string[],
): GradedAttemptSummary {
  const attempts = getSubmissionAttempts(sub);
  const attemptScores = attempts.map((att) =>
    calculateExamScore(parsedQs, answerKeys, att.answers || []),
  );
  const bestScore = attemptScores.reduce((mx, s) => Math.max(mx, s), 0);
  const latestScore = attemptScores.length > 0 ? attemptScores[attemptScores.length - 1] : 0;
  const firstScore = attemptScores.length > 0 ? attemptScores[0] : 0;
  const deltaFromFirst =
    attemptScores.length > 1 ? Math.round((latestScore - firstScore) * 100) / 100 : null;
  const latestAtt = attempts[attempts.length - 1];
  const latestSubmittedMs =
    (latestAtt?.submittedAtMs && latestAtt.submittedAtMs > 0 ? latestAtt.submittedAtMs : 0) ||
    sub.submittedAt?.toMillis?.() ||
    0;

  return {
    submission: sub,
    attemptCount: Math.max(getSubmissionAttemptCount(sub), attemptScores.length),
    attemptScores,
    bestScore,
    latestScore,
    firstScore,
    deltaFromFirst,
    latestSubmittedMs,
  };
}

export function ClassRosterStatsPanel({
  user,
  ownExams,
  initialClassCode,
  onNotify,
}: ClassRosterStatsPanelProps) {
  const [classrooms, setClassrooms] = useState<ClassroomRecord[]>([]);
  const [memberCounts, setMemberCounts] = useState<Record<string, number>>({});
  const [loadingClasses, setLoadingClasses] = useState(false);

  const [selectedClassCode, setSelectedClassCode] = useState<string>(initialClassCode || '');
  const [mobileDetailOpen, setMobileDetailOpen] = useState<boolean>(Boolean(initialClassCode));
  const [classSearch, setClassSearch] = useState('');

  const [members, setMembers] = useState<ClassroomMemberRecord[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);

  const [subView, setSubView] = useState<RosterSubView>('single_exam');
  const [scoreBasis, setScoreBasis] = useState<ScoreBasis>('best');
  const [selectedExamCode, setSelectedExamCode] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [studentSearch, setStudentSearch] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('roster');

  const [subsByExamCode, setSubsByExamCode] = useState<Record<string, SubmissionRecord[]>>({});
  const [loadingExamSubs, setLoadingExamSubs] = useState(false);
  const [loadingGradebook, setLoadingGradebook] = useState(false);

  // Modal state: supports inspecting from either single-exam roster OR gradebook matrix
  const [inspectModal, setInspectModal] = useState<{
    examCode: string;
    studentUid: string;
  } | null>(null);
  const [confirmResetUid, setConfirmResetUid] = useState<string | null>(null);
  const [confirmResetClass, setConfirmResetClass] = useState(false);
  const [resettingClass, setResettingClass] = useState(false);

  const detailRef = useRef<HTMLElement | null>(null);
  const memberReqRef = useRef(0);

  const examMap = useMemo(() => {
    const map = new Map<string, ExamKeyRecord>();
    for (const ex of ownExams) {
      map.set(ex.code, ex);
    }
    return map;
  }, [ownExams]);

  const parsedByExamCode = useMemo(() => {
    const map = new Map<string, { parsedQs: ParsedQuestion[]; answerKeys: string[] }>();
    for (const ex of ownExams) {
      const parsedQs = parseLatexExam(ex.src);
      map.set(ex.code, {
        parsedQs,
        answerKeys: parsedQs.map((q) => q.a),
      });
    }
    return map;
  }, [ownExams]);

  const loadClassrooms = useCallback(async () => {
    setLoadingClasses(true);
    try {
      const list = await listTeacherClassrooms(user.uid);
      setClassrooms(list);
      setSelectedClassCode((prev) => {
        if (initialClassCode && list.some((c) => c.code === initialClassCode)) {
          return initialClassCode;
        }
        if (prev && list.some((c) => c.code === prev)) return prev;
        return list[0]?.code || '';
      });
      if (list.length > 0) {
        countClassroomsMembersBatch(list.map((c) => c.code))
          .then((counts) => setMemberCounts((prev) => ({ ...prev, ...counts })))
          .catch(() => {});
      }
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách lớp học.'));
    } finally {
      setLoadingClasses(false);
    }
  }, [user.uid, initialClassCode, onNotify]);

  useEffect(() => {
    loadClassrooms();
  }, [loadClassrooms]);

  useEffect(() => {
    if (initialClassCode && classrooms.some((c) => c.code === initialClassCode)) {
      setSelectedClassCode(initialClassCode);
      setMobileDetailOpen(true);
    }
  }, [initialClassCode, classrooms]);

  const selectedClassroom = useMemo(
    () => classrooms.find((c) => c.code === selectedClassCode) || classrooms[0] || null,
    [classrooms, selectedClassCode],
  );

  const assignedExams = useMemo(() => {
    if (!selectedClassroom) return [];
    return (selectedClassroom.examCodes || [])
      .map((code) => examMap.get(code))
      .filter((e): e is ExamKeyRecord => Boolean(e));
  }, [selectedClassroom, examMap]);

  const otherExams = useMemo(() => {
    const assignedSet = new Set(assignedExams.map((e) => e.code));
    return ownExams.filter((e) => !assignedSet.has(e.code));
  }, [ownExams, assignedExams]);

  // Keep selectedExamCode synced to selected classroom's first assigned exam (or first own exam)
  useEffect(() => {
    if (!selectedClassroom) {
      setSelectedExamCode('');
      return;
    }
    setSelectedExamCode((prev) => {
      if (prev && assignedExams.some((e) => e.code === prev)) return prev;
      if (assignedExams.length > 0) return assignedExams[0].code;
      if (prev && ownExams.some((e) => e.code === prev)) return prev;
      return ownExams[0]?.code || '';
    });
  }, [selectedClassroom?.code, assignedExams, ownExams]);

  const loadMembersForClass = useCallback(
    async (classCode: string) => {
      if (!classCode) {
        setMembers([]);
        return;
      }
      const reqId = ++memberReqRef.current;
      setLoadingMembers(true);
      try {
        const list = await listClassroomMembers(classCode);
        if (memberReqRef.current !== reqId) return;
        setMembers(list);
        setMemberCounts((prev) => ({ ...prev, [classCode]: list.length }));
      } catch (err) {
        if (memberReqRef.current !== reqId) return;
        onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách học sinh trong lớp.'));
      } finally {
        if (memberReqRef.current === reqId) {
          setLoadingMembers(false);
        }
      }
    },
    [onNotify],
  );

  useEffect(() => {
    if (selectedClassroom?.code) {
      loadMembersForClass(selectedClassroom.code);
    } else {
      setMembers([]);
    }
  }, [selectedClassroom?.code, loadMembersForClass]);

  const fetchExamSubmissions = useCallback(
    async (examCode: string, force = false) => {
      if (!examCode) return;
      if (!force && subsByExamCode[examCode]) return;
      setLoadingExamSubs(true);
      try {
        const list = await listExamSubmissions(examCode);
        setSubsByExamCode((prev) => ({ ...prev, [examCode]: list }));
      } catch (err) {
        onNotify(formatFirestoreErrorForUser(err, 'Không tải được dữ liệu bài nộp cho đề thi này.'));
      } finally {
        setLoadingExamSubs(false);
      }
    },
    [subsByExamCode, onNotify],
  );

  useEffect(() => {
    if (subView === 'single_exam' && selectedExamCode) {
      fetchExamSubmissions(selectedExamCode);
    }
  }, [subView, selectedExamCode, fetchExamSubmissions]);

  const fetchGradebookSubmissions = useCallback(
    async (force = false) => {
      const targetCodes = assignedExams.map((e) => e.code);
      if (targetCodes.length === 0) return;
      const missing = force
        ? targetCodes
        : targetCodes.filter((code) => !subsByExamCode[code]);
      if (missing.length === 0) return;

      setLoadingGradebook(true);
      try {
        const entries = await Promise.all(
          missing.map(async (code) => {
            const list = await listExamSubmissions(code);
            return [code, list] as const;
          }),
        );
        setSubsByExamCode((prev) => {
          const next = { ...prev };
          for (const [code, list] of entries) {
            next[code] = list;
          }
          return next;
        });
      } catch (err) {
        onNotify(formatFirestoreErrorForUser(err, 'Không tải được sổ điểm tổng hợp của lớp.'));
      } finally {
        setLoadingGradebook(false);
      }
    },
    [assignedExams, subsByExamCode, onNotify],
  );

  useEffect(() => {
    if (subView === 'gradebook' && assignedExams.length > 0) {
      fetchGradebookSubmissions(false);
    }
  }, [subView, assignedExams, fetchGradebookSubmissions]);

  const handleSelectClass = (code: string) => {
    setSelectedClassCode(code);
    setStudentSearch('');
    setStatusFilter('all');
    setMobileDetailOpen(true);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      window.setTimeout(() => {
        detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  };

  const handleRefreshActive = async () => {
    if (!selectedClassroom) return;
    await loadMembersForClass(selectedClassroom.code);
    if (subView === 'single_exam' && selectedExamCode) {
      await fetchExamSubmissions(selectedExamCode, true);
    } else if (subView === 'gradebook') {
      await fetchGradebookSubmissions(true);
    }
  };

  const handleResetClassStudent = async (
    targetExamCode: string,
    studentUid: string,
    studentName: string,
  ) => {
    try {
      await deleteSubmission(targetExamCode, studentUid);
      setConfirmResetUid(null);
      if (
        inspectModal &&
        inspectModal.examCode === targetExamCode &&
        inspectModal.studentUid === studentUid
      ) {
        setInspectModal(null);
      }
      onNotify(`Đã xóa bài nộp của ${studentName} để học sinh làm lại.`);
      await fetchExamSubmissions(targetExamCode, true);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được bài nộp của học sinh.'));
    }
  };

  const handleDeleteClassMemberAttempt = async (
    targetExamCode: string,
    row: SubmissionRowWithScore,
    attemptNumber: number,
  ) => {
    try {
      const updated = await deleteSubmissionAttempt(targetExamCode, row.studentUid, attemptNumber);
      if (!updated && inspectModal?.studentUid === row.studentUid) {
        setInspectModal(null);
      }
      onNotify(
        updated
          ? `Đã xóa lần làm thứ ${attemptNumber} của ${row.studentName}.`
          : `Đã xóa bài nộp của ${row.studentName} để làm lại.`,
      );
      await fetchExamSubmissions(targetExamCode, true);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được lần làm bài này.'));
    }
  };

  const handleResetWholeClassExam = async () => {
    if (!selectedClassroom || !activeExam || resettingClass) return;
    const targets = submittedRosterRows
      .map((r) => r.summary?.submission.studentUid)
      .filter((uid): uid is string => Boolean(uid));
    if (targets.length === 0) return;

    setResettingClass(true);
    try {
      await Promise.all(targets.map((uid) => deleteSubmission(activeExam.code, uid)));
      setConfirmResetClass(false);
      setConfirmResetUid(null);
      setInspectModal(null);
      onNotify(
        `Đã xóa ${targets.length} bài nộp của lớp ${selectedClassroom.name} để cả lớp làm lại đề "${activeExam.name}".`,
      );
      await fetchExamSubmissions(activeExam.code, true);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không xóa được toàn bộ bài nộp của lớp.'));
    } finally {
      setResettingClass(false);
    }
  };

  const filteredClassrooms = useMemo(() => {
    const q = classSearch.trim().toLowerCase();
    if (!q) return classrooms;
    return classrooms.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        (c.grade || '').toLowerCase().includes(q) ||
        (c.school || '').toLowerCase().includes(q),
    );
  }, [classrooms, classSearch]);

  // --- Single-Exam Class Roster Computations ---
  const activeExam = selectedExamCode ? examMap.get(selectedExamCode) || null : null;
  const activeExamParsed = activeExam ? parsedByExamCode.get(activeExam.code) || null : null;
  const activeExamSubs = activeExam ? subsByExamCode[activeExam.code] || [] : [];

  const rosterRows = useMemo<RosterExamRow[]>(() => {
    if (!selectedClassroom || !activeExam || !activeExamParsed) return [];
    const matched = matchMembersToSubmissions(members, activeExamSubs, selectedClassroom);
    return members.map((member, idx) => {
      const sub = matched.get(member.authKey) || null;
      if (!sub) {
        return {
          rosterIndex: idx + 1,
          member,
          summary: null,
          displayScore: null,
        };
      }
      const summary = summarizeSubmission(
        sub,
        activeExamParsed.parsedQs,
        activeExamParsed.answerKeys,
      );
      return {
        rosterIndex: idx + 1,
        member,
        summary,
        displayScore: scoreBasis === 'best' ? summary.bestScore : summary.latestScore,
      };
    });
  }, [selectedClassroom, activeExam, activeExamParsed, members, activeExamSubs, scoreBasis]);

  const submittedRosterRows = useMemo(
    () => rosterRows.filter((r) => r.summary !== null),
    [rosterRows],
  );
  const missingRosterCount = rosterRows.length - submittedRosterRows.length;

  const filteredRosterRows = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    const list = rosterRows.filter((r) => {
      if (statusFilter === 'submitted' && !r.summary) return false;
      if (statusFilter === 'missing' && r.summary) return false;
      if (!q) return true;
      return (
        r.member.fullName.toLowerCase().includes(q) ||
        r.member.accountId.toLowerCase().includes(q) ||
        (r.member.phone || '').toLowerCase().includes(q)
      );
    });

    if (sortMode === 'score_desc') {
      return [...list].sort((a, b) => {
        if (a.displayScore === null && b.displayScore === null) return a.rosterIndex - b.rosterIndex;
        if (a.displayScore === null) return 1;
        if (b.displayScore === null) return -1;
        return b.displayScore - a.displayScore || a.rosterIndex - b.rosterIndex;
      });
    }
    if (sortMode === 'score_asc') {
      return [...list].sort((a, b) => {
        if (a.displayScore === null && b.displayScore === null) return a.rosterIndex - b.rosterIndex;
        if (a.displayScore === null) return 1;
        if (b.displayScore === null) return -1;
        return a.displayScore - b.displayScore || a.rosterIndex - b.rosterIndex;
      });
    }
    if (sortMode === 'attempts_desc') {
      return [...list].sort((a, b) => {
        const ca = a.summary?.attemptCount ?? 0;
        const cb = b.summary?.attemptCount ?? 0;
        return cb - ca || a.rosterIndex - b.rosterIndex;
      });
    }
    return list;
  }, [rosterRows, statusFilter, studentSearch, sortMode]);

  const classAvgScore = useMemo(() => {
    if (submittedRosterRows.length === 0) return '–';
    const sum = submittedRosterRows.reduce((acc, r) => acc + (r.displayScore ?? 0), 0);
    return (sum / submittedRosterRows.length).toFixed(2);
  }, [submittedRosterRows]);

  const classHighestScore = useMemo(() => {
    if (submittedRosterRows.length === 0) return '–';
    const mx = submittedRosterRows.reduce((m, r) => Math.max(m, r.displayScore ?? 0), 0);
    return mx.toFixed(2);
  }, [submittedRosterRows]);

  const classPassRate = useMemo(() => {
    if (submittedRosterRows.length === 0) return '–';
    const passed = submittedRosterRows.filter((r) => (r.displayScore ?? 0) >= 5).length;
    return `${Math.round((passed / submittedRosterRows.length) * 100)}%`;
  }, [submittedRosterRows]);

  const classScoreDist = useMemo(() => {
    const buckets: Array<[string, number, number]> = [
      ['0 – 3,5', 0, 3.5],
      ['3,5 – 5', 3.5, 5],
      ['5 – 6,5', 5, 6.5],
      ['6,5 – 8', 6.5, 8],
      ['8 – 10', 8, 10.1],
    ];
    return buckets.map(([label, lo, hi]) => ({
      label,
      count: submittedRosterRows.filter(
        (r) => (r.displayScore ?? 0) >= lo && (r.displayScore ?? 0) < hi,
      ).length,
    }));
  }, [submittedRosterRows]);

  // --- Gradebook Matrix Computations ---
  const gradebookData = useMemo(() => {
    if (!selectedClassroom || assignedExams.length === 0) {
      return {
        rows: [] as Array<{
          rosterIndex: number;
          member: ClassroomMemberRecord;
          cells: Record<string, GradedAttemptSummary | null>;
          completedCount: number;
          avgScore: number | null;
        }>,
        examAverages: {} as Record<string, { avg: string; submitted: number }>,
        overallCompletionPct: 0,
        overallAvg: '–',
      };
    }

    const matchedByExam = new Map<string, Map<string, SubmissionRecord>>();
    for (const ex of assignedExams) {
      const subs = subsByExamCode[ex.code] || [];
      matchedByExam.set(ex.code, matchMembersToSubmissions(members, subs, selectedClassroom));
    }

    let totalCellsCompleted = 0;
    let totalScoreSum = 0;
    const examScoreSums: Record<string, { sum: number; count: number }> = {};
    for (const ex of assignedExams) {
      examScoreSums[ex.code] = { sum: 0, count: 0 };
    }

    const rows = members.map((member, idx) => {
      const cells: Record<string, GradedAttemptSummary | null> = {};
      let completedCount = 0;
      let studentSum = 0;

      for (const ex of assignedExams) {
        const sub = matchedByExam.get(ex.code)?.get(member.authKey) || null;
        const parsed = parsedByExamCode.get(ex.code);
        if (sub && parsed) {
          const summary = summarizeSubmission(sub, parsed.parsedQs, parsed.answerKeys);
          cells[ex.code] = summary;
          const val = scoreBasis === 'best' ? summary.bestScore : summary.latestScore;
          completedCount += 1;
          studentSum += val;
          totalCellsCompleted += 1;
          totalScoreSum += val;
          examScoreSums[ex.code].sum += val;
          examScoreSums[ex.code].count += 1;
        } else {
          cells[ex.code] = null;
        }
      }

      return {
        rosterIndex: idx + 1,
        member,
        cells,
        completedCount,
        avgScore: completedCount > 0 ? studentSum / completedCount : null,
      };
    });

    const examAverages: Record<string, { avg: string; submitted: number }> = {};
    for (const ex of assignedExams) {
      const stat = examScoreSums[ex.code];
      examAverages[ex.code] = {
        avg: stat.count > 0 ? (stat.sum / stat.count).toFixed(2) : '–',
        submitted: stat.count,
      };
    }

    const totalPossible = members.length * assignedExams.length;
    const overallCompletionPct =
      totalPossible > 0 ? Math.round((totalCellsCompleted / totalPossible) * 100) : 0;
    const overallAvg =
      totalCellsCompleted > 0 ? (totalScoreSum / totalCellsCompleted).toFixed(2) : '–';

    return { rows, examAverages, overallCompletionPct, overallAvg };
  }, [selectedClassroom, assignedExams, members, subsByExamCode, parsedByExamCode, scoreBasis]);

  const filteredGradebookRows = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    if (!q) return gradebookData.rows;
    return gradebookData.rows.filter(
      (r) =>
        r.member.fullName.toLowerCase().includes(q) ||
        r.member.accountId.toLowerCase().includes(q),
    );
  }, [gradebookData.rows, studentSearch]);

  // --- CSV Exports ---
  const handleExportSingleExamClassCsv = () => {
    if (!selectedClassroom || !activeExam) return;
    const header =
      '\ufeffSTT,Họ và tên,Tài khoản,Trạng thái,Số lần làm,Điểm cao nhất,Điểm gần nhất,Lịch sử điểm,Nộp gần nhất\n';
    const body = rosterRows
      .map((r) => {
        if (!r.summary) {
          return [
            r.rosterIndex,
            r.member.fullName,
            r.member.accountId,
            'Chưa làm',
            0,
            '',
            '',
            '',
            '',
          ]
            .map(csvCell)
            .join(',');
        }
        const historyStr = r.summary.attemptScores
          .map((s, idx) => `L${idx + 1}: ${s.toFixed(2)}`)
          .join(' | ');
        const dt = r.summary.latestSubmittedMs
          ? new Date(r.summary.latestSubmittedMs).toLocaleString('vi-VN')
          : '';
        return [
          r.rosterIndex,
          r.member.fullName,
          r.member.accountId,
          'Đã nộp',
          r.summary.attemptCount,
          r.summary.bestScore.toFixed(2),
          r.summary.latestScore.toFixed(2),
          historyStr,
          dt,
        ]
          .map(csvCell)
          .join(',');
      })
      .join('\n');

    triggerFileDownload(
      `bang-diem-lop-${selectedClassroom.code}-${activeExam.code}.csv`,
      header + body,
      'text/csv;charset=utf-8',
    );
    onNotify(`Đã tải bảng điểm lớp ${selectedClassroom.name} (${activeExam.code}).`);
  };

  const handleExportGradebookCsv = () => {
    if (!selectedClassroom || assignedExams.length === 0) return;
    const examHeaders = assignedExams.map((ex) => `${ex.name} (${ex.code})`);
    const header =
      '\ufeff' +
      ['STT', 'Họ và tên', 'Tài khoản', ...examHeaders, 'Đã hoàn thành', 'Điểm TB']
        .map(csvCell)
        .join(',') +
      '\n';

    const body = gradebookData.rows
      .map((r) => {
        const examCells = assignedExams.map((ex) => {
          const cell = r.cells[ex.code];
          if (!cell) return '';
          const val = scoreBasis === 'best' ? cell.bestScore : cell.latestScore;
          return cell.attemptCount > 1
            ? `${val.toFixed(2)} (${cell.attemptCount} lần)`
            : val.toFixed(2);
        });
        return [
          r.rosterIndex,
          r.member.fullName,
          r.member.accountId,
          ...examCells,
          `${r.completedCount}/${assignedExams.length}`,
          r.avgScore !== null ? r.avgScore.toFixed(2) : '',
        ]
          .map(csvCell)
          .join(',');
      })
      .join('\n');

    triggerFileDownload(
      `so-diem-tong-hop-${selectedClassroom.code}.csv`,
      header + body,
      'text/csv;charset=utf-8',
    );
    onNotify(`Đã tải sổ điểm tổng hợp lớp ${selectedClassroom.name}.`);
  };

  // --- Modal Payload Construction ---
  const modalPayload = useMemo(() => {
    if (!inspectModal || !selectedClassroom) return null;
    const exam = examMap.get(inspectModal.examCode);
    const parsed = parsedByExamCode.get(inspectModal.examCode);
    if (!exam || !parsed) return null;

    const subs = subsByExamCode[exam.code] || [];
    const matched = matchMembersToSubmissions(members, subs, selectedClassroom);
    const rows: SubmissionRowWithScore[] = [];

    for (const member of members) {
      const sub = matched.get(member.authKey);
      if (!sub) continue;
      const summary = summarizeSubmission(sub, parsed.parsedQs, parsed.answerKeys);
      rows.push({
        ...sub,
        studentName: member.fullName || sub.studentName,
        studentClass: selectedClassroom.name || sub.studentClass,
        score: scoreBasis === 'best' ? summary.bestScore : summary.latestScore,
        bestScore: summary.bestScore,
        latestScore: summary.latestScore,
        attemptCount: summary.attemptCount,
      });
    }

    if (!rows.some((r) => r.studentUid === inspectModal.studentUid)) {
      return null;
    }

    return {
      exam,
      parsedQs: parsed.parsedQs,
      answerKeys: parsed.answerKeys,
      rows,
    };
  }, [inspectModal, selectedClassroom, examMap, parsedByExamCode, subsByExamCode, members, scoreBasis]);

  if (loadingClasses && classrooms.length === 0) {
    return (
      <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center text-sm text-[#546960] dark:text-[#98aea3]">
        Đang tải danh sách lớp học đã tạo...
      </div>
    );
  }

  if (classrooms.length === 0) {
    return (
      <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center space-y-2">
        <div className="inline-flex items-center justify-center w-11 h-11 rounded-full bg-[#edf5f0] dark:bg-[#1c2b24] text-[#14503c] dark:text-[#8fd3b6]">
          <GraduationCap className="w-5 h-5" />
        </div>
        <h3 className="text-base font-bold text-[#17231e] dark:text-[#e6eee9]">
          Bạn chưa tạo lớp học nào
        </h3>
        <p className="text-sm text-[#546960] dark:text-[#98aea3] max-w-md mx-auto">
          Hãy sang tab <strong>Lớp học</strong> để tạo lớp với mã 6 ký tự và giao đề cho học sinh, sau đó quay lại đây để theo dõi bảng điểm từng học sinh trong lớp.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[276px_minmax(0,1fr)] gap-5 items-start">
      {/* Left Sidebar: Teacher Classrooms */}
      <aside
        className={`${
          mobileDetailOpen ? 'hidden lg:flex' : 'flex'
        } flex-col bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl overflow-hidden lg:sticky lg:top-4`}
      >
        <div className="p-4 border-b border-[#e5ede8] dark:border-[#26352e] space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                Danh sách lớp đã tạo
              </h2>
              <p className="text-xs text-[#546960] dark:text-[#98aea3] mt-0.5 tabular-nums">
                {classrooms.length} lớp · Chọn lớp để xem bảng điểm
              </p>
            </div>
            <button
              type="button"
              disabled={loadingClasses}
              onClick={loadClassrooms}
              title="Làm mới danh sách lớp"
              aria-label="Làm mới danh sách lớp"
              className="p-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-[#546960] dark:text-[#98aea3] hover:text-[#14503c] dark:hover:text-[#8fd3b6] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors cursor-pointer shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingClasses ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#546960] dark:text-[#98aea3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={classSearch}
              onChange={(e) => setClassSearch(e.target.value)}
              placeholder="Tìm tên lớp hoặc mã lớp..."
              aria-label="Tìm tên lớp hoặc mã lớp"
              className="w-full pl-8 pr-3 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs text-[#17231e] dark:text-[#e6eee9] placeholder:text-[#788e84] focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          </div>
        </div>

        <div className="divide-y divide-[#e5ede8] dark:divide-[#26352e] max-h-[68vh] lg:max-h-[calc(100vh-250px)] overflow-y-auto">
          {filteredClassrooms.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#546960] dark:text-[#98aea3]">
              Không tìm thấy lớp học phù hợp.
            </div>
          ) : (
            filteredClassrooms.map((cls) => {
              const isSelected = cls.code === selectedClassroom?.code;
              const mCount = memberCounts[cls.code];
              const assignedCount = (cls.examCodes || []).filter((code) => examMap.has(code)).length;
              return (
                <button
                  key={cls.code}
                  type="button"
                  onClick={() => handleSelectClass(cls.code)}
                  aria-current={isSelected ? 'true' : undefined}
                  className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#edf5f0] dark:bg-[#1b2d25]'
                      : 'hover:bg-[#f7faf8] dark:hover:bg-[#1c2823]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div
                        className={`text-sm leading-snug truncate ${
                          isSelected
                            ? 'font-bold text-[#14503c] dark:text-[#8fd3b6]'
                            : 'font-semibold text-[#17231e] dark:text-[#e6eee9]'
                        }`}
                      >
                        {cls.name}
                      </div>
                      <div className="mt-1 flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                        <span className="font-mono font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                          {cls.code}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{assignedCount} đề giao</span>
                        {cls.grade && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{cls.grade}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono text-sm font-bold tabular-nums text-[#14503c] dark:text-[#8fd3b6] leading-none">
                        {typeof mCount === 'number' ? mCount : '…'}
                      </div>
                      <div className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5 whitespace-nowrap">
                        học sinh
                      </div>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Workspace: Selected Classroom Statistics */}
      {selectedClassroom && (
        <section
          ref={detailRef}
          className={`${mobileDetailOpen ? 'block' : 'hidden lg:block'} space-y-5 min-w-0`}
        >
          {/* Mobile Back Button */}
          <button
            type="button"
            onClick={() => setMobileDetailOpen(false)}
            className="lg:hidden inline-flex items-center gap-1.5 text-sm font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:underline cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Quay lại danh sách lớp ({classrooms.length})</span>
          </button>

          {/* Class Header + Mode Controls */}
          <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center flex-wrap gap-2">
                  <span className="font-mono text-xs font-bold tracking-wider px-2 py-0.5 rounded bg-[#14503c] text-[#f2c14e]">
                    {selectedClassroom.code}
                  </span>
                  <h2 className="text-base sm:text-lg font-bold text-[#17231e] dark:text-[#e6eee9] break-words">
                    {selectedClassroom.name}
                  </h2>
                </div>
                <div className="mt-1 flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                  <span>{members.length} học sinh trong danh sách lớp</span>
                  <span aria-hidden="true">·</span>
                  <span>{assignedExams.length} đề đã giao</span>
                  {selectedClassroom.school && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{selectedClassroom.school}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                {/* Score Basis Switch */}
                <div
                  className="inline-flex p-0.5 rounded-lg bg-[#f1f5f3] dark:bg-[#121a17] border border-[#dde6e1] dark:border-[#2a3a33]"
                  role="group"
                  aria-label="Cách tính điểm hiển thị"
                >
                  <button
                    type="button"
                    onClick={() => setScoreBasis('best')}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                      scoreBasis === 'best'
                        ? 'bg-white dark:bg-[#1e2c26] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                        : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                    }`}
                  >
                    Điểm cao nhất
                  </button>
                  <button
                    type="button"
                    onClick={() => setScoreBasis('latest')}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                      scoreBasis === 'latest'
                        ? 'bg-white dark:bg-[#1e2c26] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                        : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                    }`}
                  >
                    Lần gần nhất
                  </button>
                </div>

                <button
                  type="button"
                  disabled={loadingMembers || loadingExamSubs || loadingGradebook}
                  onClick={handleRefreshActive}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      loadingMembers || loadingExamSubs || loadingGradebook ? 'animate-spin' : ''
                    }`}
                  />
                  <span>Làm mới</span>
                </button>

                <button
                  type="button"
                  disabled={
                    members.length === 0 ||
                    (subView === 'single_exam' ? !activeExam : assignedExams.length === 0)
                  }
                  onClick={
                    subView === 'single_exam'
                      ? handleExportSingleExamClassCsv
                      : handleExportGradebookCsv
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#14503c] text-white text-xs font-semibold hover:bg-[#0f3f2f] disabled:opacity-45 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {subView === 'single_exam' ? 'Tải bảng điểm lớp CSV' : 'Tải sổ điểm tổng hợp CSV'}
                  </span>
                </button>
              </div>
            </div>

            {/* Sub-view Switcher & Exam Picker */}
            <div className="pt-3 border-t border-[#e5ede8] dark:border-[#26352e] flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex p-1 rounded-lg bg-[#f1f5f3] dark:bg-[#121a17]">
                <button
                  type="button"
                  onClick={() => setSubView('single_exam')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                    subView === 'single_exam'
                      ? 'bg-white dark:bg-[#1e2c26] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                      : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Chi tiết theo từng đề</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSubView('gradebook')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                    subView === 'gradebook'
                      ? 'bg-white dark:bg-[#1e2c26] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                      : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" />
                  <span>Sổ điểm tổng hợp ({assignedExams.length} đề)</span>
                </button>
              </div>

              {subView === 'single_exam' && ownExams.length > 0 && (
                <div className="flex items-center gap-2 flex-1 sm:flex-initial min-w-[240px]">
                  <label
                    htmlFor="class-stats-exam-select"
                    className="text-xs font-semibold text-[#546960] dark:text-[#98aea3] whitespace-nowrap"
                  >
                    Chọn đề:
                  </label>
                  <select
                    id="class-stats-exam-select"
                    value={selectedExamCode}
                    onChange={(e) => setSelectedExamCode(e.target.value)}
                    className="flex-1 min-w-0 max-w-sm px-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6] cursor-pointer"
                  >
                    {assignedExams.length > 0 && (
                      <optgroup label={`Đề đã giao cho lớp (${assignedExams.length})`}>
                        {assignedExams.map((ex) => (
                          <option key={ex.code} value={ex.code}>
                            {ex.name} ({ex.code})
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {otherExams.length > 0 && (
                      <optgroup label={`Các đề khác của bạn (${otherExams.length})`}>
                        {otherExams.map((ex) => (
                          <option key={ex.code} value={ex.code}>
                            {ex.name} ({ex.code})
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
              )}
            </div>
          </div>

          {/* Empty Roster Warning */}
          {!loadingMembers && members.length === 0 ? (
            <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center space-y-2">
              <div className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-[#edf5f0] dark:bg-[#1c2b24] text-[#14503c] dark:text-[#8fd3b6]">
                <Users className="w-5 h-5" />
              </div>
              <p className="text-sm font-semibold text-[#17231e] dark:text-[#e6eee9]">
                Lớp {selectedClassroom.name} ({selectedClassroom.code}) chưa có học sinh tham gia
              </p>
              <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                Gửi mã lớp <strong className="font-mono">{selectedClassroom.code}</strong> hoặc link vào lớp để học sinh đăng nhập và làm bài.
              </p>
            </div>
          ) : subView === 'single_exam' ? (
            /* ==================== SUB-VIEW 1: SINGLE EXAM CLASS ROSTER ==================== */
            !activeExam ? (
              <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center text-sm text-[#546960] dark:text-[#98aea3]">
                Chưa có đề thi nào để thống kê cho lớp này.
              </div>
            ) : (
              <div className="space-y-5">
                {/* KPI Strip */}
                <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
                  <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4">
                    <div className="text-xs text-[#546960] dark:text-[#98aea3]">Đã nộp / Sĩ số lớp</div>
                    <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#14503c] dark:text-[#8fd3b6]">
                      {submittedRosterRows.length}/{rosterRows.length}
                    </div>
                    <div className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5 tabular-nums">
                      Hoàn thành{' '}
                      {rosterRows.length > 0
                        ? Math.round((submittedRosterRows.length / rosterRows.length) * 100)
                        : 0}
                      %
                    </div>
                  </div>

                  <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4">
                    <div className="text-xs text-[#546960] dark:text-[#98aea3]">Chưa làm bài</div>
                    <div
                      className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
                        missingRosterCount > 0
                          ? 'text-[#b45309] dark:text-[#fbbf24]'
                          : 'text-[#14503c] dark:text-[#8fd3b6]'
                      }`}
                    >
                      {missingRosterCount}
                    </div>
                    <div className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5">
                      {missingRosterCount === 0 ? 'Đủ 100% sĩ số lớp' : 'Học sinh chưa có bài nộp'}
                    </div>
                  </div>

                  <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4">
                    <div className="text-xs text-[#546960] dark:text-[#98aea3]">
                      Điểm TB lớp ({scoreBasis === 'best' ? 'cao nhất' : 'gần nhất'})
                    </div>
                    <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#17231e] dark:text-[#e6eee9]">
                      {classAvgScore}
                    </div>
                    <div className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5 tabular-nums">
                      Cao nhất lớp: <strong className="font-mono">{classHighestScore}</strong>
                    </div>
                  </div>

                  <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4">
                    <div className="text-xs text-[#546960] dark:text-[#98aea3]">
                      Tỉ lệ đạt từ 5,0
                    </div>
                    <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#17231e] dark:text-[#e6eee9]">
                      {classPassRate}
                    </div>
                    <div className="text-[11px] text-[#546960] dark:text-[#98aea3] mt-0.5 tabular-nums">
                      Tính trên {submittedRosterRows.length} HS đã nộp
                    </div>
                  </div>
                </div>

                {/* Class Score Distribution & Per-Question Accuracy */}
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                  <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-3">
                    <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                      Phổ điểm lớp {selectedClassroom.name}
                    </h3>
                    <div className="space-y-2.5">
                      {classScoreDist.map((b) => (
                        <div
                          key={b.label}
                          className="grid grid-cols-[76px_1fr_44px] items-center gap-3 text-sm"
                        >
                          <span className="font-mono text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                            {b.label}
                          </span>
                          <div className="h-3.5 bg-[#eaf0ec] dark:bg-[#223029] rounded overflow-hidden">
                            <div
                              className="h-full bg-[#14503c] dark:bg-[#8fd3b6] rounded transition-[width] duration-200"
                              style={{
                                width: `${
                                  submittedRosterRows.length
                                    ? (b.count / submittedRosterRows.length) * 100
                                    : 0
                                }%`,
                              }}
                            />
                          </div>
                          <span className="font-mono text-xs font-semibold text-right tabular-nums text-[#17231e] dark:text-[#e6eee9]">
                            {b.count}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-3">
                    <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                      Tỉ lệ làm đúng từng câu của lớp (%)
                    </h3>
                    <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
                      {(activeExamParsed?.parsedQs || []).map((q, i) => {
                        const pct = submittedRosterRows.length
                          ? Math.round(
                              (submittedRosterRows.filter((r) => {
                                const ans = r.summary?.submission.answers?.[i] ?? '';
                                const [g, m] = gradeQuestionPart(q, q.a, ans);
                                return m > 0 && g === m;
                              }).length /
                                submittedRosterRows.length) *
                                100,
                            )
                          : 0;
                        return (
                          <div
                            key={i}
                            className="grid grid-cols-[76px_1fr_44px] items-center gap-3 text-sm"
                          >
                            <span className="text-xs font-medium text-[#546960] dark:text-[#98aea3] tabular-nums">
                              Câu {i + 1}
                            </span>
                            <div className="h-3.5 bg-[#eaf0ec] dark:bg-[#223029] rounded overflow-hidden">
                              <div
                                className="h-full bg-[#14503c] dark:bg-[#8fd3b6] rounded transition-[width] duration-200"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="font-mono text-xs font-semibold text-right tabular-nums text-[#17231e] dark:text-[#e6eee9]">
                              {pct}%
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Roster Table */}
                <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl overflow-hidden">
                  <div className="px-4 py-3.5 border-b border-[#dde6e1] dark:border-[#2a3a33] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="inline-flex p-0.5 rounded-lg bg-[#f1f5f3] dark:bg-[#121a17]">
                        {(
                          [
                            { id: 'all', label: `Tất cả (${rosterRows.length})` },
                            { id: 'submitted', label: `Đã nộp (${submittedRosterRows.length})` },
                            { id: 'missing', label: `Chưa làm (${missingRosterCount})` },
                          ] as Array<{ id: StatusFilter; label: string }>
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setStatusFilter(tab.id)}
                            className={`px-2.5 py-1.5 rounded-md text-xs font-semibold tabular-nums whitespace-nowrap transition-colors cursor-pointer ${
                              statusFilter === tab.id
                                ? 'bg-white dark:bg-[#1e2c26] text-[#14503c] dark:text-[#8fd3b6] shadow-xs'
                                : 'text-[#546960] dark:text-[#98aea3] hover:text-[#17231e] dark:hover:text-[#e6eee9]'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>

                      <select
                        aria-label="Sắp xếp danh sách học sinh"
                        value={sortMode}
                        onChange={(e) => setSortMode(e.target.value as SortMode)}
                        className="px-2.5 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs font-semibold text-[#17231e] dark:text-[#e6eee9] focus:outline-none focus:ring-2 focus:ring-[#14503c] cursor-pointer"
                      >
                        <option value="roster">Theo danh sách lớp</option>
                        <option value="score_desc">Điểm cao → thấp</option>
                        <option value="score_asc">Điểm thấp → cao</option>
                        <option value="attempts_desc">Số lần làm nhiều → ít</option>
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
                      <div className="relative flex-1 sm:w-56 sm:flex-initial">
                        <Search className="w-3.5 h-3.5 text-[#546960] dark:text-[#98aea3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={studentSearch}
                          onChange={(e) => setStudentSearch(e.target.value)}
                          placeholder="Tìm học sinh hoặc SĐT..."
                          aria-label="Tìm học sinh hoặc SĐT"
                          className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs text-[#17231e] dark:text-[#e6eee9] placeholder:text-[#788e84] focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
                        />
                      </div>

                      {submittedRosterRows.length > 0 && (
                        confirmResetClass ? (
                          <div className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-[#b42318]/40 bg-[#fef2f2] dark:bg-[#2b1414]">
                            <button
                              type="button"
                              disabled={resettingClass}
                              onClick={() => void handleResetWholeClassExam()}
                              className="text-xs font-bold text-[#b42318] dark:text-[#fda29b] hover:underline disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              {resettingClass
                                ? 'Đang xóa...'
                                : `Xác nhận xóa (${submittedRosterRows.length} HS)`}
                            </button>
                            <button
                              type="button"
                              disabled={resettingClass}
                              onClick={() => setConfirmResetClass(false)}
                              className="text-xs font-semibold text-[#546960] dark:text-[#98aea3] hover:underline cursor-pointer"
                            >
                              Hủy
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmResetClass(true)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#f5c2c0] dark:border-[#5b2523] text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef2f2] dark:hover:bg-[#2b1414] transition-colors whitespace-nowrap cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Cho cả lớp làm lại</span>
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  <div className="w-full overflow-x-auto">
                    <table className="w-full text-[13px] text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#dde6e1] dark:border-[#2a3a33] bg-[#f8faf9] dark:bg-[#131c18] text-xs font-semibold text-[#546960] dark:text-[#98aea3] whitespace-nowrap">
                          <th className="py-2.5 px-3 w-10 text-center">#</th>
                          <th className="py-2.5 px-3 min-w-[155px]">Học sinh</th>
                          <th className="py-2.5 px-2.5">Trạng thái</th>
                          <th className="py-2.5 px-2.5 text-center">Lần</th>
                          <th className="py-2.5 px-2.5 text-right">Cao nhất</th>
                          <th className="py-2.5 px-2.5 text-right">Gần nhất</th>
                          <th className="py-2.5 px-2.5">Nộp lúc</th>
                          <th className="py-2.5 px-3 text-right">Chi tiết</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#e5ede8] dark:divide-[#26352e]">
                        {loadingMembers || loadingExamSubs ? (
                          Array.from({ length: 4 }).map((_, idx) => (
                            <tr key={idx}>
                              <td colSpan={8} className="py-3 px-4">
                                <div className="h-4 w-full rounded bg-[#eaf0ec] dark:bg-[#223029] animate-pulse" />
                              </td>
                            </tr>
                          ))
                        ) : filteredRosterRows.length === 0 ? (
                          <tr>
                            <td
                              colSpan={8}
                              className="py-8 px-4 text-center text-xs text-[#546960] dark:text-[#98aea3]"
                            >
                              Không có học sinh nào khớp với bộ lọc hiện tại.
                            </td>
                          </tr>
                        ) : (
                          filteredRosterRows.map((row) => {
                            const hasSub = Boolean(row.summary);
                            return (
                              <tr
                                key={row.member.authKey}
                                onClick={() => {
                                  if (row.summary && activeExam) {
                                    setInspectModal({
                                      examCode: activeExam.code,
                                      studentUid: row.summary.submission.studentUid,
                                    });
                                  }
                                }}
                                className={`transition-colors ${
                                  hasSub
                                    ? 'hover:bg-[#f1f7f3] dark:hover:bg-[#1c2b24] cursor-pointer group'
                                    : 'bg-[#fcfdfc] dark:bg-[#141c19]/50'
                                }`}
                              >
                                <td className="py-2.5 px-3 text-center font-mono text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                                  {row.rosterIndex}
                                </td>
                                <td className="py-2.5 px-3 whitespace-nowrap">
                                  <div
                                    className={`font-semibold text-[#17231e] dark:text-[#e6eee9] ${
                                      hasSub
                                        ? 'group-hover:text-[#14503c] dark:group-hover:text-[#8fd3b6]'
                                        : ''
                                    }`}
                                  >
                                    {row.member.fullName}
                                  </div>
                                  <div className="text-[11px] font-mono text-[#546960] dark:text-[#98aea3]">
                                    {row.member.accountId}
                                  </div>
                                </td>
                                <td className="py-2.5 px-2.5 whitespace-nowrap">
                                  {hasSub ? (
                                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0f6b4b] dark:text-[#7ee0b8]">
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      <span>Đã nộp</span>
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-[#b45309] dark:text-[#fbbf24]">
                                      <Clock className="w-3.5 h-3.5" />
                                      <span>Chưa làm</span>
                                    </span>
                                  )}
                                </td>
                                <td className="py-2.5 px-2.5 text-center font-mono text-xs font-semibold tabular-nums text-[#17231e] dark:text-[#e6eee9] whitespace-nowrap">
                                  {row.summary ? row.summary.attemptCount : '–'}
                                </td>
                                <td className="py-2.5 px-2.5 text-right font-mono font-bold tabular-nums text-[#14503c] dark:text-[#8fd3b6] whitespace-nowrap">
                                  {row.summary ? row.summary.bestScore.toFixed(2) : '–'}
                                </td>
                                <td className="py-2.5 px-2.5 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                                  {row.summary ? (
                                    <div className="inline-flex flex-col items-end">
                                      <span className="font-semibold text-[#17231e] dark:text-[#e6eee9]">
                                        {row.summary.latestScore.toFixed(2)}
                                      </span>
                                      {row.summary.deltaFromFirst !== null && (
                                        <span
                                          className={`text-[10px] font-bold ${
                                            row.summary.deltaFromFirst > 0
                                              ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                                              : row.summary.deltaFromFirst < 0
                                                ? 'text-[#b42318] dark:text-[#fda29b]'
                                                : 'text-[#546960] dark:text-[#98aea3]'
                                          }`}
                                        >
                                          {row.summary.deltaFromFirst > 0
                                            ? `+${row.summary.deltaFromFirst.toFixed(2)}`
                                            : row.summary.deltaFromFirst.toFixed(2)}{' '}
                                          so với L1
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-[#546960] dark:text-[#98aea3]">–</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-2.5 font-mono text-xs text-[#546960] dark:text-[#98aea3] tabular-nums whitespace-nowrap">
                                  {row.summary?.latestSubmittedMs ? (() => {
                                    const dt = new Date(row.summary.latestSubmittedMs);
                                    return (
                                      <div className="leading-tight">
                                        <div>{dt.toLocaleDateString('vi-VN')}</div>
                                        <div className="text-[11px] text-[#788e84] dark:text-[#7c9489]">
                                          {dt.toLocaleTimeString('vi-VN', {
                                            hour: '2-digit',
                                            minute: '2-digit',
                                          })}
                                        </div>
                                      </div>
                                    );
                                  })() : (
                                    '–'
                                  )}
                                </td>
                                <td
                                  className="py-2.5 px-3 text-right whitespace-nowrap"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {row.summary && activeExam ? (
                                    <div className="inline-flex items-center justify-end gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setInspectModal({
                                            examCode: activeExam.code,
                                            studentUid: row.summary!.submission.studentUid,
                                          })
                                        }
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#cdd9d2] dark:border-[#34463d] text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] hover:bg-[#edf6f1] dark:hover:bg-[#163026] transition-colors whitespace-nowrap cursor-pointer"
                                      >
                                        <Eye className="w-3.5 h-3.5" />
                                        <span>Xem bài</span>
                                      </button>
                                      {confirmResetUid === row.summary.submission.studentUid ? (
                                        <span className="inline-flex items-center gap-1.5">
                                          <button
                                            type="button"
                                            onClick={() =>
                                              void handleResetClassStudent(
                                                activeExam.code,
                                                row.summary!.submission.studentUid,
                                                row.member.fullName,
                                              )
                                            }
                                            className="text-xs font-bold text-[#b42318] dark:text-[#fda29b] hover:underline cursor-pointer"
                                          >
                                            Xác nhận
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setConfirmResetUid(null)}
                                            className="text-xs text-[#546960] dark:text-[#98aea3] hover:underline cursor-pointer"
                                          >
                                            Hủy
                                          </button>
                                        </span>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setConfirmResetUid(row.summary!.submission.studentUid)
                                          }
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#f5c2c0] dark:border-[#5b2523] text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:bg-[#fef2f2] dark:hover:bg-[#2b1414] transition-colors whitespace-nowrap cursor-pointer"
                                        >
                                          <RotateCcw className="w-3.5 h-3.5" />
                                          <span>Làm lại</span>
                                        </button>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-xs text-[#788e84] dark:text-[#6f857b]">–</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )
          ) : (
            /* ==================== SUB-VIEW 2: MULTI-EXAM CLASS GRADEBOOK ==================== */
            assignedExams.length === 0 ? (
              <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center space-y-2">
                <p className="text-sm font-semibold text-[#17231e] dark:text-[#e6eee9]">
                  Lớp {selectedClassroom.name} chưa được giao đề thi nào
                </p>
                <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                  Hãy vào tab <strong>Lớp học</strong>, tích chọn các đề thi giao cho lớp này để xem sổ điểm tổng hợp nhiều đề cùng lúc.
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {/* Gradebook KPI Strip */}
                <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
                  <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4">
                    <div className="text-xs text-[#546960] dark:text-[#98aea3]">Sĩ số lớp</div>
                    <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#17231e] dark:text-[#e6eee9]">
                      {members.length}
                    </div>
                  </div>
                  <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4">
                    <div className="text-xs text-[#546960] dark:text-[#98aea3]">Số đề đã giao</div>
                    <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#17231e] dark:text-[#e6eee9]">
                      {assignedExams.length}
                    </div>
                  </div>
                  <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4">
                    <div className="text-xs text-[#546960] dark:text-[#98aea3]">
                      Tỉ lệ hoàn thành chung
                    </div>
                    <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#14503c] dark:text-[#8fd3b6]">
                      {gradebookData.overallCompletionPct}%
                    </div>
                  </div>
                  <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4">
                    <div className="text-xs text-[#546960] dark:text-[#98aea3]">
                      Điểm TB toàn sổ ({scoreBasis === 'best' ? 'cao nhất' : 'gần nhất'})
                    </div>
                    <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#17231e] dark:text-[#e6eee9]">
                      {gradebookData.overallAvg}
                    </div>
                  </div>
                </div>

                {/* Gradebook Matrix Table */}
                <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl overflow-hidden">
                  <div className="px-4 py-3.5 border-b border-[#dde6e1] dark:border-[#2a3a33] flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-[#17231e] dark:text-[#e6eee9]">
                        Sổ điểm tổng hợp lớp {selectedClassroom.name}
                      </h3>
                      <p className="text-xs text-[#546960] dark:text-[#98aea3]">
                        Bấm vào từng ô điểm để mở chi tiết bài làm và lịch sử các lần nộp của học sinh
                      </p>
                    </div>
                    <div className="relative w-full sm:w-60">
                      <Search className="w-3.5 h-3.5 text-[#546960] dark:text-[#98aea3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={studentSearch}
                        onChange={(e) => setStudentSearch(e.target.value)}
                        placeholder="Tìm học sinh..."
                        aria-label="Tìm học sinh trong sổ điểm"
                        className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-xs text-[#17231e] dark:text-[#e6eee9] placeholder:text-[#788e84] focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
                      />
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#dde6e1] dark:border-[#2a3a33] bg-[#f8faf9] dark:bg-[#131c18] font-semibold text-[#546960] dark:text-[#98aea3]">
                          <th className="py-3 px-3 w-10 sticky left-0 bg-[#f8faf9] dark:bg-[#131c18] z-10">
                            #
                          </th>
                          <th className="py-3 px-3 min-w-[170px] sticky left-10 bg-[#f8faf9] dark:bg-[#131c18] z-10 border-r border-[#dde6e1] dark:border-[#2a3a33]">
                            Học sinh
                          </th>
                          {assignedExams.map((ex) => (
                            <th
                              key={ex.code}
                              title={`${ex.name} (${ex.code})`}
                              className="py-3 px-3 text-center min-w-[105px] max-w-[140px]"
                            >
                              <div className="truncate text-[#17231e] dark:text-[#e6eee9] font-bold">
                                {ex.name}
                              </div>
                              <div className="font-mono text-[10px] font-normal text-[#546960] dark:text-[#98aea3] mt-0.5 tabular-nums">
                                {ex.code} · {gradebookData.examAverages[ex.code]?.submitted ?? 0}/
                                {members.length}
                              </div>
                            </th>
                          ))}
                          <th className="py-3 px-3 text-right whitespace-nowrap border-l border-[#dde6e1] dark:border-[#2a3a33]">
                            Hoàn thành
                          </th>
                          <th className="py-3 px-3 text-right whitespace-nowrap">Điểm TB</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#e5ede8] dark:divide-[#26352e]">
                        {loadingGradebook ? (
                          Array.from({ length: 4 }).map((_, idx) => (
                            <tr key={idx}>
                              <td colSpan={assignedExams.length + 4} className="py-3 px-4">
                                <div className="h-4 w-full rounded bg-[#eaf0ec] dark:bg-[#223029] animate-pulse" />
                              </td>
                            </tr>
                          ))
                        ) : (
                          filteredGradebookRows.map((row) => (
                            <tr
                              key={row.member.authKey}
                              className="hover:bg-[#f7faf8] dark:hover:bg-[#1a2520] transition-colors"
                            >
                              <td className="py-2.5 px-3 font-mono text-[#546960] dark:text-[#98aea3] tabular-nums sticky left-0 bg-white dark:bg-[#18221e]">
                                {row.rosterIndex}
                              </td>
                              <td className="py-2.5 px-3 sticky left-10 bg-white dark:bg-[#18221e] border-r border-[#e5ede8] dark:border-[#26352e]">
                                <div className="font-semibold text-[#17231e] dark:text-[#e6eee9] truncate max-w-[190px]">
                                  {row.member.fullName}
                                </div>
                                <div className="font-mono text-[10px] text-[#546960] dark:text-[#98aea3] truncate max-w-[190px]">
                                  {row.member.accountId}
                                </div>
                              </td>
                              {assignedExams.map((ex) => {
                                const cell = row.cells[ex.code];
                                if (!cell) {
                                  return (
                                    <td
                                      key={ex.code}
                                      className="py-2.5 px-3 text-center font-mono text-[#94a79e] dark:text-[#556960]"
                                    >
                                      –
                                    </td>
                                  );
                                }
                                const val = scoreBasis === 'best' ? cell.bestScore : cell.latestScore;
                                const tone =
                                  val >= 8
                                    ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                                    : val >= 5
                                      ? 'text-[#17231e] dark:text-[#e6eee9]'
                                      : 'text-[#b42318] dark:text-[#fda29b]';
                                return (
                                  <td key={ex.code} className="py-2 px-2 text-center">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setInspectModal({
                                          examCode: ex.code,
                                          studentUid: cell.submission.studentUid,
                                        })
                                      }
                                      title={`Bấm để xem bài làm của ${row.member.fullName} — ${ex.name} (${cell.attemptCount} lần)`}
                                      className={`inline-flex items-baseline gap-1 px-2 py-1 rounded-md hover:bg-[#edf5f0] dark:hover:bg-[#1e3128] font-mono font-bold tabular-nums transition-colors cursor-pointer ${tone}`}
                                    >
                                      <span>{val.toFixed(2)}</span>
                                      {cell.attemptCount > 1 && (
                                        <span className="text-[10px] font-medium text-[#546960] dark:text-[#98aea3]">
                                          ×{cell.attemptCount}
                                        </span>
                                      )}
                                    </button>
                                  </td>
                                );
                              })}
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#546960] dark:text-[#98aea3] border-l border-[#e5ede8] dark:border-[#26352e]">
                                {row.completedCount}/{assignedExams.length}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-[#14503c] dark:text-[#8fd3b6]">
                                {row.avgScore !== null ? row.avgScore.toFixed(2) : '–'}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                      {!loadingGradebook && filteredGradebookRows.length > 0 && (
                        <tfoot>
                          <tr className="border-t-2 border-[#cdd9d2] dark:border-[#34463d] bg-[#f8faf9] dark:bg-[#131c18] font-bold">
                            <td
                              colSpan={2}
                              className="py-2.5 px-3 text-[#17231e] dark:text-[#e6eee9] sticky left-0 bg-[#f8faf9] dark:bg-[#131c18] border-r border-[#dde6e1] dark:border-[#2a3a33]"
                            >
                              Trung bình từng đề
                            </td>
                            {assignedExams.map((ex) => (
                              <td
                                key={ex.code}
                                className="py-2.5 px-3 text-center font-mono tabular-nums text-[#14503c] dark:text-[#8fd3b6]"
                              >
                                {gradebookData.examAverages[ex.code]?.avg ?? '–'}
                              </td>
                            ))}
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#546960] dark:text-[#98aea3] border-l border-[#dde6e1] dark:border-[#2a3a33]">
                              {gradebookData.overallCompletionPct}%
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#14503c] dark:text-[#8fd3b6]">
                              {gradebookData.overallAvg}
                            </td>
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>
                </div>
              </div>
            )
          )}
        </section>
      )}

      {/* Submission Detail Inspection Modal */}
      {inspectModal && modalPayload && (
        <StudentSubmissionDetailModal
          exam={modalPayload.exam}
          parsedQs={modalPayload.parsedQs}
          answerKeys={modalPayload.answerKeys}
          rows={modalPayload.rows}
          selectedStudentUid={inspectModal.studentUid}
          onSelectStudentUid={(uid) =>
            setInspectModal((prev) => (prev ? { ...prev, studentUid: uid } : null))
          }
          onDeleteSubmission={(row) =>
            handleResetClassStudent(modalPayload.exam.code, row.studentUid, row.studentName)
          }
          onDeleteAttempt={(row, attemptNumber) =>
            handleDeleteClassMemberAttempt(modalPayload.exam.code, row, attemptNumber)
          }
          onClose={() => setInspectModal(null)}
        />
      )}
    </div>
  );
}
