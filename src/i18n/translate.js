import { DEFAULT_LANGUAGE, normalizeLanguage } from './languages.js';
import { en } from './dictionaries/en.js';
import { fil } from './dictionaries/fil.js';
import { ceb } from './dictionaries/ceb.js';
import { enUi } from './dictionaries/ui.en.js';
import { filUi } from './dictionaries/ui.fil.js';
import { cebUi } from './dictionaries/ui.ceb.js';
import { filUiManual } from './dictionaries/ui.manual.fil.js';
import { cebUiManual } from './dictionaries/ui.manual.ceb.js';

const DICTIONARIES = {
  en: { ...enUi, ...en },
  fil: { ...filUi, ...filUiManual, ...fil },
  ceb: { ...cebUi, ...cebUiManual, ...ceb },
};

const ROLE_LABEL_KEYS = {
  'Branch Manager': 'role.branchManager',
  Collector: 'role.collector',
  'Sales Agent': 'role.sales',
  'Sales Staff': 'role.sales',
  'Warehouse Staff': 'role.warehouse',
  'Inventory Staff': 'role.warehouse',
  'Operating Manager': 'role.operatingManager',
  Customer: 'role.customer',
  'Super Admin': 'role.superAdmin',
  Staff: 'role.staff',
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
  const fallback = code === 'en' ? null : DICTIONARIES.en[key];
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
  if (dict[itemKey] != null || DICTIONARIES.en[itemKey] != null) return translate(itemKey, code);
  if (dict[sectionKey] != null || DICTIONARIES.en[sectionKey] != null) return translate(sectionKey, code);
  const role = translateRole(raw, code);
  if (role !== raw) return role;
  return raw;
}

/** Translate a status badge / chip label when a matching `status.*` key exists. */
export function translateStatus(status, language = DEFAULT_LANGUAGE) {
  const raw = String(status ?? '').trim();
  if (!raw) return raw;
  const key = `status.${raw}`;
  const code = normalizeLanguage(language);
  const dict = getDictionary(code);
  if (dict[key] != null || DICTIONARIES.en[key] != null) return translate(key, code);
  return raw;
}

/**
 * Translate a freeform English UI phrase when a matching `ui.*` key exists.
 * Falls back to the original text (keeps proper nouns / unmapped copy intact).
 */
export function translateUi(text, language = DEFAULT_LANGUAGE, vars) {
  const raw = String(text ?? '');
  if (!raw) return raw;
  const key = `ui.${raw}`;
  const code = normalizeLanguage(language);
  const dict = getDictionary(code);
  if (dict[key] != null || DICTIONARIES.en[key] != null) return translate(key, code, vars);
  return interpolate(raw, vars);
}

/** Translate a role display label when a matching `role.*` key exists. */
export function translateRole(label, language = DEFAULT_LANGUAGE) {
  const raw = String(label || '').trim();
  if (!raw) return raw;
  const key = ROLE_LABEL_KEYS[raw];
  if (!key) return raw;
  return translate(key, language);
}

export function createTranslator(language = DEFAULT_LANGUAGE) {
  const code = normalizeLanguage(language);
  return {
    language: code,
    t: (key, vars) => translate(key, code, vars),
    tn: (label) => translateNavLabel(label, code),
    ts: (status) => translateStatus(status, code),
    tu: (text, vars) => translateUi(text, code, vars),
    tr: (label) => translateRole(label, code),
  };
}
