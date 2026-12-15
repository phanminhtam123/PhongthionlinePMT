import type { Timestamp } from 'firebase/firestore';

export type QuestionType = 'mc' | 'tf' | 'sa' | 'tl';

export interface ParsedQuestion {
  type: QuestionType;
  /** Question text / prompt (may include LaTeX, \dothi, \bieudo, \hinh, tikzpicture, tabular) */
  t: string;
  /** Option strings (4 items for mc/tf, empty for sa/tl) */
  o: string[];
  /** Answer key ('A'..'D' for mc, 'DDSD' for tf, string for sa, '' for tl) */
  a: string;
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
  show: boolean;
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
  show: boolean;
  qs: StudentQuestion[];
  ans: string[];
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface SubmissionRecord {
  id?: string;
  examCode: string;
  studentUid: string;
  studentName: string;
  studentClass: string;
  classCode?: string;
  answers: string[];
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
  show: boolean;
  qs: StudentQuestion[];
  ans: string[];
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
} as const;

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
