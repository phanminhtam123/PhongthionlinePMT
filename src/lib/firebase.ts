import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  setPersistence,
  browserLocalPersistence,
  indexedDBLocalPersistence,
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
  normalizeExamMinutes,
  type ExamDraft,
  type ExamKeyRecord,
  type ParsedQuestion,
  type PublishedExam,
  type StudentRegistrationRecord,
  type StudentRegistrationStatus,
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

export function formatFirestoreErrorForUser(error: unknown, fallback: string): string {
  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  let parsed: Partial<FirestoreErrorInfo> | null = null;
  if (rawMessage.trim().startsWith('{')) {
    try {
      const obj = JSON.parse(rawMessage);
      if (obj && typeof obj === 'object' && typeof obj.error === 'string') {
        parsed = obj as Partial<FirestoreErrorInfo>;
      }
    } catch {
      parsed = null;
    }
  }

  const underlying = (parsed?.error || rawMessage).toLowerCase();
  const path = String(parsed?.path || '');

  if (underlying.includes('exceeds the maximum allowed size') || underlying.includes('too large')) {
    return 'Nội dung đề thi hoặc ảnh nhúng vượt quá giới hạn 1 MB của máy chủ. Hãy nén nhỏ hoặc bớt ảnh trong đề rồi lưu lại.';
  }
  if (underlying.includes('quota') || underlying.includes('resource-exhausted')) {
    return 'Hệ thống đã chạm giới hạn lưu trữ tạm thời. Vui lòng thử lại sau.';
  }
  if (underlying.includes('offline') || underlying.includes('unavailable') || underlying.includes('network')) {
    return 'Không thể kết nối máy chủ. Hãy kiểm tra kết nối mạng và thử lại.';
  }
  if (underlying.includes('permission') || underlying.includes('insufficient')) {
    if (path.includes('/submissions')) {
      return 'Không thể ghi nhận bài nộp (có thể em đã nộp đề này trước đó hoặc phiên đăng nhập đã hết hạn). Hãy tải lại trang.';
    }
    if (path.startsWith('teacherAllowlist')) {
      return 'Chỉ tài khoản Quản trị viên mới có quyền quản lý danh sách Giáo viên.';
    }
    if (path.startsWith('keys/') || path.startsWith('exams/')) {
      return 'Không có quyền lưu hoặc cập nhật đề thi này. Hãy kiểm tra tài khoản Giáo viên đã xác thực, hoặc đăng xuất rồi đăng nhập lại.';
    }
    return 'Tài khoản hiện tại không đủ quyền thực hiện thao tác này. Hãy thử đăng xuất và đăng nhập lại.';
  }

  if (!parsed && rawMessage.trim()) {
    return rawMessage.trim();
  }
  return fallback;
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

export interface PendingAuthIntent {
  role: 'teacher' | 'student';
  phone?: string;
  ts: number;
}

const PENDING_AUTH_INTENT_KEY = 'math_exam_pending_auth_intent';
const PENDING_AUTH_TTL_MS = 10 * 60 * 1000;

export function isStandalonePWA(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.matchMedia?.('(display-mode: fullscreen)').matches ||
    window.matchMedia?.('(display-mode: minimal-ui)').matches ||
    nav.standalone === true
  );
}

function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function savePendingAuthIntent(intent?: Omit<PendingAuthIntent, 'ts'>): void {
  if (!intent || typeof window === 'undefined') return;
  const payload = JSON.stringify({ ...intent, ts: Date.now() });
  try {
    sessionStorage.setItem(PENDING_AUTH_INTENT_KEY, payload);
  } catch {
    // ignore storage errors
  }
  try {
    localStorage.setItem(PENDING_AUTH_INTENT_KEY, payload);
  } catch {
    // ignore storage errors
  }
}

export function peekPendingAuthIntent(): PendingAuthIntent | null {
  if (typeof window === 'undefined') return null;
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(PENDING_AUTH_INTENT_KEY) || localStorage.getItem(PENDING_AUTH_INTENT_KEY);
  } catch {
    raw = null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PendingAuthIntent;
    if (
      parsed &&
      (parsed.role === 'teacher' || parsed.role === 'student') &&
      typeof parsed.ts === 'number' &&
      Date.now() - parsed.ts <= PENDING_AUTH_TTL_MS
    ) {
      return parsed;
    }
  } catch {
    // ignore malformed storage
  }
  clearPendingAuthIntent();
  return null;
}

export function clearPendingAuthIntent(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(PENDING_AUTH_INTENT_KEY);
  } catch {
    // ignore
  }
  try {
    localStorage.removeItem(PENDING_AUTH_INTENT_KEY);
  } catch {
    // ignore
  }
}

async function ensureAuthPersistence(): Promise<void> {
  try {
    await setPersistence(auth, indexedDBLocalPersistence);
  } catch {
    try {
      await setPersistence(auth, browserLocalPersistence);
    } catch {
      // keep default Firebase persistence
    }
  }
}
void ensureAuthPersistence();

export async function resolveGoogleRedirectResult(): Promise<{
  user: User | null;
  intent: PendingAuthIntent | null;
  error?: unknown;
}> {
  const intent = peekPendingAuthIntent();
  try {
    const result = await getRedirectResult(auth);
    return {
      user: result?.user ?? null,
      intent,
    };
  } catch (error) {
    console.error('Google redirect auth error:', error);
    clearPendingAuthIntent();
    return {
      user: null,
      intent,
      error,
    };
  }
}

export function subscribeAuth(cb: (user: User | null) => void) {
  return onAuthStateChanged(auth, cb);
}

export async function loginWithGoogle(
  intent?: Omit<PendingAuthIntent, 'ts'>,
): Promise<User> {
  const isTopLevel = typeof window !== 'undefined' && window.self === window.top;
  const standalone = isStandalonePWA();

  // iOS standalone PWAs (added to Home Screen) cannot communicate back via window.opener
  // from signInWithPopup; redirect flow works natively inside the standalone window.
  if (isTopLevel && standalone && isIOSDevice()) {
    savePendingAuthIntent(intent);
    await signInWithRedirect(auth, googleProvider);
    return new Promise<never>(() => {});
  }

  try {
    const result = await signInWithPopup(auth, googleProvider);
    clearPendingAuthIntent();
    return result.user;
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    const shouldFallbackToRedirect =
      isTopLevel &&
      (code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment' ||
        code === 'auth/internal-error' ||
        code === 'auth/web-storage-unsupported' ||
        (standalone &&
          code !== 'auth/popup-closed-by-user' &&
          code !== 'auth/cancelled-popup-request' &&
          code !== 'auth/unauthorized-domain' &&
          code !== 'auth/network-request-failed' &&
          code !== 'auth/user-disabled'));

    if (shouldFallbackToRedirect) {
      savePendingAuthIntent(intent);
      await signInWithRedirect(auth, googleProvider);
      return new Promise<never>(() => {});
    }

    console.error('Google Sign-In error:', code || 'unknown', err);
    throw err;
  }
}

export async function logoutUser(): Promise<void> {
  await signOut(auth);
}

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

export function utf8ByteLength(val: string): number {
  const str = String(val ?? '');
  if (utf8Encoder) {
    return utf8Encoder.encode(str).length;
  }
  return unescape(encodeURIComponent(str)).length;
}

/** Clamp a string so its UTF-8 byte length (used by Firestore Rules string.size()) never exceeds maxBytes. */
function clampUtf8Bytes(val: string, maxBytes: number): string {
  const trimmed = String(val ?? '').trim();
  if (utf8ByteLength(trimmed) <= maxBytes) return trimmed;
  let bytes = 0;
  let end = 0;
  for (const ch of trimmed) {
    const chBytes = utf8ByteLength(ch);
    if (bytes + chBytes > maxBytes) break;
    bytes += chBytes;
    end += ch.length;
  }
  return trimmed.slice(0, end).trim();
}

export function normalizeEmail(raw: string): string {
  return clampUtf8Bytes(String(raw ?? '').toLowerCase(), FIELD_LIMITS.EMAIL_MAX);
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
  const displayName = clampUtf8Bytes(user.displayName || 'Quản trị viên', FIELD_LIMITS.FULLNAME_MAX);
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
  const displayName = clampUtf8Bytes(user.displayName || 'Học sinh', FIELD_LIMITS.FULLNAME_MAX);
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
  const displayName = clampUtf8Bytes(user.displayName || 'Giáo viên', FIELD_LIMITS.FULLNAME_MAX);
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

  const fullName = clampUtf8Bytes(input.fullName || '', FIELD_LIMITS.FULLNAME_MAX);
  const school = clampUtf8Bytes(input.school || '', FIELD_LIMITS.SCHOOL_MAX);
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

export async function submitStudentRegistration(input: {
  email: string;
  phone: string;
  fullName: string;
  cls: string;
  school: string;
}): Promise<StudentRegistrationRecord> {
  const email = normalizeEmail(input.email);
  if (!FIELD_LIMITS.EMAIL_PATTERN.test(email)) {
    throw new Error('Email học sinh không hợp lệ (VD: hocsinh@gmail.com).');
  }

  const phone = normalizeVietnamPhone(input.phone);
  if (!FIELD_LIMITS.PHONE_PATTERN.test(phone)) {
    throw new Error('Số điện thoại không hợp lệ (nhập 9–11 chữ số, bắt đầu bằng 0, ví dụ 0912345678).');
  }

  const fullName = clampUtf8Bytes(input.fullName, FIELD_LIMITS.FULLNAME_MAX);
  if (!fullName) {
    throw new Error('Vui lòng nhập Họ và tên học sinh.');
  }

  const cls = clampUtf8Bytes(input.cls, FIELD_LIMITS.CLS_MAX);
  if (!cls) {
    throw new Error('Vui lòng nhập Lớp.');
  }

  const school = clampUtf8Bytes(input.school, FIELD_LIMITS.SCHOOL_MAX);
  if (!school) {
    throw new Error('Vui lòng nhập Tên trường.');
  }

  const ref = doc(db, 'studentRegistrations', email);
  const path = `studentRegistrations/${email}`;

  try {
    await setDoc(ref, {
      email,
      phone,
      fullName,
      cls,
      school,
      status: 'pending',
      reviewedBy: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    const code = (error as { code?: string })?.code || '';
    const msg = error instanceof Error ? error.message.toLowerCase() : '';
    if (code === 'permission-denied' || msg.includes('permission') || msg.includes('insufficient')) {
      throw new Error(
        'Email này đã gửi đăng ký trước đó rồi. Yêu cầu đang nằm trong trang quản trị chờ duyệt — em hãy chờ quản trị viên duyệt hoặc liên hệ giáo viên.',
      );
    }
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  return {
    email,
    phone,
    fullName,
    cls,
    school,
    status: 'pending',
    reviewedBy: '',
  };
}

export async function fetchMyStudentRegistration(
  emailRaw?: string | null,
): Promise<StudentRegistrationRecord | null> {
  const email = normalizeEmail(emailRaw || '');
  if (!email || !FIELD_LIMITS.EMAIL_PATTERN.test(email)) return null;
  try {
    const snap = await getDoc(doc(db, 'studentRegistrations', email));
    if (!snap.exists()) return null;
    return snap.data() as StudentRegistrationRecord;
  } catch {
    return null;
  }
}

export async function listStudentRegistrations(): Promise<StudentRegistrationRecord[]> {
  const path = 'studentRegistrations';
  try {
    const q = query(collection(db, path), limit(200));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as StudentRegistrationRecord);
    const rank: Record<StudentRegistrationStatus, number> = {
      pending: 0,
      approved: 1,
      rejected: 2,
    };
    return items.sort((a, b) => {
      const rDiff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
      if (rDiff !== 0) return rDiff;
      const ta = a.updatedAt?.toMillis?.() ?? 0;
      const tb = b.updatedAt?.toMillis?.() ?? 0;
      return tb - ta;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function reviewStudentRegistration(
  emailRaw: string,
  status: StudentRegistrationStatus,
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !isAdminEmail(user.email)) {
    throw new Error('Chỉ quản trị viên mới có quyền duyệt đăng ký học sinh.');
  }
  const email = normalizeEmail(emailRaw);
  const path = `studentRegistrations/${email}`;
  try {
    await updateDoc(doc(db, 'studentRegistrations', email), {
      status,
      reviewedBy: user.uid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteStudentRegistration(emailRaw: string): Promise<void> {
  const email = normalizeEmail(emailRaw);
  const path = `studentRegistrations/${email}`;
  try {
    await deleteDoc(doc(db, 'studentRegistrations', email));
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

  const trimmedName = clampUtf8Bytes(draft.name, FIELD_LIMITS.NAME_MAX);
  if (trimmedName.length < FIELD_LIMITS.NAME_MIN) {
    throw new Error('Tên kỳ thi không được để trống.');
  }
  const rawSrc = String(draft.src ?? '');
  if (rawSrc.trim().length < FIELD_LIMITS.SRC_MIN) {
    throw new Error('Nội dung đề thi không được để trống.');
  }
  const srcBytes = utf8ByteLength(rawSrc);
  if (srcBytes > FIELD_LIMITS.SRC_MAX) {
    throw new Error(
      `Nội dung đề thi (${Math.round(srcBytes / 1024)} KB) vượt giới hạn ${Math.round(FIELD_LIMITS.SRC_MAX / 1024)} KB của đám mây (thường do nhiều ảnh độ phân giải cao). Hãy giảm bớt ảnh hoặc xuất file HTML rời.`,
    );
  }
  const trimmedSrc = rawSrc;
  const boundedQs = parsedQuestions.slice(0, FIELD_LIMITS.MAX_QUESTIONS);
  if (boundedQs.length === 0) {
    throw new Error('Đề thi chưa có câu hỏi hợp lệ.');
  }

  const minutes = normalizeExamMinutes(draft.minutes);
  const school = clampUtf8Bytes(draft.school, FIELD_LIMITS.SCHOOL_MAX);
  const cls = clampUtf8Bytes(draft.cls, FIELD_LIMITS.CLS_MAX);

  let code = draft.code.trim().toLowerCase();
  if (!code || !FIELD_LIMITS.CODE_PATTERN.test(code) || code.length < FIELD_LIMITS.CODE_MIN) {
    code = generateExamCode();
  }
  code = code.slice(0, FIELD_LIMITS.CODE_MAX);

  const keyRef = doc(db, 'keys', code);
  const examRef = doc(db, 'exams', code);

  let keyExists = false;
  let examExists = false;
  let needFreshCode = false;

  try {
    const existingKeySnap = await getDoc(keyRef);
    if (existingKeySnap.exists()) {
      const existingData = existingKeySnap.data() as Partial<ExamKeyRecord>;
      if (existingData.ownerId && existingData.ownerId !== user.uid) {
        needFreshCode = true;
      } else {
        keyExists = true;
      }
    }
  } catch (error) {
    const errMsg = error instanceof Error ? error.message.toLowerCase() : '';
    const errCode = (error as { code?: string })?.code || '';
    if (errCode === 'permission-denied' || errMsg.includes('permission') || errMsg.includes('insufficient')) {
      // Another account may own this code — allocate a fresh unique code
      needFreshCode = true;
    } else {
      handleFirestoreError(error, OperationType.GET, `keys/${code}`);
    }
  }

  if (!needFreshCode) {
    try {
      const existingExamSnap = await getDoc(examRef);
      if (existingExamSnap.exists()) {
        const existingExamData = existingExamSnap.data() as Partial<PublishedExam>;
        if (existingExamData.ownerId && existingExamData.ownerId !== user.uid) {
          needFreshCode = true;
        } else {
          examExists = true;
        }
      }
    } catch {
      // Ignore transient read error on exams/{code}; treat as not existing if key also didn't exist
      examExists = keyExists;
    }
  }

  if (needFreshCode) {
    code = generateExamCode() + Math.floor(Math.random() * 90 + 10);
    keyExists = false;
    examExists = false;
  }

  const finalKeyRef = doc(db, 'keys', code);
  const finalExamRef = doc(db, 'exams', code);

  const studentQuestions = boundedQs.map(({ type, t, o }) => ({
    type: type || 'mc',
    t: String(t ?? ''),
    o: Array.isArray(o) ? o.map((opt) => String(opt ?? '')) : [],
  }));
  const answerKeys = draft.show ? boundedQs.map((q) => String(q.a ?? '')) : [];

  const publishedPayloadBytes = utf8ByteLength(JSON.stringify({ qs: studentQuestions, ans: answerKeys }));
  if (publishedPayloadBytes > 880000) {
    throw new Error(
      `Dung lượng đề thi xuất bản (${Math.round(publishedPayloadBytes / 1024)} KB) vượt giới hạn lưu trữ đám mây (do ảnh minh họa quá lớn). Hãy nén ảnh hoặc xuất file HTML rời.`,
    );
  }

  try {
    const batch = writeBatch(db);
    if (keyExists) {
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
    }

    if (examExists) {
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
      keyExists || examExists ? OperationType.UPDATE : OperationType.CREATE,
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
  if (!user.emailVerified) {
    throw new Error('Tài khoản Google chưa xác thực email.');
  }
  const cleanName = clampUtf8Bytes(studentName, FIELD_LIMITS.STUDENT_NAME_MAX);
  if (cleanName.length < FIELD_LIMITS.STUDENT_NAME_MIN) {
    throw new Error('Em hãy nhập họ và tên.');
  }
  const cleanClass = clampUtf8Bytes(studentClass, FIELD_LIMITS.STUDENT_CLASS_MAX);
  const cleanAnswers = answers
    .slice(0, FIELD_LIMITS.MAX_QUESTIONS)
    .map((a) => clampUtf8Bytes(String(a ?? ''), 120));

  const subRef = doc(db, 'exams', examCode, 'submissions', user.uid);
  const path = `exams/${examCode}/submissions/${user.uid}`;

  let existingSub = false;
  try {
    const snap = await getDoc(subRef);
    existingSub = snap.exists();
  } catch {
    existingSub = false;
  }

  if (existingSub && !isExamOwnerPreview) {
    throw new Error('Em đã nộp bài thi này trước đó rồi. Mỗi tài khoản học sinh chỉ được nộp một lần.');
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
