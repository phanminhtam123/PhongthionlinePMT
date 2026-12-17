import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  normalizeClassCode,
} from './firebase';
import { getBaseWebUrl, normalizeShareableBaseUrl } from './webExport';
import { generateEssayRsaKeyPair } from './essayCrypto';
import {
  ESSAY_LIMITS,
  generateEssayCode,
  getEffectiveEssayScore,
  normalizeEssayCode,
  normalizeEssayMaxPages,
  type EncryptedEssayImagePage,
  type EssayAnswerKeyRecord,
  type EssayExamRecord,
  type EssayExamStatus,
  type EssayGradeMarkKind,
  type EssayGradeStamp,
  type EssayManualGrading,
  type EssayOcrReport,
  type EssayPromptPage,
  type EssayScoreNoticeRecord,
  type EssaySubmissionRecord,
} from '../types/essay';
import { normalizeExamMinutes, type ClassroomStudentSession } from '../types/exam';

function clampText(raw: string | undefined | null, maxChars: number): string {
  return String(raw || '').trim().slice(0, maxChars);
}

function randomHex(byteLen = 12): string {
  const bytes = window.crypto.getRandomValues(new Uint8Array(byteLen));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function buildEssayExamUrl(code: string, customBase?: string): string {
  const base = normalizeShareableBaseUrl(customBase || getBaseWebUrl());
  return `${base}/?tuluan=${encodeURIComponent(normalizeEssayCode(code))}`;
}

export function buildReturnedEssayUrl(
  code: string,
  submissionId: string,
  customBase?: string,
): string {
  const base = normalizeShareableBaseUrl(customBase || getBaseWebUrl());
  return `${base}/?tuluan=${encodeURIComponent(normalizeEssayCode(code))}&traba=${encodeURIComponent(submissionId)}`;
}

export function sanitizeEssayPages(pages: EssayPromptPage[] | undefined): EssayPromptPage[] {
  if (!Array.isArray(pages)) return [];
  return pages.slice(0, ESSAY_LIMITS.MAX_PROMPT_PAGES).map((p, idx) => ({
    pageIndex: idx,
    mimeType: 'image/jpeg',
    dataUrl: String(p.dataUrl || ''),
    width: Math.max(1, Math.round(Number(p.width) || 1)),
    height: Math.max(1, Math.round(Number(p.height) || 1)),
    bytes: Math.max(0, Math.round(Number(p.bytes) || 0)),
  }));
}

export function splitPdfBase64Chunks(base64: string): string[] {
  const clean = String(base64 || '').replace(/\s+/g, '');
  if (!clean) return [];
  const chunks: string[] = [];
  for (let i = 0; i < clean.length; i += ESSAY_LIMITS.PDF_CHUNK_CHARS) {
    chunks.push(clean.slice(i, i + ESSAY_LIMITS.PDF_CHUNK_CHARS));
  }
  return chunks;
}

export function base64ToPdfBlob(base64: string): Blob {
  const clean = String(base64 || '').replace(/\s+/g, '');
  const binary = window.atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: 'application/pdf' });
}

export function base64ToPdfBlobUrl(base64: string): string {
  return URL.createObjectURL(base64ToPdfBlob(base64));
}

export async function fetchEssayPromptPdfBase64(
  rawCode: string,
  chunkCount: number,
): Promise<string> {
  const code = normalizeEssayCode(rawCode);
  const count = Math.max(0, Math.min(ESSAY_LIMITS.MAX_PROMPT_PDF_CHUNKS, Math.round(Number(chunkCount) || 0)));
  if (!code || count <= 0) return '';
  try {
    const snaps = await Promise.all(
      Array.from({ length: count }, (_, idx) =>
        getDoc(doc(db, 'essayExams', code, 'promptChunks', `chunk_${idx}`)),
      ),
    );
    const parts: string[] = [];
    for (let idx = 0; idx < snaps.length; idx++) {
      const snap = snaps[idx];
      if (!snap.exists()) {
        throw new Error(`Thiếu phần dữ liệu PDF đề thi (${idx + 1}/${count}).`);
      }
      const data = snap.data() as { dataBase64?: string };
      parts.push(String(data.dataBase64 || ''));
    }
    return parts.join('');
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Thiếu phần dữ liệu PDF')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.GET, `essayExams/${code}/promptChunks`);
  }
}

export interface SaveEssayExamInput {
  code?: string;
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
  promptPdfBase64?: string;
  promptPdfBytes?: number;
  answerFileName: string;
  answerText: string;
  answerPages: EssayPromptPage[];
  status?: EssayExamStatus;
}

export async function saveEssayExam(
  user: User,
  input: SaveEssayExamInput,
): Promise<{ exam: EssayExamRecord; answerKey: EssayAnswerKeyRecord }> {
  const requestedCode = normalizeEssayCode(input.code || '');
  const code = requestedCode.length >= ESSAY_LIMITS.CODE_MIN ? requestedCode : generateEssayCode('tl');

  const title = clampText(input.title, ESSAY_LIMITS.TITLE_MAX);
  if (!title) {
    throw new Error('Vui lòng nhập tiêu đề bài thi Tự luận.');
  }

  const newPdfBase64 = String(input.promptPdfBase64 || '').replace(/\s+/g, '');
  const newPdfChunks = newPdfBase64 ? splitPdfBase64Chunks(newPdfBase64) : [];
  if (newPdfChunks.length > ESSAY_LIMITS.MAX_PROMPT_PDF_CHUNKS) {
    throw new Error('Tệp PDF đề thi vượt quá dung lượng tối đa cho phép (khoảng 8 MB). Hãy nén nhẹ PDF rồi thử lại.');
  }

  const promptText = clampText(input.promptText, ESSAY_LIMITS.PROMPT_TEXT_MAX);
  const promptPages = sanitizeEssayPages(input.promptPages);

  const answerText = clampText(input.answerText, ESSAY_LIMITS.ANSWER_TEXT_MAX);
  const answerPages = sanitizeEssayPages(input.answerPages);
  const hasAnswerKey = Boolean(answerText || answerPages.length > 0);

  const classCodes = Array.from(
    new Set((input.classCodes || []).map((c) => normalizeClassCode(c)).filter((c) => c.length === 6)),
  ).slice(0, ESSAY_LIMITS.MAX_CLASSES);

  const examRef = doc(db, 'essayExams', code);
  const keyRef = doc(db, 'essayAnswerKeys', code);

  let publicKeySpkiB64 = '';
  let privateKeyPkcs8B64 = '';
  let existsExam = false;
  let prevPdfChunkCount = 0;
  let prevPdfBytes = 0;

  try {
    const [examSnap, keySnap] = await Promise.all([getDoc(examRef), getDoc(keyRef)]);
    existsExam = examSnap.exists();
    if (examSnap.exists()) {
      const prevExam = examSnap.data() as EssayExamRecord;
      if (prevExam.ownerId !== user.uid) {
        throw new Error(`Mã bài thi tự luận "${code}" đã được giáo viên khác sử dụng.`);
      }
      publicKeySpkiB64 = String(prevExam.publicKeySpkiB64 || '');
      prevPdfChunkCount = Math.max(0, Math.round(Number(prevExam.promptPdfChunkCount) || 0));
      prevPdfBytes = Math.max(0, Math.round(Number(prevExam.promptPdfBytes) || 0));
    }
    if (keySnap.exists()) {
      const prevKey = keySnap.data() as EssayAnswerKeyRecord;
      privateKeyPkcs8B64 = String(prevKey.privateKeyPkcs8B64 || '');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('đã được giáo viên khác')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.GET, `essayExams/${code}`);
  }

  const finalPdfChunkCount = newPdfChunks.length > 0 ? newPdfChunks.length : prevPdfChunkCount;
  const finalPdfBytes =
    newPdfChunks.length > 0
      ? Math.max(0, Math.min(ESSAY_LIMITS.MAX_PROMPT_PDF_BYTES, Math.round(Number(input.promptPdfBytes) || 0)))
      : prevPdfBytes;

  if (finalPdfChunkCount <= 0 && !promptText && promptPages.length === 0) {
    throw new Error('Vui lòng tải lên tệp PDF đề bài Tự luận trước khi giao bài.');
  }

  if (!publicKeySpkiB64 || !privateKeyPkcs8B64) {
    const pair = await generateEssayRsaKeyPair();
    publicKeySpkiB64 = pair.publicKeySpkiB64;
    privateKeyPkcs8B64 = pair.privateKeyPkcs8B64;
  }

  const teacherName = clampText(user.displayName || user.email || 'Giáo viên', 200);
  const examPayload: Record<string, unknown> = {
    code,
    ownerId: user.uid,
    teacherName,
    title,
    school: clampText(input.school, 240),
    cls: clampText(input.cls, 120),
    subject: clampText(input.subject || 'Toán học', 120),
    durationMinutes: normalizeExamMinutes(input.durationMinutes),
    maxPages: normalizeEssayMaxPages(input.maxPages),
    classCodes,
    promptFileName: clampText(input.promptFileName, 240),
    promptText: newPdfChunks.length > 0 ? '' : promptText,
    promptPages: newPdfChunks.length > 0 ? [] : promptPages,
    promptPdfBytes: finalPdfBytes,
    promptPdfChunkCount: finalPdfChunkCount,
    hasAnswerKey,
    status: input.status === 'locked' ? 'locked' : 'open',
    publicKeySpkiB64,
    updatedAt: serverTimestamp(),
  };

  const keyPayload: Record<string, unknown> = {
    code,
    ownerId: user.uid,
    answerFileName: clampText(input.answerFileName, 240),
    answerText,
    answerPages,
    privateKeyPkcs8B64,
    updatedAt: serverTimestamp(),
  };

  try {
    const batch = writeBatch(db);
    if (existsExam) {
      batch.update(examRef, examPayload);
    } else {
      batch.set(examRef, {
        ...examPayload,
        createdAt: serverTimestamp(),
      });
    }
    batch.set(keyRef, keyPayload);

    if (newPdfChunks.length > 0) {
      for (let i = 0; i < newPdfChunks.length; i++) {
        batch.set(doc(db, 'essayExams', code, 'promptChunks', `chunk_${i}`), {
          examCode: code,
          ownerId: user.uid,
          chunkIndex: i,
          totalChunks: newPdfChunks.length,
          dataBase64: newPdfChunks[i],
          updatedAt: serverTimestamp(),
        });
      }
      for (let j = newPdfChunks.length; j < prevPdfChunkCount; j++) {
        batch.delete(doc(db, 'essayExams', code, 'promptChunks', `chunk_${j}`));
      }
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `essayExams/${code}`);
  }

  const [savedExamSnap, savedKeySnap] = await Promise.all([getDoc(examRef), getDoc(keyRef)]);
  return {
    exam: savedExamSnap.data() as EssayExamRecord,
    answerKey: savedKeySnap.data() as EssayAnswerKeyRecord,
  };
}

export async function listTeacherEssayExams(ownerId: string): Promise<EssayExamRecord[]> {
  if (!ownerId) return [];
  try {
    const q = query(
      collection(db, 'essayExams'),
      where('ownerId', '==', ownerId),
      limit(100),
    );
    const snap = await getDocs(q);
    const list = snap.docs.map((d) => d.data() as EssayExamRecord);
    return list.sort((a, b) => {
      const ta = a.updatedAt?.toMillis?.() ?? a.createdAt?.toMillis?.() ?? 0;
      const tb = b.updatedAt?.toMillis?.() ?? b.createdAt?.toMillis?.() ?? 0;
      return tb - ta;
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'essayExams');
  }
}

export async function fetchEssayExamByCode(rawCode: string): Promise<EssayExamRecord | null> {
  const code = normalizeEssayCode(rawCode);
  if (!code || code.length < ESSAY_LIMITS.CODE_MIN) return null;
  try {
    const snap = await getDoc(doc(db, 'essayExams', code));
    return snap.exists() ? (snap.data() as EssayExamRecord) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `essayExams/${code}`);
  }
}

export async function fetchEssayAnswerKey(rawCode: string): Promise<EssayAnswerKeyRecord | null> {
  const code = normalizeEssayCode(rawCode);
  if (!code) return null;
  try {
    const snap = await getDoc(doc(db, 'essayAnswerKeys', code));
    return snap.exists() ? (snap.data() as EssayAnswerKeyRecord) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `essayAnswerKeys/${code}`);
  }
}

export async function setEssayExamStatus(
  rawCode: string,
  status: EssayExamStatus,
): Promise<void> {
  const code = normalizeEssayCode(rawCode);
  if (!code) return;
  try {
    await updateDoc(doc(db, 'essayExams', code), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `essayExams/${code}`);
  }
}

export async function setEssayExamArchived(
  rawCode: string,
  archived: boolean,
): Promise<void> {
  const code = normalizeEssayCode(rawCode);
  if (!code) return;
  try {
    await updateDoc(doc(db, 'essayExams', code), {
      archived: Boolean(archived),
      archivedAtMs: archived ? Date.now() : 0,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `essayExams/${code}`);
  }
}

export async function deleteEssayExam(rawCode: string): Promise<void> {
  const code = normalizeEssayCode(rawCode);
  if (!code) return;
  try {
    const examSnap = await getDoc(doc(db, 'essayExams', code));
    const chunkCount = examSnap.exists()
      ? Math.max(0, Math.min(ESSAY_LIMITS.MAX_PROMPT_PDF_CHUNKS, Math.round(Number((examSnap.data() as EssayExamRecord).promptPdfChunkCount) || 0)))
      : 0;

    if (chunkCount > 0) {
      const chunkBatch = writeBatch(db);
      for (let i = 0; i < chunkCount; i++) {
        chunkBatch.delete(doc(db, 'essayExams', code, 'promptChunks', `chunk_${i}`));
      }
      await chunkBatch.commit();
    }

    const subsSnap = await getDocs(query(collection(db, 'essayExams', code, 'submissions'), limit(500)));
    for (let i = 0; i < subsSnap.docs.length; i += 200) {
      const batch = writeBatch(db);
      for (const d of subsSnap.docs.slice(i, i + 200)) {
        batch.delete(d.ref);
        const subData = d.data() as { submitterUid?: string };
        if (subData.submitterUid) {
          batch.delete(
            doc(db, 'studentEssayNotices', subData.submitterUid, 'notices', buildEssayNoticeId(code, d.id)),
          );
        }
      }
      await batch.commit();
    }
    await Promise.all([
      deleteDoc(doc(db, 'essayAnswerKeys', code)).catch(() => {}),
      deleteDoc(doc(db, 'essayExams', code)),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `essayExams/${code}`);
  }
}

export async function submitEssayExamPhotos(
  exam: EssayExamRecord,
  options: {
    studentName: string;
    studentClass: string;
    wrappedAesKeyB64: string;
    pages: EncryptedEssayImagePage[];
    classroomSession?: ClassroomStudentSession | null;
  },
): Promise<EssaySubmissionRecord> {
  const code = normalizeEssayCode(exam.code);
  const studentName = clampText(options.studentName, 200);
  const studentClass = clampText(options.studentClass, 120);
  if (!studentName) throw new Error('Em hãy nhập Họ và tên.');
  if (!studentClass) throw new Error('Em hãy nhập Lớp.');
  if (!Array.isArray(options.pages) || options.pages.length === 0) {
    throw new Error('Em hãy tải lên ít nhất 1 ảnh bài làm.');
  }

  const user = auth.currentUser;
  const classroom = options.classroomSession;

  let submitterUid = '';
  let classCode = '';

  if (exam.classCodes.length > 0) {
    if (classroom?.member?.authKey && exam.classCodes.includes(classroom.classroom.code)) {
      submitterUid = classroom.member.authKey;
      classCode = classroom.classroom.code;
    } else if (user && user.uid === exam.ownerId) {
      submitterUid = user.uid;
      classCode = '';
    } else {
      throw new Error(
        `Bài thi này chỉ dành cho học sinh thuộc lớp (${exam.classCodes.join(', ')}). Em hãy đăng nhập tài khoản lớp học trước khi nộp bài.`,
      );
    }
  } else if (classroom?.member?.authKey) {
    submitterUid = classroom.member.authKey;
    classCode = classroom.classroom.code;
  } else if (user) {
    submitterUid = user.uid;
    classCode = '';
  } else {
    submitterUid = `guest_${randomHex(12)}`;
    classCode = '';
  }

  const submissionId = `sub_${Date.now()}_${randomHex(8)}`;
  const nowMs = Date.now();
  const payload = {
    examCode: code,
    submitterUid,
    studentName,
    studentClass,
    classCode,
    wrappedAesKeyB64: options.wrappedAesKeyB64,
    encryptionAlgo: 'RSA-OAEP-AES-256-GCM' as const,
    pages: options.pages,
    submittedAtMs: nowMs,
    submittedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'essayExams', code, 'submissions', submissionId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `essayExams/${code}/submissions/${submissionId}`);
  }

  return {
    id: submissionId,
    examCode: code,
    submitterUid,
    studentName,
    studentClass,
    classCode,
    wrappedAesKeyB64: options.wrappedAesKeyB64,
    encryptionAlgo: 'RSA-OAEP-AES-256-GCM',
    pages: options.pages,
    submittedAtMs: nowMs,
    ocrReport: null,
  };
}

export async function listEssaySubmissions(rawCode: string): Promise<EssaySubmissionRecord[]> {
  const code = normalizeEssayCode(rawCode);
  if (!code) return [];
  try {
    const snap = await getDocs(
      query(collection(db, 'essayExams', code, 'submissions'), limit(500)),
    );
    const list = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<EssaySubmissionRecord, 'id'>),
    }));
    return list.sort((a, b) => (b.submittedAtMs || 0) - (a.submittedAtMs || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `essayExams/${code}/submissions`);
  }
}

export interface EssayExamSubmissionSummary {
  total: number;
  graded: number;
  ungraded: number;
  returned: number;
}

export function summarizeEssaySubmissions(
  subs: EssaySubmissionRecord[],
): EssayExamSubmissionSummary {
  const active = subs.filter((s) => !s.archived);
  let graded = 0;
  let returned = 0;
  for (const s of active) {
    if (getEffectiveEssayScore(s) !== null) {
      graded += 1;
    }
    if (s.manualGrading?.returnedToStudent) {
      returned += 1;
    }
  }
  return {
    total: active.length,
    graded,
    ungraded: Math.max(0, active.length - graded),
    returned,
  };
}

export async function fetchEssayExamsSubmissionSummaryMap(
  examCodes: string[],
): Promise<Record<string, EssayExamSubmissionSummary>> {
  const cleanCodes = Array.from(
    new Set(examCodes.map((c) => normalizeEssayCode(c)).filter(Boolean)),
  );
  const result: Record<string, EssayExamSubmissionSummary> = {};
  for (let i = 0; i < cleanCodes.length; i += 5) {
    const batch = cleanCodes.slice(i, i + 5);
    const entries = await Promise.all(
      batch.map(async (code) => {
        try {
          const subs = await listEssaySubmissions(code);
          return [code, summarizeEssaySubmissions(subs)] as const;
        } catch {
          return [code, null] as const;
        }
      }),
    );
    for (const [code, summary] of entries) {
      if (summary) {
        result[code] = summary;
      }
    }
  }
  return result;
}

export async function saveEssaySubmissionOcrReport(
  rawCode: string,
  submissionId: string,
  report: EssayOcrReport,
): Promise<void> {
  const code = normalizeEssayCode(rawCode);
  if (!code || !submissionId) return;
  try {
    await updateDoc(doc(db, 'essayExams', code, 'submissions', submissionId), {
      ocrReport: {
        standardizedLatex: String(report.standardizedLatex || '').slice(0, 80000),
        matchedSummary: String(report.matchedSummary || '').slice(0, 4000),
        suggestedTotalScore: Math.max(0, Math.min(10, Number(report.suggestedTotalScore) || 0)),
        ...(report.teacherScore !== undefined && report.teacherScore !== null
          ? { teacherScore: Math.max(0, Math.min(10, Number(report.teacherScore))) }
          : { teacherScore: null }),
        teacherNote: String(report.teacherNote || '').slice(0, 4000),
        questionChecks: Array.isArray(report.questionChecks)
          ? report.questionChecks.slice(0, 30)
          : [],
        gradedAtMs: Math.max(0, Math.round(Number(report.gradedAtMs) || Date.now())),
        ...(report.modelUsed ? { modelUsed: String(report.modelUsed).slice(0, 120) } : {}),
      },
    });
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `essayExams/${code}/submissions/${submissionId}`,
    );
  }
}

export async function clearEssaySubmissionOcrReport(
  rawCode: string,
  submissionId: string,
): Promise<void> {
  const code = normalizeEssayCode(rawCode);
  if (!code || !submissionId) return;
  try {
    await updateDoc(doc(db, 'essayExams', code, 'submissions', submissionId), {
      ocrReport: null,
    });
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `essayExams/${code}/submissions/${submissionId}`,
    );
  }
}

export async function saveEssayManualGrading(
  rawCode: string,
  submissionId: string,
  grading: EssayManualGrading,
): Promise<EssayManualGrading> {
  const code = normalizeEssayCode(rawCode);
  if (!code || !submissionId) {
    throw new Error('Thiếu mã bài thi hoặc mã bài nộp để lưu điểm.');
  }

  const sanitizedStamps: EssayGradeStamp[] = (Array.isArray(grading.stamps) ? grading.stamps : [])
    .slice(0, 80)
    .map((s): EssayGradeStamp => {
      const kind: EssayGradeMarkKind =
        s.kind === 'correct' || s.kind === 'wrong' || s.kind === 'note' ? s.kind : 'score';
      return {
        id: String(s.id || '').slice(0, 64),
        pageIndex: Math.max(0, Math.min(10, Math.round(Number(s.pageIndex) || 0))),
        xPct: Math.max(0, Math.min(100, Math.round((Number(s.xPct) || 0) * 100) / 100)),
        yPct: Math.max(0, Math.min(100, Math.round((Number(s.yPct) || 0) * 100) / 100)),
        kind,
        score: Math.max(0, Math.min(100, Math.round((Number(s.score) || 0) * 100) / 100)),
        ...(s.label ? { label: String(s.label).trim().slice(0, 60) } : {}),
        ...(s.comment ? { comment: String(s.comment).trim().slice(0, 240) } : {}),
      };
    });

  const sanitizedRotations: Record<string, number> = {};
  if (grading.pageRotations && typeof grading.pageRotations === 'object') {
    for (const [k, v] of Object.entries(grading.pageRotations)) {
      const idxNum = Number(k);
      if (Number.isInteger(idxNum) && idxNum >= 0 && idxNum <= 10) {
        const deg = ((Math.round(Number(v) || 0) % 360) + 360) % 360;
        if (deg === 90 || deg === 180 || deg === 270) {
          sanitizedRotations[String(idxNum)] = deg;
        }
      }
    }
  }

  const normalized: EssayManualGrading = {
    stamps: sanitizedStamps,
    totalScore: Math.max(0, Math.min(100, Math.round((Number(grading.totalScore) || 0) * 100) / 100)),
    maxScore: Math.max(1, Math.min(100, Math.round((Number(grading.maxScore) || 10) * 100) / 100)),
    teacherNote: String(grading.teacherNote || '').slice(0, 4000),
    ...(Object.keys(sanitizedRotations).length > 0 ? { pageRotations: sanitizedRotations } : {}),
    gradedAtMs: Math.max(0, Math.round(Number(grading.gradedAtMs) || Date.now())),
    ...(grading.returnedToStudent ? { returnedToStudent: true } : { returnedToStudent: false }),
    ...(grading.returnedAtMs ? { returnedAtMs: Math.max(0, Math.round(Number(grading.returnedAtMs))) } : {}),
  };

  try {
    await updateDoc(doc(db, 'essayExams', code, 'submissions', submissionId), {
      manualGrading: normalized,
    });
    return normalized;
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `essayExams/${code}/submissions/${submissionId}`,
    );
  }
}

export function buildEssayNoticeId(rawCode: string, submissionId: string): string {
  const code = normalizeEssayCode(rawCode);
  const cleanId = String(submissionId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  return `${code}__${cleanId}`.slice(0, 128);
}

export async function upsertStudentEssayScoreNotice(
  exam: EssayExamRecord,
  submission: EssaySubmissionRecord,
  info: {
    totalScore: number;
    maxScore: number;
    teacherNote: string;
    gradedAtMs: number;
    returnedAtMs: number;
  },
): Promise<void> {
  if (!submission.id || !submission.submitterUid) return;
  const code = normalizeEssayCode(exam.code);
  const noticeId = buildEssayNoticeId(code, submission.id);
  const noticePath = `studentEssayNotices/${submission.submitterUid}/notices/${noticeId}`;
  const payload = {
    noticeId,
    examCode: code,
    submissionId: submission.id,
    ownerId: exam.ownerId,
    teacherName: clampText(exam.teacherName || 'Giáo viên', 200),
    examTitle: clampText(exam.title || 'Bài thi Tự luận', 240) || 'Bài thi Tự luận',
    subject: clampText(exam.subject || 'Toán học', 120),
    submitterUid: submission.submitterUid,
    classCode: String(submission.classCode || ''),
    studentName: clampText(submission.studentName, 200) || 'Học sinh',
    studentClass: clampText(submission.studentClass, 120) || '—',
    totalScore: Math.max(0, Math.min(100, Math.round((Number(info.totalScore) || 0) * 100) / 100)),
    maxScore: Math.max(1, Math.min(100, Math.round((Number(info.maxScore) || 10) * 100) / 100)),
    teacherNote: String(info.teacherNote || '').slice(0, 4000),
    gradedAtMs: Math.max(0, Math.round(Number(info.gradedAtMs) || Date.now())),
    returnedAtMs: Math.max(0, Math.round(Number(info.returnedAtMs) || Date.now())),
    seenByStudent: false,
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'studentEssayNotices', submission.submitterUid, 'notices', noticeId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, noticePath);
  }
}

export async function clearEssayManualGrading(
  rawCode: string,
  submissionId: string,
  submitterUid?: string,
): Promise<void> {
  const code = normalizeEssayCode(rawCode);
  if (!code || !submissionId) return;
  try {
    await updateDoc(doc(db, 'essayExams', code, 'submissions', submissionId), {
      manualGrading: null,
    });
    if (submitterUid) {
      await deleteDoc(
        doc(db, 'studentEssayNotices', submitterUid, 'notices', buildEssayNoticeId(code, submissionId)),
      ).catch(() => {});
    }
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `essayExams/${code}/submissions/${submissionId}`,
    );
  }
}

export async function setEssaySubmissionArchived(
  rawCode: string,
  submissionId: string,
  archived: boolean,
): Promise<void> {
  const code = normalizeEssayCode(rawCode);
  if (!code || !submissionId) return;
  try {
    await updateDoc(doc(db, 'essayExams', code, 'submissions', submissionId), {
      archived: Boolean(archived),
      archivedAtMs: archived ? Date.now() : 0,
    });
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `essayExams/${code}/submissions/${submissionId}`,
    );
  }
}

export async function batchSetEssaySubmissionsArchived(
  rawCode: string,
  submissionIds: string[],
  archived: boolean,
): Promise<void> {
  const code = normalizeEssayCode(rawCode);
  if (!code || submissionIds.length === 0) return;
  const nowMs = archived ? Date.now() : 0;
  try {
    for (let i = 0; i < submissionIds.length; i += 400) {
      const batch = writeBatch(db);
      for (const id of submissionIds.slice(i, i + 400)) {
        batch.update(doc(db, 'essayExams', code, 'submissions', id), {
          archived: Boolean(archived),
          archivedAtMs: nowMs,
        });
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `essayExams/${code}/submissions`);
  }
}

export async function quickSaveEssayScore(
  exam: EssayExamRecord,
  submission: EssaySubmissionRecord,
  input: {
    totalScore: number;
    maxScore?: number;
    teacherNote: string;
    returnToStudent?: boolean;
  },
): Promise<EssaySubmissionRecord> {
  if (!submission.id) {
    throw new Error('Thiếu mã bài nộp.');
  }
  const nowMs = Date.now();
  const prevMg = submission.manualGrading;
  const shouldReturn =
    input.returnToStudent !== undefined
      ? Boolean(input.returnToStudent)
      : Boolean(prevMg?.returnedToStudent);
  const returnedAtMs = shouldReturn ? prevMg?.returnedAtMs || nowMs : prevMg?.returnedAtMs;

  const savedManual = await saveEssayManualGrading(exam.code, submission.id, {
    stamps: prevMg?.stamps || [],
    totalScore: input.totalScore,
    maxScore: input.maxScore ?? prevMg?.maxScore ?? 10,
    teacherNote: input.teacherNote,
    ...(prevMg?.pageRotations ? { pageRotations: prevMg.pageRotations } : {}),
    gradedAtMs: nowMs,
    returnedToStudent: shouldReturn,
    ...(returnedAtMs ? { returnedAtMs } : {}),
  });

  if (shouldReturn) {
    await upsertStudentEssayScoreNotice(exam, submission, {
      totalScore: savedManual.totalScore,
      maxScore: savedManual.maxScore,
      teacherNote: savedManual.teacherNote,
      gradedAtMs: savedManual.gradedAtMs,
      returnedAtMs: savedManual.returnedAtMs || nowMs,
    });
  } else if (prevMg?.returnedToStudent && submission.submitterUid) {
    await deleteDoc(
      doc(
        db,
        'studentEssayNotices',
        submission.submitterUid,
        'notices',
        buildEssayNoticeId(exam.code, submission.id),
      ),
    ).catch(() => {});
  }

  return {
    ...submission,
    manualGrading: savedManual,
  };
}

export async function returnAndNotifyEssaySubmission(
  exam: EssayExamRecord,
  submission: EssaySubmissionRecord,
): Promise<EssaySubmissionRecord> {
  const effectiveScore = getEffectiveEssayScore(submission) ?? 0;
  const maxScore = submission.manualGrading?.maxScore || 10;
  const teacherNote =
    submission.manualGrading?.teacherNote ||
    submission.ocrReport?.teacherNote ||
    submission.ocrReport?.matchedSummary ||
    '';

  return quickSaveEssayScore(exam, submission, {
    totalScore: effectiveScore,
    maxScore,
    teacherNote,
    returnToStudent: true,
  });
}

export async function batchReturnAndNotifyEssaySubmissions(
  exam: EssayExamRecord,
  submissions: EssaySubmissionRecord[],
): Promise<EssaySubmissionRecord[]> {
  const code = normalizeEssayCode(exam.code);
  const valid = submissions.filter((s) => Boolean(s.id));
  if (!code || valid.length === 0) return [];
  const nowMs = Date.now();
  const updatedList: EssaySubmissionRecord[] = [];

  try {
    for (let i = 0; i < valid.length; i += 200) {
      const slice = valid.slice(i, i + 200);
      const batch = writeBatch(db);
      for (const sub of slice) {
        const subId = sub.id!;
        const prevMg = sub.manualGrading;
        const effective = getEffectiveEssayScore(sub) ?? 0;
        const maxScore = Math.max(1, Math.min(100, Math.round((prevMg?.maxScore || 10) * 100) / 100));
        const totalScore = Math.max(0, Math.min(100, Math.round(effective * 100) / 100));
        const teacherNote = String(
          prevMg?.teacherNote || sub.ocrReport?.teacherNote || sub.ocrReport?.matchedSummary || '',
        ).slice(0, 4000);
        const gradedAtMs = prevMg?.gradedAtMs || sub.ocrReport?.gradedAtMs || nowMs;
        const returnedAtMs = prevMg?.returnedAtMs || nowMs;

        const nextManual: EssayManualGrading = {
          stamps: prevMg?.stamps || [],
          totalScore,
          maxScore,
          teacherNote,
          ...(prevMg?.pageRotations ? { pageRotations: prevMg.pageRotations } : {}),
          gradedAtMs,
          returnedToStudent: true,
          returnedAtMs,
        };

        batch.update(doc(db, 'essayExams', code, 'submissions', subId), {
          manualGrading: nextManual,
        });

        if (sub.submitterUid) {
          const noticeId = buildEssayNoticeId(code, subId);
          batch.set(doc(db, 'studentEssayNotices', sub.submitterUid, 'notices', noticeId), {
            noticeId,
            examCode: code,
            submissionId: subId,
            ownerId: exam.ownerId,
            teacherName: clampText(exam.teacherName || 'Giáo viên', 200),
            examTitle: clampText(exam.title || 'Bài thi Tự luận', 240) || 'Bài thi Tự luận',
            subject: clampText(exam.subject || 'Toán học', 120),
            submitterUid: sub.submitterUid,
            classCode: String(sub.classCode || ''),
            studentName: clampText(sub.studentName, 200) || 'Học sinh',
            studentClass: clampText(sub.studentClass, 120) || '—',
            totalScore,
            maxScore,
            teacherNote,
            gradedAtMs,
            returnedAtMs,
            seenByStudent: false,
            updatedAt: serverTimestamp(),
          });
        }

        updatedList.push({
          ...sub,
          manualGrading: nextManual,
        });
      }
      await batch.commit();
    }
    return updatedList;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `essayExams/${code}/submissions`);
  }
}

export async function listStudentEssayScoreNotices(
  submitterUid: string,
  classCode?: string,
): Promise<EssayScoreNoticeRecord[]> {
  if (!submitterUid) return [];
  const path = `studentEssayNotices/${submitterUid}/notices`;
  const colRef = collection(db, 'studentEssayNotices', submitterUid, 'notices');
  const cleanClass = classCode ? normalizeClassCode(classCode) : '';
  try {
    const q = cleanClass
      ? query(
          colRef,
          where('submitterUid', '==', submitterUid),
          where('classCode', '==', cleanClass),
          limit(50),
        )
      : query(colRef, limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as EssayScoreNoticeRecord)
      .sort((a, b) => (b.returnedAtMs || 0) - (a.returnedAtMs || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function markEssayScoreNoticeSeen(
  submitterUid: string,
  noticeId: string,
): Promise<void> {
  if (!submitterUid || !noticeId) return;
  const path = `studentEssayNotices/${submitterUid}/notices/${noticeId}`;
  try {
    await updateDoc(doc(db, 'studentEssayNotices', submitterUid, 'notices', noticeId), {
      seenByStudent: true,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function fetchEssaySubmissionById(
  rawCode: string,
  submissionId: string,
): Promise<EssaySubmissionRecord | null> {
  const code = normalizeEssayCode(rawCode);
  const cleanId = String(submissionId || '').trim();
  if (!code || !cleanId) return null;
  try {
    const snap = await getDoc(doc(db, 'essayExams', code, 'submissions', cleanId));
    if (!snap.exists()) return null;
    return {
      id: snap.id,
      ...(snap.data() as Omit<EssaySubmissionRecord, 'id'>),
    };
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.GET,
      `essayExams/${code}/submissions/${cleanId}`,
    );
  }
}

export async function deleteEssaySubmission(
  rawCode: string,
  submissionId: string,
  submitterUid?: string,
): Promise<void> {
  const code = normalizeEssayCode(rawCode);
  if (!code || !submissionId) return;
  try {
    await deleteDoc(doc(db, 'essayExams', code, 'submissions', submissionId));
    if (submitterUid) {
      await deleteDoc(
        doc(db, 'studentEssayNotices', submitterUid, 'notices', buildEssayNoticeId(code, submissionId)),
      ).catch(() => {});
    }
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.DELETE,
      `essayExams/${code}/submissions/${submissionId}`,
    );
  }
}

export async function deleteAllEssaySubmissions(rawCode: string): Promise<number> {
  const code = normalizeEssayCode(rawCode);
  if (!code) return 0;
  let deleted = 0;
  try {
    while (true) {
      const snap = await getDocs(
        query(collection(db, 'essayExams', code, 'submissions'), limit(200)),
      );
      if (snap.empty) break;
      const batch = writeBatch(db);
      for (const d of snap.docs) {
        batch.delete(d.ref);
        const subData = d.data() as { submitterUid?: string };
        if (subData.submitterUid) {
          batch.delete(
            doc(db, 'studentEssayNotices', subData.submitterUid, 'notices', buildEssayNoticeId(code, d.id)),
          );
        }
      }
      await batch.commit();
      deleted += snap.size;
      if (snap.size < 200) break;
    }
    return deleted;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `essayExams/${code}/submissions`);
  }
}
