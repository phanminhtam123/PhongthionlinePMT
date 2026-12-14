# Security Specification — Phòng thi Toán online

## 1. Data Invariants

1. **Role & User Profile Integrity (`/users/{uid}`)**:
   - Users may only read (`get`) their own `/users/{uid}` document (or Admin may read/list).
   - Creating a `/users/{uid}` document requires `uid == request.auth.uid`, `email == request.auth.token.email.lower()`, `email_verified == true`, and server timestamps.
   - Self-assigning `role: 'teacher'` (with `verifiedTeacher: true`) is **mathematically blocked** unless the user is the bootstrapped Admin OR their verified Google email exists in `/teacherAllowlist/{emailKey}` with `active == true` AND `phone == incoming().phone`.
   - Self-assigning `role: 'admin'` is strictly restricted to the bootstrapped Admin (`email_verified == true && email.lower() == 'phanminhtamc3chilang@gmail.com'`).
   - Users cannot escalate from `'student'` to `'teacher'` on `update` unless `matchesTeacherAllowlist(incoming().phone)` evaluates to `true`.
2. **Pre-Approved Teacher Allowlist Isolation (`/teacherAllowlist/{emailKey}`)**:
   - Strictly isolated PII collection: ONLY the bootstrapped Admin may `get`, `list`, `create`, `update`, or `delete` documents in `/teacherAllowlist`.
   - Regular users and students cannot read or enumerate pre-approved emails or phone numbers; first-time teacher verification happens strictly server-side inside `/users/{uid}` security rules via `get(/databases/$(database)/documents/teacherAllowlist/$(request.auth.token.email.lower()))`.
3. **Private Key Isolation (`/keys/{examCode}`)**:
   - Only a verified Teacher/Admin (`isApprovedTeacher()`) who is the owner (`ownerId == request.auth.uid`) may read, list, create, update, or delete exam keys and raw LaTeX sources.
4. **Exam Publication Integrity (`/exams/{examCode}`)**:
   - Individual exams may be fetched (`get`) by exact valid `examCode` so students opening a web link (`?de=<examCode>`) can load the exam.
   - Listing `/exams` is strictly limited to verified Teachers/Admins (`isApprovedTeacher() && resource.data.ownerId == request.auth.uid`).
   - `ans` MUST be empty (`size() == 0`) when `show == false`, preventing accidental answer key leaks.
   - Only a verified Teacher/Admin (`isApprovedTeacher()`) can create, update, or delete `/exams/{examCode}`, and `ownerId`, `code`, and `createdAt` are immutable after creation.
5. **Submission Master Gate (`/exams/{examCode}/submissions/{studentUid}`)**:
   - A submission cannot exist unless `/exams/{examCode}` exists (`exists()`).
   - A student may only create a submission at `studentUid == request.auth.uid` with `incoming().studentUid == request.auth.uid`, `incoming().examCode == examCode`, `status == 'submitted'`, and `submittedAt == request.time`.
   - Once submitted, students cannot update or delete their submission (terminal state locking). Only the exam owner may update their own test submission or delete submissions for their exam.
   - Reading (`get`) a submission is restricted to the submitting student or the exam owner. Listing (`list`) submissions is strictly restricted to the exam owner via a parent lookup on `/exams/{examCode}`.

## 2. The "Dirty Dozen" Payloads

1. **Owner Spoofing on `/keys`**: Teacher `alice` creates `/keys/math01` with `ownerId: "bob"`.
2. **Shadow Field Injection on `/users` or `/keys`**: User creates `/users/alice` with extra ghost field `isSuperAdmin: true`.
3. **Unauthorized Teacher Self-Registration**: User not in `/teacherAllowlist` attempts to create `/users/mallory` with `role: "teacher", verifiedTeacher: true`.
4. **Wrong Phone Number Teacher Activation**: Pre-approved email user attempts to create `/users/gv1` with `role: "teacher"` and a non-matching phone number.
5. **Allowlist PII Scraping**: Non-admin user attempts to `get` or `list` `/teacherAllowlist` to harvest teacher emails and phone numbers.
6. **Student Creating an Exam**: Authenticated user with `role: "student"` attempts to create `/keys/math01` or `/exams/math01`.
7. **Answer Leak Constraint Bypass**: Teacher creates `/exams/math01` with `show: false` and non-empty `ans: ["A", "B"]`.
8. **Unauthorized Exam List Scraping**: Non-owner queries `/exams` without matching `ownerId == request.auth.uid`.
9. **Orphaned Submission Creation**: Student creates `/exams/nonexistent99/submissions/studentA` when `/exams/nonexistent99` does not exist.
10. **Student Impersonation**: Student `studentA` attempts to create `/exams/math01/submissions/studentB` or sets `studentUid: "studentB"`.
11. **Terminal State Tampering**: Student `studentA` attempts to `update` their already-submitted `/exams/math01/submissions/studentA` to change `answers`.
12. **Unverified Email Admin Spoofing**: Authenticated user with `email: "phanminhtamc3chilang@gmail.com"` and `email_verified: false` attempts to write `/teacherAllowlist` or `/users`.
