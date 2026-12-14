import { useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw, Trash2 } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { ExamKeyRecord, SubmissionRecord } from '../types/exam';
import {
  deleteSubmission,
  formatFirestoreErrorForUser,
  listExamSubmissions,
} from '../lib/firebase';
import { calculateExamScore, gradeQuestionPart, parseLatexExam } from '../lib/mathParser';
import { triggerFileDownload } from '../lib/webExport';

interface StatsTabProps {
  user: User | null;
  cloudExams: ExamKeyRecord[];
  initialSelectedCode?: string;
  onSignIn: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function StatsTab({
  user,
  cloudExams,
  initialSelectedCode,
  onSignIn,
  onNotify,
}: StatsTabProps) {
  const ownExams = useMemo(
    () => (user ? cloudExams.filter((e) => e.ownerId === user.uid) : []),
    [cloudExams, user],
  );
  const [selectedCode, setSelectedCode] = useState<string>(
    initialSelectedCode || ownExams[0]?.code || '',
  );
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [confirmDeleteUid, setConfirmDeleteUid] = useState<string | null>(null);

  useEffect(() => {
    if (initialSelectedCode && ownExams.some((e) => e.code === initialSelectedCode)) {
      setSelectedCode(initialSelectedCode);
    }
  }, [initialSelectedCode, ownExams]);

  useEffect(() => {
    if (ownExams.length === 0) {
      setSelectedCode('');
      setSubmissions([]);
    } else if (!selectedCode || !ownExams.some((e) => e.code === selectedCode)) {
      setSelectedCode(ownExams[0].code);
    }
  }, [ownExams, selectedCode]);

  const activeExam = useMemo(
    () => ownExams.find((e) => e.code === selectedCode) || ownExams[0] || null,
    [ownExams, selectedCode],
  );

  const loadSubs = async (code: string) => {
    if (!user || !code) return;
    setLoading(true);
    try {
      const list = await listExamSubmissions(code);
      setSubmissions(list);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không tải được danh sách bài nộp.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (user && activeExam?.code) {
      loadSubs(activeExam.code);
    } else {
      setSubmissions([]);
    }
  }, [user?.uid, activeExam?.code]);

  const parsedQs = useMemo(
    () => (activeExam ? parseLatexExam(activeExam.src) : []),
    [activeExam],
  );
  const answerKeys = useMemo(() => parsedQs.map((q) => q.a), [parsedQs]);

  const gradedRows = useMemo(() => {
    return submissions
      .map((sub) => ({
        ...sub,
        score: calculateExamScore(parsedQs, answerKeys, sub.answers || []),
      }))
      .sort((a, b) => b.score - a.score);
  }, [submissions, parsedQs, answerKeys]);

  const totalCount = gradedRows.length;
  const avgScore = totalCount
    ? (gradedRows.reduce((acc, r) => acc + r.score, 0) / totalCount).toFixed(2)
    : '–';
  const maxScore = totalCount ? gradedRows[0].score.toFixed(2) : '–';
  const passRate = totalCount
    ? `${Math.round((gradedRows.filter((r) => r.score >= 5).length / totalCount) * 100)}%`
    : '–';

  const scoreDist = useMemo(() => {
    const buckets: Array<[string, number, number]> = [
      ['0 – 3,5', 0, 3.5],
      ['3,5 – 5', 3.5, 5],
      ['5 – 6,5', 5, 6.5],
      ['6,5 – 8', 6.5, 8],
      ['8 – 10', 8, 10.1],
    ];
    return buckets.map(([label, lo, hi]) => ({
      label,
      count: gradedRows.filter((r) => r.score >= lo && r.score < hi).length,
    }));
  }, [gradedRows]);

  const handleExportCsv = () => {
    if (!activeExam) return;
    const csvCell = (val: unknown) =>
      `"${String(val ?? '')
        .replace(/^[=+\-@]/, "'$&")
        .replace(/"/g, '""')}"`;
    const header = '\ufeffHọ tên,Lớp,Điểm,Nộp lúc\n';
    const body = gradedRows
      .map((r) => {
        const dt = r.submittedAt?.toDate ? r.submittedAt.toDate().toLocaleString('vi-VN') : '';
        return [r.studentName, r.studentClass, r.score, dt].map(csvCell).join(',');
      })
      .join('\n');
    triggerFileDownload(`ket-qua-${activeExam.code}.csv`, header + body, 'text/csv;charset=utf-8');
    onNotify(`Đã tải file kết quả ket-qua-${activeExam.code}.csv`);
  };

  if (!user) {
    return (
      <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center space-y-4">
        <h2 className="text-lg font-bold">Thống kê kết quả làm bài</h2>
        <p className="text-sm text-[#546960] dark:text-[#98aea3] max-w-md mx-auto">
          Đăng nhập Google để xem bài nộp, phổ điểm và xuất bảng điểm CSV từ các link thi trực tuyến.
        </p>
        <button
          type="button"
          onClick={onSignIn}
          className="px-5 py-2.5 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] transition-colors"
        >
          Đăng nhập Google
        </button>
      </div>
    );
  }

  if (!activeExam) {
    return (
      <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-8 text-center text-sm text-[#546960] dark:text-[#98aea3]">
        Chưa có kỳ thi nào được lưu trực tuyến. Hãy tạo kỳ thi ở tab Thông tin đề hoặc Xuất link web.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Chọn kỳ thi"
            value={activeExam.code}
            onChange={(e) => setSelectedCode(e.target.value)}
            className="px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-sm font-medium focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
          >
            {ownExams.map((ex) => (
              <option key={ex.code} value={ex.code}>
                {ex.name} ({ex.code})
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={loading}
            onClick={() => loadSubs(activeExam.code)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] text-sm font-semibold hover:border-[#14503c] dark:hover:border-[#8fd3b6] transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>Làm mới</span>
          </button>
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#14503c] text-white text-sm font-semibold hover:bg-[#0f3f2f] transition-colors"
        >
          <Download className="w-4 h-4" />
          <span>Tải bảng điểm CSV</span>
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Số bài đã nộp', value: String(totalCount) },
          { label: 'Điểm trung bình', value: avgScore },
          { label: 'Điểm cao nhất', value: maxScore },
          { label: 'Tỉ lệ đạt từ 5,0', value: passRate },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-4"
          >
            <div className="text-xs text-[#546960] dark:text-[#98aea3]">{kpi.label}</div>
            <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-[#17231e] dark:text-[#e6eee9]">
              {kpi.value}
            </div>
          </div>
        ))}
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-3">
          <h3 className="text-base font-bold">Phổ điểm</h3>
          <div className="space-y-2.5">
            {scoreDist.map((b) => (
              <div key={b.label} className="grid grid-cols-[76px_1fr_44px] items-center gap-3 text-sm">
                <span className="font-mono text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                  {b.label}
                </span>
                <div className="h-3.5 bg-[#eaf0ec] dark:bg-[#223029] rounded overflow-hidden">
                  <div
                    className="h-full bg-[#14503c] dark:bg-[#8fd3b6] rounded"
                    style={{ width: `${totalCount ? (b.count / totalCount) * 100 : 0}%` }}
                  />
                </div>
                <span className="font-mono text-xs font-semibold text-right tabular-nums">
                  {b.count}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-3">
          <h3 className="text-base font-bold">Tỉ lệ đạt trọn điểm từng câu (%)</h3>
          <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
            {parsedQs.map((q, i) => {
              const pct = totalCount
                ? Math.round(
                    (gradedRows.filter((r) => {
                      const [g, m] = gradeQuestionPart(q, q.a, r.answers?.[i] ?? '');
                      return m > 0 && g === m;
                    }).length /
                      totalCount) *
                      100,
                  )
                : 0;
              return (
                <div key={i} className="grid grid-cols-[76px_1fr_44px] items-center gap-3 text-sm">
                  <span className="text-xs font-medium text-[#546960] dark:text-[#98aea3] tabular-nums">
                    Câu {i + 1}
                  </span>
                  <div className="h-3.5 bg-[#eaf0ec] dark:bg-[#223029] rounded overflow-hidden">
                    <div
                      className="h-full bg-[#14503c] dark:bg-[#8fd3b6] rounded"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="font-mono text-xs font-semibold text-right tabular-nums">
                    {pct}%
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Submissions Table */}
      <div className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left border-collapse">
            <thead>
              <tr className="border-b border-[#dde6e1] dark:border-[#2a3a33] bg-[#f8faf9] dark:bg-[#131c18] text-xs font-semibold text-[#546960] dark:text-[#98aea3]">
                <th className="py-3 px-4">Họ và tên</th>
                <th className="py-3 px-4">Lớp</th>
                <th className="py-3 px-4">Điểm</th>
                <th className="py-3 px-4">Nộp lúc</th>
                <th className="py-3 px-4 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e5ede8] dark:divide-[#26352e]">
              {gradedRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 px-4 text-center text-[#546960] dark:text-[#98aea3]">
                    Chưa có học sinh nào nộp bài cho kỳ thi này.
                  </td>
                </tr>
              ) : (
                gradedRows.map((row) => (
                  <tr key={row.studentUid}>
                    <td className="py-3 px-4 font-medium">{row.studentName}</td>
                    <td className="py-3 px-4 text-[#546960] dark:text-[#98aea3]">
                      {row.studentClass || '–'}
                    </td>
                    <td className="py-3 px-4 font-mono font-bold tabular-nums text-[#14503c] dark:text-[#8fd3b6]">
                      {row.score.toFixed(2)}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#546960] dark:text-[#98aea3] tabular-nums">
                      {row.submittedAt?.toDate
                        ? row.submittedAt.toDate().toLocaleString('vi-VN')
                        : 'Vừa nộp'}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {confirmDeleteUid === row.studentUid ? (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await deleteSubmission(activeExam.code, row.studentUid);
                              setConfirmDeleteUid(null);
                              onNotify(`Đã xóa bài nộp của ${row.studentName}.`);
                              loadSubs(activeExam.code);
                            } catch (err) {
                              onNotify(formatFirestoreErrorForUser(err, 'Không xóa được bài nộp.'));
                            }
                          }}
                          className="text-xs font-semibold text-[#b42318] dark:text-[#fda29b] hover:underline"
                        >
                          Xác nhận xóa
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteUid(row.studentUid)}
                          className="inline-flex items-center text-[#7a312c] dark:text-[#f09b95] hover:opacity-80"
                          aria-label={`Xóa bài nộp của ${row.studentName}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
