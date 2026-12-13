# Security Specification — Phòng thi Toán online

## 1. Data Invariants

1. **Private Key Isolation (`/keys/{examCode}`)**: Only the verified owner (`ownerId == request.auth.uid`) may read, list, create, update, or delete exam keys and raw LaTeX sources.
2. **Exam Publication Integrity (`/exams/{examCode}`)**:
   - Individual exams may be fetched (`get`) by exact valid `examCode` so students opening a web link (`?de=<examCode>`) can load the exam.
   - Listing `/exams` is strictly limited to the verified owner (`resource.data.ownerId == request.auth.uid`); scraping all exams is impossible.
   - `ans` MUST be empty (`size() == 0`) when `show == false`, preventing accidental answer key leaks.
   - Only the verified owner can create, update, or delete `/exams/{examCode}`, and `ownerId`, `code`, and `createdAt` are immutable after creation.
3. **Submission Master Gate (`/exams/{examCode}/submissions/{studentUid}`)**:
   - A submission cannot exist unless `/exams/{examCode}` exists (`exists()`).
   - A student may only create a submission at `studentUid == request.auth.uid` with `incoming().studentUid == request.auth.uid`, `incoming().examCode == examCode`, `status == 'submitted'`, and `submittedAt == request.time`.
   - Once submitted, students cannot update or delete their submission (terminal state locking). Only the exam owner may update their own test submission or delete submissions for their exam.
   - Reading (`get`) a submission is restricted to the submitting student or the exam owner. Listing (`list`) submissions is strictly restricted to the exam owner via a parent lookup on `/exams/{examCode}`.

## 2. The "Dirty Dozen" Payloads

1. **Owner Spoofing on `/keys`**: Authenticated user `alice` creates `/keys/math01` with `ownerId: "bob"`.
2. **Shadow Field Injection on `/keys`**: Owner creates `/keys/math01` with extra ghost field `isAdmin: true`.
3. **Oversized ID Poisoning**: User attempts to create `/keys/<200-char-invalid-id>` with special characters.
4. **Client Timestamp Forgery**: User creates `/exams/math01` with a backdated client timestamp instead of `request.time`.
5. **Immutable Field Mutation on Update**: Owner updates `/keys/math01` attempting to change `ownerId` or `createdAt`.
6. **Answer Leak Constraint Bypass**: Owner creates `/exams/math01` with `show: false` and non-empty `ans: ["A", "B"]`.
7. **Unauthorized Exam List Scraping**: Non-owner queries `/exams` without matching `ownerId == request.auth.uid`.
8. **Orphaned Submission Creation**: Student creates `/exams/nonexistent99/submissions/studentA` when `/exams/nonexistent99` does not exist.
9. **Student Impersonation**: Student `studentA` attempts to create `/exams/math01/submissions/studentB` or sets `studentUid: "studentB"`.
10. **Terminal State Tampering**: Student `studentA` attempts to `update` their already-submitted `/exams/math01/submissions/studentA` to change `answers`.
11. **Cross-Student Submission Read**: Student `studentB` attempts to `get` or `list` `/exams/math01/submissions/studentA`.
12. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to create an exam or submission.
