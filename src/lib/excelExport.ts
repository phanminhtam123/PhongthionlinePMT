import * as XLSX from 'xlsx';
import type { ExamRoomAssignmentRecord, ExamRoomRecord } from '../types/exam';
import { slugifyFilename } from './webExport';

export interface RoomExportClassSummaryRow {
  classCode: string;
  className: string;
  totalStudents: number;
  submittedCount: number;
  inProgressCount: number;
  notStartedCount: number;
  averageScore: number | null;
  maxScore: number | null;
  minScore: number | null;
  passCount: number;
}

export interface RoomExportExamSummaryRow {
  examCode: string;
  examName: string;
  assignedCount: number;
  submittedCount: number;
  averageScore: number | null;
  maxScore: number | null;
  minScore: number | null;
  passCount: number;
}

function formatDateTimeCell(ms: number): string {
  if (!ms || ms <= 0) return '—';
  try {
    return new Date(ms).toLocaleString('vi-VN', {
      hour12: false,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '—';
  }
}

function statusLabel(status: ExamRoomAssignmentRecord['status']): string {
  if (status === 'submitted') return 'Đã nộp bài';
  if (status === 'in_progress') return 'Đang làm bài';
  return 'Chưa vào thi';
}

export function exportExamRoomResultsToExcel(params: {
  room: ExamRoomRecord;
  assignments: ExamRoomAssignmentRecord[];
  classSummaryRows: RoomExportClassSummaryRow[];
  examSummaryRows: RoomExportExamSummaryRow[];
}): string {
  const { room, assignments, classSummaryRows, examSummaryRows } = params;
  const wb = XLSX.utils.book_new();

  // Sheet 1: Bảng điểm tổng hợp thí sinh
  const summaryTitleRows: Array<Array<string | number>> = [
    [`KẾT QUẢ PHÒNG THI: ${room.title.toUpperCase()}`],
    [
      `Mã phòng: ${room.roomCode}`,
      `Môn: ${room.subject || 'Toán học'}`,
      `Đơn vị: ${room.school || '—'}`,
      `Thời gian làm bài: ${room.durationMinutes > 0 ? `${room.durationMinutes} phút` : 'Không giới hạn'}`,
    ],
    [`Ngày xuất báo cáo: ${new Date().toLocaleString('vi-VN', { hour12: false })}`],
    [],
    [
      'STT',
      'Họ và tên thí sinh',
      'Tài khoản / Định danh',
      'Lớp',
      'Mã lớp',
      'Mã đề nhận',
      'Tên đề nhận',
      'Trạng thái',
      'Số lần làm',
      'Điểm (/10)',
      'Số vi phạm',
      'Chụp màn hình',
      'Giám sát thi',
      'Thời điểm bắt đầu',
      'Thời điểm nộp bài',
    ],
  ];

  const sortedAssignments = [...assignments].sort((a, b) => {
    const clsCmp = (a.className || '').localeCompare(b.className || '', 'vi');
    if (clsCmp !== 0) return clsCmp;
    return (a.studentName || '').localeCompare(b.studentName || '', 'vi');
  });

  const studentRows = sortedAssignments.map((item, idx) => {
    const vCount = item.violationCount ?? 0;
    const sCount = item.screenshotAttempts ?? 0;
    const monitorNote = item.autoSubmittedViolation
      ? 'Tự thu bài (vượt ngưỡng vi phạm)'
      : vCount > 0 || sCount > 0
        ? 'Có cảnh báo vi phạm'
        : item.status === 'submitted'
          ? 'Bình thường'
          : '—';

    return [
      idx + 1,
      item.studentName || 'Học sinh',
      item.accountId || item.participantKey.slice(0, 12),
      item.className || (item.classCode ? `Lớp ${item.classCode}` : 'Thí sinh tự do'),
      item.classCode || '—',
      item.assignedExamCode,
      item.assignedExamName || `Đề ${item.assignedExamCode}`,
      statusLabel(item.status),
      item.attemptCount || 0,
      typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : '',
      vCount,
      sCount,
      monitorNote,
      formatDateTimeCell(item.startedAtMs),
      formatDateTimeCell(item.submittedAtMs),
    ];
  });

  const ws1 = XLSX.utils.aoa_to_sheet([...summaryTitleRows, ...studentRows]);
  ws1['!cols'] = [
    { wch: 6 },
    { wch: 26 },
    { wch: 22 },
    { wch: 18 },
    { wch: 10 },
    { wch: 14 },
    { wch: 28 },
    { wch: 15 },
    { wch: 11 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 28 },
    { wch: 20 },
    { wch: 20 },
  ];
  XLSX.utils.book_append_sheet(wb, ws1, 'Bang diem tong hop');

  // Sheet 2: Thống kê theo lớp
  const classSheetRows: Array<Array<string | number>> = [
    [`THỐNG KÊ THEO LỚP — PHÒNG THI ${room.roomCode}`],
    [],
    [
      'STT',
      'Mã lớp',
      'Tên lớp',
      'Sĩ số thí sinh',
      'Đã nộp',
      'Đang làm',
      'Chưa vào',
      'Tỉ lệ nộp (%)',
      'Điểm trung bình',
      'Điểm cao nhất',
      'Điểm thấp nhất',
      'Số bài ≥ 5.0',
      'Tỉ lệ ≥ 5.0 (%)',
    ],
    ...classSummaryRows.map((c, idx) => {
      const submitRate =
        c.totalStudents > 0 ? Math.round((c.submittedCount / c.totalStudents) * 1000) / 10 : 0;
      const passRate =
        c.submittedCount > 0 ? Math.round((c.passCount / c.submittedCount) * 1000) / 10 : 0;
      return [
        idx + 1,
        c.classCode || '—',
        c.className,
        c.totalStudents,
        c.submittedCount,
        c.inProgressCount,
        c.notStartedCount,
        submitRate,
        c.averageScore !== null ? Math.round(c.averageScore * 100) / 100 : '',
        c.maxScore !== null ? Math.round(c.maxScore * 100) / 100 : '',
        c.minScore !== null ? Math.round(c.minScore * 100) / 100 : '',
        c.passCount,
        passRate,
      ];
    }),
  ];

  const ws2 = XLSX.utils.aoa_to_sheet(classSheetRows);
  ws2['!cols'] = [
    { wch: 6 },
    { wch: 11 },
    { wch: 24 },
    { wch: 14 },
    { wch: 10 },
    { wch: 10 },
    { wch: 10 },
    { wch: 13 },
    { wch: 16 },
    { wch: 15 },
    { wch: 15 },
    { wch: 13 },
    { wch: 15 },
  ];
  XLSX.utils.book_append_sheet(wb, ws2, 'Thong ke theo lop');

  // Sheet 3: Phân tích theo đề trong cụm
  const examSheetRows: Array<Array<string | number>> = [
    [`PHÂN TÍCH THEO CỤM ĐỀ — PHÒNG THI ${room.roomCode}`],
    [],
    [
      'STT',
      'Mã đề',
      'Tên đề thi',
      'Số thí sinh nhận đề',
      'Số bài đã nộp',
      'Điểm trung bình',
      'Điểm cao nhất',
      'Điểm thấp nhất',
      'Số bài ≥ 5.0',
      'Tỉ lệ ≥ 5.0 (%)',
    ],
    ...examSummaryRows.map((ex, idx) => {
      const passRate =
        ex.submittedCount > 0 ? Math.round((ex.passCount / ex.submittedCount) * 1000) / 10 : 0;
      return [
        idx + 1,
        ex.examCode,
        ex.examName,
        ex.assignedCount,
        ex.submittedCount,
        ex.averageScore !== null ? Math.round(ex.averageScore * 100) / 100 : '',
        ex.maxScore !== null ? Math.round(ex.maxScore * 100) / 100 : '',
        ex.minScore !== null ? Math.round(ex.minScore * 100) / 100 : '',
        ex.passCount,
        passRate,
      ];
    }),
  ];

  const ws3 = XLSX.utils.aoa_to_sheet(examSheetRows);
  ws3['!cols'] = [
    { wch: 6 },
    { wch: 14 },
    { wch: 32 },
    { wch: 19 },
    { wch: 15 },
    { wch: 16 },
    { wch: 15 },
    { wch: 15 },
    { wch: 13 },
    { wch: 15 },
  ];
  XLSX.utils.book_append_sheet(wb, ws3, 'Phan tich cum de');

  const safeSlug = slugifyFilename(room.title || room.roomCode) || room.roomCode.toLowerCase();
  const filename = `phong-thi-${room.roomCode}-${safeSlug}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}
