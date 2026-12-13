/**
 * Security Rules Specification & Verification Cases for Phòng thi Toán online.
 * Verifies that all 12 Dirty Dozen payloads in security_spec.md result in PERMISSION_DENIED.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  path: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Owner Spoofing on /keys',
    path: '/keys/math01',
    operation: 'create',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      code: 'math01',
      ownerId: 'bob',
      name: 'Kiểm tra 15 phút',
      school: '',
      cls: '12A1',
      minutes: 15,
      show: false,
      src: '\\begin{ex}1+1\\choice{\\True 2}{3}{4}{5}\\end{ex}',
      questionCount: 1
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    id: 2,
    name: 'Shadow Field Injection on /keys',
    path: '/keys/math01',
    operation: 'create',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      code: 'math01',
      ownerId: 'alice',
      name: 'Kiểm tra 15 phút',
      school: '',
      cls: '12A1',
      minutes: 15,
      show: false,
      src: '\\begin{ex}1+1\\choice{\\True 2}{3}{4}{5}\\end{ex}',
      questionCount: 1,
      isAdmin: true
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    id: 3,
    name: 'Oversized ID Poisoning',
    path: `/keys/${'a'.repeat(140)}!invalid`,
    operation: 'create',
    auth: { uid: 'alice', email_verified: true },
    payload: { code: 'bad' },
    expected: 'PERMISSION_DENIED'
  },
  {
    id: 4,
    name: 'Client Timestamp Forgery',
    path: '/exams/math01',
    operation: 'create',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      code: 'math01',
      ownerId: 'alice',
      name: 'Đề giả thời gian',
      school: '',
      cls: '12A1',
      minutes: 15,
      show: false,
      qs: [{ type: 'mc', t: '1+1', o: ['2', '3', '4', '5'] }],
      ans: [],
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    id: 5,
    name: 'Immutable Field Mutation on Update',
    path: '/keys/math01',
    operation: 'update',
    auth: { uid: 'alice', email_verified: true },
    payload: { ownerId: 'charlie' },
    expected: 'PERMISSION_DENIED'
  },
  {
    id: 6,
    name: 'Answer Leak Constraint Bypass',
    path: '/exams/math01',
    operation: 'create',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      code: 'math01',
      ownerId: 'alice',
      name: 'Hidden answers',
      school: '',
      cls: '',
      minutes: 15,
      show: false,
      qs: [{ type: 'mc', t: '1+1', o: ['2', '3', '4', '5'] }],
      ans: ['A']
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    id: 7,
    name: 'Unauthorized Exam List Scraping',
    path: '/exams',
    operation: 'list',
    auth: { uid: 'bob', email_verified: true },
    expected: 'PERMISSION_DENIED'
  },
  {
    id: 8,
    name: 'Orphaned Submission Creation',
    path: '/exams/nonexistent99/submissions/studentA',
    operation: 'create',
    auth: { uid: 'studentA', email_verified: true },
    payload: {
      examCode: 'nonexistent99',
      studentUid: 'studentA',
      studentName: 'Nguyễn Văn A',
      studentClass: '12A1',
      answers: ['A'],
      status: 'submitted'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    id: 9,
    name: 'Student Impersonation',
    path: '/exams/math01/submissions/studentB',
    operation: 'create',
    auth: { uid: 'studentA', email_verified: true },
    payload: {
      examCode: 'math01',
      studentUid: 'studentB',
      studentName: 'Giả mạo',
      studentClass: '12A1',
      answers: ['A'],
      status: 'submitted'
    },
    expected: 'PERMISSION_DENIED'
  },
  {
    id: 10,
    name: 'Terminal State Tampering',
    path: '/exams/math01/submissions/studentA',
    operation: 'update',
    auth: { uid: 'studentA', email_verified: true },
    payload: { answers: ['B', 'DDDD', '2,5', 'A'] },
    expected: 'PERMISSION_DENIED'
  },
  {
    id: 11,
    name: 'Cross-Student Submission Read',
    path: '/exams/math01/submissions/studentA',
    operation: 'get',
    auth: { uid: 'studentB', email_verified: true },
    expected: 'PERMISSION_DENIED'
  },
  {
    id: 12,
    name: 'Unverified Email Write',
    path: '/keys/math02',
    operation: 'create',
    auth: { uid: 'unverifiedUser', email_verified: false },
    payload: {
      code: 'math02',
      ownerId: 'unverifiedUser',
      name: 'Đề chưa xác thực',
      school: '',
      cls: '',
      minutes: 15,
      show: false,
      src: '\\begin{ex}1+1\\choice{\\True 2}{3}{4}{5}\\end{ex}',
      questionCount: 1
    },
    expected: 'PERMISSION_DENIED'
  }
];
