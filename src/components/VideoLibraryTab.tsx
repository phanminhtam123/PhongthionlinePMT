import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Film,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { formatFirestoreErrorForUser } from '../lib/firebase';
import {
  createTeacherVideo,
  deleteTeacherVideo,
  listTeacherVideos,
  updateTeacherVideo,
} from '../lib/videoFirebase';
import {
  formatDurationClock,
  formatDurationInputDefault,
  parseDurationInput,
  resolveVideoEmbedInfo,
  validateLibraryVideoUrl,
  VIDEO_FIELD_LIMITS,
  VIDEO_GRADE_OPTIONS,
  type TeacherVideoRecord,
  type VideoGrade,
  type VideoSortDirection,
  type VideoSortField,
} from '../types/video';

interface VideoLibraryTabProps {
  user: User;
  onNotify: (msg: string) => void;
}

type LibrarySubView = 'list' | 'create';
type GradeFilter = 'all' | VideoGrade;
type VisibilityFilter = 'all' | 'visible' | 'hidden';

function formatCreatedDateShort(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return 'Vừa tạo';
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return '—';
  }
}

function getSortDirectionLabel(field: VideoSortField, direction: VideoSortDirection): string {
  if (field === 'createdAt') {
    return direction === 'desc' ? 'Mới nhất trước' : 'Cũ nhất trước';
  }
  if (field === 'title') {
    return direction === 'asc' ? 'Tên A → Z' : 'Tên Z → A';
  }
  if (field === 'duration') {
    return direction === 'asc' ? 'Ngắn → Dài' : 'Dài → Ngắn';
  }
  return direction === 'asc' ? 'Lớp 10 → 12' : 'Lớp 12 → 10';
}

function defaultDirectionForSortField(field: VideoSortField): VideoSortDirection {
  if (field === 'createdAt') return 'desc';
  return 'asc';
}

export function VideoLibraryTab({ user, onNotify }: VideoLibraryTabProps) {
  const [videos, setVideos] = useState<TeacherVideoRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [subView, setSubView] = useState<LibrarySubView>('list');

  // Filter & Sort state
  const [searchQuery, setSearchQuery] = useState('');
  const [gradeFilter, setGradeFilter] = useState<GradeFilter>('all');
  const [visibilityFilter, setVisibilityFilter] = useState<VisibilityFilter>('all');
  const [sortField, setSortField] = useState<VideoSortField>('createdAt');
  const [sortDirection, setSortDirection] = useState<VideoSortDirection>('desc');

  // Create form state
  const [newTitle, setNewTitle] = useState('');
  const [newGrade, setNewGrade] = useState<VideoGrade>('12');
  const [newUrl, setNewUrl] = useState('');
  const [newDurationText, setNewDurationText] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Row & Modal interactions
  const [playingVideo, setPlayingVideo] = useState<TeacherVideoRecord | null>(null);
  const [editingVideo, setEditingVideo] = useState<TeacherVideoRecord | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editGrade, setEditGrade] = useState<VideoGrade>('12');
  const [editUrl, setEditUrl] = useState('');
  const [editDurationText, setEditDurationText] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editHidden, setEditHidden] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadVideos = useCallback(async () => {
    setLoading(true);
    try {
      const items = await listTeacherVideos(user.uid);
      setVideos(items);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không thể tải danh sách Kho Video.'));
    } finally {
      setLoading(false);
    }
  }, [user.uid, onNotify]);

  useEffect(() => {
    void loadVideos();
  }, [loadVideos]);

  // Close player or edit modal on Escape
  useEffect(() => {
    if (!playingVideo && !editingVideo) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (editingVideo && !savingEdit) {
        setEditingVideo(null);
      } else if (playingVideo) {
        setPlayingVideo(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [playingVideo, editingVideo, savingEdit]);

  const gradeCounts = useMemo(() => {
    const counts: Record<GradeFilter, number> = { all: videos.length, '10': 0, '11': 0, '12': 0 };
    for (const v of videos) {
      counts[v.grade] += 1;
    }
    return counts;
  }, [videos]);

  const hiddenCount = useMemo(() => videos.filter((v) => v.hidden).length, [videos]);

  const filteredAndSortedVideos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = videos.filter((item) => {
      if (gradeFilter !== 'all' && item.grade !== gradeFilter) return false;
      if (visibilityFilter === 'visible' && item.hidden) return false;
      if (visibilityFilter === 'hidden' && !item.hidden) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.videoUrl.toLowerCase().includes(q) ||
        `lớp ${item.grade}`.includes(q)
      );
    });

    const sorted = [...filtered].sort((a, b) => {
      const dir = sortDirection === 'asc' ? 1 : -1;
      if (sortField === 'createdAt') {
        return (a.createdAtMs - b.createdAtMs) * dir;
      }
      if (sortField === 'title') {
        return a.title.localeCompare(b.title, 'vi', { sensitivity: 'base' }) * dir;
      }
      if (sortField === 'grade') {
        const gDiff = (Number(a.grade) - Number(b.grade)) * dir;
        if (gDiff !== 0) return gDiff;
        return b.createdAtMs - a.createdAtMs;
      }
      // duration sort: push unspecified (0) to the end so timed videos compare cleanly
      const aUnset = a.durationSeconds <= 0;
      const bUnset = b.durationSeconds <= 0;
      if (aUnset && bUnset) return b.createdAtMs - a.createdAtMs;
      if (aUnset) return 1;
      if (bUnset) return -1;
      const diff = (a.durationSeconds - b.durationSeconds) * dir;
      return diff !== 0 ? diff : b.createdAtMs - a.createdAtMs;
    });

    return sorted;
  }, [videos, searchQuery, gradeFilter, visibilityFilter, sortField, sortDirection]);

  const newUrlValidation = useMemo(() => validateLibraryVideoUrl(newUrl), [newUrl]);
  const newUrlEmbedPreview = useMemo(
    () => (newUrlValidation.ok ? resolveVideoEmbedInfo(newUrlValidation.url) : null),
    [newUrlValidation],
  );
  const newDurationPreview = useMemo(
    () => parseDurationInput(newDurationText),
    [newDurationText],
  );

  const editUrlValidation = useMemo(() => validateLibraryVideoUrl(editUrl), [editUrl]);
  const editDurationPreview = useMemo(
    () => parseDurationInput(editDurationText),
    [editDurationText],
  );

  const handleSortFieldChange = (nextField: VideoSortField) => {
    if (nextField === sortField) {
      setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortField(nextField);
    setSortDirection(defaultDirectionForSortField(nextField));
  };

  const handleCreateVideo = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;

    const cleanTitle = newTitle.trim();
    if (!cleanTitle) {
      setCreateError('Vui lòng nhập tên video.');
      return;
    }
    if (!newUrlValidation.ok) {
      setCreateError(newUrlValidation.error);
      return;
    }
    if (!newDurationPreview.ok) {
      setCreateError(newDurationPreview.error);
      return;
    }

    setCreateError(null);
    setCreating(true);
    try {
      const created = await createTeacherVideo(user.uid, {
        title: cleanTitle,
        grade: newGrade,
        videoUrl: newUrlValidation.url,
        durationSeconds: newDurationPreview.seconds,
        description: newDescription.trim(),
      });
      setVideos((prev) => [created, ...prev]);
      setNewTitle('');
      setNewUrl('');
      setNewDurationText('');
      setNewDescription('');
      setSubView('list');
      setGradeFilter('all');
      setVisibilityFilter('all');
      onNotify(`Đã thêm video "${created.title}" vào Kho Video.`);
    } catch (err) {
      const msg = formatFirestoreErrorForUser(err, 'Không thể tạo video mới.');
      setCreateError(msg);
    } finally {
      setCreating(false);
    }
  };

  const handleOpenEdit = (video: TeacherVideoRecord) => {
    setConfirmDeleteId(null);
    setEditingVideo(video);
    setEditTitle(video.title);
    setEditGrade(video.grade);
    setEditUrl(video.videoUrl);
    setEditDurationText(formatDurationInputDefault(video.durationSeconds));
    setEditDescription(video.description || '');
    setEditHidden(video.hidden);
    setEditError(null);
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingVideo || savingEdit) return;

    const cleanTitle = editTitle.trim();
    if (!cleanTitle) {
      setEditError('Tên video không được để trống.');
      return;
    }
    if (!editUrlValidation.ok) {
      setEditError(editUrlValidation.error);
      return;
    }
    if (!editDurationPreview.ok) {
      setEditError(editDurationPreview.error);
      return;
    }

    setEditError(null);
    setSavingEdit(true);
    try {
      const updated = await updateTeacherVideo(editingVideo, {
        title: cleanTitle,
        grade: editGrade,
        videoUrl: editUrlValidation.url,
        durationSeconds: editDurationPreview.seconds,
        description: editDescription.trim(),
        hidden: editHidden,
      });
      setVideos((prev) => prev.map((v) => (v.id === updated.id ? updated : v)));
      if (playingVideo?.id === updated.id) {
        setPlayingVideo(updated);
      }
      setEditingVideo(null);
      onNotify(`Đã cập nhật thông tin video "${updated.title}".`);
    } catch (err) {
      setEditError(formatFirestoreErrorForUser(err, 'Không thể lưu chỉnh sửa video.'));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleHidden = async (video: TeacherVideoRecord) => {
    if (busyId) return;
    setBusyId(video.id);
    try {
      const updated = await updateTeacherVideo(video, { hidden: !video.hidden });
      setVideos((prev) => prev.map((v) => (v.id === updated.id ? updated : v)));
      onNotify(
        updated.hidden
          ? `Đã ẩn video "${updated.title}".`
          : `Đã hiển thị lại video "${updated.title}".`,
      );
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không thể thay đổi trạng thái ẩn/hiện video.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteVideo = async (video: TeacherVideoRecord) => {
    if (busyId) return;
    setBusyId(video.id);
    try {
      await deleteTeacherVideo(video.id);
      setVideos((prev) => prev.filter((v) => v.id !== video.id));
      setConfirmDeleteId(null);
      if (playingVideo?.id === video.id) {
        setPlayingVideo(null);
      }
      onNotify(`Đã xóa video "${video.title}".`);
    } catch (err) {
      onNotify(formatFirestoreErrorForUser(err, 'Không thể xóa video.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyVideoUrl = async (video: TeacherVideoRecord) => {
    try {
      await navigator.clipboard.writeText(video.videoUrl);
      setCopiedId(video.id);
      onNotify(`Đã sao chép link video "${video.title}".`);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === video.id ? null : curr));
      }, 1800);
    } catch {
      onNotify('Không sao chép được tự động, hãy mở chi tiết video để copy thủ công.');
    }
  };

  const activePlayerEmbed = playingVideo ? resolveVideoEmbedInfo(playingVideo.videoUrl) : null;

  return (
    <section className="space-y-5" aria-label="Kho Video bài giảng">
      {/* Header & Sub-Category Switcher */}
      <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-[var(--ink)] flex items-center gap-2">
              <Film className="w-5 h-5 text-[var(--accent)] shrink-0" />
              <span>Kho Video</span>
            </h1>
            <p className="text-xs sm:text-sm text-[var(--muted)] mt-1">
              Lưu trữ, phân loại theo khối lớp 10–12, sắp xếp và xem ngay các video bài giảng hoặc video lời giải.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadVideos()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Tải lại</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCreateError(null);
                setSubView(subView === 'create' ? 'list' : 'create');
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[var(--accent)] text-white hover:brightness-95 text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
            >
              {subView === 'create' ? (
                <>
                  <Video className="w-3.5 h-3.5" />
                  <span>Xem danh sách</span>
                </>
              ) : (
                <>
                  <Plus className="w-3.5 h-3.5" />
                  <span>Thêm video</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Category Tabs: Danh sách Video đã tạo | Thêm video */}
        <div
          className="flex flex-wrap items-center gap-2 pt-3 border-t border-[var(--card-border)]"
          role="tablist"
          aria-label="Danh mục Kho Video"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subView === 'list'}
            onClick={() => setSubView('list')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
              subView === 'list'
                ? 'bg-[var(--accent)]/10 border-[var(--accent)] text-[var(--accent)]'
                : 'border-[var(--card-border)] text-[var(--muted)] hover:text-[var(--ink)] hover:border-[var(--accent)]/50'
            }`}
          >
            <Video className="w-4 h-4 shrink-0" />
            <span>Danh sách Video đã tạo</span>
            <span className="px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 text-[11px] font-bold tabular-nums">
              {videos.length}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={subView === 'create'}
            onClick={() => {
              setCreateError(null);
              setSubView('create');
            }}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
              subView === 'create'
                ? 'bg-[var(--accent)]/10 border-[var(--accent)] text-[var(--accent)]'
                : 'border-[var(--card-border)] text-[var(--muted)] hover:text-[var(--ink)] hover:border-[var(--accent)]/50'
            }`}
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>Thêm video</span>
          </button>

          {hiddenCount > 0 && (
            <span className="ml-auto text-xs text-[var(--muted)] tabular-nums">
              Đang ẩn: <strong className="text-[var(--ink)]">{hiddenCount}</strong> video
            </span>
          )}
        </div>
      </div>

      {/* Sub-view 1: Thêm video */}
      {subView === 'create' && (
        <form
          onSubmit={handleCreateVideo}
          className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-4 sm:p-6 space-y-5"
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--card-border)]">
            <div>
              <h2 className="text-base font-bold text-[var(--ink)]">Thêm video mới vào kho</h2>
              <p className="text-xs text-[var(--muted)] mt-0.5">
                Nhập tên, chọn khối lớp 10 / 11 / 12, dán link video (YouTube, Google Drive, Vimeo, MP4...) và nhấn Tạo.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
            {/* Tên video */}
            <div className="space-y-1.5">
              <label
                htmlFor="video-create-title"
                className="block text-xs sm:text-sm font-semibold text-[var(--ink)]"
              >
                Tên video <span className="text-[#b5382a]">*</span>
              </label>
              <input
                id="video-create-title"
                type="text"
                required
                maxLength={VIDEO_FIELD_LIMITS.TITLE_MAX}
                value={newTitle}
                onChange={(e) => {
                  setNewTitle(e.target.value);
                  setCreateError(null);
                }}
                placeholder="Ví dụ: Ôn tập Giới hạn hàm số - Phần 1"
                className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-sm text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
              />
            </div>

            {/* Bảng chọn Lớp 10, 11, 12 */}
            <div className="space-y-1.5">
              <span className="block text-xs sm:text-sm font-semibold text-[var(--ink)]">
                Lớp <span className="text-[#b5382a]">*</span>
              </span>
              <div
                className="grid grid-cols-3 gap-2"
                role="radiogroup"
                aria-label="Chọn khối lớp cho video"
              >
                {VIDEO_GRADE_OPTIONS.map((opt) => {
                  const selected = newGrade === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setNewGrade(opt.value)}
                      className={`py-2.5 px-3 rounded-lg border text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[var(--accent)] border-[var(--accent)] text-white shadow-xs'
                          : 'bg-[var(--canvas-bg)] border-[var(--card-border)] text-[var(--ink)] hover:border-[var(--accent)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Link video */}
            <div className="space-y-1.5">
              <label
                htmlFor="video-create-url"
                className="block text-xs sm:text-sm font-semibold text-[var(--ink)]"
              >
                Link video <span className="text-[#b5382a]">*</span>
              </label>
              <input
                id="video-create-url"
                type="text"
                required
                maxLength={VIDEO_FIELD_LIMITS.URL_MAX}
                value={newUrl}
                onChange={(e) => {
                  setNewUrl(e.target.value);
                  setCreateError(null);
                }}
                placeholder="https://youtu.be/... hoặc https://drive.google.com/file/d/..."
                className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-sm text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
              />
              {newUrl.trim() ? (
                newUrlValidation.ok && newUrlEmbedPreview ? (
                  <p className="text-xs text-[var(--accent)] font-medium">
                    Nhận diện nguồn: <strong>{newUrlEmbedPreview.platform}</strong>
                    {newUrlEmbedPreview.kind !== 'external'
                      ? ' (Hỗ trợ xem ngay trực tiếp)'
                      : ' (Mở qua liên kết)'}
                  </p>
                ) : !newUrlValidation.ok ? (
                  <p className="text-xs text-[#b5382a] font-medium">{newUrlValidation.error}</p>
                ) : null
              ) : (
                <p className="text-xs text-[var(--muted)]">
                  Hỗ trợ YouTube, YouTube Shorts, Google Drive, Vimeo, Facebook hoặc link .mp4.
                </p>
              )}
            </div>

            {/* Thời lượng */}
            <div className="space-y-1.5">
              <label
                htmlFor="video-create-duration"
                className="block text-xs sm:text-sm font-semibold text-[var(--ink)]"
              >
                Thời lượng (tùy chọn — dùng để sắp xếp)
              </label>
              <input
                id="video-create-duration"
                type="text"
                maxLength={24}
                value={newDurationText}
                onChange={(e) => {
                  setNewDurationText(e.target.value);
                  setCreateError(null);
                }}
                placeholder="VD: 15:30 hoặc 25 (phút)"
                className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-sm text-[var(--ink)] tabular-nums focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
              />
              {newDurationText.trim() ? (
                newDurationPreview.ok ? (
                  <p className="text-xs text-[var(--muted)] tabular-nums">
                    Lưu thời lượng: <strong className="text-[var(--ink)]">{formatDurationClock(newDurationPreview.seconds)}</strong>
                  </p>
                ) : (
                  <p className="text-xs text-[#b5382a] font-medium">{newDurationPreview.error}</p>
                )
              ) : (
                <p className="text-xs text-[var(--muted)]">
                  Nhập dạng mm:ss (vd 12:45), hh:mm:ss hoặc số phút (vd 20).
                </p>
              )}
            </div>

            {/* Ghi chú */}
            <div className="space-y-1.5 lg:col-span-2">
              <label
                htmlFor="video-create-description"
                className="block text-xs sm:text-sm font-semibold text-[var(--ink)]"
              >
                Ghi chú nội dung (tùy chọn)
              </label>
              <textarea
                id="video-create-description"
                rows={2}
                maxLength={VIDEO_FIELD_LIMITS.DESCRIPTION_MAX}
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="Chuyên đề, bài tập trọng tâm hoặc lưu ý cho học sinh..."
                className="w-full px-3.5 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-sm text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)] resize-y"
              />
            </div>
          </div>

          {createError && (
            <div className="rounded-lg border border-[#b5382a]/35 bg-[#b5382a]/8 px-3.5 py-2.5 text-xs sm:text-sm font-medium text-[#b5382a]">
              {createError}
            </div>
          )}

          <div className="pt-3 border-t border-[var(--card-border)] flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => setSubView('list')}
              className="px-4 py-2 rounded-lg border border-[var(--card-border)] text-xs sm:text-sm font-semibold text-[var(--ink)] hover:border-[var(--accent)] transition-colors cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[var(--accent)] text-white hover:brightness-95 text-xs sm:text-sm font-bold transition-colors disabled:opacity-50 cursor-pointer"
            >
              {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              <span>{creating ? 'Đang tạo...' : 'Tạo'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Sub-view 2: Danh sách Video đã tạo */}
      {subView === 'list' && (
        <div className="space-y-4">
          {/* Toolbar: Search + Grade Filter + Visibility Filter + Sort */}
          <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl p-3.5 sm:p-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
              {/* Search box */}
              <div className="md:col-span-5 relative">
                <Search className="w-4 h-4 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm theo tên video, ghi chú hoặc đường dẫn..."
                  aria-label="Tìm kiếm video"
                  className="w-full pl-9 pr-8 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-xs sm:text-sm text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Xóa từ khóa tìm kiếm"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Sort Field + Direction */}
              <div className="md:col-span-7 flex flex-wrap items-center justify-start md:justify-end gap-2">
                <label
                  htmlFor="video-sort-select"
                  className="text-xs font-semibold text-[var(--muted)] whitespace-nowrap"
                >
                  Sắp xếp:
                </label>
                <select
                  id="video-sort-select"
                  value={sortField}
                  onChange={(e) => handleSortFieldChange(e.target.value as VideoSortField)}
                  className="px-2.5 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-xs font-semibold text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)] cursor-pointer"
                >
                  <option value="createdAt">Theo ngày tạo</option>
                  <option value="title">Theo tên video</option>
                  <option value="duration">Theo thời lượng</option>
                  <option value="grade">Theo khối lớp</option>
                </select>

                <button
                  type="button"
                  onClick={() => setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                  title="Đảo chiều sắp xếp"
                  className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] hover:border-[var(--accent)] text-xs font-semibold text-[var(--ink)] transition-colors whitespace-nowrap cursor-pointer"
                >
                  {sortDirection === 'asc' ? (
                    <ArrowUpNarrowWide className="w-3.5 h-3.5 text-[var(--accent)]" />
                  ) : (
                    <ArrowDownWideNarrow className="w-3.5 h-3.5 text-[var(--accent)]" />
                  )}
                  <span>{getSortDirectionLabel(sortField, sortDirection)}</span>
                </button>

                <select
                  aria-label="Lọc trạng thái hiển thị"
                  value={visibilityFilter}
                  onChange={(e) => setVisibilityFilter(e.target.value as VisibilityFilter)}
                  className="px-2.5 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-xs font-semibold text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)] cursor-pointer"
                >
                  <option value="all">Tất cả trạng thái</option>
                  <option value="visible">Đang hiển thị</option>
                  <option value="hidden">Đang ẩn ({hiddenCount})</option>
                </select>
              </div>
            </div>

            {/* Grade filter row */}
            <div className="flex flex-wrap items-center gap-1.5 pt-2.5 border-t border-[var(--card-border)]">
              <span className="text-xs font-semibold text-[var(--muted)] mr-1">Khối lớp:</span>
              {(['all', '10', '11', '12'] as const).map((g) => {
                const active = gradeFilter === g;
                const label = g === 'all' ? 'Tất cả' : `Lớp ${g}`;
                return (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setGradeFilter(g)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                        : 'border-[var(--card-border)] text-[var(--ink)] hover:border-[var(--accent)]'
                    }`}
                  >
                    <span>{label}</span>
                    <span
                      className={`text-[11px] tabular-nums ${
                        active ? 'text-white/85' : 'text-[var(--muted)]'
                      }`}
                    >
                      {gradeCounts[g]}
                    </span>
                  </button>
                );
              })}

              <span className="ml-auto text-xs text-[var(--muted)] tabular-nums">
                Hiển thị <strong className="text-[var(--ink)]">{filteredAndSortedVideos.length}</strong> /{' '}
                {videos.length} video
              </span>
            </div>
          </div>

          {/* Video List */}
          {loading ? (
            <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl py-12 flex flex-col items-center justify-center gap-2 text-sm text-[var(--muted)]">
              <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
              <span>Đang tải Kho Video...</span>
            </div>
          ) : videos.length === 0 ? (
            <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl py-12 px-4 text-center space-y-3">
              <Film className="w-10 h-10 mx-auto text-[var(--muted)] opacity-70" />
              <div className="space-y-1">
                <h3 className="text-sm sm:text-base font-bold text-[var(--ink)]">
                  Chưa có video nào trong kho
                </h3>
                <p className="text-xs sm:text-sm text-[var(--muted)] max-w-md mx-auto">
                  Hãy thêm các video bài giảng hoặc video chữa đề theo từng khối lớp 10, 11, 12 để quản lý và mở xem ngay khi cần.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSubView('create')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent)] text-white text-xs sm:text-sm font-bold hover:brightness-95 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Thêm video đầu tiên</span>
              </button>
            </div>
          ) : filteredAndSortedVideos.length === 0 ? (
            <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl py-10 px-4 text-center space-y-2">
              <p className="text-sm font-semibold text-[var(--ink)]">
                Không có video nào khớp với bộ lọc hiện tại.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setGradeFilter('all');
                  setVisibilityFilter('all');
                }}
                className="text-xs font-semibold text-[var(--accent)] hover:underline cursor-pointer"
              >
                Đặt lại bộ lọc
              </button>
            </div>
          ) : (
            <div className="bg-[var(--card-bg)] border border-[var(--card-border)] rounded-xl divide-y divide-[var(--card-border)] overflow-hidden">
              {filteredAndSortedVideos.map((video) => {
                const embedInfo = resolveVideoEmbedInfo(video.videoUrl);
                const isBusy = busyId === video.id;
                const isConfirmDelete = confirmDeleteId === video.id;
                const isCopied = copiedId === video.id;

                return (
                  <article
                    key={video.id}
                    className={`p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center gap-3.5 transition-colors ${
                      video.hidden ? 'bg-black/[0.025] dark:bg-white/[0.02]' : ''
                    }`}
                  >
                    {/* Thumbnail / Quick Play Trigger */}
                    <button
                      type="button"
                      onClick={() => setPlayingVideo(video)}
                      title={`Xem ngay: ${video.title}`}
                      className={`group relative w-full sm:w-44 lg:w-40 aspect-video rounded-lg border border-[var(--card-border)] overflow-hidden shrink-0 bg-[#121c18] flex items-center justify-center cursor-pointer ${
                        video.hidden ? 'opacity-65' : ''
                      }`}
                    >
                      {embedInfo.thumbnailUrl ? (
                        <img
                          src={embedInfo.thumbnailUrl}
                          alt={video.title}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-1 text-white/80">
                          <Film className="w-6 h-6" />
                          <span className="text-[11px] font-semibold">{embedInfo.platform}</span>
                        </div>
                      )}
                      <span className="absolute inset-0 bg-black/25 group-hover:bg-black/40 transition-colors flex items-center justify-center">
                        <span className="w-10 h-10 rounded-full bg-[var(--accent)] text-white flex items-center justify-center shadow-md group-hover:scale-105 transition-transform">
                          <Play className="w-4 h-4 ml-0.5 fill-current" />
                        </span>
                      </span>
                      {video.durationSeconds > 0 && (
                        <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/80 text-white text-[10px] font-bold tabular-nums">
                          {formatDurationClock(video.durationSeconds)}
                        </span>
                      )}
                    </button>

                    {/* Metadata */}
                    <div className={`flex-1 min-w-0 space-y-1.5 ${video.hidden ? 'opacity-70' : ''}`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-[var(--accent)]/12 text-[var(--accent)] text-[11px] font-bold tabular-nums">
                          Lớp {video.grade}
                        </span>
                        <span className="px-2 py-0.5 rounded border border-[var(--card-border)] text-[var(--muted)] text-[11px] font-semibold">
                          {embedInfo.platform}
                        </span>
                        {video.hidden && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-bold">
                            <EyeOff className="w-3 h-3" />
                            <span>Đang ẩn</span>
                          </span>
                        )}
                      </div>

                      <h3 className="text-sm sm:text-base font-bold text-[var(--ink)] break-words">
                        {video.title}
                      </h3>

                      {video.description && (
                        <p className="text-xs text-[var(--muted)] line-clamp-2 break-words">
                          {video.description}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] sm:text-xs text-[var(--muted)] tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5" />
                          <span>Thời lượng: {formatDurationClock(video.durationSeconds)}</span>
                        </span>
                        <span>Ngày tạo: {formatCreatedDateShort(video.createdAtMs)}</span>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex flex-wrap items-center gap-1.5 lg:justify-end shrink-0">
                      <button
                        type="button"
                        onClick={() => setPlayingVideo(video)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white hover:brightness-95 text-xs font-bold transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Xem ngay</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenEdit(video)}
                        disabled={isBusy}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] hover:border-[var(--accent)] text-xs font-semibold text-[var(--ink)] transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Sửa</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleToggleHidden(video)}
                        disabled={isBusy}
                        title={video.hidden ? 'Hiển thị lại video này' : 'Ẩn video này'}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] hover:border-[var(--accent)] text-xs font-semibold text-[var(--ink)] transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        {video.hidden ? (
                          <>
                            <Eye className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>Hiện</span>
                          </>
                        ) : (
                          <>
                            <EyeOff className="w-3.5 h-3.5" />
                            <span>Ẩn</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleCopyVideoUrl(video)}
                        title="Sao chép link video"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] hover:border-[var(--accent)] text-xs font-semibold text-[var(--ink)] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        {isCopied ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>Đã chép</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Chép link</span>
                          </>
                        )}
                      </button>

                      {isConfirmDelete ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteVideo(video)}
                            className="px-2.5 py-1.5 rounded-lg bg-[#b5382a] text-white hover:brightness-95 text-xs font-bold transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                          >
                            {isBusy ? 'Đang xóa...' : 'Xác nhận xóa'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--muted)] hover:text-[var(--ink)] whitespace-nowrap cursor-pointer"
                          >
                            Hủy
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(video.id)}
                          title="Xóa video khỏi kho"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--card-border)] hover:border-[#b5382a] hover:text-[#b5382a] text-xs font-semibold text-[var(--muted)] transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Xóa</span>
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Modal: Xem ngay video */}
      {playingVideo && activePlayerEmbed && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/70 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label={`Đang phát video: ${playingVideo.title}`}
          onClick={() => setPlayingVideo(null)}
        >
          <div
            className="w-full max-w-4xl bg-[var(--card-bg)] border border-[var(--card-border)] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="px-4 sm:px-5 py-3.5 border-b border-[var(--card-border)] flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="px-2 py-0.5 rounded bg-[var(--accent)]/12 text-[var(--accent)] text-[11px] font-bold">
                    Lớp {playingVideo.grade}
                  </span>
                  <span className="text-[11px] font-semibold text-[var(--muted)]">
                    {activePlayerEmbed.platform}
                  </span>
                  {playingVideo.durationSeconds > 0 && (
                    <span className="text-[11px] font-semibold text-[var(--muted)] tabular-nums">
                      · {formatDurationClock(playingVideo.durationSeconds)}
                    </span>
                  )}
                </div>
                <h2 className="text-sm sm:text-base font-bold text-[var(--ink)] truncate">
                  {playingVideo.title}
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setPlayingVideo(null)}
                aria-label="Đóng trình phát video"
                className="p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--ink)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            <div className="bg-black w-full aspect-video relative">
              {activePlayerEmbed.kind === 'iframe' ? (
                <iframe
                  src={activePlayerEmbed.embedUrl}
                  title={playingVideo.title}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                  allowFullScreen
                  className="w-full h-full border-0"
                />
              ) : activePlayerEmbed.kind === 'video' ? (
                <video
                  src={activePlayerEmbed.embedUrl}
                  controls
                  autoPlay
                  playsInline
                  className="w-full h-full"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center gap-3 p-6 text-center text-white">
                  <Film className="w-10 h-10 text-white/75" />
                  <p className="text-sm text-white/85 max-w-md">
                    Nguồn video ({activePlayerEmbed.platform}) không hỗ trợ phát nhúng trực tiếp trong khung. Hãy bấm nút bên dưới để mở xem ngay ở tab mới.
                  </p>
                  <a
                    href={playingVideo.videoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--accent)] text-white text-xs sm:text-sm font-bold hover:brightness-95"
                  >
                    <ExternalLink className="w-4 h-4" />
                    <span>Mở video ngay</span>
                  </a>
                </div>
              )}
            </div>

            <footer className="px-4 sm:px-5 py-3 border-t border-[var(--card-border)] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="min-w-0 flex-1 text-[var(--muted)] truncate">
                {playingVideo.description || playingVideo.videoUrl}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopyVideoUrl(playingVideo)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Chép link</span>
                </button>
                <a
                  href={playingVideo.videoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--accent)]/40 text-xs font-semibold text-[var(--accent)] hover:bg-[var(--accent)]/10"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Mở tab mới</span>
                </a>
              </div>
            </footer>
          </div>
        </div>
      )}

      {/* Modal: Chỉnh sửa thông tin video */}
      {editingVideo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label={`Chỉnh sửa video: ${editingVideo.title}`}
          onClick={() => {
            if (!savingEdit) setEditingVideo(null);
          }}
        >
          <div
            className="w-full max-w-xl bg-[var(--card-bg)] border border-[var(--card-border)] rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="px-5 py-4 border-b border-[var(--card-border)] flex items-center justify-between gap-3">
              <h2 className="text-base font-bold text-[var(--ink)] flex items-center gap-2">
                <Pencil className="w-4 h-4 text-[var(--accent)]" />
                <span>Chỉnh sửa thông tin video</span>
              </h2>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => setEditingVideo(null)}
                aria-label="Đóng"
                className="p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--ink)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </header>

            <form onSubmit={handleSaveEdit} className="p-5 space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="video-edit-title"
                  className="block text-xs sm:text-sm font-semibold text-[var(--ink)]"
                >
                  Tên video <span className="text-[#b5382a]">*</span>
                </label>
                <input
                  id="video-edit-title"
                  type="text"
                  required
                  maxLength={VIDEO_FIELD_LIMITS.TITLE_MAX}
                  value={editTitle}
                  onChange={(e) => {
                    setEditTitle(e.target.value);
                    setEditError(null);
                  }}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-sm text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs sm:text-sm font-semibold text-[var(--ink)]">
                  Lớp <span className="text-[#b5382a]">*</span>
                </span>
                <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Chọn khối lớp">
                  {VIDEO_GRADE_OPTIONS.map((opt) => {
                    const selected = editGrade === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setEditGrade(opt.value)}
                        className={`py-2 px-3 rounded-lg border text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
                          selected
                            ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                            : 'bg-[var(--canvas-bg)] border-[var(--card-border)] text-[var(--ink)] hover:border-[var(--accent)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="video-edit-url"
                  className="block text-xs sm:text-sm font-semibold text-[var(--ink)]"
                >
                  Link video <span className="text-[#b5382a]">*</span>
                </label>
                <input
                  id="video-edit-url"
                  type="text"
                  required
                  maxLength={VIDEO_FIELD_LIMITS.URL_MAX}
                  value={editUrl}
                  onChange={(e) => {
                    setEditUrl(e.target.value);
                    setEditError(null);
                  }}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-sm text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                />
                {!editUrlValidation.ok && editUrl.trim() && (
                  <p className="text-xs text-[#b5382a] font-medium">{editUrlValidation.error}</p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                <div className="space-y-1.5">
                  <label
                    htmlFor="video-edit-duration"
                    className="block text-xs sm:text-sm font-semibold text-[var(--ink)]"
                  >
                    Thời lượng
                  </label>
                  <input
                    id="video-edit-duration"
                    type="text"
                    maxLength={24}
                    value={editDurationText}
                    onChange={(e) => {
                      setEditDurationText(e.target.value);
                      setEditError(null);
                    }}
                    placeholder="VD: 15:30 hoặc 20"
                    className="w-full px-3.5 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-sm text-[var(--ink)] tabular-nums focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                  />
                  {editDurationText.trim() && !editDurationPreview.ok && (
                    <p className="text-xs text-[#b5382a] font-medium">
                      {editDurationPreview.error}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <span className="block text-xs sm:text-sm font-semibold text-[var(--ink)]">
                    Hiển thị trong kho
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditHidden((prev) => !prev)}
                    className={`w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                      editHidden
                        ? 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'border-[var(--accent)]/50 bg-[var(--accent)]/10 text-[var(--accent)]'
                    }`}
                  >
                    {editHidden ? (
                      <>
                        <EyeOff className="w-4 h-4" />
                        <span>Đang ẩn (bấm để hiện)</span>
                      </>
                    ) : (
                      <>
                        <Eye className="w-4 h-4" />
                        <span>Đang hiển thị</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="video-edit-description"
                  className="block text-xs sm:text-sm font-semibold text-[var(--ink)]"
                >
                  Ghi chú nội dung
                </label>
                <textarea
                  id="video-edit-description"
                  rows={2}
                  maxLength={VIDEO_FIELD_LIMITS.DESCRIPTION_MAX}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-lg border border-[var(--card-border)] bg-[var(--canvas-bg)] text-sm text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)] resize-y"
                />
              </div>

              {editError && (
                <div className="rounded-lg border border-[#b5382a]/35 bg-[#b5382a]/8 px-3 py-2 text-xs font-medium text-[#b5382a]">
                  {editError}
                </div>
              )}

              <div className="pt-2 border-t border-[var(--card-border)] flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => setEditingVideo(null)}
                  className="px-4 py-2 rounded-lg border border-[var(--card-border)] text-xs font-semibold text-[var(--ink)] hover:border-[var(--accent)] transition-colors cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent)] text-white hover:brightness-95 text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {savingEdit && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{savingEdit ? 'Đang lưu...' : 'Lưu thay đổi'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
