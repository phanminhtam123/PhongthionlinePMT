export type AppSurfaceMode = 'light' | 'sepia' | 'dark';
export type AppPaletteId = 'chalkboard' | 'ocean' | 'indigo' | 'plum' | 'slate';
export type AppTextScale = 'compact' | 'normal' | 'large';
export type AppWidthMode = 'standard' | 'wide';

export type ExamLayoutMode = 'all' | 'single';
export type ExamFontSize = 'sm' | 'md' | 'lg' | 'xl';
export type ExamMcColumns = 1 | 2;
export type ExamTimerStyle = 'dial' | 'digital' | 'minimal';

export interface UiPreferences {
  // App-wide visual preferences
  surface: AppSurfaceMode;
  palette: AppPaletteId;
  textScale: AppTextScale;
  widthMode: AppWidthMode;
  // Student exam-taking preferences
  examLayout: ExamLayoutMode;
  examFontSize: ExamFontSize;
  mcColumns: ExamMcColumns;
  timerStyle: ExamTimerStyle;
  focusMode: boolean;
}

export const UI_PREFS_STORAGE_KEY = 'math_exam_ui_prefs_v1';
const LEGACY_THEME_KEY = 'math_exam_theme';

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  surface: 'light',
  palette: 'chalkboard',
  textScale: 'normal',
  widthMode: 'standard',
  examLayout: 'all',
  examFontSize: 'md',
  mcColumns: 1,
  timerStyle: 'dial',
  focusMode: false,
};

export interface PaletteMeta {
  id: AppPaletteId;
  name: string;
  description: string;
  primary: string;
  accent: string;
  darkAccent: string;
}

export const APP_PALETTES: PaletteMeta[] = [
  {
    id: 'chalkboard',
    name: 'Bảng xanh',
    description: 'Xanh bảng truyền thống & vàng phấn',
    primary: '#14503c',
    accent: '#f2c14e',
    darkAccent: '#8fd3b6',
  },
  {
    id: 'ocean',
    name: 'Xanh đại dương',
    description: 'Xanh lam học thuật, sáng rõ',
    primary: '#0f4c81',
    accent: '#f59e0b',
    darkAccent: '#7dd3fc',
  },
  {
    id: 'indigo',
    name: 'Chàm hiện đại',
    description: 'Tím chàm tập trung, sắc nét',
    primary: '#3730a3',
    accent: '#fbbf24',
    darkAccent: '#a5b4fc',
  },
  {
    id: 'plum',
    name: 'Đỏ đô cổ điển',
    description: 'Trang trọng, đậm nét học đường',
    primary: '#7f1d3a',
    accent: '#f59e0b',
    darkAccent: '#fda4af',
  },
  {
    id: 'slate',
    name: 'Than tối giản',
    description: 'Trung tính, giảm phân tâm tối đa',
    primary: '#1e293b',
    accent: '#34d399',
    darkAccent: '#cbd5e1',
  },
];

const VALID_SURFACES: AppSurfaceMode[] = ['light', 'sepia', 'dark'];
const VALID_PALETTES: AppPaletteId[] = ['chalkboard', 'ocean', 'indigo', 'plum', 'slate'];
const VALID_TEXT_SCALES: AppTextScale[] = ['compact', 'normal', 'large'];
const VALID_WIDTH_MODES: AppWidthMode[] = ['standard', 'wide'];
const VALID_EXAM_LAYOUTS: ExamLayoutMode[] = ['all', 'single'];
const VALID_EXAM_FONT_SIZES: ExamFontSize[] = ['sm', 'md', 'lg', 'xl'];
const VALID_TIMER_STYLES: ExamTimerStyle[] = ['dial', 'digital', 'minimal'];

export function loadUiPreferences(): UiPreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_UI_PREFERENCES };

  try {
    const raw = localStorage.getItem(UI_PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UiPreferences>;
      return {
        surface: VALID_SURFACES.includes(parsed.surface as AppSurfaceMode)
          ? (parsed.surface as AppSurfaceMode)
          : DEFAULT_UI_PREFERENCES.surface,
        palette: VALID_PALETTES.includes(parsed.palette as AppPaletteId)
          ? (parsed.palette as AppPaletteId)
          : DEFAULT_UI_PREFERENCES.palette,
        textScale: VALID_TEXT_SCALES.includes(parsed.textScale as AppTextScale)
          ? (parsed.textScale as AppTextScale)
          : DEFAULT_UI_PREFERENCES.textScale,
        widthMode: VALID_WIDTH_MODES.includes(parsed.widthMode as AppWidthMode)
          ? (parsed.widthMode as AppWidthMode)
          : DEFAULT_UI_PREFERENCES.widthMode,
        examLayout: VALID_EXAM_LAYOUTS.includes(parsed.examLayout as ExamLayoutMode)
          ? (parsed.examLayout as ExamLayoutMode)
          : DEFAULT_UI_PREFERENCES.examLayout,
        examFontSize: VALID_EXAM_FONT_SIZES.includes(parsed.examFontSize as ExamFontSize)
          ? (parsed.examFontSize as ExamFontSize)
          : DEFAULT_UI_PREFERENCES.examFontSize,
        mcColumns: parsed.mcColumns === 2 ? 2 : 1,
        timerStyle: VALID_TIMER_STYLES.includes(parsed.timerStyle as ExamTimerStyle)
          ? (parsed.timerStyle as ExamTimerStyle)
          : DEFAULT_UI_PREFERENCES.timerStyle,
        focusMode: Boolean(parsed.focusMode),
      };
    }

    // Smooth migration from legacy light/dark toggle
    const legacy = localStorage.getItem(LEGACY_THEME_KEY);
    if (legacy === 'dark') {
      return { ...DEFAULT_UI_PREFERENCES, surface: 'dark' };
    }
    if (legacy === 'light') {
      return { ...DEFAULT_UI_PREFERENCES, surface: 'light' };
    }
  } catch {
    // ignore storage access issues
  }

  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  return {
    ...DEFAULT_UI_PREFERENCES,
    surface: prefersDark ? 'dark' : 'light',
  };
}

export function saveUiPreferences(prefs: UiPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    localStorage.setItem(LEGACY_THEME_KEY, prefs.surface === 'dark' ? 'dark' : 'light');
  } catch {
    // ignore storage quota / privacy mode restrictions
  }
}

export function applyUiPreferencesToDom(prefs: UiPreferences): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', prefs.surface === 'dark');
  root.dataset.surface = prefs.surface;
  root.dataset.palette = prefs.palette;
  root.dataset.textScale = prefs.textScale;

  // Keep PWA browser status bar synced to active palette
  const paletteMeta = APP_PALETTES.find((p) => p.id === prefs.palette) || APP_PALETTES[0];
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', paletteMeta.primary);
  }
}

export function getExamFontSizeClass(size: ExamFontSize): string {
  switch (size) {
    case 'sm':
      return 'text-[14px] leading-relaxed';
    case 'lg':
      return 'text-[17.5px] leading-relaxed';
    case 'xl':
      return 'text-[19.5px] leading-relaxed';
    case 'md':
    default:
      return 'text-[15.5px] leading-relaxed';
  }
}
