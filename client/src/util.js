export const uid = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

import { changeDetail, locationText } from './i18n.jsx';

// Product names stay untranslated; `items` is the i18n key suffix for tabs and counts.
export const TYPE_INFO = {
  rest: { label: 'REST', long: 'REST API', file: 'OpenAPI 3.1', items: 'endpoints' },
  jsonrpc: { label: 'RPC', long: 'JSON-RPC 2.0', file: 'OpenRPC 1.3', items: 'methods' },
  websocket: { label: 'WS', long: 'WebSocket', file: 'AsyncAPI 3.0', items: 'channels' },
};

export const replaceItem = (list, id, patch) =>
  list.map((x) => (x.id === id ? { ...x, ...(typeof patch === 'function' ? patch(x) : patch) } : x));

export const removeItem = (list, id) => list.filter((x) => x.id !== id);

export function moveItem(list, id, delta) {
  const i = list.findIndex((x) => x.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** Deep copy that gives every list item (and nested field) a fresh id. */
export function cloneWithNewIds(value) {
  if (Array.isArray(value)) return value.map(cloneWithNewIds);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = k === 'id' ? uid() : cloneWithNewIds(v);
    return out;
  }
  return value;
}

export const newField = (name = '') => ({ id: uid(), name, required: false, schema: { type: 'string' } });

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URI = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;

/** Builds a schema node from a sample JSON value. */
export function inferSchema(value) {
  if (value === null) return { type: 'string', nullable: true };
  if (Array.isArray(value)) return { type: 'array', items: value.length ? inferSchema(value[0]) : { type: 'any' } };
  switch (typeof value) {
    case 'object':
      return {
        type: 'object',
        properties: Object.entries(value).map(([name, v]) => ({ id: uid(), name, required: true, schema: inferSchema(v) })),
      };
    case 'number':
      return { type: Number.isInteger(value) ? 'integer' : 'number' };
    case 'boolean':
      return { type: 'boolean' };
    default: {
      const s = String(value);
      const format = ISO_DATE_TIME.test(s) ? 'date-time' : ISO_DATE.test(s) ? 'date' : UUID.test(s) ? 'uuid' : EMAIL.test(s) ? 'email' : URI.test(s) ? 'uri' : undefined;
      return format ? { type: 'string', format } : { type: 'string' };
    }
  }
}

/** Rewrites every `{ type: 'ref', ref: from }` node in a spec to point at `to`. */
export function renameRefs(value, from, to) {
  if (Array.isArray(value)) return value.map((v) => renameRefs(v, from, to));
  if (value && typeof value === 'object') {
    if (value.type === 'ref' && value.ref === from) return { ...value, ref: to };
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = renameRefs(v, from, to);
    return out;
  }
  return value;
}

export function countRefs(value, name) {
  if (Array.isArray(value)) return value.reduce((n, v) => n + countRefs(v, name), 0);
  if (value && typeof value === 'object') {
    const self = value.type === 'ref' && value.ref === name ? 1 : 0;
    return self + Object.values(value).reduce((n, v) => n + countRefs(v, name), 0);
  }
  return 0;
}

export function downloadFile(filename, content, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function slugify(name) {
  return (
    String(name || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'protocol'
  );
}

export function relativeTime(date, t, locale) {
  if (!date) return '';
  const s = Math.round((Date.now() - new Date(date).getTime()) / 1000);
  if (s < 60) return t('time.justNow');
  if (s < 3600) return t('time.minutesAgo', { n: Math.floor(s / 60) });
  if (s < 86400) return t('time.hoursAgo', { n: Math.floor(s / 3600) });
  return new Date(date).toLocaleDateString(locale);
}

/** 'never' | 'committed' | 'changed' — compares the saved revision with the last committed one. */
export function commitState(p) {
  if (p.github?.committedRevision == null) return 'never';
  return p.revision > (p.github.committedRevision ?? 0) ? 'changed' : 'committed';
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;

export const isSemver = (v) => SEMVER.test(String(v || '').trim());

export function bumpVersion(version, bump) {
  const m = SEMVER.exec(String(version || '')) || [null, 0, 0, 0];
  const [major, minor, patch] = [+m[1], +m[2], +m[3]];
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return m[4] ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch + 1}`;
}

/** Git tag of a release, e.g. "{name}/v{version}" → "orders-api/v1.2.0". */
export function tagName(format, protocol, settings, version) {
  const dir = protocol.github?.path || [settings?.basePath, slugify(protocol.name)].filter(Boolean).join('/');
  return (format || '{name}/v{version}').replaceAll('{name}', dir.split('/').pop()).replaceAll('{version}', version);
}

/** Release notes drafted from semantic diff changes, in the UI language. */
export function notesFromChanges(changes, t) {
  const groups = [
    ['notes.breaking', changes.filter((c) => c.breaking)],
    ['notes.added', changes.filter((c) => !c.breaking && c.kind === 'added')],
    ['notes.removed', changes.filter((c) => !c.breaking && c.kind === 'removed')],
    ['notes.changed', changes.filter((c) => !c.breaking && c.kind === 'changed')],
  ];
  const line = (c) => {
    const detail = changeDetail(t, c);
    return `- ${locationText(t, c.location)}${detail ? ` (${detail})` : ''}`;
  };
  return groups
    .filter(([, list]) => list.length)
    .map(([title, list]) => `${t(title)}:\n${list.map(line).join('\n')}`)
    .join('\n\n');
}

export const formatDate = (d, locale) => (d ? new Date(d).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : '');
