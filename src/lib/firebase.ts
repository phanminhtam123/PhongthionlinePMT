import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  FIELD_LIMITS,
  type ExamDraft,
  type ExamKeyRecord,
  type ParsedQuestion,
  type PublishedExam,
  type SubmissionRecord,
} from '../types/exam';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

export function subscribeAuth(cb: (user: User | null) => void) {
  return onAuthStateChanged(auth, cb);
}

export async function loginWithGoogle(): Promise<User> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (
      typeof window !== 'undefined' &&
      window.self === window.top &&
      (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment')
    ) {
      await signInWithRedirect(auth, googleProvider);
      return new Promise<never>(() => {});
    }
    throw err;
  }
}

export async function logoutUser(): Promise<void> {
  await signOut(auth);
}

function clampString(val: string, max: number): string {
  return String(val ?? '').trim().slice(0, max);
}

function generateExamCode(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export async function saveExamToCloud(
  draft: ExamDraft,
  parsedQuestions: ParsedQuestion[],
): Promise<ExamKeyRecord> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Vui lòng đăng nhập Google để lưu đề lên đám mây.');
  }
  if (!user.emailVerified) {
    throw new Error('Tài khoản Google chưa xác thực email.');
  }

  const trimmedName = clampString(draft.name, FIELD_LIMITS.NAME_MAX);
  if (trimmedName.length < FIELD_LIMITS.NAME_MIN) {
    throw new Error('Tên kỳ thi không được để trống.');
  }
  const trimmedSrc = draft.src.slice(0, FIELD_LIMITS.SRC_MAX);
  if (trimmedSrc.length < FIELD_LIMITS.SRC_MIN) {
    throw new Error('Nội dung đề thi không được để trống.');
  }
  const boundedQs = parsedQuestions.slice(0, FIELD_LIMITS.MAX_QUESTIONS);
  if (boundedQs.length === 0) {
    throw new Error('Đề thi chưa có câu hỏi hợp lệ.');
  }

  const minutes = Math.min(
    FIELD_LIMITS.MINUTES_MAX,
    Math.max(FIELD_LIMITS.MINUTES_MIN, Math.round(Number(draft.minutes) || 15)),
  );
  const school = clampString(draft.school, FIELD_LIMITS.SCHOOL_MAX);
  const cls = clampString(draft.cls, FIELD_LIMITS.CLS_MAX);

  let code = draft.code.trim().toLowerCase();
  if (!code || !FIELD_LIMITS.CODE_PATTERN.test(code) || code.length < FIELD_LIMITS.CODE_MIN) {
    code = generateExamCode();
  }
  code = code.slice(0, FIELD_LIMITS.CODE_MAX);

  const keyRef = doc(db, 'keys', code);
  const examRef = doc(db, 'exams', code);

  let existsAlready = false;
  try {
    const existingSnap = await getDoc(keyRef);
    existsAlready = existingSnap.exists();
  } catch (error) {
    // If permission denied on get because someone else owns that random code, regenerate
    if (error instanceof Error && error.message.toLowerCase().includes('permission')) {
      code = generateExamCode() + Math.floor(Math.random() * 90 + 10);
      existsAlready = false;
    } else {
      handleFirestoreError(error, OperationType.GET, `keys/${code}`);
    }
  }

  const finalKeyRef = doc(db, 'keys', code);
  const finalExamRef = doc(db, 'exams', code);

  const studentQuestions = boundedQs.map(({ type, t, o }) => ({ type, t, o }));
  const answerKeys = draft.show ? boundedQs.map((q) => q.a) : [];

  try {
    const batch = writeBatch(db);
    if (existsAlready) {
      batch.update(finalKeyRef, {
        name: trimmedName,
        school,
        cls,
        minutes,
        show: Boolean(draft.show),
        src: trimmedSrc,
        questionCount: boundedQs.length,
        updatedAt: serverTimestamp(),
      });
      batch.update(finalExamRef, {
        name: trimmedName,
        school,
        cls,
        minutes,
        show: Boolean(draft.show),
        qs: studentQuestions,
        ans: answerKeys,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(finalKeyRef, {
        code,
        ownerId: user.uid,
        name: trimmedName,
        school,
        cls,
        minutes,
        show: Boolean(draft.show),
        src: trimmedSrc,
        questionCount: boundedQs.length,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(finalExamRef, {
        code,
        ownerId: user.uid,
        name: trimmedName,
        school,
        cls,
        minutes,
        show: Boolean(draft.show),
        qs: studentQuestions,
        ans: answerKeys,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      existsAlready ? OperationType.UPDATE : OperationType.CREATE,
      `keys/${code}`,
    );
  }

  return {
    code,
    ownerId: user.uid,
    name: trimmedName,
    school,
    cls,
    minutes,
    show: Boolean(draft.show),
    src: trimmedSrc,
    questionCount: boundedQs.length,
  };
}

export async function listTeacherExams(ownerId: string): Promise<ExamKeyRecord[]> {
  const path = 'keys';
  try {
    const q = query(collection(db, path), where('ownerId', '==', ownerId), limit(100));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as ExamKeyRecord);
    return items.sort((a, b) => {
      const ta = a.updatedAt?.toMillis?.() ?? 0;
      const tb = b.updatedAt?.toMillis?.() ?? 0;
      return tb - ta;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteExamFromCloud(code: string): Promise<void> {
  const path = `keys/${code}`;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'keys', code));
    batch.delete(doc(db, 'exams', code));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchPublishedExam(code: string): Promise<PublishedExam | null> {
  const cleanCode = code.trim().toLowerCase();
  if (!FIELD_LIMITS.CODE_PATTERN.test(cleanCode) || cleanCode.length < FIELD_LIMITS.CODE_MIN) {
    return null;
  }
  const path = `exams/${cleanCode}`;
  try {
    const snap = await getDoc(doc(db, 'exams', cleanCode));
    if (!snap.exists()) return null;
    return snap.data() as PublishedExam;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function fetchMySubmission(
  examCode: string,
  studentUid: string,
): Promise<SubmissionRecord | null> {
  const path = `exams/${examCode}/submissions/${studentUid}`;
  try {
    const snap = await getDoc(doc(db, 'exams', examCode, 'submissions', studentUid));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as SubmissionRecord) };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function submitExamAnswers(
  examCode: string,
  studentName: string,
  studentClass: string,
  answers: string[],
  isExamOwnerPreview: boolean,
): Promise<SubmissionRecord> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Em hãy đăng nhập Google để nộp bài cho giáo viên.');
  }
  const cleanName = clampString(studentName, FIELD_LIMITS.STUDENT_NAME_MAX);
  if (cleanName.length < FIELD_LIMITS.STUDENT_NAME_MIN) {
    throw new Error('Em hãy nhập họ và tên.');
  }
  const cleanClass = clampString(studentClass, FIELD_LIMITS.STUDENT_CLASS_MAX);
  const cleanAnswers = answers
    .slice(0, FIELD_LIMITS.MAX_QUESTIONS)
    .map((a) => String(a ?? '').slice(0, 120));

  const subRef = doc(db, 'exams', examCode, 'submissions', user.uid);
  const path = `exams/${examCode}/submissions/${user.uid}`;

  let existingSub = false;
  if (isExamOwnerPreview) {
    try {
      const snap = await getDoc(subRef);
      existingSub = snap.exists();
    } catch {
      existingSub = false;
    }
  }

  try {
    if (existingSub && isExamOwnerPreview) {
      await updateDoc(subRef, {
        studentName: cleanName,
        studentClass: cleanClass,
        answers: cleanAnswers,
        submittedAt: serverTimestamp(),
      });
    } else {
      await setDoc(subRef, {
        examCode,
        studentUid: user.uid,
        studentName: cleanName,
        studentClass: cleanClass,
        answers: cleanAnswers,
        status: 'submitted',
        submittedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(
      error,
      existingSub ? OperationType.UPDATE : OperationType.CREATE,
      path,
    );
  }

  return {
    id: user.uid,
    examCode,
    studentUid: user.uid,
    studentName: cleanName,
    studentClass: cleanClass,
    answers: cleanAnswers,
    status: 'submitted',
  };
}

export async function listExamSubmissions(examCode: string): Promise<SubmissionRecord[]> {
  const path = `exams/${examCode}/submissions`;
  try {
    const q = query(collection(db, 'exams', examCode, 'submissions'), limit(200));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as SubmissionRecord),
    }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteSubmission(examCode: string, studentUid: string): Promise<void> {
  const path = `exams/${examCode}/submissions/${studentUid}`;
  try {
    await deleteDoc(doc(db, 'exams', examCode, 'submissions', studentUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
