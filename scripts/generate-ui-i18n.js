/**
 * Scans EmptyState / LoadingState string literals and generates ui phrase dictionaries.
 * Run: node scripts/generate-ui-i18n.js
 */
import fs from 'fs';
import path from 'path';

function walk(d, a = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory() && !['node_modules', 'dist', '.git'].includes(e.name)) walk(p, a);
    else if (/\.(jsx?|tsx?)$/.test(e.name)) a.push(p);
  }
  return a;
}

function collectStrings() {
  const files = walk('src');
  const set = new Set();
  const patterns = [
    /<EmptyState[^>]*\btitle=["']([^"']+)["']/g,
    /<EmptyState[^>]*\bdescription=["']([^"']+)["']/g,
    /<EmptyState[^>]*\bactionLabel=["']([^"']+)["']/g,
    /<LoadingState[^>]*\bmessage=["']([^"']+)["']/g,
  ];
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    for (const re of patterns) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(t))) set.add(m[1]);
    }
  }
  // Always include LoadingState default
  set.add('Loading...');
  return [...set].sort((a, b) => a.localeCompare(b));
}

const EXACT = {
  fil: {
    'Loading...': 'Naglo-load…',
    'Loading…': 'Naglo-load…',
    Redirecting: 'Nirerederict…',
    'Redirecting...': 'Nirerederict…',
    'Redirecting…': 'Nirerederict…',
    'Refreshing…': 'Nire-refresh…',
    Back: 'Bumalik',
    Retry: 'Subukan muli',
    'Try again': 'Subukan muli',
    'Clear filters': 'I-clear ang mga filter',
    'Clear search': 'I-clear ang paghahanap',
    'Reset filters': 'I-reset ang mga filter',
    'Create request': 'Gumawa ng request',
    'Log a Sale': 'Mag-log ng Sale',
    'My Availability': 'Aking Availability',
    'New Stock Count': 'Bagong Stock Count',
    'New Territory': 'Bagong Teritoryo',
    'Open Customer Management': 'Buksan ang Customer Management',
    'Page not found': 'Hindi nahanap ang page',
    'Nothing to show': 'Walang ipapakita',
    'Unable to load': 'Hindi ma-load',
    'No notifications': 'Walang notification',
    'Waiting for Today': 'Naghihintay para sa Ngayon',
    'Invalid date range': 'Di-wastong saklaw ng petsa',
  },
  ceb: {
    'Loading...': 'Nag-load…',
    'Loading…': 'Nag-load…',
    Redirecting: 'Nag-redirect…',
    'Redirecting...': 'Nag-redirect…',
    'Redirecting…': 'Nag-redirect…',
    'Refreshing…': 'Nag-refresh…',
    Back: 'Balik',
    Retry: 'Sulayi pag-usab',
    'Try again': 'Sulayi pag-usab',
    'Clear filters': 'I-clear ang mga filter',
    'Clear search': 'I-clear ang pagpangita',
    'Reset filters': 'I-reset ang mga filter',
    'Create request': 'Paghimo og request',
    'Log a Sale': 'Mag-log og Sale',
    'My Availability': 'Akong Availability',
    'New Stock Count': 'Bag-ong Stock Count',
    'New Territory': 'Bag-ong Teritoryo',
    'Open Customer Management': 'Ablihi ang Customer Management',
    'Page not found': 'Wala nakit-an ang page',
    'Nothing to show': 'Walay ipakita',
    'Unable to load': 'Dili ma-load',
    'No notifications': 'Walay notification',
    'Waiting for Today': 'Nagpaabot para Karong Adlawa',
    'Invalid date range': 'Dili sakto ang sakop sa petsa',
  },
};

function translatePhrase(text, lang) {
  const exact = EXACT[lang]?.[text];
  if (exact) return exact;

  const isFil = lang === 'fil';
  let s = text;

  // Loading / Refreshing prefixes
  s = s.replace(/^Loading\s+(.+?)([.…]{1,3})?$/i, (_, body, dots) => {
    const d = dots || '…';
    return isFil ? `Naglo-load ng ${body}${d === '...' ? '...' : '…'}` : `Nag-load sa ${body}${d === '...' ? '...' : '…'}`;
  });
  s = s.replace(/^Refreshing\s+(.+?)([.…]{1,3})?$/i, (_, body, dots) => {
    const d = dots || '…';
    return isFil ? `Nire-refresh ang ${body}${d === '...' ? '...' : '…'}` : `Nag-refresh sa ${body}${d === '...' ? '...' : '…'}`;
  });
  s = s.replace(/^Building route to canvassing area([.…]{1,3})?$/i, () =>
    (isFil ? 'Ginagawa ang ruta papunta sa canvassing area…' : 'Nagbuhat og ruta padulong sa canvassing area…'));
  s = s.replace(/^Checking open work([.…]{1,3})?$/i, () =>
    (isFil ? 'Tinitingnan ang bukas na trabaho…' : 'Gisusi ang bukas nga trabaho…'));
  s = s.replace(/^Finding customers in this area([.…]{1,3})?$/i, () =>
    (isFil ? 'Naghahanap ng mga customer sa lugar na ito…' : 'Nangita og mga customer niining lugar…'));
  s = s.replace(/^Opening Collection History([.…]{1,3})?$/i, () =>
    (isFil ? 'Binubuksan ang Kasaysayan ng Koleksyon…' : 'Ginaabli ang Kasaysayan sa Koleksyon…'));

  if (s !== text) return s;

  // Back to X
  const back = text.match(/^Back to (.+)$/i);
  if (back) {
    return isFil ? `Bumalik sa ${back[1]}` : `Balik sa ${back[1]}`;
  }

  // No X / No X yet / No X found
  if (/^No /i.test(text)) {
    if (isFil) {
      return text
        .replace(/^No /i, 'Walang ')
        .replace(/ yet\.?$/i, ' pa')
        .replace(/ found$/i, ' nahanap')
        .replace(/ recorded$/i, ' naitala')
        .replace(/ available$/i, ' available');
    }
    return text
      .replace(/^No /i, 'Walay ')
      .replace(/ yet\.?$/i, ' pa')
      .replace(/ found$/i, ' nakit-an')
      .replace(/ recorded$/i, ' narecord')
      .replace(/ available$/i, ' available');
  }

  // X unavailable / X not found
  if (/ unavailable$/i.test(text)) {
    const base = text.replace(/ unavailable$/i, '');
    return isFil ? `Hindi available ang ${base}` : `Dili available ang ${base}`;
  }
  if (/ not found\.?$/i.test(text)) {
    const base = text.replace(/ not found\.?$/i, '');
    return isFil ? `Hindi nahanap ang ${base}` : `Wala nakit-an ang ${base}`;
  }
  if (/^Could not /i.test(text)) {
    return isFil
      ? text.replace(/^Could not /i, 'Hindi ')
      : text.replace(/^Could not /i, 'Dili ');
  }
  if (/^Unable to load/i.test(text)) {
    return isFil
      ? text.replace(/^Unable to load/i, 'Hindi ma-load')
      : text.replace(/^Unable to load/i, 'Dili ma-load');
  }
  if (/^Nothing /i.test(text)) {
    return isFil
      ? text.replace(/^Nothing /i, 'Walang ')
      : text.replace(/^Nothing /i, 'Walay ');
  }

  // Descriptions: light touch common openings
  if (/^Adjust /i.test(text)) {
    return isFil
      ? text.replace(/^Adjust /i, 'Iayos ang ')
      : text.replace(/^Adjust /i, 'I-adjust ang ');
  }
  if (/^Try /i.test(text)) {
    return isFil
      ? text.replace(/^Try /i, 'Subukan ang ')
      : text.replace(/^Try /i, 'Sulayi ang ');
  }
  if (/^Use /i.test(text)) {
    return isFil
      ? text.replace(/^Use /i, 'Gamitin ang ')
      : text.replace(/^Use /i, 'Gamita ang ');
  }
  if (/^Select /i.test(text)) {
    return isFil
      ? text.replace(/^Select /i, 'Piliin ang ')
      : text.replace(/^Select /i, 'Pilia ang ');
  }
  if (/^This /i.test(text)) {
    return isFil
      ? text.replace(/^This /i, 'Ang ')
      : text.replace(/^This /i, 'Ang ');
  }

  // Fallback: keep English (proper technical phrasing) rather than garbled machine text
  return text;
}

function escapeKey(s) {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function writeDict(lang, phrases, outPath) {
  const lines = [
    '/** Auto-generated UI phrase dictionary. Do not edit by hand — run scripts/generate-ui-i18n.js */',
    `export const ${lang}Ui = {`,
  ];
  for (const phrase of phrases) {
    const value = lang === 'en' ? phrase : translatePhrase(phrase, lang);
    lines.push(`  'ui.${escapeKey(phrase)}': '${escapeKey(value)}',`);
  }
  lines.push('};', '');
  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
}

const phrases = collectStrings();
writeDict('en', phrases, 'src/i18n/dictionaries/ui.en.js');
writeDict('fil', phrases, 'src/i18n/dictionaries/ui.fil.js');
writeDict('ceb', phrases, 'src/i18n/dictionaries/ui.ceb.js');
console.log(`Generated ${phrases.length} ui phrases × 3 locales`);
