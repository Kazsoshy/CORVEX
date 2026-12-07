/** Supported CORVEX UI languages. English is the default source language. */
export const LANGUAGE_OPTIONS = [
  {
    code: 'en',
    label: 'English',
    nativeLabel: 'English',
    shortLabel: 'EN',
    detail: 'Default system language',
  },
  {
    code: 'fil',
    label: 'Filipino / Tagalog',
    nativeLabel: 'Filipino / Tagalog',
    shortLabel: 'FIL',
    detail: 'Wikang Filipino',
  },
  {
    code: 'ceb',
    label: 'Cebuano / Bisaya',
    nativeLabel: 'Cebuano / Bisaya',
    shortLabel: 'CEB',
    detail: 'Sinugbuanong Binisaya',
  },
];

export const DEFAULT_LANGUAGE = 'en';
export const SUPPORTED_LANGUAGES = LANGUAGE_OPTIONS.map((item) => item.code);

export function normalizeLanguage(code) {
  const value = String(code || '').trim().toLowerCase();
  if (SUPPORTED_LANGUAGES.includes(value)) return value;
  if (value === 'tl' || value === 'tagalog' || value === 'filipino') return 'fil';
  if (value === 'bisaya' || value === 'binisaya' || value === 'cebuano') return 'ceb';
  return DEFAULT_LANGUAGE;
}

export function getLanguageMeta(code) {
  const normalized = normalizeLanguage(code);
  return LANGUAGE_OPTIONS.find((item) => item.code === normalized) || LANGUAGE_OPTIONS[0];
}
