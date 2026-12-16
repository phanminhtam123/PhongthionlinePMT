import type { Timestamp } from 'firebase/firestore';

export type QuestionType = 'mc' | 'tf' | 'sa' | 'tl';

export interface ExamResultOptions {
  /** Hiển thị tổng điểm (/10) sau khi nộp bài */
  showScore: boolean;
  /** Hiển thị trạng thái đúng / sai của từng câu */
  showCorrectWrong: boolean;
  /** Hiển thị đáp án đúng của từng câu */
  showAnswerKey: boolean;
  /** Hiển thị lời giải chi tiết (\loigiai{...}) */
  showSolutions: boolean;
  /** Chỉ hiển thị kết quả khi học sinh đã đăng nhập (Google hoặc Mã lớp) */
  requireLoginForResults: boolean;
}

export type ExamResultPreset =
  | 'hidden'
  | 'score_only'
  | 'correct_wrong'
  | 'answer_key'
  | 'full_solution';

export const DEFAULT_EXAM_RESULT_OPTIONS: ExamResultOptions = {
  showScore: true,
  showCorrectWrong: true,
  showAnswerKey: true,
  showSolutions: true,
  requireLoginForResults: true,
};

export function hasAnyStudentResult(opts: ExamResultOptions): boolean {
  return Boolean(
    opts.showScore || opts.showCorrectWrong || opts.showAnswerKey || opts.showSolutions,
  );
}

export function resolveExamResultOptions(
  source?: { show?: boolean; resultOptions?: Partial<ExamResultOptions> | null } | null,
  config?: { defaultRequireLogin?: boolean },
): ExamResultOptions {
  const defaultRequireLogin = config?.defaultRequireLogin ?? true;
  if (source?.resultOptions && typeof source.resultOptions === 'object') {
    const raw = source.resultOptions;
    return {
      showScore: Boolean(raw.showScore),
      showCorrectWrong: Boolean(raw.showCorrectWrong),
      showAnswerKey: Boolean(raw.showAnswerKey),
      showSolutions: Boolean(raw.showSolutions),
      requireLoginForResults:
        typeof raw.requireLoginForResults === 'boolean'
          ? raw.requireLoginForResults
          : defaultRequireLogin,
    };
  }
  const legacyShow = Boolean(source?.show);
  if (!legacyShow) {
    return {
      showScore: false,
      showCorrectWrong: false,
      showAnswerKey: false,
      showSolutions: false,
      requireLoginForResults: defaultRequireLogin,
    };
  }
  return {
    showScore: true,
    showCorrectWrong: true,
    showAnswerKey: true,
    showSolutions: false,
    requireLoginForResults: defaultRequireLogin,
  };
}

export function getPresetResultOptions(
  preset: ExamResultPreset,
  requireLoginForResults = true,
): ExamResultOptions {
  switch (preset) {
    case 'hidden':
      return {
        showScore: false,
        showCorrectWrong: false,
        showAnswerKey: false,
        showSolutions: false,
        requireLoginForResults,
      };
    case 'score_only':
      return {
        showScore: true,
        showCorrectWrong: false,
        showAnswerKey: false,
        showSolutions: false,
        requireLoginForResults,
      };
    case 'correct_wrong':
      return {
        showScore: true,
        showCorrectWrong: true,
        showAnswerKey: false,
        showSolutions: false,
        requireLoginForResults,
      };
    case 'answer_key':
      return {
        showScore: true,
        showCorrectWrong: true,
        showAnswerKey: true,
        showSolutions: false,
        requireLoginForResults,
      };
    case 'full_solution':
      return {
        showScore: true,
        showCorrectWrong: true,
        showAnswerKey: true,
        showSolutions: true,
        requireLoginForResults,
      };
  }
}

export function detectResultPreset(opts: ExamResultOptions): ExamResultPreset | 'custom' {
  if (!hasAnyStudentResult(opts)) return 'hidden';
  if (opts.showScore && !opts.showCorrectWrong && !opts.showAnswerKey && !opts.showSolutions) {
    return 'score_only';
  }
  if (opts.showScore && opts.showCorrectWrong && !opts.showAnswerKey && !opts.showSolutions) {
    return 'correct_wrong';
  }
  if (opts.showScore && opts.showCorrectWrong && opts.showAnswerKey && !opts.showSolutions) {
    return 'answer_key';
  }
  if (opts.showScore && opts.showCorrectWrong && opts.showAnswerKey && opts.showSolutions) {
    return 'full_solution';
  }
  return 'custom';
}

export function describeExamResultOptions(opts: ExamResultOptions): string {
  if (!hasAnyStudentResult(opts)) {
    return 'Ẩn kết quả (giáo viên công bố sau)';
  }
  const parts: string[] = [];
  if (opts.showScore) parts.push('Điểm');
  if (opts.showCorrectWrong) parts.push('Đúng/sai');
  if (opts.showAnswerKey) parts.push('Đáp án');
  if (opts.showSolutions) parts.push('Lời giải');
  const label =
    parts.length === 1 && opts.showScore ? 'Chỉ biết điểm' : parts.join(' + ');
  return opts.requireLoginForResults ? `${label} (khi đã đăng nhập)` : label;
}

export interface ExamShuffleConfig {
  /** Tự động trộn đề riêng cho từng học sinh khi mở bài thi online / HTML */
  enabled: boolean;
  /** Trộn thứ tự các câu Trắc nghiệm 4 lựa chọn (TN) */
  shuffleMcQuestions: boolean;
  /** Trộn thứ tự các câu Trắc nghiệm Đúng / Sai */
  shuffleTfQuestions: boolean;
  /** Trộn thứ tự các câu Trả lời ngắn / Điền đáp số (TLN) */
  shuffleSaQuestions: boolean;
  /** Trộn 4 phương án A, B, C, D của câu Trắc nghiệm */
  shuffleMcOptions: boolean;
  /** Trộn 4 mệnh đề a, b, c, d của câu Đúng / Sai */
  shuffleTfOptions: boolean;
}

export const DEFAULT_EXAM_SHUFFLE_CONFIG: ExamShuffleConfig = {
  enabled: true,
  shuffleMcQuestions: true,
  shuffleTfQuestions: true,
  shuffleSaQuestions: true,
  shuffleMcOptions: true,
  shuffleTfOptions: true,
};

export function resolveExamShuffleConfig(
  source?: { shuffleOptions?: Partial<ExamShuffleConfig> | null } | null,
): ExamShuffleConfig {
  const raw = source?.shuffleOptions;
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_EXAM_SHUFFLE_CONFIG };
  }
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    shuffleMcQuestions:
      typeof raw.shuffleMcQuestions === 'boolean' ? raw.shuffleMcQuestions : true,
    shuffleTfQuestions:
      typeof raw.shuffleTfQuestions === 'boolean' ? raw.shuffleTfQuestions : true,
    shuffleSaQuestions:
      typeof raw.shuffleSaQuestions === 'boolean' ? raw.shuffleSaQuestions : true,
    shuffleMcOptions:
      typeof raw.shuffleMcOptions === 'boolean' ? raw.shuffleMcOptions : true,
    shuffleTfOptions:
      typeof raw.shuffleTfOptions === 'boolean' ? raw.shuffleTfOptions : true,
  };
}

export function hasActiveStudentShuffle(
  source?:
    | { shuffleOptions?: Partial<ExamShuffleConfig> | null }
    | Partial<ExamShuffleConfig>
    | null,
): boolean {
  if (!source) return false;
  const raw =
    'shuffleOptions' in source
      ? source.shuffleOptions
      : (source as Partial<ExamShuffleConfig>);
  const cfg = resolveExamShuffleConfig({ shuffleOptions: raw });
  return Boolean(
    cfg.enabled &&
      (cfg.shuffleMcQuestions ||
        cfg.shuffleTfQuestions ||
        cfg.shuffleSaQuestions ||
        cfg.shuffleMcOptions ||
        cfg.shuffleTfOptions),
  );
}

export function describeExamShuffleConfig(cfg: ExamShuffleConfig): string {
  if (!hasActiveStudentShuffle(cfg)) {
    return 'Không tự trộn (giữ nguyên thứ tự đề gốc)';
  }
  const parts = [
    cfg.shuffleMcQuestions ? 'câu TN' : '',
    cfg.shuffleTfQuestions ? 'câu Đúng/Sai' : '',
    cfg.shuffleSaQuestions ? 'câu TLN' : '',
    cfg.shuffleMcOptions ? 'đáp án A–D' : '',
    cfg.shuffleTfOptions ? 'ý a–d' : '',
  ].filter(Boolean);
  return `Tự trộn theo từng phần cho mỗi HS (${parts.join(', ')})`;
}

export interface ParsedQuestion {
  type: QuestionType;
  /** Question text / prompt (may include LaTeX, \dothi, \bieudo, \hinh, tikzpicture, tabular) */
  t: string;
  /** Option strings (4 items for mc/tf, empty for sa/tl) */
  o: string[];
  /** Answer key ('A'..'D' for mc, 'DDSD' for tf, string for sa, '' for tl) */
  a: string;
  /** Detailed solution extracted from \loigiai{...}, if present */
  sol?: string;
  /** Exact source provenance for 1-to-1 verification */
  rawBlock?: string;
  startLine?: number;
  endLine?: number;
  envName?: string;
  /** Exact indices (0-based) where \True appeared in options */
  trueIndices?: number[];
  /** Raw option group count extracted from source before normalization */
  rawOptionCount?: number;
  /** Any non-empty text appearing after \choice/\choiceTF/\shortans inside the question */
  trailingText?: string;
}

export interface StudentQuestion {
  type: QuestionType;
  t: string;
  o: string[];
}

export interface ExamDraft {
  code: string;
  name: string;
  school: string;
  cls: string;
  minutes: number;
  /** Số lần làm bài cho phép mỗi học sinh (0 = không giới hạn / làm nhiều lần - mặc định) */
  maxAttempts?: number;
  show: boolean;
  resultOptions?: ExamResultOptions;
  shuffleOptions?: ExamShuffleConfig;
  locked?: boolean;
  solutionVideoUrl?: string;
  src: string;
}

export interface ExamKeyRecord extends ExamDraft {
  ownerId: string;
  questionCount: number;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface PublishedExam {
  code: string;
  ownerId: string;
  name: string;
  school: string;
  cls: string;
  minutes: number;
  /** Số lần làm bài cho phép mỗi học sinh (0 = không giới hạn / làm nhiều lần - mặc định) */
  maxAttempts?: number;
  show: boolean;
  resultOptions?: ExamResultOptions;
  shuffleOptions?: ExamShuffleConfig;
  locked?: boolean;
  solutionVideoUrl?: string;
  qs: StudentQuestion[];
  ans: string[];
  /** Parallel array of cleaned LaTeX solutions; empty unless resultOptions.showSolutions is true */
  sols?: string[];
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface SubmissionAttempt {
  attemptNumber: number;
  answers: string[];
  submittedAtMs: number;
  /** Optional cached score (/10) computed at submission time when answer keys were available */
  score?: number | null;
}

export interface SubmissionRecord {
  id?: string;
  examCode: string;
  studentUid: string;
  studentName: string;
  studentClass: string;
  classCode?: string;
  answers: string[];
  /** Tổng số lần đã nộp bài của học sinh với đề thi này (mặc định 1 với dữ liệu cũ) */
  attemptCount?: number;
  /** Lịch sử các lần làm bài theo thứ tự thời gian */
  attempts?: SubmissionAttempt[];
  status: 'submitted';
  submittedAt?: Timestamp | null;
}

/** Portable payload encoded directly inside a standalone web link (#web=...) */
export interface PortableExamPayload {
  v: 1;
  code: string;
  name: string;
  school: string;
  cls: string;
  minutes: number;
  maxAttempts?: number;
  show: boolean;
  resultOptions?: ExamResultOptions;
  shuffleOptions?: ExamShuffleConfig;
  solutionVideoUrl?: string;
  qs: StudentQuestion[];
  ans: string[];
  sols?: string[];
}

export type AuditSeverity = 'error' | 'warning';

export interface AuditIssue {
  id: string;
  severity: AuditSeverity;
  /** 0-based question index, or null for document-level / outside-question issues */
  questionIndex: number | null;
  line: number;
  endLine?: number;
  title: string;
  detail: string;
}

export interface UnparsedSegment {
  startLine: number;
  endLine: number;
  content: string;
}

export interface ExamAuditReport {
  questions: ParsedQuestion[];
  issues: AuditIssue[];
  errors: AuditIssue[];
  warnings: AuditIssue[];
  unparsedSegments: UnparsedSegment[];
  canExport: boolean;
  /** Map from 0-based question index to its issues */
  issuesByQuestion: Record<number, AuditIssue[]>;
}

export interface WordRawQuestion {
  /** 0-based sequential index across the entire exam */
  index: number;
  /** Question number printed in the Word document (e.g. Câu 1 -> 1) */
  sourceNumber: number;
  /** Detected section type from PHẦN I / II / III or local structure */
  sectionType: QuestionType | 'auto';
  /** Human-readable section label (e.g. "Phần I", "Phần II", "Phần III") */
  sectionLabel: string;
  /** Exact raw text of ONLY this question block (with [[IMG_k]] placeholders & [[TRUE]] markers) */
  rawText: string;
  /** Exact [[IMG_k]] IDs belonging to this question */
  imageIds: string[];
  hasBbtTikz: boolean;
  hasDataTable: boolean;
  hasLegacyOle: boolean;
  /** Pre-extracted answer key from embedded answer tables in the same Word file, if any */
  embeddedAnswerKey?: string;
}

export interface WordImportContext {
  fileName: string;
  questions: WordRawQuestion[];
  /** Map from "IMG_1" -> data:image/... URL for lossless restoration & per-question rescan */
  imagesById: Record<string, string>;
}

export interface FileImportSummary {
  fileName: string;
  fileType: 'tex' | 'docx' | 'pdf' | 'txt';
  latex: string;
  questionCount: number;
  detectedAnswerCount: number;
  extractedImages: number;
  extractedTables: number;
  notes: string[];
  convertedToExTest?: boolean;
  autoRescannedCount?: number;
  wordContext?: WordImportContext;
  detectedMeta?: {
    name?: string;
    school?: string;
    cls?: string;
    minutes?: number;
  };
}

export type UserRole = 'student' | 'teacher' | 'admin';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  phone: string;
  role: UserRole;
  verifiedTeacher: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface TeacherAllowlistEntry {
  email: string;
  phone: string;
  fullName: string;
  school: string;
  active: boolean;
  grantedBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export type StudentRegistrationStatus = 'pending' | 'approved' | 'rejected';

export interface StudentRegistrationRecord {
  email: string;
  phone: string;
  fullName: string;
  cls: string;
  school: string;
  status: StudentRegistrationStatus;
  reviewedBy: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface StudentRegistrationSettings {
  autoApprove: boolean;
  registrationOpen: boolean;
  updatedBy?: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface ClassroomRecord {
  code: string;
  ownerId: string;
  teacherName: string;
  name: string;
  grade: string;
  school: string;
  description: string;
  examCodes: string[];
  active: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface ClassroomMemberRecord {
  classCode: string;
  authKey: string;
  accountHash: string;
  accountId: string;
  fullName: string;
  phone: string;
  email: string;
  school: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

/** Active in-memory session for a student who entered a classroom with 6-char class code + info + password */
export interface ClassroomStudentSession {
  classroom: ClassroomRecord;
  member: ClassroomMemberRecord;
  /** Server-signed Bearer token kept strictly in JS/React memory (never stored in localStorage/sessionStorage) */
  sessionToken: string;
}

/** Validation constants (UTF-8 byte ceilings) synchronized verbatim with firebase-blueprint.json and firestore.rules */
export const FIELD_LIMITS = {
  CODE_MIN: 4,
  CODE_MAX: 32,
  CODE_PATTERN: /^[a-z0-9_-]+$/,
  CLASS_CODE_LENGTH: 6,
  CLASS_CODE_PATTERN: /^[A-Z0-9]{6}$/,
  HEX64_PATTERN: /^[a-f0-9]{64}$/,
  NAME_MIN: 1,
  NAME_MAX: 240,
  CLASS_NAME_MAX: 200,
  CLASS_GRADE_MAX: 60,
  CLASS_DESC_MAX: 500,
  CLASS_MAX_EXAMS: 50,
  SCHOOL_MAX: 240,
  CLS_MAX: 120,
  MINUTES_MIN: 0,
  MINUTES_MAX: 300,
  MAX_ATTEMPTS_MIN: 0,
  MAX_ATTEMPTS_MAX: 50,
  SRC_MIN: 1,
  SRC_MAX: 750000,
  MAX_QUESTIONS: 120,
  STUDENT_NAME_MIN: 1,
  STUDENT_NAME_MAX: 200,
  STUDENT_CLASS_MAX: 120,
  ACCOUNT_ID_MIN: 3,
  ACCOUNT_ID_MAX: 120,
  PASSWORD_MIN: 6,
  PASSWORD_MAX: 128,
  EMAIL_MIN: 5,
  EMAIL_MAX: 120,
  EMAIL_PATTERN: /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/,
  PHONE_MIN: 9,
  PHONE_MAX: 11,
  PHONE_PATTERN: /^0[0-9]{8,10}$/,
  FULLNAME_MAX: 200,
  VIDEO_URL_MAX: 500,
} as const;

export function validateSolutionVideoUrl(
  raw: string | null | undefined,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { ok: true, url: '' };
  }
  if (/\s/.test(trimmed)) {
    return {
      ok: false,
      error: 'Link video bài giải không được chứa khoảng trắng.',
    };
  }
  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    if (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+([/?#].*)?$/.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return {
        ok: false,
        error: 'Link video phải bắt đầu bằng https:// hoặc http:// (ví dụ: https://youtu.be/...).',
      };
    }
  }
  if (candidate.length > FIELD_LIMITS.VIDEO_URL_MAX) {
    return {
      ok: false,
      error: `Link video tối đa ${FIELD_LIMITS.VIDEO_URL_MAX} ký tự.`,
    };
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {
        ok: false,
        error: 'Chỉ chấp nhận đường dẫn web bắt đầu bằng https:// hoặc http://.',
      };
    }
    if (!parsed.hostname || !parsed.hostname.includes('.')) {
      return {
        ok: false,
        error: 'Tên miền trong link video không hợp lệ.',
      };
    }
    const normalized = parsed.toString();
    if (normalized.length > FIELD_LIMITS.VIDEO_URL_MAX) {
      return {
        ok: false,
        error: `Link video tối đa ${FIELD_LIMITS.VIDEO_URL_MAX} ký tự.`,
      };
    }
    return { ok: true, url: normalized };
  } catch {
    return {
      ok: false,
      error: 'Đường dẫn video bài giải không hợp lệ. Vui lòng kiểm tra lại.',
    };
  }
}

export function getSafeSolutionVideoUrl(raw: string | null | undefined): string {
  const res = validateSolutionVideoUrl(raw);
  return res.ok ? res.url : '';
}

export function normalizeExamMinutes(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(FIELD_LIMITS.MINUTES_MAX, Math.round(n));
}

export function formatExamMinutes(minutes: number, verbose = false): string {
  const m = normalizeExamMinutes(minutes);
  if (m === 0) {
    return verbose ? 'Không giới hạn thời gian (làm tự do)' : 'Làm tự do';
  }
  return `${m} phút`;
}

export function normalizeMaxAttempts(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(FIELD_LIMITS.MAX_ATTEMPTS_MAX, Math.round(n));
}

export function formatMaxAttempts(maxAttempts: number | undefined, verbose = false): string {
  const m = normalizeMaxAttempts(maxAttempts);
  if (m === 0) {
    return verbose ? 'Làm nhiều lần (không giới hạn)' : 'Làm nhiều lần';
  }
  if (m === 1) {
    return verbose ? 'Chỉ được làm 1 lần' : 'Tối đa 1 lần';
  }
  return verbose ? `Được làm tối đa ${m} lần` : `Tối đa ${m} lần`;
}

export function getSubmissionAttempts(
  sub: SubmissionRecord | null | undefined,
): SubmissionAttempt[] {
  if (!sub) return [];
  if (Array.isArray(sub.attempts) && sub.attempts.length > 0) {
    return sub.attempts
      .map((a, idx) => ({
        attemptNumber:
          typeof a.attemptNumber === 'number' && a.attemptNumber >= 1
            ? Math.round(a.attemptNumber)
            : idx + 1,
        answers: Array.isArray(a.answers) ? a.answers.map((v) => String(v ?? '')) : [],
        submittedAtMs:
          typeof a.submittedAtMs === 'number' && Number.isFinite(a.submittedAtMs)
            ? a.submittedAtMs
            : 0,
        ...(typeof a.score === 'number' && Number.isFinite(a.score) ? { score: a.score } : {}),
      }))
      .sort((a, b) => a.attemptNumber - b.attemptNumber);
  }
  const fallbackMs = sub.submittedAt?.toMillis?.() ?? 0;
  return [
    {
      attemptNumber: 1,
      answers: Array.isArray(sub.answers) ? sub.answers.map((v) => String(v ?? '')) : [],
      submittedAtMs: fallbackMs,
    },
  ];
}

export function getSubmissionAttemptCount(
  sub: SubmissionRecord | null | undefined,
): number {
  if (!sub) return 0;
  const fromField =
    typeof sub.attemptCount === 'number' && Number.isFinite(sub.attemptCount)
      ? Math.round(sub.attemptCount)
      : 0;
  const fromArr = Array.isArray(sub.attempts) ? sub.attempts.length : 0;
  return Math.max(1, fromField, fromArr);
}
