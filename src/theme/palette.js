/**
 * CORVEX official brand palette — TORIL BH Marketing.
 * Primary: Deep Navy Blue (#153450), Midnight Blue (#0B2133), Soft White (#F5FAFC).
 * Use CSS variables in stylesheets; use these helpers in JS (charts, maps, inline styles).
 */

const LIGHT = {
  navy: '#153450',
  midnight: '#0B2133',
  softWhite: '#F5FAFC',
  white: '#FFFFFF',
  slate: '#475569',
  muted: '#64748B',
  border: '#E2E8F0',
  grid: '#E2E8F0',
  cyan: '#153450',
  icy: '#F5FAFC',
  mint: '#F5FAFC',
  powder: '#CBD5E1',
  success: '#15803d',
  warning: '#b45309',
  danger: '#b91c1c',
};

const DARK = {
  navy: '#7eb0d8',
  midnight: '#d5d8e6',
  softWhite: '#171c33',
  white: '#171c33',
  slate: '#b7bdcc',
  muted: '#a3a9ba',
  border: '#3c4462',
  grid: '#3c4462',
  cyan: '#8eb8dc',
  icy: '#242b46',
  mint: '#171c33',
  powder: '#3c4462',
  success: '#3dce9a',
  warning: '#f5b042',
  danger: '#f07171',
};

function readCssVar(name, fallback) {
  if (typeof document === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/** Resolved light/dark from `html[data-theme]` (set by preferences). */
export function resolveThemeName() {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function isDarkTheme() {
  return resolveThemeName() === 'dark';
}

/** Theme-aware brand/surface palette for charts, maps, and inline styles. */
export function getThemePalette() {
  const dark = isDarkTheme();
  const base = dark ? DARK : LIGHT;
  return {
    ...base,
    navy: readCssVar('--brand', base.navy),
    midnight: readCssVar('--brand-dark', base.midnight),
    softWhite: readCssVar('--bg', base.softWhite),
    white: readCssVar('--surface', base.white),
    slate: readCssVar('--text-secondary', base.slate),
    muted: readCssVar('--text-muted', base.muted),
    border: readCssVar('--border', base.border),
    grid: readCssVar('--border', base.grid),
    success: readCssVar('--success', base.success),
    warning: readCssVar('--warning', base.warning),
    danger: readCssVar('--danger', base.danger),
  };
}

/** Static light palette (legacy imports / print). Prefer `getThemePalette()` for live UI. */
export const palette = { ...LIGHT };

/** Primary brand / headings / primary chart series */
export const brand = palette.navy;
/** Dark contrast — active states, strong text, selected map markers */
export const brandDark = palette.midnight;
/** Interactive / hover / secondary chart series */
export const brandHover = palette.midnight;
/** Soft borders, gridlines, supporting chart fills */
export const chartMuted = palette.border;
/** Subtle surface fill */
export const chartSoft = palette.softWhite;
/** Muted secondary text (inline styles) */
export const textMuted = palette.muted;
/** Semantic status colors */
export const statusSuccess = LIGHT.success;
export const statusWarning = LIGHT.warning;
export const statusDanger = LIGHT.danger;
export const statusInfo = palette.navy;

/** Live chart stroke/fill helpers (follow Appearance theme). */
export function themeChartStroke() {
  return getThemePalette().grid;
}

export function themeChartMuted() {
  return getThemePalette().muted;
}

export function themeChartSoft() {
  return getThemePalette().softWhite;
}

export function themeBrand() {
  return getThemePalette().navy;
}

export function themeTextMuted() {
  return getThemePalette().muted;
}

/** Default multi-series chart colors (official brand + neutral hierarchy) */
export const chartSeries = [
  palette.navy,
  palette.midnight,
  '#334E68',
  '#64748B',
  '#94A3B8',
  '#b45309',
];

/** Theme-aware series for live dashboards. */
export function getChartSeries() {
  const p = getThemePalette();
  if (!isDarkTheme()) return chartSeries;
  return [p.navy, p.midnight, '#8eb8dc', '#a3a9ba', '#b7bdcc', p.warning];
}

/** Map / staff differentiation — stays within brand + restrained accents */
export const mapSeries = [
  palette.navy,
  palette.midnight,
  '#334E68',
  '#475569',
  '#15803d',
  '#b45309',
  palette.muted,
];

export function getMapSeries() {
  const p = getThemePalette();
  if (!isDarkTheme()) return mapSeries;
  return [p.navy, p.midnight, '#8eb8dc', '#a3a9ba', p.success, p.warning, p.muted];
}
