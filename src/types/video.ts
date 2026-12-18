import { validateSolutionVideoUrl } from './exam';

export type VideoGrade = '10' | '11' | '12';

export const VIDEO_GRADE_OPTIONS: ReadonlyArray<{
  value: VideoGrade;
  label: string;
  shortLabel: string;
}> = [
  { value: '10', label: 'Lớp 10', shortLabel: '10' },
  { value: '11', label: 'Lớp 11', shortLabel: '11' },
  { value: '12', label: 'Lớp 12', shortLabel: '12' },
];

export const VIDEO_FIELD_LIMITS = {
  TITLE_MIN: 1,
  TITLE_MAX: 200,
  URL_MIN: 8,
  URL_MAX: 500,
  DESCRIPTION_MAX: 1000,
  DURATION_MAX_SECONDS: 86400,
} as const;

export interface TeacherVideoRecord {
  id: string;
  ownerId: string;
  title: string;
  grade: VideoGrade;
  videoUrl: string;
  durationSeconds: number;
  description: string;
  hidden: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TeacherVideoInput {
  title: string;
  grade: VideoGrade;
  videoUrl: string;
  durationSeconds: number;
  description?: string;
}

export type VideoSortField = 'createdAt' | 'title' | 'duration' | 'grade';
export type VideoSortDirection = 'desc' | 'asc';

export function normalizeVideoGrade(raw: unknown): VideoGrade {
  const s = String(raw ?? '').trim();
  if (s === '10' || s === '11' || s === '12') return s;
  return '12';
}

export function validateLibraryVideoUrl(
  raw: string | null | undefined,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'Vui lòng nhập đường dẫn video (YouTube, Google Drive, Vimeo hoặc link MP4).',
    };
  }
  const checked = validateSolutionVideoUrl(trimmed);
  if (!checked.ok) return checked;
  if (checked.url.length < VIDEO_FIELD_LIMITS.URL_MIN) {
    return {
      ok: false,
      error: 'Đường dẫn video không hợp lệ.',
    };
  }
  return checked;
}

export function normalizeDurationSeconds(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(VIDEO_FIELD_LIMITS.DURATION_MAX_SECONDS, Math.round(n));
}

/**
 * Parses flexible duration strings:
 * - "12:30" => 750s
 * - "1:05:20" => 3920s
 * - "15" or "15p" / "15 phút" => 900s (minutes)
 * - "90s" / "90 giây" => 90s (seconds)
 */
export function parseDurationInput(
  raw: string | null | undefined,
): { ok: true; seconds: number } | { ok: false; error: string } {
  const trimmed = String(raw || '').trim().toLowerCase();
  if (!trimmed) {
    return { ok: true, seconds: 0 };
  }

  if (trimmed.includes(':')) {
    const parts = trimmed.split(':').map((p) => p.trim());
    if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) {
      return {
        ok: false,
        error: 'Thời lượng dạng đồng hồ phải có dạng mm:ss (ví dụ 12:30) hoặc hh:mm:ss.',
      };
    }
    const nums = parts.map((p) => Number(p));
    let totalSeconds = 0;
    if (nums.length === 2) {
      const [mins, secs] = nums;
      if (secs >= 60) {
        return {
          ok: false,
          error: 'Số giây trong dạng mm:ss phải nhỏ hơn 60.',
        };
      }
      totalSeconds = mins * 60 + secs;
    } else {
      const [hours, mins, secs] = nums;
      if (mins >= 60 || secs >= 60) {
        return {
          ok: false,
          error: 'Số phút và giây trong dạng hh:mm:ss phải nhỏ hơn 60.',
        };
      }
      totalSeconds = hours * 3600 + mins * 60 + secs;
    }
    if (totalSeconds > VIDEO_FIELD_LIMITS.DURATION_MAX_SECONDS) {
      return {
        ok: false,
        error: 'Thời lượng video tối đa 24 giờ.',
      };
    }
    return { ok: true, seconds: totalSeconds };
  }

  const secMatch = trimmed.match(/^(\d+)\s*(s|sec|giay|giây)$/);
  if (secMatch) {
    const totalSeconds = Number(secMatch[1]);
    if (totalSeconds > VIDEO_FIELD_LIMITS.DURATION_MAX_SECONDS) {
      return { ok: false, error: 'Thời lượng video tối đa 24 giờ.' };
    }
    return { ok: true, seconds: totalSeconds };
  }

  const minMatch = trimmed.match(/^(\d+(?:[.,]\d+)?)\s*(p|m|min|phut|phút)?$/);
  if (minMatch) {
    const minutes = Number(minMatch[1].replace(',', '.'));
    if (!Number.isFinite(minutes) || minutes < 0) {
      return { ok: false, error: 'Thời lượng không hợp lệ.' };
    }
    const totalSeconds = Math.round(minutes * 60);
    if (totalSeconds > VIDEO_FIELD_LIMITS.DURATION_MAX_SECONDS) {
      return { ok: false, error: 'Thời lượng video tối đa 24 giờ.' };
    }
    return { ok: true, seconds: totalSeconds };
  }

  return {
    ok: false,
    error: 'Nhập thời lượng theo dạng mm:ss (ví dụ 15:30) hoặc số phút (ví dụ 15).',
  };
}

export function formatDurationClock(seconds: number): string {
  const s = normalizeDurationSeconds(seconds);
  if (s <= 0) return 'Chưa rõ';
  const hours = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad2(mins)}:${pad2(rem)}`;
  }
  return `${pad2(mins)}:${pad2(rem)}`;
}

export function formatDurationInputDefault(seconds: number): string {
  const s = normalizeDurationSeconds(seconds);
  if (s <= 0) return '';
  const hours = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad2(mins)}:${pad2(rem)}`;
  }
  return `${mins}:${pad2(rem)}`;
}

export type VideoEmbedKind = 'iframe' | 'video' | 'external';

export interface VideoEmbedInfo {
  platform: string;
  kind: VideoEmbedKind;
  embedUrl: string;
  thumbnailUrl?: string;
}

function extractYouTubeId(parsed: URL): string | null {
  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  if (host === 'youtu.be') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0];
    return seg && /^[a-zA-Z0-9_-]{6,20}$/.test(seg) ? seg : null;
  }
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
    const v = parsed.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{6,20}$/.test(v)) return v;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (
      parts.length >= 2 &&
      (parts[0] === 'embed' || parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'v') &&
      /^[a-zA-Z0-9_-]{6,20}$/.test(parts[1])
    ) {
      return parts[1];
    }
  }
  return null;
}

function extractGoogleDriveFileId(parsed: URL): string | null {
  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  if (host !== 'drive.google.com') return null;
  const fileMatch = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]{10,120})/);
  if (fileMatch) return fileMatch[1];
  const openId = parsed.searchParams.get('id');
  if (openId && /^[a-zA-Z0-9_-]{10,120}$/.test(openId)) return openId;
  return null;
}

function extractVimeoId(parsed: URL): string | null {
  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  if (host === 'vimeo.com') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0];
    return seg && /^\d{4,20}$/.test(seg) ? seg : null;
  }
  if (host === 'player.vimeo.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts[0] === 'video' && parts[1] && /^\d{4,20}$/.test(parts[1])) {
      return parts[1];
    }
  }
  return null;
}

export function resolveVideoEmbedInfo(rawUrl: string): VideoEmbedInfo {
  const checked = validateLibraryVideoUrl(rawUrl);
  if (!checked.ok) {
    return {
      platform: 'Liên kết',
      kind: 'external',
      embedUrl: '',
    };
  }
  const url = checked.url;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();

    const ytId = extractYouTubeId(parsed);
    if (ytId) {
      return {
        platform: 'YouTube',
        kind: 'iframe',
        embedUrl: `https://www.youtube.com/embed/${ytId}?rel=0`,
        thumbnailUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
      };
    }

    const driveId = extractGoogleDriveFileId(parsed);
    if (driveId) {
      return {
        platform: 'Google Drive',
        kind: 'iframe',
        embedUrl: `https://drive.google.com/file/d/${driveId}/preview`,
      };
    }

    const vimeoId = extractVimeoId(parsed);
    if (vimeoId) {
      return {
        platform: 'Vimeo',
        kind: 'iframe',
        embedUrl: `https://player.vimeo.com/video/${vimeoId}`,
      };
    }

    if (/\.(mp4|webm|ogg|m4v)(\?.*)?$/i.test(parsed.pathname)) {
      return {
        platform: 'Video trực tiếp',
        kind: 'video',
        embedUrl: url,
      };
    }

    if (host.includes('facebook.com') || host === 'fb.watch') {
      return {
        platform: 'Facebook',
        kind: 'iframe',
        embedUrl: `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url)}&show_text=false`,
      };
    }

    return {
      platform: host || 'Liên kết web',
      kind: 'external',
      embedUrl: url,
    };
  } catch {
    return {
      platform: 'Liên kết web',
      kind: 'external',
      embedUrl: url,
    };
  }
}
