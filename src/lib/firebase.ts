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
  type TeacherAllowlistEntry,
  type UserProfile,
} from '../types/exam';

export const ADMIN_EMAIL = 'phanminhtamc3chilang@gmail.com';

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

export function normalizeEmail(raw: string): string {
  return String(raw ?? '').trim().toLowerCase().slice(0, FIELD_LIMITS.EMAIL_MAX);
}

export function normalizeVietnamPhone(raw: string): string {
  const digits = String(raw ?? '').replace(/[^0-9+]/g, '');
  if (!digits) return '';
  let normalized = digits;
  if (normalized.startsWith('+84')) {
    normalized = '0' + normalized.slice(3);
  } else if (normalized.startsWith('84') && normalized.length >= 10) {
    normalized = '0' + normalized.slice(2);
  }
  return normalized.replace(/[^0-9]/g, '').slice(0, FIELD_LIMITS.PHONE_MAX);
}

export function isAdminEmail(email?: string | null): boolean {
  return normalizeEmail(email || '') === ADMIN_EMAIL;
}

export async function fetchUserProfile(uid: string): Promise<UserProfile | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    return snap.data() as UserProfile;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function ensureAdminProfile(user: User): Promise<UserProfile> {
  const email = normalizeEmail(user.email || '');
  const displayName = clampString(user.displayName || 'Quản trị viên', FIELD_LIMITS.FULLNAME_MAX);
  const userRef = doc(db, 'users', user.uid);
  const path = `users/${user.uid}`;

  const existing = await fetchUserProfile(user.uid);
  if (existing && existing.role === 'admin' && existing.verifiedTeacher) {
    return existing;
  }

  try {
    if (existing) {
      await updateDoc(userRef, {
        displayName,
        phone: existing.phone || '',
        role: 'admin',
        verifiedTeacher: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(userRef, {
        uid: user.uid,
        email,
        displayName,
        phone: '',
        role: 'admin',
        verifiedTeacher: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existing ? OperationType.UPDATE : OperationType.CREATE, path);
  }

  return {
    uid: user.uid,
    email,
    displayName,
    phone: existing?.phone || '',
    role: 'admin',
    verifiedTeacher: true,
  };
}

export async function ensureStudentProfile(user: User): Promise<UserProfile> {
  if (!user.emailVerified) {
    throw new Error('Tài khoản Google chưa xác thực email.');
  }
  if (isAdminEmail(user.email)) {
    return ensureAdminProfile(user);
  }

  const existing = await fetchUserProfile(user.uid);
  if (existing) {
    return existing;
  }

  const email = normalizeEmail(user.email || '');
  const displayName = clampString(user.displayName || 'Học sinh', FIELD_LIMITS.FULLNAME_MAX);
  const userRef = doc(db, 'users', user.uid);
  const path = `users/${user.uid}`;

  try {
    await setDoc(userRef, {
      uid: user.uid,
      email,
      displayName,
      phone: '',
      role: 'student',
      verifiedTeacher: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  return {
    uid: user.uid,
    email,
    displayName,
    phone: '',
    role: 'student',
    verifiedTeacher: false,
  };
}

export interface TeacherActivationResult {
  status: 'verified' | 'invalid_phone' | 'not_authorized';
  profile?: UserProfile;
  message?: string;
}

export async function activateTeacherWithPhone(
  user: User,
  phoneInput: string,
): Promise<TeacherActivationResult> {
  if (!user.emailVerified) {
    return {
      status: 'not_authorized',
      message: 'Tài khoản Google chưa xác thực email.',
    };
  }

  if (isAdminEmail(user.email)) {
    const adminProfile = await ensureAdminProfile(user);
    return { status: 'verified', profile: adminProfile };
  }

  const existing = await fetchUserProfile(user.uid);
  if (existing && (existing.role === 'teacher' || existing.role === 'admin') && existing.verifiedTeacher) {
    return { status: 'verified', profile: existing };
  }

  const normalizedPhone = normalizeVietnamPhone(phoneInput);
  if (!FIELD_LIMITS.PHONE_PATTERN.test(normalizedPhone)) {
    return {
      status: 'invalid_phone',
      message: 'Số điện thoại không hợp lệ (nhập 9–11 chữ số, bắt đầu bằng 0, ví dụ 0912345678).',
    };
  }

  const email = normalizeEmail(user.email || '');
  const displayName = clampString(user.displayName || 'Giáo viên', FIELD_LIMITS.FULLNAME_MAX);
  const userRef = doc(db, 'users', user.uid);

  try {
    if (existing) {
      await updateDoc(userRef, {
        displayName,
        phone: normalizedPhone,
        role: 'teacher',
        verifiedTeacher: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(userRef, {
        uid: user.uid,
        email,
        displayName,
        phone: normalizedPhone,
        role: 'teacher',
        verifiedTeacher: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    return {
      status: 'verified',
      profile: {
        uid: user.uid,
        email,
        displayName,
        phone: normalizedPhone,
        role: 'teacher',
        verifiedTeacher: true,
      },
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message.toLowerCase() : '';
    const code = (error as { code?: string })?.code || '';
    if (code === 'permission-denied' || msg.includes('permission') || msg.includes('insufficient')) {
      return {
        status: 'not_authorized',
        message:
          'Email Google hoặc SĐT chưa khớp với danh sách Giáo viên đã được cấp quyền (hoặc tài khoản đang tạm khóa). Hãy kiểm tra lại SĐT hoặc liên hệ quản trị viên.',
      };
    }
    handleFirestoreError(error, existing ? OperationType.UPDATE : OperationType.CREATE, `users/${user.uid}`);
  }
}

export async function listTeacherAllowlist(): Promise<TeacherAllowlistEntry[]> {
  const path = 'teacherAllowlist';
  try {
    const q = query(collection(db, path), limit(200));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as TeacherAllowlistEntry);
    return items.sort((a, b) => {
      const ta = a.updatedAt?.toMillis?.() ?? 0;
      const tb = b.updatedAt?.toMillis?.() ?? 0;
      return tb - ta;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function grantTeacherAccess(input: {
  email: string;
  phone: string;
  fullName?: string;
  school?: string;
  active?: boolean;
}): Promise<TeacherAllowlistEntry> {
  const user = auth.currentUser;
  if (!user || !isAdminEmail(user.email)) {
    throw new Error('Chỉ quản trị viên mới có quyền cấp tài khoản Giáo viên.');
  }

  const email = normalizeEmail(input.email);
  if (!FIELD_LIMITS.EMAIL_PATTERN.test(email)) {
    throw new Error('Email Gmail giáo viên không hợp lệ.');
  }

  const phone = normalizeVietnamPhone(input.phone);
  if (!FIELD_LIMITS.PHONE_PATTERN.test(phone)) {
    throw new Error('Số điện thoại giáo viên không hợp lệ (9–11 chữ số, bắt đầu bằng 0).');
  }

  const fullName = clampString(input.fullName || '', FIELD_LIMITS.FULLNAME_MAX);
  const school = clampString(input.school || '', FIELD_LIMITS.SCHOOL_MAX);
  const active = input.active !== false;

  const ref = doc(db, 'teacherAllowlist', email);
  const path = `teacherAllowlist/${email}`;

  let existsAlready = false;
  try {
    const snap = await getDoc(ref);
    existsAlready = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  try {
    if (existsAlready) {
      await updateDoc(ref, {
        phone,
        fullName,
        school,
        active,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        email,
        phone,
        fullName,
        school,
        active,
        grantedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existsAlready ? OperationType.UPDATE : OperationType.CREATE, path);
  }

  return {
    email,
    phone,
    fullName,
    school,
    active,
    grantedBy: user.uid,
  };
}

export async function toggleTeacherAllowlistActive(emailRaw: string, active: boolean): Promise<void> {
  const email = normalizeEmail(emailRaw);
  const path = `teacherAllowlist/${email}`;
  try {
    await updateDoc(doc(db, 'teacherAllowlist', email), {
      active,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function revokeTeacherAllowlist(emailRaw: string): Promise<void> {
  const email = normalizeEmail(emailRaw);
  const path = `teacherAllowlist/${email}`;
  try {
    await deleteDoc(doc(db, 'teacherAllowlist', email));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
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
    if (existingSnap.exists()) {
      const existingData = existingSnap.data() as Partial<ExamKeyRecord>;
      if (existingData.ownerId && existingData.ownerId !== user.uid) {
        // Never touch another account's exam code — allocate a fresh unique code
        code = generateExamCode() + Math.floor(Math.random() * 90 + 10);
        existsAlready = false;
      } else {
        existsAlready = true;
      }
    }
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
  const currentUser = auth.currentUser;
  if (!currentUser || !ownerId || currentUser.uid !== ownerId) {
    return [];
  }
  const path = 'keys';
  try {
    const q = query(collection(db, path), where('ownerId', '==', ownerId), limit(200));
    const snap = await getDocs(q);
    const items = snap.docs
      .map((d) => d.data() as ExamKeyRecord)
      .filter((item) => item.ownerId === ownerId);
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
