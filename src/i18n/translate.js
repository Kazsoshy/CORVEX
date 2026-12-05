import { DEFAULT_LANGUAGE, normalizeLanguage } from './languages.js';
import { en } from './dictionaries/en.js';
import { fil } from './dictionaries/fil.js';
import { ceb } from './dictionaries/ceb.js';

const DICTIONARIES = {
  en,
  fil,
  ceb,
};

function interpolate(template, vars = {}) {
  if (!vars || typeof vars !== 'object') return template;
  return String(template).replace(/\{(\w+)\}/g, (_, key) => {
    if (vars[key] == null) return `{${key}}`;
    return String(vars[key]);
  });
}

export function getDictionary(language) {
  const code = normalizeLanguage(language);
  return DICTIONARIES[code] || DICTIONARIES[DEFAULT_LANGUAGE];
}

/**
 * Translate a namespaced key (e.g. "nav.Dashboard") with optional {vars}.
 * Falls back to English, then to the key itself.
 */
export function translate(key, language = DEFAULT_LANGUAGE, vars) {
  if (!key) return '';
  const code = normalizeLanguage(language);
  const primary = getDictionary(code)[key];
  const fallback = code === 'en' ? null : en[key];
  const text = primary ?? fallback ?? key;
  return interpolate(text, vars);
}

/** Translate a visible English nav/section label via `nav.*` / `nav.section.*` keys. */
export function translateNavLabel(label, language = DEFAULT_LANGUAGE) {
  const raw = String(label || '').trim();
  if (!raw) return '';
  const itemKey = `nav.${raw}`;
  const sectionKey = `nav.section.${raw}`;
  const code = normalizeLanguage(language);
  const dict = getDictionary(code);
  if (dict[itemKey] != null || en[itemKey] != null) return translate(itemKey, code);
  if (dict[sectionKey] != null || en[sectionKey] != null) return translate(sectionKey, code);
  return raw;
}

/** Translate a status badge / chip label when a matching `status.*` key exists. */
export function translateStatus(status, language = DEFAULT_LANGUAGE) {
  const raw = String(status ?? '').trim();
  if (!raw) return raw;
  const key = `status.${raw}`;
  const code = normalizeLanguage(language);
  const dict = getDictionary(code);
  if (dict[key] != null || en[key] != null) return translate(key, code);
  return raw;
}

export function createTranslator(language = DEFAULT_LANGUAGE) {
  const code = normalizeLanguage(language);
  return {
    language: code,
    t: (key, vars) => translate(key, code, vars),
    tn: (label) => translateNavLabel(label, code),
    ts: (status) => translateStatus(status, code),
  };
}
