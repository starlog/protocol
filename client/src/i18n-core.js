// Translation lookup without React, so it can be unit-tested in Node.
import { MESSAGES } from '../../shared/messages.js';
import en from './locales/en.js';
import ko from './locales/ko.js';

export const LANGUAGES = [
  { code: 'ko', label: '한국어' },
  { code: 'en', label: 'English' },
];
export const DEFAULT_LANG = 'ko';

export const DICTS = { en: { ...MESSAGES.en, ...en }, ko: { ...MESSAGES.ko, ...ko } };
export const LOCALES = { en: 'en-US', ko: 'ko-KR' };
export const STORAGE_KEY = 'lang';

export function storedLanguage() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return DICTS[value] ? value : DEFAULT_LANG;
  } catch {
    return DEFAULT_LANG;
  }
}

/**
 * Looks up `key` in the language, falling back to English, then to the key itself.
 * `{name}` placeholders are filled from params; with params.n === 1 a `<key>_one` entry wins.
 */
export function translate(lang, key, params) {
  const dict = DICTS[lang] || DICTS.en;
  const one = params?.n === 1 ? `${key}_one` : null;
  const template = (one && (dict[one] ?? DICTS.en[one])) ?? dict[key] ?? DICTS.en[key];
  if (template === undefined) return key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name) => (params[name] !== undefined ? String(params[name]) : match));
}

// ── Server-produced text (validation issues, diff changes, frame fields) ──────

/** Validation issue message in the current language (falls back to the server's English). */
export const issueText = (t, issue) => (issue.code ? t(`issue.${issue.code}`, issue.params) : issue.message);

/** Translates the fixed words of a location such as "Model Item › price" or "GET /x › response 200". */
export function locationText(t, location) {
  return String(location ?? '')
    .replace(/^(Model|Method|Channel) /, (_, w) => `${t(`loc.${w}`)} `)
    .replace(/^(Info|Servers|Auth|Endpoints|Methods|Channels|Models|Wire format|Preview|Settings)$/, (w) => t(`loc.${w}`))
    .replace(/^(protocol|scheme|api key|param structure|envelope)$/, (w) => t(`loc.${w}`))
    .replace(/ › (query|path|header|cookie) param /g, (_, where) => ` › ${t('loc.paramIn', { in: where })} `)
    .replace(/ › param /g, ` › ${t('loc.param')} `)
    .replace(/ › response /g, ` › ${t('loc.response')} `)
    .replace(/ › error /g, ` › ${t('loc.error')} `)
    .replace(/ › request body/g, ` › ${t('loc.requestBody')}`)
    .replace(/ › params$/g, ` › ${t('loc.params')}`)
    .replace(/ › result/g, ` › ${t('loc.result')}`)
    .replace(/ › payload/g, ` › ${t('loc.payload')}`)
    .replace(/\((unnamed|no path|no address|unnamed message)\)/g, (_, w) => `(${t(`loc.${w}`)})`);
}

/** Diff change detail in the current language. */
export function changeDetail(t, change) {
  if (!change.code) return change.detail;
  const p = { ...change.params };
  const empty = (v) => (v === '(empty)' ? t('diff.empty') : v);
  if (change.code === 'text') {
    p.field = t(`diffField.${p.field}`);
    p.from = empty(p.from);
    p.to = empty(p.to);
  }
  if (change.code === 'direction') return t(`dir.${p.dir}`);
  if (change.code === 'directionChange') {
    p.from = t(`dir.${p.from}`);
    p.to = t(`dir.${p.to}`);
  }
  if (change.code === 'reply') {
    p.from = p.from || t('diff.none');
    p.to = p.to || t('diff.none');
  }
  return t(`diff.${change.code}`, p);
}

/** Header-field description of a WebSocket frame in the current language. */
export const frameFieldText = (t, field) => (field.descCode ? t(`wire.${field.descCode}`, field.descParams) : field.desc);
