import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType, utf8ByteLength } from './firebase';
import {
  normalizeDurationSeconds,
  normalizeVideoGrade,
  validateLibraryVideoUrl,
  VIDEO_FIELD_LIMITS,
  type TeacherVideoInput,
  type TeacherVideoRecord,
} from '../types/video';

const COLLECTION_NAME = 'teacherVideos';

function clampUtf8(val: string, maxBytes: number): string {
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

function generateVideoId(): string {
  const ts = Date.now().toString(36);
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
      ? Array.from(crypto.getRandomValues(new Uint8Array(4)))
          .map((b) => b.toString(36).padStart(2, '0'))
          .join('')
          .slice(0, 6)
      : Math.random().toString(36).slice(2, 8);
  return `vid_${ts}_${rand}`;
}

function coerceVideoRecord(id: string, raw: Record<string, unknown>): TeacherVideoRecord {
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : id,
    ownerId: String(raw.ownerId ?? ''),
    title: String(raw.title ?? 'Video chưa đặt tên'),
    grade: normalizeVideoGrade(raw.grade),
    videoUrl: String(raw.videoUrl ?? ''),
    durationSeconds: normalizeDurationSeconds(raw.durationSeconds),
    description: String(raw.description ?? ''),
    hidden: Boolean(raw.hidden),
    createdAtMs:
      typeof raw.createdAtMs === 'number' && Number.isFinite(raw.createdAtMs)
        ? raw.createdAtMs
        : 0,
    updatedAtMs:
      typeof raw.updatedAtMs === 'number' && Number.isFinite(raw.updatedAtMs)
        ? raw.updatedAtMs
        : 0,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

export async function listTeacherVideos(ownerId: string): Promise<TeacherVideoRecord[]> {
  if (!ownerId) return [];
  try {
    const q = query(
      collection(db, COLLECTION_NAME),
      where('ownerId', '==', ownerId),
      limit(250),
    );
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => coerceVideoRecord(d.id, d.data() as Record<string, unknown>));
    items.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, COLLECTION_NAME);
  }
}

export async function createTeacherVideo(
  ownerId: string,
  input: TeacherVideoInput,
): Promise<TeacherVideoRecord> {
  if (!ownerId) {
    throw new Error('Vui lòng đăng nhập tài khoản Giáo viên để thêm video.');
  }
  const title = clampUtf8(input.title, VIDEO_FIELD_LIMITS.TITLE_MAX);
  if (!title) {
    throw new Error('Vui lòng nhập tên video.');
  }
  const urlCheck = validateLibraryVideoUrl(input.videoUrl);
  if (!urlCheck.ok) {
    throw new Error(urlCheck.error);
  }
  const grade = normalizeVideoGrade(input.grade);
  const durationSeconds = normalizeDurationSeconds(input.durationSeconds);
  const description = clampUtf8(input.description || '', VIDEO_FIELD_LIMITS.DESCRIPTION_MAX);

  const id = generateVideoId();
  const now = Date.now();
  const path = `${COLLECTION_NAME}/${id}`;

  const payload = {
    id,
    ownerId,
    title,
    grade,
    videoUrl: urlCheck.url,
    durationSeconds,
    description,
    hidden: false,
    createdAtMs: now,
    updatedAtMs: now,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, COLLECTION_NAME, id), payload);
    return {
      ...payload,
      createdAt: null,
      updatedAt: null,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateTeacherVideo(
  video: TeacherVideoRecord,
  patch: Partial<TeacherVideoInput & { hidden: boolean }>,
): Promise<TeacherVideoRecord> {
  const title =
    patch.title !== undefined
      ? clampUtf8(patch.title, VIDEO_FIELD_LIMITS.TITLE_MAX)
      : video.title;
  if (!title) {
    throw new Error('Tên video không được để trống.');
  }

  let videoUrl = video.videoUrl;
  if (patch.videoUrl !== undefined) {
    const urlCheck = validateLibraryVideoUrl(patch.videoUrl);
    if (!urlCheck.ok) {
      throw new Error(urlCheck.error);
    }
    videoUrl = urlCheck.url;
  }

  const grade = patch.grade !== undefined ? normalizeVideoGrade(patch.grade) : video.grade;
  const durationSeconds =
    patch.durationSeconds !== undefined
      ? normalizeDurationSeconds(patch.durationSeconds)
      : video.durationSeconds;
  const description =
    patch.description !== undefined
      ? clampUtf8(patch.description, VIDEO_FIELD_LIMITS.DESCRIPTION_MAX)
      : video.description;
  const hidden = patch.hidden !== undefined ? Boolean(patch.hidden) : video.hidden;
  const now = Date.now();
  const path = `${COLLECTION_NAME}/${video.id}`;

  try {
    await updateDoc(doc(db, COLLECTION_NAME, video.id), {
      title,
      grade,
      videoUrl,
      durationSeconds,
      description,
      hidden,
      updatedAtMs: now,
      updatedAt: serverTimestamp(),
    });
    return {
      ...video,
      title,
      grade,
      videoUrl,
      durationSeconds,
      description,
      hidden,
      updatedAtMs: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteTeacherVideo(videoId: string): Promise<void> {
  const path = `${COLLECTION_NAME}/${videoId}`;
  try {
    await deleteDoc(doc(db, COLLECTION_NAME, videoId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
