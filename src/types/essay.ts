import type { Timestamp } from 'firebase/firestore';

export type EssayExamStatus = 'open' | 'locked';

export interface EssayPromptPage {
  pageIndex: number;
  mimeType: 'image/jpeg';
  dataUrl: string;
  width: number;
  height: number;
  bytes: number;
}

export interface EssayExamRecord {
  code: string;
  ownerId: string;
  teacherName: string;
  title: string;
  school: string;
  cls: string;
  subject: string;
  durationMinutes: number;
  maxPages: number;
  classCodes: string[];
  promptFileName: string;
  promptText: string;
  promptPages: EssayPromptPage[];
  promptPdfBytes?: number;
  promptPdfChunkCount?: number;
  hasAnswerKey: boolean;
  status: EssayExamStatus;
  archived?: boolean;
  archivedAtMs?: number;
  publicKeySpkiB64: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface EssayAnswerKeyRecord {
  code: string;
  ownerId: string;
  answerFileName: string;
  answerText: string;
  answerPages: EssayPromptPage[];
  privateKeyPkcs8B64: string;
  updatedAt?: Timestamp | null;
}

export interface EncryptedEssayImagePage {
  pageIndex: number;
  mimeType: 'image/jpeg';
  originalWidth: number;
  originalHeight: number;
  optimizedWidth: number;
  optimizedHeight: number;
  originalBytes: number;
  optimizedBytes: number;
  sha256: string;
  ivB64: string;
  ciphertextB64: string;
}

export type EssayOcrCheckStatus = 'correct' | 'partial' | 'wrong' | 'missing';

export interface EssayOcrQuestionCheck {
  questionLabel: string;
  recognizedWork: string;
  expectedKey: string;
  status: EssayOcrCheckStatus;
  suggestedScore: number;
  maxScore: number;
  comment: string;
}

export interface EssayOcrReport {
  standardizedLatex: string;
  matchedSummary: string;
  suggestedTotalScore: number;
  teacherScore?: number | null;
  teacherNote?: string;
  questionChecks: EssayOcrQuestionCheck[];
  gradedAtMs: number;
  modelUsed?: string;
}

export type EssayGradeMarkKind = 'score' | 'correct' | 'wrong' | 'note';

export interface EssayGradeStamp {
  id: string;
  pageIndex: number;
  xPct: number;
  yPct: number;
  kind: EssayGradeMarkKind;
  score: number;
  label?: string;
  comment?: string;
}

export interface EssayManualGrading {
  stamps: EssayGradeStamp[];
  totalScore: number;
  maxScore: number;
  teacherNote: string;
  pageRotations?: Record<string, number>;
  gradedAtMs: number;
  returnedToStudent?: boolean;
  returnedAtMs?: number;
}

export interface EssaySubmissionRecord {
  id?: string;
  examCode: string;
  submitterUid: string;
  studentName: string;
  studentClass: string;
  classCode: string;
  wrappedAesKeyB64: string;
  encryptionAlgo: 'RSA-OAEP-AES-256-GCM';
  pages: EncryptedEssayImagePage[];
  ocrReport?: EssayOcrReport | null;
  manualGrading?: EssayManualGrading | null;
  archived?: boolean;
  archivedAtMs?: number;
  submittedAtMs: number;
  submittedAt?: Timestamp | null;
}

export interface EssayScoreNoticeRecord {
  noticeId: string;
  examCode: string;
  submissionId: string;
  ownerId: string;
  teacherName: string;
  examTitle: string;
  subject: string;
  submitterUid: string;
  classCode: string;
  studentName: string;
  studentClass: string;
  totalScore: number;
  maxScore: number;
  teacherNote: string;
  gradedAtMs: number;
  returnedAtMs: number;
  seenByStudent: boolean;
  updatedAt?: Timestamp | null;
}

export function getEffectiveEssayScore(sub: EssaySubmissionRecord): number | null {
  if (sub.manualGrading && typeof sub.manualGrading.totalScore === 'number') {
    return sub.manualGrading.totalScore;
  }
  if (sub.ocrReport?.teacherScore !== undefined && sub.ocrReport?.teacherScore !== null) {
    return sub.ocrReport.teacherScore;
  }
  if (sub.ocrReport && typeof sub.ocrReport.suggestedTotalScore === 'number') {
    return sub.ocrReport.suggestedTotalScore;
  }
  return null;
}

export const ESSAY_LIMITS = {
  CODE_MIN: 4,
  CODE_MAX: 32,
  CODE_PATTERN: /^[a-z0-9_-]+$/,
  TITLE_MAX: 240,
  PROMPT_TEXT_MAX: 120000,
  ANSWER_TEXT_MAX: 120000,
  MAX_PROMPT_PAGES: 4,
  MAX_SUBMISSION_PAGES_CAP: 6,
  MAX_CLASSES: 30,
  MAX_ENCRYPTED_PAGE_CHARS: 260000,
  PDF_CHUNK_CHARS: 450000,
  MAX_PROMPT_PDF_BYTES: 8 * 1024 * 1024,
  MAX_PROMPT_PDF_CHUNKS: 24,
} as const;

export function normalizeEssayCode(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, ESSAY_LIMITS.CODE_MAX);
}

export function generateEssayCode(prefix = 'tl'): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const cleanPrefix = normalizeEssayCode(prefix).slice(0, 4) || 'tl';
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `${cleanPrefix}-${suffix}`;
}

export function normalizeEssayMaxPages(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 1) return 4;
  return Math.min(ESSAY_LIMITS.MAX_SUBMISSION_PAGES_CAP, Math.round(n));
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
