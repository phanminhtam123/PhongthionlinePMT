import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  getRedirectResult,
  setPersistence,
  browserLocalPersistence,
  indexedDBLocalPersistence,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import {
  initializeFirestore,
  enableNetwork,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getCountFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  collection,
  query,
  where,
  limit,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  computeClassroomAccountHashLocal,
  deriveClassroomAuthKeyLocal,
  generateClassroomSaltLocal,
  generateEphemeralSessionTokenLocal,
  isValidHex64,
  isValidSaltHex,
  normalizeStudentAccountId,
} from './studentAuthCrypto';
import { optimizeEssayImageFile } from './essayCrypto';
import {
  FIELD_LIMITS,
  generateRoomCode,
  getSubmissionAttemptCount,
  getSubmissionAttempts,
  hasAnyStudentResult,
  normalizeExamMinutes,
  normalizeMaxAttempts,
  normalizeRoomCode,
  resolveExamAntiCheatConfig,
  resolveExamResultOptions,
  resolveExamShuffleConfig,
  validateSolutionVideoUrl,
  type AntiCheatReport,
  type ClassroomMemberRecord,
  type ClassroomRecord,
  type ClassroomStudentSession,
  type ExamAntiCheatConfig,
  type ExamDraft,
  type ExamKeyRecord,
  type ExamResultOptions,
  type ExamRoomAssignmentRecord,
  type ExamRoomAssignmentStatus,
  type ExamRoomRecord,
  type ExamRoomStatus,
  type ParsedQuestion,
  type PublishedExam,
  type QuestionAttachmentImageItem,
  type QuestionSubmissionAttachment,
  type StudentRegistrationRecord,
  type StudentRegistrationSettings,
  type StudentRegistrationStatus,
  type SubmissionAttempt,
  type SubmissionRecord,
  type TeacherAllowlistEntry,
  type UserProfile,
} from '../types/exam';

export const ADMIN_EMAIL = 'phanminhtamc3chilang@gmail.com';

const app = initializeApp(firebaseConfig);
export const db = initializeFirestore(
  app,
  {
    experimentalAutoDetectLongPolling: true,
    experimentalLongPollingOptions: {
      timeoutSeconds: 20,
    },
  },
  firebaseConfig.firestoreDatabaseId,
);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.addScope('email');
googleProvider.addScope('profile');
googleProvider.setCustomParameters({ prompt: 'select_account' });
// Streamlined provider for students (1-tap sign-in when already logged into a single Google account)
const studentGoogleProvider = new GoogleAuthProvider();
studentGoogleProvider.addScope('email');
studentGoogleProvider.addScope('profile');

// Lightweight in-memory TTL caches to eliminate duplicate Firestore round-trips during login & exam entry
const CACHE_TTL_MS = 60_000;
interface TimedCacheEntry<T> {
  value: T;
  ts: number;
}
const userProfileCache = new Map<string, TimedCacheEntry<UserProfile>>();
const classroomCache = new Map<string, TimedCacheEntry<ClassroomRecord>>();
const examRoomCache = new Map<string, TimedCacheEntry<ExamRoomRecord>>();
const publishedExamCache = new Map<string, TimedCacheEntry<PublishedExam>>();
const submissionCache = new Map<string, TimedCacheEntry<SubmissionRecord>>();
let studentRegSettingsCache: TimedCacheEntry<StudentRegistrationSettings> | null = null;

function readTimedCache<T>(map: Map<string, TimedCacheEntry<T>>, key: string): T | undefined {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    map.delete(key);
    return undefined;
  }
  return entry.value;
}

function writeTimedCache<T>(map: Map<string, TimedCacheEntry<T>>, key: string, value: T): void {
  map.set(key, { value, ts: Date.now() });
}

export function clearUserSessionCaches(): void {
  userProfileCache.clear();
  submissionCache.clear();
}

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
      return 'Không thể ghi nhận bài nộp (có thể đề đã bị khóa, em đã hết số lượt làm bài cho phép, hoặc phiên đăng nhập đã hết hạn). Hãy tải lại trang.';
    }
    if (path.startsWith('teacherAllowlist')) {
      return 'Chỉ tài khoản Quản trị viên mới có quyền quản lý danh sách Giáo viên.';
    }
    if (path.startsWith('appSettings')) {
      return 'Chỉ tài khoản Quản trị viên mới có quyền thay đổi cài đặt đăng ký Học sinh.';
    }
    if (path.startsWith('keys/') || path.startsWith('exams/')) {
      return 'Không có quyền lưu hoặc cập nhật đề thi này. Hãy kiểm tra tài khoản Giáo viên đã xác thực, hoặc đăng xuất rồi đăng nhập lại.';
    }
    if (path.startsWith('teacherVideos')) {
      return 'Không có quyền thao tác Kho Video. Hãy kiểm tra tài khoản Giáo viên đã xác thực và thử lại.';
    }
    return 'Tài khoản hiện tại không đủ quyền thực hiện thao tác này. Hãy thử đăng xuất và đăng nhập lại.';
  }

  if (!parsed && rawMessage.trim()) {
    return rawMessage.trim();
  }
  return fallback;
}

// Pre-warm Firestore channel safely using a legitimately readable zero-PII settings doc.
// Skips the server probe while offline and retries automatically when connectivity returns.
let warmUpInFlight = false;
let warmUpSucceeded = false;

async function warmFirestoreConnection() {
  if (warmUpInFlight || warmUpSucceeded) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }
  warmUpInFlight = true;
  try {
    await enableNetwork(db).catch(() => {});
    const snap = await getDocFromServer(doc(db, 'appSettings', 'studentRegistration'));
    warmUpSucceeded = true;
    if (snap.exists()) {
      const data = snap.data() as Partial<StudentRegistrationSettings>;
      studentRegSettingsCache = {
        value: {
          autoApprove: data.autoApprove !== false,
          registrationOpen: data.registrationOpen !== false,
          updatedBy: data.updatedBy,
          createdAt: data.createdAt ?? null,
          updatedAt: data.updatedAt ?? null,
        },
        ts: Date.now(),
      };
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  } finally {
    warmUpInFlight = false;
  }
}

void warmFirestoreConnection();

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    void enableNetwork(db).catch(() => {});
    if (!warmUpSucceeded) {
      void warmFirestoreConnection();
    }
  });
}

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

export function detectInAppBrowserName(): string {
  if (typeof navigator === 'undefined') return '';
  const ua = navigator.userAgent || '';
  if (/Zalo/i.test(ua)) return 'Zalo';
  if (/Messenger|FB_IAB|FBAN|FBAV/i.test(ua)) return 'Facebook / Messenger';
  if (/Instagram/i.test(ua)) return 'Instagram';
  if (/BytedanceWebview|musical_ly|TikTok/i.test(ua)) return 'TikTok';
  if (/Line\//i.test(ua)) return 'LINE';
  return '';
}

export function isInAppBrowser(): boolean {
  return Boolean(detectInAppBrowserName());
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
  const provider = intent?.role === 'student' ? studentGoogleProvider : googleProvider;
  const inAppName = detectInAppBrowserName();
  if (inAppName) {
    const webviewErr = new Error(
      `Trình duyệt trong ${inAppName} chặn đăng nhập Google.`,
    ) as Error & { code?: string };
    webviewErr.code = 'auth/webview-unsupported';
    throw webviewErr;
  }

  try {
    const result = await signInWithPopup(auth, provider);
    clearPendingAuthIntent();
    return result.user;
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    console.error('Google Sign-In error:', code || 'unknown', err);
    throw err;
  }
}

export async function logoutUser(): Promise<void> {
  clearUserSessionCaches();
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

export async function fetchUserProfile(
  uid: string,
  options?: { forceFresh?: boolean },
): Promise<UserProfile | null> {
  if (!options?.forceFresh) {
    const cached = readTimedCache(userProfileCache, uid);
    if (cached) return cached;
  }
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    const profile = snap.data() as UserProfile;
    writeTimedCache(userProfileCache, uid, profile);
    return profile;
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

  const saved: UserProfile = {
    uid: user.uid,
    email,
    displayName,
    phone: existing?.phone || '',
    role: 'admin',
    verifiedTeacher: true,
  };
  writeTimedCache(userProfileCache, user.uid, saved);
  return saved;
}

export async function ensureStudentProfile(user: User): Promise<UserProfile> {
  if (user.emailVerified && isAdminEmail(user.email)) {
    return ensureAdminProfile(user);
  }

  const existing = await fetchUserProfile(user.uid);
  if (existing) {
    return existing;
  }

  // Use user.email strictly so the written email always matches request.auth.token.email in Firestore rules
  const rawEmail = user.email || '';
  const normalizedEmail = normalizeEmail(rawEmail);
  const email = FIELD_LIMITS.EMAIL_PATTERN.test(normalizedEmail) ? normalizedEmail : '';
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

  const created: UserProfile = {
    uid: user.uid,
    email,
    displayName,
    phone: '',
    role: 'student',
    verifiedTeacher: false,
  };
  writeTimedCache(userProfileCache, user.uid, created);
  return created;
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

    const activated: UserProfile = {
      uid: user.uid,
      email,
      displayName,
      phone: normalizedPhone,
      role: 'teacher',
      verifiedTeacher: true,
    };
    writeTimedCache(userProfileCache, user.uid, activated);
    return {
      status: 'verified',
      profile: activated,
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

export const DEFAULT_STUDENT_REG_SETTINGS: StudentRegistrationSettings = {
  autoApprove: true,
  registrationOpen: true,
};

export async function fetchStudentRegistrationSettings(): Promise<StudentRegistrationSettings> {
  if (studentRegSettingsCache && Date.now() - studentRegSettingsCache.ts <= CACHE_TTL_MS) {
    return studentRegSettingsCache.value;
  }
  const path = 'appSettings/studentRegistration';
  try {
    const snap = await getDoc(doc(db, 'appSettings', 'studentRegistration'));
    if (!snap.exists()) {
      const def = { ...DEFAULT_STUDENT_REG_SETTINGS };
      studentRegSettingsCache = { value: def, ts: Date.now() };
      return def;
    }
    const data = snap.data() as Partial<StudentRegistrationSettings>;
    const resolved: StudentRegistrationSettings = {
      autoApprove: data.autoApprove !== false,
      registrationOpen: data.registrationOpen !== false,
      updatedBy: data.updatedBy,
      createdAt: data.createdAt ?? null,
      updatedAt: data.updatedAt ?? null,
    };
    studentRegSettingsCache = { value: resolved, ts: Date.now() };
    return resolved;
  } catch (error) {
    console.warn(`Could not read ${path}, falling back to default settings:`, error);
    return { ...DEFAULT_STUDENT_REG_SETTINGS };
  }
}

export async function updateStudentRegistrationSettings(input: {
  autoApprove: boolean;
  registrationOpen: boolean;
}): Promise<StudentRegistrationSettings> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isAdminEmail(user.email)) {
    throw new Error('Chỉ quản trị viên mới có quyền thay đổi cài đặt đăng ký Học sinh.');
  }

  const ref = doc(db, 'appSettings', 'studentRegistration');
  const path = 'appSettings/studentRegistration';
  const autoApprove = Boolean(input.autoApprove);
  const registrationOpen = Boolean(input.registrationOpen);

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
        autoApprove,
        registrationOpen,
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        autoApprove,
        registrationOpen,
        updatedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existsAlready ? OperationType.UPDATE : OperationType.CREATE, path);
  }

  const savedSettings: StudentRegistrationSettings = {
    autoApprove,
    registrationOpen,
    updatedBy: user.uid,
  };
  studentRegSettingsCache = { value: savedSettings, ts: Date.now() };
  return savedSettings;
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

  const settings = await fetchStudentRegistrationSettings();
  if (!settings.registrationOpen) {
    throw new Error('Quản trị viên hiện đã khóa chức năng đăng ký tài khoản Học sinh.');
  }

  const status: StudentRegistrationStatus = settings.autoApprove ? 'approved' : 'pending';
  const reviewedBy = settings.autoApprove ? 'auto' : '';

  const ref = doc(db, 'studentRegistrations', email);
  const path = `studentRegistrations/${email}`;

  try {
    await setDoc(ref, {
      email,
      phone,
      fullName,
      cls,
      school,
      status,
      reviewedBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    const code = (error as { code?: string })?.code || '';
    const msg = error instanceof Error ? error.message.toLowerCase() : '';
    if (code === 'permission-denied' || msg.includes('permission') || msg.includes('insufficient')) {
      const latest = await fetchStudentRegistrationSettings().catch(() => settings);
      if (!latest.registrationOpen) {
        throw new Error('Quản trị viên hiện đã khóa chức năng đăng ký tài khoản Học sinh.');
      }
      if (latest.autoApprove !== settings.autoApprove) {
        throw new Error('Chế độ xác nhận đăng ký vừa được quản trị viên cập nhật. Em hãy bấm đăng ký lại.');
      }
      throw new Error(
        'Email này đã được đăng ký trước đó rồi. Em có thể đăng nhập bằng tài khoản của mình hoặc liên hệ giáo viên nếu cần hỗ trợ.',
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
    status,
    reviewedBy,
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

// --- Classrooms (6-character code e.g. CL11A7) & Expanded Student Class Login ---

export function normalizeClassCode(raw: string): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, FIELD_LIMITS.CLASS_CODE_LENGTH);
}

export function generateClassCode(prefixHint?: string): string {
  const cleanHint = String(prefixHint ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4);
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = cleanHint;
  while (out.length < FIELD_LIMITS.CLASS_CODE_LENGTH) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out.slice(0, FIELD_LIMITS.CLASS_CODE_LENGTH);
}

export async function fetchClassroomByCode(
  codeRaw: string,
  options?: { forceFresh?: boolean },
): Promise<ClassroomRecord | null> {
  const code = normalizeClassCode(codeRaw);
  if (!FIELD_LIMITS.CLASS_CODE_PATTERN.test(code)) return null;
  if (!options?.forceFresh) {
    const cached = readTimedCache(classroomCache, code);
    if (cached) return cached;
  }
  const path = `classrooms/${code}`;
  try {
    const snap = await getDoc(doc(db, 'classrooms', code));
    if (!snap.exists()) return null;
    const classroom = snap.data() as ClassroomRecord;
    writeTimedCache(classroomCache, code, classroom);
    return classroom;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function listTeacherClassrooms(ownerId: string): Promise<ClassroomRecord[]> {
  const currentUser = auth.currentUser;
  if (!currentUser || !ownerId || currentUser.uid !== ownerId) {
    return [];
  }
  const path = 'classrooms';
  try {
    const q = query(collection(db, path), where('ownerId', '==', ownerId), limit(100));
    const snap = await getDocs(q);
    const items = snap.docs
      .map((d) => d.data() as ClassroomRecord)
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

export async function createClassroom(input: {
  code?: string;
  name: string;
  grade?: string;
  school?: string;
  description?: string;
  examCodes?: string[];
}): Promise<ClassroomRecord> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Vui lòng đăng nhập tài khoản Giáo viên để tạo lớp học.');
  }

  const name = clampUtf8Bytes(input.name, FIELD_LIMITS.CLASS_NAME_MAX);
  if (!name) {
    throw new Error('Vui lòng nhập Tên lớp học (VD: Lớp 11A7 - Toán).');
  }
  const grade = clampUtf8Bytes(input.grade || '', FIELD_LIMITS.CLASS_GRADE_MAX);
  const school = clampUtf8Bytes(input.school || '', FIELD_LIMITS.SCHOOL_MAX);
  const description = clampUtf8Bytes(input.description || '', FIELD_LIMITS.CLASS_DESC_MAX);
  const teacherName = clampUtf8Bytes(user.displayName || user.email || 'Giáo viên', FIELD_LIMITS.FULLNAME_MAX);

  let code = normalizeClassCode(input.code || '');
  if (input.code && input.code.trim()) {
    if (!FIELD_LIMITS.CLASS_CODE_PATTERN.test(code)) {
      throw new Error('Mã lớp phải gồm đúng 6 ký tự chữ in hoa và chữ số (VD: CL11A7).');
    }
  } else {
    code = generateClassCode('CL');
  }

  const cleanExamCodes = Array.from(
    new Set(
      (input.examCodes || [])
        .map((c) => String(c || '').trim().toLowerCase())
        .filter((c) => c.length >= FIELD_LIMITS.CODE_MIN && FIELD_LIMITS.CODE_PATTERN.test(c)),
    ),
  ).slice(0, FIELD_LIMITS.CLASS_MAX_EXAMS);

  const ref = doc(db, 'classrooms', code);
  const path = `classrooms/${code}`;
  try {
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      throw new Error(`Mã lớp "${code}" đã được sử dụng. Hãy chọn mã 6 ký tự khác (VD: ${generateClassCode()}).`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('đã được sử dụng')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.GET, path);
  }

  try {
    await setDoc(ref, {
      code,
      ownerId: user.uid,
      teacherName,
      name,
      grade,
      school,
      description,
      examCodes: cleanExamCodes,
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  return {
    code,
    ownerId: user.uid,
    teacherName,
    name,
    grade,
    school,
    description,
    examCodes: cleanExamCodes,
    active: true,
  };
}

export async function updateClassroom(
  codeRaw: string,
  patch: {
    name?: string;
    grade?: string;
    school?: string;
    description?: string;
    examCodes?: string[];
    active?: boolean;
  },
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Vui lòng đăng nhập tài khoản Giáo viên.');
  }
  const code = normalizeClassCode(codeRaw);
  const path = `classrooms/${code}`;
  const updates: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (patch.name !== undefined) {
    const name = clampUtf8Bytes(patch.name, FIELD_LIMITS.CLASS_NAME_MAX);
    if (!name) throw new Error('Tên lớp không được để trống.');
    updates.name = name;
  }
  if (patch.grade !== undefined) {
    updates.grade = clampUtf8Bytes(patch.grade, FIELD_LIMITS.CLASS_GRADE_MAX);
  }
  if (patch.school !== undefined) {
    updates.school = clampUtf8Bytes(patch.school, FIELD_LIMITS.SCHOOL_MAX);
  }
  if (patch.description !== undefined) {
    updates.description = clampUtf8Bytes(patch.description, FIELD_LIMITS.CLASS_DESC_MAX);
  }
  if (patch.examCodes !== undefined) {
    updates.examCodes = Array.from(
      new Set(
        patch.examCodes
          .map((c) => String(c || '').trim().toLowerCase())
          .filter((c) => c.length >= FIELD_LIMITS.CODE_MIN && FIELD_LIMITS.CODE_PATTERN.test(c)),
      ),
    ).slice(0, FIELD_LIMITS.CLASS_MAX_EXAMS);
  }
  if (patch.active !== undefined) {
    updates.active = Boolean(patch.active);
  }

  try {
    await updateDoc(doc(db, 'classrooms', code), updates);
    classroomCache.delete(code);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listClassroomMembers(codeRaw: string): Promise<ClassroomMemberRecord[]> {
  const code = normalizeClassCode(codeRaw);
  const path = `classrooms/${code}/members`;
  try {
    const q = query(collection(db, 'classrooms', code, 'members'), limit(200));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as ClassroomMemberRecord);
    return items.sort((a, b) => {
      const ta = a.createdAt?.toMillis?.() ?? 0;
      const tb = b.createdAt?.toMillis?.() ?? 0;
      return tb - ta;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function countClassroomMembers(codeRaw: string): Promise<number> {
  const code = normalizeClassCode(codeRaw);
  const colRef = collection(db, 'classrooms', code, 'members');
  try {
    const snap = await getCountFromServer(colRef);
    return snap.data().count;
  } catch {
    try {
      const snap = await getDocs(query(colRef, limit(200)));
      return snap.size;
    } catch {
      return 0;
    }
  }
}

export async function countClassroomsMembersBatch(
  codes: string[],
): Promise<Record<string, number>> {
  const uniqueCodes = Array.from(new Set(codes.map((c) => normalizeClassCode(c)).filter(Boolean)));
  if (uniqueCodes.length === 0) return {};
  const pairs = await Promise.all(
    uniqueCodes.map(async (code) => [code, await countClassroomMembers(code)] as const),
  );
  return Object.fromEntries(pairs);
}

export async function removeClassroomMember(
  codeRaw: string,
  member: Pick<ClassroomMemberRecord, 'authKey' | 'accountHash'>,
): Promise<void> {
  const code = normalizeClassCode(codeRaw);
  const path = `classrooms/${code}/members/${member.authKey}`;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'classrooms', code, 'members', member.authKey));
    batch.delete(doc(db, 'classrooms', code, 'salts', member.accountHash));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteClassroom(codeRaw: string): Promise<void> {
  const code = normalizeClassCode(codeRaw);
  const path = `classrooms/${code}`;
  try {
    const [membersSnap, saltsSnap] = await Promise.all([
      getDocs(query(collection(db, 'classrooms', code, 'members'), limit(200))),
      getDocs(query(collection(db, 'classrooms', code, 'salts'), limit(200))),
    ]);

    const refs = [...membersSnap.docs.map((d) => d.ref), ...saltsSnap.docs.map((d) => d.ref)];
    for (let i = 0; i < refs.length; i += 400) {
      const batch = writeBatch(db);
      for (const r of refs.slice(i, i + 400)) {
        batch.delete(r);
      }
      await batch.commit();
    }

    await deleteDoc(doc(db, 'classrooms', code));
    classroomCache.delete(code);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

class StudentAuthValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudentAuthValidationError';
  }
}

async function callStudentAuthApiOrNull<T>(
  endpoint: string,
  body: Record<string, unknown>,
  timeoutMs = 5000,
): Promise<T | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller?.signal,
    });
    const contentType = res.headers.get('content-type') || '';
    const isJson = contentType.toLowerCase().includes('application/json');
    if (!isJson) {
      return null;
    }
    const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!data || typeof data !== 'object') {
      return null;
    }
    if (!res.ok) {
      // Preserve genuine server-side validation & rate-limit errors; fall back on 5xx/gateway/proxy failures
      if ((res.status === 400 || res.status === 429) && typeof data.error === 'string' && data.error.trim()) {
        throw new StudentAuthValidationError(data.error.trim());
      }
      return null;
    }
    return data;
  } catch (err) {
    if (err instanceof StudentAuthValidationError) {
      throw err;
    }
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface PreparedRegisterAuth {
  classCode: string;
  accountId: string;
  accountHash: string;
  salt: string;
  authKey: string;
  sessionToken: string;
}

interface DerivedLoginAuth {
  classCode: string;
  accountId: string;
  accountHash: string;
  authKey: string;
  sessionToken: string;
}

async function prepareClassroomRegisterAuth(
  classCode: string,
  rawAccount: string,
  password: string,
): Promise<PreparedRegisterAuth> {
  const remote = await callStudentAuthApiOrNull<PreparedRegisterAuth>(
    '/api/student-auth/prepare-register',
    { classCode, accountId: rawAccount, password },
  );
  if (
    remote &&
    isValidHex64(remote.accountHash) &&
    isValidSaltHex(remote.salt) &&
    isValidHex64(remote.authKey) &&
    typeof remote.accountId === 'string' &&
    remote.accountId.length >= FIELD_LIMITS.ACCOUNT_ID_MIN
  ) {
    return remote;
  }

  // Seamless fallback when /api/* is unavailable (e.g. static hosting, proxy/Zalo WebView, or cold start)
  const { accountId, accountHash } = computeClassroomAccountHashLocal(classCode, rawAccount);
  const salt = generateClassroomSaltLocal();
  const authKey = await deriveClassroomAuthKeyLocal(password, salt);
  return {
    classCode,
    accountId,
    accountHash,
    salt,
    authKey,
    sessionToken: generateEphemeralSessionTokenLocal(),
  };
}

async function deriveClassroomLoginAuth(
  classCode: string,
  rawAccount: string,
  password: string,
  salt: string,
): Promise<DerivedLoginAuth> {
  const remote = await callStudentAuthApiOrNull<DerivedLoginAuth>(
    '/api/student-auth/derive-login',
    { classCode, accountId: rawAccount, password, salt },
  );
  if (
    remote &&
    isValidHex64(remote.accountHash) &&
    isValidHex64(remote.authKey) &&
    typeof remote.accountId === 'string' &&
    remote.accountId.length >= FIELD_LIMITS.ACCOUNT_ID_MIN
  ) {
    return remote;
  }

  const { accountId, accountHash } = computeClassroomAccountHashLocal(classCode, rawAccount);
  const authKey = await deriveClassroomAuthKeyLocal(password, salt);
  return {
    classCode,
    accountId,
    accountHash,
    authKey,
    sessionToken: generateEphemeralSessionTokenLocal(),
  };
}

export async function registerAndEnterClassroom(input: {
  classCode: string;
  accountId: string;
  fullName: string;
  phone?: string;
  email?: string;
  school?: string;
  password: string;
}): Promise<ClassroomStudentSession> {
  const classCode = normalizeClassCode(input.classCode);
  if (!FIELD_LIMITS.CLASS_CODE_PATTERN.test(classCode)) {
    throw new Error('Mã lớp phải gồm đúng 6 ký tự chữ và số (VD: CL11A7).');
  }

  const fullName = clampUtf8Bytes(input.fullName, FIELD_LIMITS.FULLNAME_MAX);
  if (!fullName) {
    throw new Error('Vui lòng nhập Họ và tên của em.');
  }

  const rawAccount = String(input.accountId || '').trim();
  const normalizedAccount = normalizeStudentAccountId(rawAccount);
  if (normalizedAccount.length < FIELD_LIMITS.ACCOUNT_ID_MIN) {
    throw new Error('Vui lòng nhập SĐT, Email hoặc tên đăng nhập (tối thiểu 3 ký tự).');
  }

  if (input.password.length < FIELD_LIMITS.PASSWORD_MIN) {
    throw new Error(`Mật khẩu phải có ít nhất ${FIELD_LIMITS.PASSWORD_MIN} ký tự.`);
  }
  if (input.password.length > 128) {
    throw new Error('Mật khẩu tối đa 128 ký tự.');
  }

  const { accountHash: expectedAccountHash } = computeClassroomAccountHashLocal(classCode, rawAccount);
  const saltRef = doc(db, 'classrooms', classCode, 'salts', expectedAccountHash);

  // Parallelize classroom lookup (often 0ms cached), duplicate salt check, and scrypt key derivation
  const [classroom, existingSalt, prepared] = await Promise.all([
    fetchClassroomByCode(classCode),
    getDoc(saltRef),
    prepareClassroomRegisterAuth(classCode, rawAccount, input.password),
  ]);

  if (!classroom) {
    throw new Error(`Không tìm thấy lớp học với mã "${classCode}". Em hãy kiểm tra lại mã lớp 6 ký tự từ giáo viên.`);
  }
  if (!classroom.active) {
    throw new Error(`Lớp "${classroom.name}" (${classCode}) hiện đang tạm khóa nhận học sinh mới.`);
  }
  if (existingSalt.exists()) {
    throw new Error(
      `Tài khoản "${prepared.accountId}" đã tham gia lớp ${classCode} trước đó. Em hãy chuyển sang mục "Đã có tài khoản" và nhập mật khẩu để vào lớp.`,
    );
  }

  const normalizedPhone = input.phone?.trim()
    ? normalizeVietnamPhone(input.phone)
    : /^0[0-9]{8,10}$/.test(prepared.accountId)
      ? prepared.accountId
      : '';
  const normalizedEmail = input.email?.trim()
    ? normalizeEmail(input.email)
    : prepared.accountId.includes('@')
      ? normalizeEmail(prepared.accountId)
      : '';
  const school = clampUtf8Bytes(input.school || classroom.school || '', FIELD_LIMITS.SCHOOL_MAX);

  const finalSaltRef = doc(db, 'classrooms', classCode, 'salts', prepared.accountHash);
  const memberRef = doc(db, 'classrooms', classCode, 'members', prepared.authKey);
  try {
    const batch = writeBatch(db);
    batch.set(finalSaltRef, {
      classCode,
      accountHash: prepared.accountHash,
      salt: prepared.salt,
      createdAt: serverTimestamp(),
    });
    batch.set(memberRef, {
      classCode,
      authKey: prepared.authKey,
      accountHash: prepared.accountHash,
      accountId: clampUtf8Bytes(prepared.accountId, FIELD_LIMITS.ACCOUNT_ID_MAX),
      fullName,
      phone: clampUtf8Bytes(normalizedPhone, 20),
      email: clampUtf8Bytes(normalizedEmail, FIELD_LIMITS.EMAIL_MAX),
      school,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    // Handle mobile double-tap race where the student's salt was just created milliseconds earlier
    try {
      const saltRecheck = await getDoc(finalSaltRef);
      if (saltRecheck.exists()) {
        throw new Error(
          `Tài khoản "${prepared.accountId}" đã tham gia lớp ${classCode} trước đó. Em hãy chuyển sang mục "Đã có tài khoản" và nhập mật khẩu để vào lớp.`,
        );
      }
    } catch (recheckErr) {
      if (recheckErr instanceof Error && recheckErr.message.includes('đã tham gia lớp')) {
        throw recheckErr;
      }
    }
    handleFirestoreError(error, OperationType.CREATE, `classrooms/${classCode}/members/${prepared.authKey}`);
  }

  return {
    classroom,
    member: {
      classCode,
      authKey: prepared.authKey,
      accountHash: prepared.accountHash,
      accountId: prepared.accountId,
      fullName,
      phone: normalizedPhone,
      email: normalizedEmail,
      school,
    },
    sessionToken: prepared.sessionToken,
  };
}

export async function loginToClassroom(input: {
  classCode: string;
  accountId: string;
  password: string;
}): Promise<ClassroomStudentSession> {
  const classCode = normalizeClassCode(input.classCode);
  if (!FIELD_LIMITS.CLASS_CODE_PATTERN.test(classCode)) {
    throw new Error('Mã lớp phải gồm đúng 6 ký tự chữ và số (VD: CL11A7).');
  }
  const rawAccount = String(input.accountId || '').trim();
  const normalizedAccount = normalizeStudentAccountId(rawAccount);
  if (normalizedAccount.length < FIELD_LIMITS.ACCOUNT_ID_MIN) {
    throw new Error('Vui lòng nhập SĐT, Email hoặc tên đăng nhập đã tạo trong lớp.');
  }
  if (!input.password) {
    throw new Error('Vui lòng nhập mật khẩu của em.');
  }

  // Compute accountHash locally in 0ms and fetch classroom (often cached) + salt in parallel!
  const { accountHash } = computeClassroomAccountHashLocal(classCode, rawAccount);
  const [classroom, saltSnap] = await Promise.all([
    fetchClassroomByCode(classCode),
    getDoc(doc(db, 'classrooms', classCode, 'salts', accountHash)),
  ]);

  if (!classroom) {
    throw new Error(`Không tìm thấy lớp học với mã "${classCode}". Em hãy kiểm tra lại mã lớp 6 ký tự từ giáo viên.`);
  }
  if (!classroom.active) {
    throw new Error(`Lớp "${classroom.name}" (${classCode}) hiện đang tạm khóa.`);
  }
  if (!saltSnap.exists()) {
    throw new Error(
      `Tài khoản này chưa đăng ký trong lớp ${classCode}. Nếu đây là lần đầu vào lớp, hãy chọn "Lần đầu vào lớp" để tạo thông tin & mật khẩu.`,
    );
  }
  const saltData = saltSnap.data() as { salt?: string };
  if (!saltData?.salt || !isValidSaltHex(saltData.salt)) {
    throw new Error('Dữ liệu xác thực lớp học không hợp lệ. Hãy liên hệ giáo viên.');
  }

  const derived = await deriveClassroomLoginAuth(
    classCode,
    rawAccount,
    input.password,
    saltData.salt,
  );

  const memberSnap = await getDoc(doc(db, 'classrooms', classCode, 'members', derived.authKey));
  if (!memberSnap.exists()) {
    throw new Error(
      'Mật khẩu không đúng. Em hãy kiểm tra lại mật khẩu (hoặc nhờ giáo viên xóa tài khoản cũ trong lớp để đặt lại).',
    );
  }

  return {
    classroom,
    member: memberSnap.data() as ClassroomMemberRecord,
    sessionToken: derived.sessionToken,
  };
}

export async function fetchClassroomAssignedExams(examCodes: string[]): Promise<PublishedExam[]> {
  if (!Array.isArray(examCodes) || examCodes.length === 0) return [];
  const uniqueCodes = Array.from(new Set(examCodes.map((c) => c.trim().toLowerCase()).filter(Boolean))).slice(
    0,
    FIELD_LIMITS.CLASS_MAX_EXAMS,
  );
  const results = await Promise.all(
    uniqueCodes.map(async (code) => {
      try {
        return await fetchPublishedExam(code, { forceFresh: true });
      } catch {
        return null;
      }
    }),
  );
  return results.filter((e): e is PublishedExam => Boolean(e));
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

  const resultOptions = resolveExamResultOptions(draft);
  const shuffleOptions = resolveExamShuffleConfig(draft);
  const antiCheat = resolveExamAntiCheatConfig(draft);
  const effectiveShow = hasAnyStudentResult(resultOptions);
  const studentQuestions = boundedQs.map(({ type, t, o }) => ({
    type: type || 'mc',
    t: String(t ?? ''),
    o: Array.isArray(o) ? o.map((opt) => String(opt ?? '')) : [],
  }));
  const answerKeys = effectiveShow ? boundedQs.map((q) => String(q.a ?? '')) : [];
  const solutions = resultOptions.showSolutions
    ? boundedQs.map((q) => clampUtf8Bytes(String(q.sol ?? ''), 6000))
    : [];

  const publishedPayloadBytes = utf8ByteLength(
    JSON.stringify({ qs: studentQuestions, ans: answerKeys, sols: solutions }),
  );
  if (publishedPayloadBytes > 880000) {
    throw new Error(
      `Dung lượng đề thi xuất bản (${Math.round(publishedPayloadBytes / 1024)} KB) vượt giới hạn lưu trữ đám mây (do ảnh minh họa hoặc lời giải quá lớn). Hãy nén ảnh, tắt kèm lời giải hoặc xuất file HTML rời.`,
    );
  }

  const videoValidation = validateSolutionVideoUrl(draft.solutionVideoUrl);
  if (!videoValidation.ok) {
    throw new Error(videoValidation.error);
  }
  const normalizedVideoUrl = videoValidation.url;

  const normalizedMaxAttempts = normalizeMaxAttempts(draft.maxAttempts);

  try {
    const effectiveLocked = Boolean(draft.locked);
    const batch = writeBatch(db);
    if (keyExists) {
      batch.update(finalKeyRef, {
        name: trimmedName,
        school,
        cls,
        minutes,
        maxAttempts: normalizedMaxAttempts,
        show: effectiveShow,
        resultOptions,
        shuffleOptions,
        antiCheat,
        ...(draft.locked !== undefined ? { locked: effectiveLocked } : {}),
        ...(draft.solutionVideoUrl !== undefined ? { solutionVideoUrl: normalizedVideoUrl } : {}),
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
        maxAttempts: normalizedMaxAttempts,
        show: effectiveShow,
        resultOptions,
        shuffleOptions,
        antiCheat,
        locked: effectiveLocked,
        solutionVideoUrl: normalizedVideoUrl,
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
        maxAttempts: normalizedMaxAttempts,
        show: effectiveShow,
        resultOptions,
        shuffleOptions,
        antiCheat,
        ...(draft.locked !== undefined ? { locked: effectiveLocked } : {}),
        ...(draft.solutionVideoUrl !== undefined ? { solutionVideoUrl: normalizedVideoUrl } : {}),
        qs: studentQuestions,
        ans: answerKeys,
        sols: solutions,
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
        maxAttempts: normalizedMaxAttempts,
        show: effectiveShow,
        resultOptions,
        shuffleOptions,
        antiCheat,
        locked: effectiveLocked,
        solutionVideoUrl: normalizedVideoUrl,
        qs: studentQuestions,
        ans: answerKeys,
        sols: solutions,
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

  publishedExamCache.delete(code);

  return {
    code,
    ownerId: user.uid,
    name: trimmedName,
    school,
    cls,
    minutes,
    maxAttempts: normalizedMaxAttempts,
    show: effectiveShow,
    resultOptions,
    shuffleOptions,
    antiCheat,
    locked: Boolean(draft.locked),
    solutionVideoUrl: normalizedVideoUrl,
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
    publishedExamCache.delete(code.trim().toLowerCase());
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function setExamLinkLocked(examCode: string, locked: boolean): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Vui lòng đăng nhập tài khoản giáo viên đã xác thực.');
  }
  const cleanCode = String(examCode || '').trim().toLowerCase();
  if (!FIELD_LIMITS.CODE_PATTERN.test(cleanCode) || cleanCode.length < FIELD_LIMITS.CODE_MIN) {
    throw new Error('Mã đề thi không hợp lệ.');
  }
  const path = `exams/${cleanCode}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'keys', cleanCode), {
      locked,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'exams', cleanCode), {
      locked,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    publishedExamCache.delete(cleanCode);
    return locked;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function setExamSolutionVideoUrl(
  examCode: string,
  rawVideoUrl: string,
): Promise<string> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Vui lòng đăng nhập tài khoản giáo viên đã xác thực.');
  }
  const cleanCode = String(examCode || '').trim().toLowerCase();
  if (!FIELD_LIMITS.CODE_PATTERN.test(cleanCode) || cleanCode.length < FIELD_LIMITS.CODE_MIN) {
    throw new Error('Mã đề thi không hợp lệ.');
  }
  const validation = validateSolutionVideoUrl(rawVideoUrl);
  if (!validation.ok) {
    throw new Error(validation.error);
  }
  const normalizedUrl = validation.url;
  const path = `exams/${cleanCode}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'keys', cleanCode), {
      solutionVideoUrl: normalizedUrl,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'exams', cleanCode), {
      solutionVideoUrl: normalizedUrl,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    publishedExamCache.delete(cleanCode);
    return normalizedUrl;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function setExamMaxAttempts(
  examCode: string,
  maxAttempts: number,
): Promise<number> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Vui lòng đăng nhập tài khoản giáo viên đã xác thực.');
  }
  const cleanCode = String(examCode || '').trim().toLowerCase();
  if (!FIELD_LIMITS.CODE_PATTERN.test(cleanCode) || cleanCode.length < FIELD_LIMITS.CODE_MIN) {
    throw new Error('Mã đề thi không hợp lệ.');
  }
  const normalized = normalizeMaxAttempts(maxAttempts);
  const path = `exams/${cleanCode}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'keys', cleanCode), {
      maxAttempts: normalized,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'exams', cleanCode), {
      maxAttempts: normalized,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    publishedExamCache.delete(cleanCode);
    return normalized;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateExamResultOptions(
  examCode: string,
  nextOptions: ExamResultOptions,
  parsedQuestions: Array<{ a?: string; sol?: string }>,
): Promise<{ show: boolean; resultOptions: ExamResultOptions }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Vui lòng đăng nhập tài khoản giáo viên đã xác thực.');
  }
  const cleanCode = String(examCode || '').trim().toLowerCase();
  if (!FIELD_LIMITS.CODE_PATTERN.test(cleanCode) || cleanCode.length < FIELD_LIMITS.CODE_MIN) {
    throw new Error('Mã đề thi không hợp lệ.');
  }

  const normalizedOptions: ExamResultOptions = {
    showScore: Boolean(nextOptions.showScore),
    showCorrectWrong: Boolean(nextOptions.showCorrectWrong),
    showAnswerKey: Boolean(nextOptions.showAnswerKey),
    showSolutions: Boolean(nextOptions.showSolutions),
    requireLoginForResults: Boolean(nextOptions.requireLoginForResults),
  };
  const effectiveShow = hasAnyStudentResult(normalizedOptions);
  const boundedQs = parsedQuestions.slice(0, FIELD_LIMITS.MAX_QUESTIONS);

  if (effectiveShow && boundedQs.length === 0) {
    throw new Error('Không đọc được danh sách đáp án từ mã nguồn đề thi.');
  }

  const answerKeys = effectiveShow ? boundedQs.map((q) => String(q.a ?? '')) : [];
  const solutions = normalizedOptions.showSolutions
    ? boundedQs.map((q) => clampUtf8Bytes(String(q.sol ?? ''), 6000))
    : [];

  const payloadBytes = utf8ByteLength(JSON.stringify({ ans: answerKeys, sols: solutions }));
  if (payloadBytes > 750000) {
    throw new Error(
      `Dữ liệu đáp án/lời giải (${Math.round(payloadBytes / 1024)} KB) vượt giới hạn lưu trữ đám mây.`,
    );
  }

  const path = `exams/${cleanCode}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'keys', cleanCode), {
      show: effectiveShow,
      resultOptions: normalizedOptions,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'exams', cleanCode), {
      show: effectiveShow,
      resultOptions: normalizedOptions,
      ans: answerKeys,
      sols: solutions,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    publishedExamCache.delete(cleanCode);
    return { show: effectiveShow, resultOptions: normalizedOptions };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function fetchPublishedExam(
  code: string,
  options?: { forceFresh?: boolean },
): Promise<PublishedExam | null> {
  const cleanCode = code.trim().toLowerCase();
  if (!FIELD_LIMITS.CODE_PATTERN.test(cleanCode) || cleanCode.length < FIELD_LIMITS.CODE_MIN) {
    return null;
  }
  if (!options?.forceFresh) {
    const cached = readTimedCache(publishedExamCache, cleanCode);
    if (cached) return cached;
  }
  const path = `exams/${cleanCode}`;
  try {
    const snap = await getDoc(doc(db, 'exams', cleanCode));
    if (!snap.exists()) return null;
    const exam = snap.data() as PublishedExam;
    writeTimedCache(publishedExamCache, cleanCode, exam);
    return exam;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function fetchMySubmission(
  examCode: string,
  studentUid: string,
  options?: { forceFresh?: boolean },
): Promise<SubmissionRecord | null> {
  const cacheKey = `${examCode}:${studentUid}`;
  if (!options?.forceFresh) {
    const cached = readTimedCache(submissionCache, cacheKey);
    if (cached) return cached;
  }
  const path = `exams/${examCode}/submissions/${studentUid}`;
  try {
    const snap = await getDoc(doc(db, 'exams', examCode, 'submissions', studentUid));
    if (!snap.exists()) return null;
    const rec: SubmissionRecord = { id: snap.id, ...(snap.data() as SubmissionRecord) };
    writeTimedCache(submissionCache, cacheKey, rec);
    return rec;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

function clampCount500(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(500, Math.round(n));
}

function sanitizeAntiCheatReport(raw?: AntiCheatReport | null): AntiCheatReport | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const cleanEvents = Array.isArray(raw.events)
    ? raw.events.slice(-30).map((ev) => ({
        type: ev.type,
        label: clampUtf8Bytes(String(ev.label || ''), 160),
        timestampMs:
          typeof ev.timestampMs === 'number' && Number.isFinite(ev.timestampMs) && ev.timestampMs > 0
            ? Math.round(ev.timestampMs)
            : Date.now(),
        ...(typeof ev.durationMs === 'number' && Number.isFinite(ev.durationMs) && ev.durationMs > 0
          ? { durationMs: Math.min(86400000, Math.round(ev.durationMs)) }
          : {}),
      }))
    : [];

  return {
    violationCount: clampCount500(raw.violationCount),
    screenshotAttempts: clampCount500(raw.screenshotAttempts),
    tabSwitchCount: clampCount500(raw.tabSwitchCount),
    fullscreenExitCount: clampCount500(raw.fullscreenExitCount),
    blurSeconds: Math.min(86400, Math.max(0, Math.round(Number(raw.blurSeconds) || 0))),
    autoSubmitted: Boolean(raw.autoSubmitted),
    ...(typeof raw.webcamActive === 'boolean' ? { webcamActive: raw.webcamActive } : {}),
    events: cleanEvents,
  };
}

export async function submitExamAnswers(
  examCode: string,
  studentName: string,
  studentClass: string,
  answers: string[],
  isExamOwnerPreview: boolean,
  classroomSession?: ClassroomStudentSession | null,
  options?: {
    scoreHint?: number | null;
    maxAttempts?: number;
    antiCheatReport?: AntiCheatReport | null;
  },
): Promise<SubmissionRecord> {
  const user = auth.currentUser;
  const useClassSession = !user && Boolean(classroomSession?.member?.authKey);
  if (!user && !useClassSession) {
    throw new Error('Em hãy đăng nhập Google hoặc vào lớp bằng mã lớp để nộp bài cho giáo viên.');
  }

  const studentUid = user ? user.uid : classroomSession!.member.authKey;
  const classCode = user ? '' : classroomSession!.classroom.code;

  const cleanName = clampUtf8Bytes(studentName, FIELD_LIMITS.STUDENT_NAME_MAX);
  if (cleanName.length < FIELD_LIMITS.STUDENT_NAME_MIN) {
    throw new Error('Em hãy nhập họ và tên.');
  }
  const cleanClass = clampUtf8Bytes(
    studentClass || (useClassSession ? classroomSession!.classroom.name : ''),
    FIELD_LIMITS.STUDENT_CLASS_MAX,
  );
  const cleanAnswers = answers
    .slice(0, FIELD_LIMITS.MAX_QUESTIONS)
    .map((a) => clampUtf8Bytes(String(a ?? ''), 120));

  const subRef = doc(db, 'exams', examCode, 'submissions', studentUid);
  const path = `exams/${examCode}/submissions/${studentUid}`;
  const cacheKey = `${examCode}:${studentUid}`;
  const nowMs = Date.now();
  const validScoreHint =
    typeof options?.scoreHint === 'number' && Number.isFinite(options.scoreHint)
      ? Math.round(options.scoreHint * 100) / 100
      : undefined;
  const cleanReport = sanitizeAntiCheatReport(options?.antiCheatReport);

  let existingRecord: SubmissionRecord | null = null;
  try {
    const snap = await getDoc(subRef);
    if (snap.exists()) {
      existingRecord = { id: snap.id, ...(snap.data() as SubmissionRecord) };
    }
  } catch {
    existingRecord = null;
  }

  if (existingRecord) {
    const prevCount = getSubmissionAttemptCount(existingRecord);
    const effectiveMax = normalizeMaxAttempts(options?.maxAttempts);
    if (!isExamOwnerPreview) {
      if (effectiveMax > 0 && prevCount >= effectiveMax) {
        writeTimedCache(submissionCache, cacheKey, existingRecord);
        throw new Error(
          `Em đã sử dụng hết ${effectiveMax} lượt làm bài cho đề thi này.`,
        );
      }
      if (prevCount >= FIELD_LIMITS.MAX_ATTEMPTS_MAX) {
        writeTimedCache(submissionCache, cacheKey, existingRecord);
        throw new Error(
          `Em đã đạt giới hạn tối đa ${FIELD_LIMITS.MAX_ATTEMPTS_MAX} lượt làm bài lưu trên hệ thống cho đề thi này.`,
        );
      }
    }

    const nextAttemptCount = Math.min(FIELD_LIMITS.MAX_ATTEMPTS_MAX, prevCount + 1);
    const prevAttempts = getSubmissionAttempts(existingRecord);
    const newAttempt: SubmissionAttempt = {
      attemptNumber: nextAttemptCount,
      answers: cleanAnswers,
      submittedAtMs: nowMs,
      ...(validScoreHint !== undefined ? { score: validScoreHint } : {}),
      ...(cleanReport ? { antiCheatReport: cleanReport } : {}),
    };
    const nextAttempts = [...prevAttempts, newAttempt].slice(-FIELD_LIMITS.MAX_ATTEMPTS_MAX);

    try {
      await updateDoc(subRef, {
        studentName: cleanName,
        studentClass: cleanClass,
        answers: cleanAnswers,
        attemptCount: nextAttemptCount,
        attempts: nextAttempts,
        ...(cleanReport ? { antiCheatReport: cleanReport } : {}),
        submittedAt: serverTimestamp(),
      });
    } catch (error) {
      const errCode = (error as { code?: string })?.code || '';
      const errMsg = error instanceof Error ? error.message.toLowerCase() : '';
      if (errCode === 'permission-denied' || errMsg.includes('permission') || errMsg.includes('insufficient')) {
        if (!isExamOwnerPreview && effectiveMax > 0) {
          throw new Error(
            `Không thể nộp thêm lượt làm bài (có thể đã hết ${effectiveMax} lượt cho phép hoặc đề đã bị khóa).`,
          );
        }
      }
      handleFirestoreError(error, OperationType.UPDATE, path);
    }

    const savedRec: SubmissionRecord = {
      id: studentUid,
      examCode,
      studentUid,
      studentName: cleanName,
      studentClass: cleanClass,
      classCode: existingRecord.classCode ?? classCode,
      answers: cleanAnswers,
      attemptCount: nextAttemptCount,
      attempts: nextAttempts,
      ...(cleanReport ? { antiCheatReport: cleanReport } : {}),
      status: 'submitted',
    };
    writeTimedCache(submissionCache, cacheKey, savedRec);
    return savedRec;
  }

  const firstAttempt: SubmissionAttempt = {
    attemptNumber: 1,
    answers: cleanAnswers,
    submittedAtMs: nowMs,
    ...(validScoreHint !== undefined ? { score: validScoreHint } : {}),
    ...(cleanReport ? { antiCheatReport: cleanReport } : {}),
  };

  const payload = {
    examCode,
    studentUid,
    studentName: cleanName,
    studentClass: cleanClass,
    classCode,
    answers: cleanAnswers,
    attemptCount: 1,
    attempts: [firstAttempt],
    ...(cleanReport ? { antiCheatReport: cleanReport } : {}),
    status: 'submitted' as const,
    submittedAt: serverTimestamp(),
  };

  try {
    await setDoc(subRef, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  const savedRec: SubmissionRecord = {
    id: studentUid,
    examCode,
    studentUid,
    studentName: cleanName,
    studentClass: cleanClass,
    classCode,
    answers: cleanAnswers,
    attemptCount: 1,
    attempts: [firstAttempt],
    ...(cleanReport ? { antiCheatReport: cleanReport } : {}),
    status: 'submitted',
  };
  writeTimedCache(submissionCache, cacheKey, savedRec);
  return savedRec;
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

export async function countExamSubmissions(examCode: string): Promise<number> {
  const code = String(examCode || '').trim().toLowerCase();
  if (!code) return 0;
  const colRef = collection(db, 'exams', code, 'submissions');
  try {
    const snap = await getCountFromServer(colRef);
    return snap.data().count;
  } catch {
    try {
      const snap = await getDocs(query(colRef, limit(200)));
      return snap.size;
    } catch {
      return 0;
    }
  }
}

export async function countExamsSubmissionsBatch(
  examCodes: string[],
): Promise<Record<string, number>> {
  const uniqueCodes = Array.from(
    new Set(examCodes.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)),
  );
  if (uniqueCodes.length === 0) return {};
  const pairs = await Promise.all(
    uniqueCodes.map(async (code) => [code, await countExamSubmissions(code)] as const),
  );
  return Object.fromEntries(pairs);
}

export async function deleteSubmission(examCode: string, studentUid: string): Promise<void> {
  const cleanCode = String(examCode || '').trim().toLowerCase();
  if (!cleanCode || !studentUid) return;
  const path = `exams/${cleanCode}/submissions/${studentUid}`;
  try {
    await deleteAllQuestionAttachmentsForStudent(cleanCode, studentUid);
    await deleteDoc(doc(db, 'exams', cleanCode, 'submissions', studentUid));
    submissionCache.delete(`${cleanCode}:${studentUid}`);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteAllExamSubmissions(examCode: string): Promise<number> {
  const cleanCode = String(examCode || '').trim().toLowerCase();
  if (!cleanCode) return 0;
  const path = `exams/${cleanCode}/submissions`;
  let deleted = 0;
  try {
    while (true) {
      const snap = await getDocs(query(collection(db, 'exams', cleanCode, 'submissions'), limit(400)));
      if (snap.empty) break;
      await Promise.all(
        snap.docs.map((d) => deleteAllQuestionAttachmentsForStudent(cleanCode, d.id).catch(() => {})),
      );
      const batch = writeBatch(db);
      for (const d of snap.docs) {
        batch.delete(d.ref);
        submissionCache.delete(`${cleanCode}:${d.id}`);
      }
      await batch.commit();
      deleted += snap.size;
      if (snap.size < 400) break;
    }
    return deleted;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteSubmissionAttempt(
  examCode: string,
  studentUid: string,
  attemptNumber: number,
): Promise<SubmissionRecord | null> {
  const cleanCode = String(examCode || '').trim().toLowerCase();
  if (!cleanCode || !studentUid) return null;
  const path = `exams/${cleanCode}/submissions/${studentUid}`;
  const subRef = doc(db, 'exams', cleanCode, 'submissions', studentUid);

  try {
    const snap = await getDoc(subRef);
    if (!snap.exists()) {
      submissionCache.delete(`${cleanCode}:${studentUid}`);
      return null;
    }
    const existing = { id: snap.id, ...(snap.data() as SubmissionRecord) };
    const attempts = getSubmissionAttempts(existing);
    const remainingRaw = attempts.filter((a) => a.attemptNumber !== attemptNumber);

    if (remainingRaw.length === 0) {
      await deleteAllQuestionAttachmentsForStudent(cleanCode, studentUid);
      await deleteDoc(subRef);
      submissionCache.delete(`${cleanCode}:${studentUid}`);
      return null;
    }

    await deleteOrShiftAttemptAttachments(cleanCode, studentUid, attemptNumber).catch(() => {});

    const renumbered: SubmissionAttempt[] = remainingRaw.map((att, idx) => ({
      ...att,
      attemptNumber: idx + 1,
    }));
    const latest = renumbered[renumbered.length - 1];
    const cleanAnswers = Array.isArray(latest.answers) ? latest.answers : [];
    const nextReport = latest.antiCheatReport
      ? sanitizeAntiCheatReport(latest.antiCheatReport)
      : undefined;

    await updateDoc(subRef, {
      answers: cleanAnswers,
      attemptCount: renumbered.length,
      attempts: renumbered,
      antiCheatReport: nextReport ? nextReport : deleteField(),
      submittedAt: serverTimestamp(),
    });

    const updatedRec: SubmissionRecord = {
      ...existing,
      answers: cleanAnswers,
      attemptCount: renumbered.length,
      attempts: renumbered,
      ...(nextReport ? { antiCheatReport: nextReport } : { antiCheatReport: undefined }),
    };
    writeTimedCache(submissionCache, `${cleanCode}:${studentUid}`, updatedRec);
    return updatedRec;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// =========================================================================
// Per-Question Student Work Submissions (Images / PDF inside each Câu lớn)
// =========================================================================

export function buildQuestionAttachmentId(attemptNumber: number, questionIndex: number): string {
  const safeAtt = Math.max(1, Math.min(FIELD_LIMITS.MAX_ATTEMPTS_MAX, Math.round(attemptNumber) || 1));
  const safeQ = Math.max(0, Math.min(FIELD_LIMITS.MAX_QUESTIONS - 1, Math.round(questionIndex) || 0));
  return `a${safeAtt}_q${safeQ}`;
}

export function splitQuestionPdfBase64Chunks(base64: string): string[] {
  const clean = String(base64 || '').replace(/\s+/g, '');
  if (!clean) return [];
  const chunks: string[] = [];
  for (let i = 0; i < clean.length; i += FIELD_LIMITS.Q_ATT_PDF_CHUNK_CHARS) {
    chunks.push(clean.slice(i, i + FIELD_LIMITS.Q_ATT_PDF_CHUNK_CHARS));
  }
  return chunks;
}

export function questionPdfBase64ToBlobUrl(base64: string): string {
  const clean = String(base64 || '').replace(/\s+/g, '');
  const binary = window.atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: 'application/pdf' });
  return URL.createObjectURL(blob);
}

export async function processQuestionImageFiles(
  files: File[],
  existingCount = 0,
): Promise<QuestionAttachmentImageItem[]> {
  const validFiles = files.filter((file) => {
    const type = String(file.type || '').toLowerCase();
    const name = String(file.name || '').toLowerCase();
    return type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/.test(name);
  });
  if (validFiles.length === 0) {
    throw new Error('Vui lòng chọn tệp ảnh hợp lệ (JPG, PNG, WEBP...).');
  }
  const remainingSlots = Math.max(0, FIELD_LIMITS.Q_ATT_MAX_IMAGES - existingCount);
  if (remainingSlots <= 0) {
    throw new Error(`Mỗi câu chỉ đính kèm tối đa ${FIELD_LIMITS.Q_ATT_MAX_IMAGES} ảnh.`);
  }
  const selected = validFiles.slice(0, remainingSlots);
  const projectedTotal = existingCount + selected.length;
  const targetMaxBytes = Math.min(130 * 1024, Math.floor((460 * 1024) / Math.max(1, projectedTotal)));

  const out: QuestionAttachmentImageItem[] = [];
  for (let i = 0; i < selected.length; i++) {
    const opt = await optimizeEssayImageFile(selected[i], existingCount + i, { targetMaxBytes });
    out.push({
      fileName: clampUtf8Bytes(opt.fileName || `trang-${existingCount + i + 1}.jpg`, 120),
      mimeType: 'image/jpeg',
      dataUrl: opt.dataUrl,
      width: opt.optimizedWidth,
      height: opt.optimizedHeight,
      bytes: opt.optimizedBytes,
    });
  }
  return out;
}

export async function readAndValidateQuestionPdfFile(file: File): Promise<{
  fileName: string;
  base64: string;
  totalBytes: number;
}> {
  const lower = String(file.name || '').toLowerCase();
  const isPdfType =
    file.type === 'application/pdf' ||
    lower.endsWith('.pdf') ||
    file.type === 'application/x-pdf';
  if (!isPdfType) {
    throw new Error('Tệp chọn không phải định dạng PDF (.pdf).');
  }
  if (file.size <= 0) {
    throw new Error('Tệp PDF rỗng.');
  }
  if (file.size > FIELD_LIMITS.Q_ATT_MAX_PDF_BYTES) {
    throw new Error('Tệp PDF vượt quá giới hạn tối đa 2 MB cho mỗi câu. Em hãy nén nhỏ lại hoặc chụp ảnh nộp từng trang.');
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (
    bytes.length < 5 ||
    bytes[0] !== 0x25 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x44 ||
    bytes[3] !== 0x46 ||
    bytes[4] !== 0x2d
  ) {
    throw new Error('Tệp không đúng chuẩn định dạng PDF (%PDF-).');
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, i + step);
    binary += String.fromCharCode(...slice);
  }
  const base64 = window.btoa(binary);
  const chunks = splitQuestionPdfBase64Chunks(base64);
  if (chunks.length > FIELD_LIMITS.Q_ATT_MAX_PDF_CHUNKS) {
    throw new Error('Dung lượng mã hóa PDF vượt quá giới hạn cho phép (tối đa 2 MB).');
  }
  return {
    fileName: clampUtf8Bytes(file.name || 'bai-lam.pdf', 240) || 'bai-lam.pdf',
    base64,
    totalBytes: bytes.length,
  };
}

function resolveAttachmentActorIdentity(
  classroomSession?: ClassroomStudentSession | null,
): { studentUid: string; classCode: string } {
  if (classroomSession) {
    return {
      studentUid: classroomSession.member.authKey,
      classCode: normalizeClassCode(classroomSession.classroom.code),
    };
  }
  const currentUser = auth.currentUser;
  if (currentUser) {
    return {
      studentUid: currentUser.uid,
      classCode: '',
    };
  }
  throw new Error('Vui lòng đăng nhập (Mã lớp hoặc Google) để gửi bài làm lên hệ thống.');
}

export async function saveQuestionSubmissionAttachment(input: {
  examCode: string;
  attemptNumber: number;
  questionIndex: number;
  kind: 'images' | 'pdf';
  fileName: string;
  images?: QuestionAttachmentImageItem[];
  pdfBase64?: string;
  totalBytes?: number;
  classroomSession?: ClassroomStudentSession | null;
}): Promise<QuestionSubmissionAttachment> {
  const cleanCode = String(input.examCode || '').trim().toLowerCase();
  if (!cleanCode) {
    throw new Error('Mã đề thi không hợp lệ.');
  }
  const { studentUid, classCode } = resolveAttachmentActorIdentity(input.classroomSession);
  const attemptNumber = Math.max(1, Math.min(FIELD_LIMITS.MAX_ATTEMPTS_MAX, Math.round(input.attemptNumber) || 1));
  const questionIndex = Math.max(0, Math.min(FIELD_LIMITS.MAX_QUESTIONS - 1, Math.round(input.questionIndex) || 0));
  const attId = buildQuestionAttachmentId(attemptNumber, questionIndex);
  const cleanFileName =
    clampUtf8Bytes(
      String(input.fileName || (input.kind === 'pdf' ? 'bai-lam.pdf' : 'bai-lam.jpg')).trim(),
      240,
    ) || (input.kind === 'pdf' ? 'bai-lam.pdf' : 'bai-lam.jpg');

  let normalizedImages: QuestionAttachmentImageItem[] = [];
  let chunks: string[] = [];
  let pdfChunk0 = '';
  let pdfBase64 = '';
  let chunkCount = 0;
  let totalBytes = 0;
  let mimeType: 'image/jpeg' | 'application/pdf' = 'image/jpeg';

  if (input.kind === 'images') {
    const rawImages = Array.isArray(input.images) ? input.images.slice(0, FIELD_LIMITS.Q_ATT_MAX_IMAGES) : [];
    if (rawImages.length === 0) {
      throw new Error('Chưa có ảnh bài làm nào được chọn.');
    }
    normalizedImages = rawImages.map((img, i) => ({
      fileName: clampUtf8Bytes(String(img.fileName || `trang-${i + 1}.jpg`), 120) || `trang-${i + 1}.jpg`,
      mimeType: 'image/jpeg',
      dataUrl: String(img.dataUrl || ''),
      width: Math.max(1, Math.round(Number(img.width) || 1)),
      height: Math.max(1, Math.round(Number(img.height) || 1)),
      bytes: Math.max(1, Math.round(Number(img.bytes) || 1)),
    }));
    totalBytes = Math.max(
      1,
      Math.min(
        FIELD_LIMITS.Q_ATT_MAX_PDF_BYTES,
        normalizedImages.reduce((sum, img) => sum + img.bytes, 0),
      ),
    );
    mimeType = 'image/jpeg';
  } else {
    pdfBase64 = String(input.pdfBase64 || '').replace(/\s+/g, '');
    if (!pdfBase64) {
      throw new Error('Dữ liệu PDF bài làm đang trống.');
    }
    chunks = splitQuestionPdfBase64Chunks(pdfBase64);
    if (chunks.length === 0 || chunks.length > FIELD_LIMITS.Q_ATT_MAX_PDF_CHUNKS) {
      throw new Error('Tệp PDF vượt quá giới hạn dung lượng (tối đa 2 MB).');
    }
    pdfChunk0 = chunks[0];
    chunkCount = chunks.length;
    totalBytes = Math.max(
      1,
      Math.min(
        FIELD_LIMITS.Q_ATT_MAX_PDF_BYTES,
        Math.round(Number(input.totalBytes) || Math.ceil((pdfBase64.length * 3) / 4)),
      ),
    );
    mimeType = 'application/pdf';
  }

  const submittedAtMs = Date.now();
  const attPath = `exams/${cleanCode}/submissions/${studentUid}/questionAttachments/${attId}`;
  const attRef = doc(db, 'exams', cleanCode, 'submissions', studentUid, 'questionAttachments', attId);

  try {
    const prevSnap = await getDoc(attRef).catch(() => null);
    const prevChunks =
      prevSnap && prevSnap.exists()
        ? Math.max(0, Math.round(Number((prevSnap.data() as { chunkCount?: number }).chunkCount || 0)))
        : 0;

    const batch = writeBatch(db);
    batch.set(attRef, {
      examCode: cleanCode,
      studentUid,
      classCode,
      attemptNumber,
      questionIndex,
      kind: input.kind,
      fileName: cleanFileName,
      mimeType,
      totalBytes,
      chunkCount,
      images: normalizedImages,
      pdfChunk0,
      submittedAtMs,
      updatedAt: serverTimestamp(),
    });

    for (let c = 1; c < chunks.length; c++) {
      const chunkId = `${attId}_c${c}`;
      const chunkRef = doc(
        db,
        'exams',
        cleanCode,
        'submissions',
        studentUid,
        'questionAttachmentChunks',
        chunkId,
      );
      batch.set(chunkRef, {
        examCode: cleanCode,
        studentUid,
        classCode,
        attId,
        chunkIndex: c,
        dataBase64: chunks[c],
        updatedAt: serverTimestamp(),
      });
    }

    const firstOldToDelete = Math.max(1, chunks.length);
    for (let c = firstOldToDelete; c < prevChunks; c++) {
      const oldChunkId = `${attId}_c${c}`;
      batch.delete(
        doc(
          db,
          'exams',
          cleanCode,
          'submissions',
          studentUid,
          'questionAttachmentChunks',
          oldChunkId,
        ),
      );
    }

    await batch.commit();

    return {
      id: attId,
      examCode: cleanCode,
      studentUid,
      classCode,
      attemptNumber,
      questionIndex,
      kind: input.kind,
      fileName: cleanFileName,
      mimeType,
      totalBytes,
      chunkCount,
      ...(input.kind === 'images' ? { images: normalizedImages } : {}),
      ...(input.kind === 'pdf' ? { pdfChunk0, pdfBase64 } : {}),
      submittedAtMs,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, attPath);
  }
}

export async function fetchQuestionAttachmentFullPdf(
  examCode: string,
  studentUid: string,
  attId: string,
  pdfChunk0: string,
  chunkCount: number,
): Promise<string> {
  const cleanCode = String(examCode || '').trim().toLowerCase();
  if (!cleanCode || !studentUid || !attId) return '';
  if (chunkCount <= 1) {
    return String(pdfChunk0 || '');
  }
  const path = `exams/${cleanCode}/submissions/${studentUid}/questionAttachmentChunks/${attId}`;
  try {
    const overflowIndices = Array.from(
      { length: Math.min(FIELD_LIMITS.Q_ATT_MAX_PDF_CHUNKS - 1, chunkCount - 1) },
      (_, i) => i + 1,
    );
    const snaps = await Promise.all(
      overflowIndices.map((idx) =>
        getDoc(
          doc(
            db,
            'exams',
            cleanCode,
            'submissions',
            studentUid,
            'questionAttachmentChunks',
            `${attId}_c${idx}`,
          ),
        ),
      ),
    );
    const parts: string[] = [String(pdfChunk0 || '')];
    for (let i = 0; i < snaps.length; i++) {
      const snap = snaps[i];
      if (!snap.exists()) {
        throw new Error(`Thiếu phần dữ liệu PDF bài làm (${i + 2}/${chunkCount}).`);
      }
      const data = snap.data() as { dataBase64?: string };
      parts.push(String(data.dataBase64 || ''));
    }
    return parts.join('');
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Thiếu phần dữ liệu PDF')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function listSubmissionQuestionAttachments(
  examCode: string,
  studentUid: string,
  options?: { classCode?: string; isTeacher?: boolean },
): Promise<QuestionSubmissionAttachment[]> {
  const cleanCode = String(examCode || '').trim().toLowerCase();
  if (!cleanCode || !studentUid) return [];
  const path = `exams/${cleanCode}/submissions/${studentUid}/questionAttachments`;
  const colRef = collection(db, 'exams', cleanCode, 'submissions', studentUid, 'questionAttachments');

  try {
    const cleanClassCode = options?.classCode ? normalizeClassCode(options.classCode) : '';
    const q = options?.isTeacher
      ? query(colRef, limit(200))
      : cleanClassCode
        ? query(
            colRef,
            where('studentUid', '==', studentUid),
            where('classCode', '==', cleanClassCode),
            limit(200),
          )
        : query(colRef, limit(200));

    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const raw = d.data() as {
          examCode: string;
          studentUid: string;
          classCode: string;
          attemptNumber: number;
          questionIndex: number;
          kind: 'images' | 'pdf';
          fileName: string;
          mimeType: 'image/jpeg' | 'application/pdf';
          totalBytes: number;
          chunkCount: number;
          images?: QuestionAttachmentImageItem[];
          pdfChunk0?: string;
          submittedAtMs: number;
        };
        const chunkCount = Number(raw.chunkCount || 0);
        const pdfChunk0 = String(raw.pdfChunk0 || '');
        return {
          id: d.id,
          examCode: raw.examCode,
          studentUid: raw.studentUid,
          classCode: raw.classCode || '',
          attemptNumber: Number(raw.attemptNumber || 1),
          questionIndex: Number(raw.questionIndex || 0),
          kind: raw.kind,
          fileName: raw.fileName,
          mimeType: raw.mimeType,
          totalBytes: Number(raw.totalBytes || 0),
          chunkCount,
          ...(raw.kind === 'images' ? { images: Array.isArray(raw.images) ? raw.images : [] } : {}),
          ...(raw.kind === 'pdf'
            ? {
                pdfChunk0,
                ...(chunkCount <= 1 ? { pdfBase64: pdfChunk0 } : {}),
              }
            : {}),
          submittedAtMs: Number(raw.submittedAtMs || 0),
        } satisfies QuestionSubmissionAttachment;
      })
      .sort((a, b) => a.questionIndex - b.questionIndex || a.attemptNumber - b.attemptNumber);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteQuestionSubmissionAttachment(
  examCode: string,
  studentUid: string,
  attemptNumber: number,
  questionIndex: number,
): Promise<void> {
  const cleanCode = String(examCode || '').trim().toLowerCase();
  if (!cleanCode || !studentUid) return;
  const attId = buildQuestionAttachmentId(attemptNumber, questionIndex);
  const path = `exams/${cleanCode}/submissions/${studentUid}/questionAttachments/${attId}`;
  const attRef = doc(db, 'exams', cleanCode, 'submissions', studentUid, 'questionAttachments', attId);
  try {
    const snap = await getDoc(attRef).catch(() => null);
    const chunkCount =
      snap && snap.exists()
        ? Math.max(0, Math.round(Number((snap.data() as { chunkCount?: number }).chunkCount || 0)))
        : 0;
    const batch = writeBatch(db);
    batch.delete(attRef);
    for (let c = 1; c < chunkCount; c++) {
      batch.delete(
        doc(
          db,
          'exams',
          cleanCode,
          'submissions',
          studentUid,
          'questionAttachmentChunks',
          `${attId}_c${c}`,
        ),
      );
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

async function deleteAllQuestionAttachmentsForStudent(
  cleanCode: string,
  studentUid: string,
): Promise<void> {
  if (!cleanCode || !studentUid) return;
  const colRef = collection(db, 'exams', cleanCode, 'submissions', studentUid, 'questionAttachments');
  const snap = await getDocs(query(colRef, limit(200)));
  if (snap.empty) return;
  const refsToDelete = [];
  for (const d of snap.docs) {
    refsToDelete.push(d.ref);
    const chunkCount = Math.max(0, Math.round(Number((d.data() as { chunkCount?: number }).chunkCount || 0)));
    for (let c = 1; c < chunkCount; c++) {
      refsToDelete.push(
        doc(
          db,
          'exams',
          cleanCode,
          'submissions',
          studentUid,
          'questionAttachmentChunks',
          `${d.id}_c${c}`,
        ),
      );
    }
  }
  for (let i = 0; i < refsToDelete.length; i += 400) {
    const batch = writeBatch(db);
    for (const r of refsToDelete.slice(i, i + 400)) {
      batch.delete(r);
    }
    await batch.commit();
  }
}

async function deleteOrShiftAttemptAttachments(
  cleanCode: string,
  studentUid: string,
  deletedAttemptNumber: number,
): Promise<void> {
  if (!cleanCode || !studentUid) return;
  const items = await listSubmissionQuestionAttachments(cleanCode, studentUid, { isTeacher: true });
  if (items.length === 0) return;

  const targetDeletes = items.filter((it) => it.attemptNumber === deletedAttemptNumber);
  for (const item of targetDeletes) {
    await deleteQuestionSubmissionAttachment(cleanCode, studentUid, item.attemptNumber, item.questionIndex);
  }

  const toShift = items
    .filter((it) => it.attemptNumber > deletedAttemptNumber)
    .sort((a, b) => a.attemptNumber - b.attemptNumber);

  for (const item of toShift) {
    const fullPdf =
      item.kind === 'pdf'
        ? await fetchQuestionAttachmentFullPdf(
            cleanCode,
            studentUid,
            item.id,
            item.pdfChunk0 || '',
            item.chunkCount,
          )
        : '';
    const nextAttempt = item.attemptNumber - 1;
    const nextAttId = buildQuestionAttachmentId(nextAttempt, item.questionIndex);
    const nextAttRef = doc(
      db,
      'exams',
      cleanCode,
      'submissions',
      studentUid,
      'questionAttachments',
      nextAttId,
    );
    const chunks = item.kind === 'pdf' ? splitQuestionPdfBase64Chunks(fullPdf) : [];
    const batch = writeBatch(db);
    batch.set(nextAttRef, {
      examCode: item.examCode,
      studentUid: item.studentUid,
      classCode: item.classCode,
      attemptNumber: nextAttempt,
      questionIndex: item.questionIndex,
      kind: item.kind,
      fileName: item.fileName,
      mimeType: item.mimeType,
      totalBytes: item.totalBytes,
      chunkCount: chunks.length,
      images: item.kind === 'images' ? item.images || [] : [],
      pdfChunk0: chunks[0] || '',
      submittedAtMs: item.submittedAtMs,
      updatedAt: serverTimestamp(),
    });
    for (let c = 1; c < chunks.length; c++) {
      batch.set(
        doc(
          db,
          'exams',
          cleanCode,
          'submissions',
          studentUid,
          'questionAttachmentChunks',
          `${nextAttId}_c${c}`,
        ),
        {
          examCode: item.examCode,
          studentUid: item.studentUid,
          classCode: item.classCode,
          attId: nextAttId,
          chunkIndex: c,
          dataBase64: chunks[c],
          updatedAt: serverTimestamp(),
        },
      );
    }
    await batch.commit();
    await deleteQuestionSubmissionAttachment(cleanCode, studentUid, item.attemptNumber, item.questionIndex);
  }
}

// =========================================================================
// Exam Rooms (Phòng thi cụm nhiều đề + nhiều lớp + phát đề ngẫu nhiên)
// =========================================================================

export async function listTeacherExamRooms(ownerId: string): Promise<ExamRoomRecord[]> {
  const currentUser = auth.currentUser;
  if (!currentUser || !ownerId || currentUser.uid !== ownerId) {
    return [];
  }
  const path = 'examRooms';
  try {
    const q = query(collection(db, path), where('ownerId', '==', ownerId), limit(100));
    const snap = await getDocs(q);
    const items = snap.docs
      .map((d) => d.data() as ExamRoomRecord)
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

export async function fetchExamRoomByCode(
  roomCodeRaw: string,
  options?: { forceFresh?: boolean },
): Promise<ExamRoomRecord | null> {
  const roomCode = normalizeRoomCode(roomCodeRaw);
  if (
    roomCode.length < FIELD_LIMITS.ROOM_CODE_MIN ||
    !FIELD_LIMITS.ROOM_CODE_PATTERN.test(roomCode)
  ) {
    return null;
  }
  if (!options?.forceFresh) {
    const cached = readTimedCache(examRoomCache, roomCode);
    if (cached) return cached;
  }
  const path = `examRooms/${roomCode}`;
  try {
    const snap = await getDoc(doc(db, 'examRooms', roomCode));
    if (!snap.exists()) return null;
    const room = snap.data() as ExamRoomRecord;
    writeTimedCache(examRoomCache, roomCode, room);
    return room;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveExamRoom(input: {
  roomCode?: string;
  isNew?: boolean;
  title: string;
  school?: string;
  subject?: string;
  description?: string;
  examCodes: string[];
  classCodes: string[];
  durationMinutes: number;
  maxAttempts: number;
  startAtMs?: number;
  endAtMs?: number;
  status: ExamRoomStatus;
  antiCheat?: Partial<ExamAntiCheatConfig> | null;
}): Promise<ExamRoomRecord> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Vui lòng đăng nhập tài khoản Giáo viên để lưu phòng thi.');
  }

  const title = clampUtf8Bytes(input.title, FIELD_LIMITS.ROOM_TITLE_MAX);
  if (!title) {
    throw new Error('Vui lòng nhập Tên kỳ thi / Phòng thi.');
  }

  const school = clampUtf8Bytes(input.school || '', FIELD_LIMITS.SCHOOL_MAX);
  const subject = clampUtf8Bytes(input.subject || 'Toán học', FIELD_LIMITS.ROOM_SUBJECT_MAX);
  const description = clampUtf8Bytes(input.description || '', FIELD_LIMITS.ROOM_DESC_MAX);
  const teacherName = clampUtf8Bytes(
    user.displayName || user.email || 'Giáo viên',
    FIELD_LIMITS.FULLNAME_MAX,
  );

  const cleanExamCodes = Array.from(
    new Set(
      (input.examCodes || [])
        .map((c) => String(c || '').trim().toLowerCase())
        .filter((c) => c.length >= FIELD_LIMITS.CODE_MIN && FIELD_LIMITS.CODE_PATTERN.test(c)),
    ),
  ).slice(0, FIELD_LIMITS.ROOM_MAX_EXAMS);

  if (cleanExamCodes.length === 0) {
    throw new Error('Vui lòng chọn ít nhất 1 đề thi trong cụm đề của phòng thi.');
  }

  const cleanClassCodes = Array.from(
    new Set(
      (input.classCodes || [])
        .map((c) => normalizeClassCode(c))
        .filter((c) => FIELD_LIMITS.CLASS_CODE_PATTERN.test(c)),
    ),
  ).slice(0, FIELD_LIMITS.ROOM_MAX_CLASSES);

  const durationMinutes = normalizeExamMinutes(input.durationMinutes);
  const maxAttempts = normalizeMaxAttempts(input.maxAttempts);
  const startAtMs =
    typeof input.startAtMs === 'number' && Number.isFinite(input.startAtMs) && input.startAtMs > 0
      ? Math.round(input.startAtMs)
      : 0;
  const endAtMs =
    typeof input.endAtMs === 'number' && Number.isFinite(input.endAtMs) && input.endAtMs > 0
      ? Math.round(input.endAtMs)
      : 0;

  if (startAtMs > 0 && endAtMs > 0 && endAtMs <= startAtMs) {
    throw new Error('Thời gian đóng phòng phải sau thời gian mở phòng.');
  }

  let roomCode = normalizeRoomCode(input.roomCode || '');
  if (input.roomCode && input.roomCode.trim()) {
    if (
      roomCode.length < FIELD_LIMITS.ROOM_CODE_MIN ||
      !FIELD_LIMITS.ROOM_CODE_PATTERN.test(roomCode)
    ) {
      throw new Error(
        `Mã phòng thi phải dài ${FIELD_LIMITS.ROOM_CODE_MIN}–${FIELD_LIMITS.ROOM_CODE_MAX} ký tự (chữ in hoa, số, - hoặc _).`,
      );
    }
  } else {
    roomCode = generateRoomCode('PT');
  }

  const ref = doc(db, 'examRooms', roomCode);
  const path = `examRooms/${roomCode}`;

  let existingRoom: ExamRoomRecord | null = null;
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      existingRoom = snap.data() as ExamRoomRecord;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }

  if (existingRoom && existingRoom.ownerId !== user.uid) {
    throw new Error(
      `Mã phòng "${roomCode}" đã thuộc về giáo viên khác. Hãy chọn mã khác (VD: ${generateRoomCode('PT')}).`,
    );
  }
  if (existingRoom && input.isNew) {
    throw new Error(
      `Mã phòng "${roomCode}" đã tồn tại. Hãy đổi mã phòng khác hoặc chọn phòng đó để chỉnh sửa.`,
    );
  }

  const status: ExamRoomStatus =
    input.status === 'open' || input.status === 'closed' ? input.status : 'draft';
  const antiCheat = resolveExamAntiCheatConfig({ antiCheat: input.antiCheat });

  try {
    if (existingRoom) {
      await updateDoc(ref, {
        title,
        school,
        subject,
        description,
        examCodes: cleanExamCodes,
        classCodes: cleanClassCodes,
        durationMinutes,
        maxAttempts,
        startAtMs,
        endAtMs,
        status,
        antiCheat,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        roomCode,
        ownerId: user.uid,
        teacherName,
        title,
        school,
        subject,
        description,
        examCodes: cleanExamCodes,
        classCodes: cleanClassCodes,
        durationMinutes,
        maxAttempts,
        startAtMs,
        endAtMs,
        status,
        antiCheat,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(
      error,
      existingRoom ? OperationType.UPDATE : OperationType.CREATE,
      path,
    );
  }

  examRoomCache.delete(roomCode);

  return {
    roomCode,
    ownerId: existingRoom?.ownerId || user.uid,
    teacherName: existingRoom?.teacherName || teacherName,
    title,
    school,
    subject,
    description,
    examCodes: cleanExamCodes,
    classCodes: cleanClassCodes,
    durationMinutes,
    maxAttempts,
    startAtMs,
    endAtMs,
    status,
    antiCheat,
    createdAt: existingRoom?.createdAt ?? null,
  };
}

export async function updateExamRoomStatus(
  roomCodeRaw: string,
  status: ExamRoomStatus,
): Promise<ExamRoomStatus> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Vui lòng đăng nhập tài khoản Giáo viên.');
  }
  const roomCode = normalizeRoomCode(roomCodeRaw);
  const path = `examRooms/${roomCode}`;
  try {
    await updateDoc(doc(db, 'examRooms', roomCode), {
      status,
      updatedAt: serverTimestamp(),
    });
    examRoomCache.delete(roomCode);
    return status;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteExamRoom(roomCodeRaw: string): Promise<void> {
  const roomCode = normalizeRoomCode(roomCodeRaw);
  const path = `examRooms/${roomCode}`;
  try {
    const snap = await getDocs(
      query(collection(db, 'examRooms', roomCode, 'assignments'), limit(500)),
    );
    const refs = snap.docs.map((d) => d.ref);
    for (let i = 0; i < refs.length; i += 400) {
      const batch = writeBatch(db);
      for (const r of refs.slice(i, i + 400)) {
        batch.delete(r);
      }
      await batch.commit();
    }
    await deleteDoc(doc(db, 'examRooms', roomCode));
    examRoomCache.delete(roomCode);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listExamRoomAssignments(
  roomCodeRaw: string,
): Promise<ExamRoomAssignmentRecord[]> {
  const roomCode = normalizeRoomCode(roomCodeRaw);
  if (!roomCode) return [];
  const path = `examRooms/${roomCode}/assignments`;
  try {
    const q = query(collection(db, 'examRooms', roomCode, 'assignments'), limit(500));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as ExamRoomAssignmentRecord);
    return items.sort((a, b) => {
      const clsCmp = (a.className || '').localeCompare(b.className || '', 'vi');
      if (clsCmp !== 0) return clsCmp;
      return (a.studentName || '').localeCompare(b.studentName || '', 'vi');
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchMyExamRoomAssignment(
  roomCodeRaw: string,
  participantKey: string,
): Promise<ExamRoomAssignmentRecord | null> {
  const roomCode = normalizeRoomCode(roomCodeRaw);
  if (!roomCode || !participantKey) return null;
  const path = `examRooms/${roomCode}/assignments/${participantKey}`;
  try {
    const snap = await getDoc(
      doc(db, 'examRooms', roomCode, 'assignments', participantKey),
    );
    return snap.exists() ? (snap.data() as ExamRoomAssignmentRecord) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

function shuffledCopy<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function distributeExamsToRoomClasses(
  room: ExamRoomRecord,
  classDataList: Array<{ classroom: ClassroomRecord; members: ClassroomMemberRecord[] }>,
  examNamesByCode: Record<string, string>,
  options?: { reshuffleExisting?: boolean },
): Promise<ExamRoomAssignmentRecord[]> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Vui lòng đăng nhập tài khoản Giáo viên.');
  }
  const roomCode = normalizeRoomCode(room.roomCode);
  if (room.examCodes.length === 0) {
    throw new Error('Phòng thi cần có ít nhất 1 đề thi để phát cho thí sinh.');
  }

  const existingAssignments = await listExamRoomAssignments(roomCode);
  const existingByKey = new Map(existingAssignments.map((a) => [a.participantKey, a]));

  // Deduplicate members across selected classes by participantKey (authKey)
  const candidates: Array<{ classroom: ClassroomRecord; member: ClassroomMemberRecord }> = [];
  const seenKeys = new Set<string>();
  for (const { classroom, members } of classDataList) {
    for (const member of members) {
      if (seenKeys.has(member.authKey)) continue;
      seenKeys.add(member.authKey);
      candidates.push({ classroom, member });
    }
  }

  // Build balanced random exam deck across all candidates needing a (re-)deal
  const needDealIndices: number[] = [];
  candidates.forEach(({ member }, idx) => {
    const prev = existingByKey.get(member.authKey);
    const keepExisting =
      !options?.reshuffleExisting &&
      prev &&
      room.examCodes.includes(prev.assignedExamCode);
    if (!keepExisting) {
      needDealIndices.push(idx);
    }
  });

  // Shuffled student deal order + shuffled cluster blocks -> every student gets a random exam & counts stay balanced
  const shuffledTargetIndices = shuffledCopy(needDealIndices);
  const assignedCodeByIdx = new Map<number, string>();
  let deck: string[] = [];
  for (const idx of shuffledTargetIndices) {
    if (deck.length === 0) {
      deck = shuffledCopy(room.examCodes);
    }
    const picked = deck.pop()!;
    assignedCodeByIdx.set(idx, picked);
  }

  const writes: Array<{
    type: 'set' | 'update';
    key: string;
    payload: Record<string, unknown>;
    record: ExamRoomAssignmentRecord;
  }> = [];

  candidates.forEach(({ classroom, member }, idx) => {
    const prev = existingByKey.get(member.authKey);
    const cleanName = clampUtf8Bytes(member.fullName, FIELD_LIMITS.STUDENT_NAME_MAX) || 'Học sinh';
    const cleanClassName = clampUtf8Bytes(classroom.name, FIELD_LIMITS.CLASS_NAME_MAX);
    const cleanAccount = clampUtf8Bytes(member.accountId, FIELD_LIMITS.ACCOUNT_ID_MAX);

    const newExamCode = assignedCodeByIdx.get(idx);
    if (!newExamCode && prev) {
      // Already assigned & valid; keep existing without rewriting
      return;
    }

    const chosenCode = newExamCode || room.examCodes[Math.floor(Math.random() * room.examCodes.length)];
    const chosenName = clampUtf8Bytes(
      examNamesByCode[chosenCode] || `Đề ${chosenCode}`,
      FIELD_LIMITS.NAME_MAX,
    );

    if (prev) {
      writes.push({
        type: 'update',
        key: member.authKey,
        payload: {
          assignedExamCode: chosenCode,
          assignedExamName: chosenName,
          studentName: cleanName,
          className: cleanClassName,
          updatedAt: serverTimestamp(),
        },
        record: {
          ...prev,
          assignedExamCode: chosenCode,
          assignedExamName: chosenName,
          studentName: cleanName,
          className: cleanClassName,
        },
      });
    } else {
      const rec: ExamRoomAssignmentRecord = {
        roomCode,
        participantKey: member.authKey,
        participantType: 'classroom',
        classCode: classroom.code,
        className: cleanClassName,
        studentName: cleanName,
        accountId: cleanAccount,
        assignedExamCode: chosenCode,
        assignedExamName: chosenName,
        status: 'assigned',
        attemptCount: 0,
        startedAtMs: 0,
        submittedAtMs: 0,
      };
      writes.push({
        type: 'set',
        key: member.authKey,
        payload: {
          ...rec,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        record: rec,
      });
    }
  });

  const path = `examRooms/${roomCode}/assignments`;
  try {
    for (let i = 0; i < writes.length; i += 400) {
      const batch = writeBatch(db);
      for (const w of writes.slice(i, i + 400)) {
        const ref = doc(db, 'examRooms', roomCode, 'assignments', w.key);
        if (w.type === 'set') {
          batch.set(ref, w.payload);
        } else {
          batch.update(ref, w.payload);
        }
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }

  return listExamRoomAssignments(roomCode);
}

export async function ensureMyRoomAssignment(
  room: ExamRoomRecord,
  participant: {
    participantKey: string;
    participantType: 'classroom' | 'google';
    classCode: string;
    className: string;
    studentName: string;
    accountId: string;
  },
  examNamesByCode: Record<string, string>,
): Promise<ExamRoomAssignmentRecord> {
  const roomCode = normalizeRoomCode(room.roomCode);
  const path = `examRooms/${roomCode}/assignments/${participant.participantKey}`;
  const ref = doc(db, 'examRooms', roomCode, 'assignments', participant.participantKey);

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const existing = snap.data() as ExamRoomAssignmentRecord;
      if (room.examCodes.includes(existing.assignedExamCode)) {
        return existing;
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (room.examCodes.length === 0) {
    throw new Error('Phòng thi hiện chưa có đề thi nào.');
  }

  const chosenCode = room.examCodes[Math.floor(Math.random() * room.examCodes.length)];
  const chosenName = clampUtf8Bytes(
    examNamesByCode[chosenCode] || `Đề ${chosenCode}`,
    FIELD_LIMITS.NAME_MAX,
  );
  const cleanName = clampUtf8Bytes(participant.studentName, FIELD_LIMITS.STUDENT_NAME_MAX) || 'Học sinh';
  const cleanClassName = clampUtf8Bytes(participant.className, FIELD_LIMITS.CLASS_NAME_MAX);
  const cleanAccount = clampUtf8Bytes(participant.accountId, FIELD_LIMITS.ACCOUNT_ID_MAX);

  const rec: ExamRoomAssignmentRecord = {
    roomCode,
    participantKey: participant.participantKey,
    participantType: participant.participantType,
    classCode: participant.classCode,
    className: cleanClassName,
    studentName: cleanName,
    accountId: cleanAccount,
    assignedExamCode: chosenCode,
    assignedExamName: chosenName,
    status: 'assigned',
    attemptCount: 0,
    startedAtMs: 0,
    submittedAtMs: 0,
  };

  try {
    await setDoc(ref, {
      ...rec,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return rec;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncRoomAssignmentProgress(
  roomCodeRaw: string,
  participantKey: string,
  patch: {
    studentName?: string;
    status?: ExamRoomAssignmentStatus;
    attemptCount?: number;
    score?: number | null;
    violationCount?: number;
    screenshotAttempts?: number;
    autoSubmittedViolation?: boolean;
    startedAtMs?: number;
    submittedAtMs?: number;
  },
): Promise<void> {
  const roomCode = normalizeRoomCode(roomCodeRaw);
  if (!roomCode || !participantKey) return;
  const path = `examRooms/${roomCode}/assignments/${participantKey}`;
  const ref = doc(db, 'examRooms', roomCode, 'assignments', participantKey);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    const prev = snap.data() as ExamRoomAssignmentRecord;

    const updates: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };

    if (patch.studentName) {
      const cleanName = clampUtf8Bytes(patch.studentName, FIELD_LIMITS.STUDENT_NAME_MAX);
      if (cleanName) updates.studentName = cleanName;
    }

    if (patch.status) {
      // Once submitted, keep status 'submitted' unless explicitly updating with new submitted score
      if (prev.status === 'submitted' && patch.status === 'in_progress') {
        updates.status = 'submitted';
      } else {
        updates.status = patch.status;
      }
    }

    if (typeof patch.attemptCount === 'number' && Number.isFinite(patch.attemptCount)) {
      updates.attemptCount = Math.min(
        FIELD_LIMITS.MAX_ATTEMPTS_MAX,
        Math.max(prev.attemptCount || 0, Math.round(patch.attemptCount)),
      );
    }

    if (typeof patch.violationCount === 'number' && Number.isFinite(patch.violationCount)) {
      updates.violationCount = clampCount500(patch.violationCount);
    }

    if (typeof patch.screenshotAttempts === 'number' && Number.isFinite(patch.screenshotAttempts)) {
      updates.screenshotAttempts = clampCount500(patch.screenshotAttempts);
    }

    if (typeof patch.autoSubmittedViolation === 'boolean') {
      updates.autoSubmittedViolation = patch.autoSubmittedViolation;
    }

    if (typeof patch.startedAtMs === 'number' && Number.isFinite(patch.startedAtMs) && patch.startedAtMs > 0) {
      updates.startedAtMs = prev.startedAtMs > 0 ? prev.startedAtMs : Math.round(patch.startedAtMs);
    }

    if (
      typeof patch.submittedAtMs === 'number' &&
      Number.isFinite(patch.submittedAtMs) &&
      patch.submittedAtMs > 0
    ) {
      updates.submittedAtMs = Math.round(patch.submittedAtMs);
    }

    if (typeof patch.score === 'number' && Number.isFinite(patch.score)) {
      const clampedScore = Math.max(0, Math.min(10, Math.round(patch.score * 100) / 100));
      updates.score = clampedScore;
    }

    await updateDoc(ref, updates);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function fetchExamRoomSubmissionsMap(
  examCodes: string[],
): Promise<Record<string, SubmissionRecord[]>> {
  const uniqueCodes = Array.from(
    new Set(examCodes.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)),
  );
  if (uniqueCodes.length === 0) return {};
  const pairs = await Promise.all(
    uniqueCodes.map(async (code) => {
      try {
        const list = await listExamSubmissions(code);
        return [code, list] as const;
      } catch {
        return [code, [] as SubmissionRecord[]] as const;
      }
    }),
  );
  return Object.fromEntries(pairs);
}

export async function resetExamRoomParticipant(
  room: ExamRoomRecord,
  assignment: ExamRoomAssignmentRecord,
  options?: {
    reassignRandomExam?: boolean;
    examNamesByCode?: Record<string, string>;
  },
): Promise<ExamRoomAssignmentRecord> {
  const roomCode = normalizeRoomCode(room.roomCode);
  const path = `examRooms/${roomCode}/assignments/${assignment.participantKey}`;
  const ref = doc(db, 'examRooms', roomCode, 'assignments', assignment.participantKey);

  // Best-effort clear of any existing submission across the assigned exam
  if (assignment.assignedExamCode) {
    await deleteSubmission(assignment.assignedExamCode, assignment.participantKey).catch(() => {});
  }

  let nextCode = assignment.assignedExamCode;
  let nextName = assignment.assignedExamName;
  if (options?.reassignRandomExam && room.examCodes.length > 0) {
    const candidates =
      room.examCodes.length > 1
        ? room.examCodes.filter((c) => c !== assignment.assignedExamCode)
        : room.examCodes;
    nextCode = candidates[Math.floor(Math.random() * candidates.length)] || room.examCodes[0];
    nextName = clampUtf8Bytes(
      options.examNamesByCode?.[nextCode] || `Đề ${nextCode}`,
      FIELD_LIMITS.NAME_MAX,
    );
  }

  try {
    await updateDoc(ref, {
      assignedExamCode: nextCode,
      assignedExamName: nextName,
      status: 'assigned',
      attemptCount: 0,
      score: deleteField(),
      violationCount: 0,
      screenshotAttempts: 0,
      autoSubmittedViolation: false,
      startedAtMs: 0,
      submittedAtMs: 0,
      updatedAt: serverTimestamp(),
    });
    const updated: ExamRoomAssignmentRecord = {
      ...assignment,
      assignedExamCode: nextCode,
      assignedExamName: nextName,
      status: 'assigned',
      attemptCount: 0,
      violationCount: 0,
      screenshotAttempts: 0,
      autoSubmittedViolation: false,
      startedAtMs: 0,
      submittedAtMs: 0,
    };
    delete updated.score;
    return updated;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function resetAllExamRoomParticipants(
  room: ExamRoomRecord,
  assignments: ExamRoomAssignmentRecord[],
  options?: {
    reassignRandomExams?: boolean;
    examNamesByCode?: Record<string, string>;
  },
): Promise<ExamRoomAssignmentRecord[]> {
  const roomCode = normalizeRoomCode(room.roomCode);
  if (assignments.length === 0) return [];

  // Delete all submissions matching room participants across their assigned exams
  const subDeletes = assignments
    .filter((a) => Boolean(a.assignedExamCode && a.participantKey))
    .map((a) => ({
      examCode: a.assignedExamCode.trim().toLowerCase(),
      studentUid: a.participantKey,
    }));

  await Promise.all(
    subDeletes.map((item) =>
      deleteAllQuestionAttachmentsForStudent(item.examCode, item.studentUid).catch(() => {}),
    ),
  );

  for (let i = 0; i < subDeletes.length; i += 400) {
    const chunk = subDeletes.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const item of chunk) {
      batch.delete(doc(db, 'exams', item.examCode, 'submissions', item.studentUid));
      submissionCache.delete(`${item.examCode}:${item.studentUid}`);
    }
    await batch.commit().catch(() => {});
  }

  // Build balanced randomized codes if reshuffling
  let dealtCodes: string[] | null = null;
  if (options?.reassignRandomExams && room.examCodes.length > 0) {
    const deck: string[] = [];
    while (deck.length < assignments.length) {
      const round = [...room.examCodes];
      for (let i = round.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [round[i], round[j]] = [round[j], round[i]];
      }
      deck.push(...round);
    }
    dealtCodes = deck.slice(0, assignments.length);
  }

  const nextAssignments: ExamRoomAssignmentRecord[] = [];
  const path = `examRooms/${roomCode}/assignments`;

  try {
    for (let i = 0; i < assignments.length; i += 400) {
      const chunk = assignments.slice(i, i + 400);
      const batch = writeBatch(db);
      chunk.forEach((a, localIdx) => {
        const globalIdx = i + localIdx;
        const nextCode = dealtCodes ? dealtCodes[globalIdx] : a.assignedExamCode;
        const nextName = dealtCodes
          ? clampUtf8Bytes(
              options?.examNamesByCode?.[nextCode] || `Đề ${nextCode}`,
              FIELD_LIMITS.NAME_MAX,
            )
          : a.assignedExamName;
        const ref = doc(db, 'examRooms', roomCode, 'assignments', a.participantKey);
        batch.update(ref, {
          assignedExamCode: nextCode,
          assignedExamName: nextName,
          status: 'assigned',
          attemptCount: 0,
          score: deleteField(),
          violationCount: 0,
          screenshotAttempts: 0,
          autoSubmittedViolation: false,
          startedAtMs: 0,
          submittedAtMs: 0,
          updatedAt: serverTimestamp(),
        });
        const updated: ExamRoomAssignmentRecord = {
          ...a,
          assignedExamCode: nextCode,
          assignedExamName: nextName,
          status: 'assigned',
          attemptCount: 0,
          violationCount: 0,
          screenshotAttempts: 0,
          autoSubmittedViolation: false,
          startedAtMs: 0,
          submittedAtMs: 0,
        };
        delete updated.score;
        nextAssignments.push(updated);
      });
      await batch.commit();
    }
    return nextAssignments;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

