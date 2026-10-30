// Auto-completion for the item text editor (JSON and YAML): which keys fit at the cursor, and which
// values a key takes (HTTP methods, parameter locations, schema types and formats, model references…).
import { CONTENT_TYPES, HTTP_METHODS, PARAM_LOCATIONS, STATUSES } from './http.js';
import { SCHEMA_FORMATS } from './schema.js';

// ── Shapes: what each part of an item's text may contain ───────────────────

const STRING = { t: 'string' };
const BOOL = { t: 'bool' };
const INTEGER = { t: 'integer' };
const SCHEMA = { t: 'schema' };
const oneOf = (values, details = {}) => ({ t: 'enum', values, details });
const list = (of) => ({ t: 'list', of });
const object = (fields) => ({ t: 'object', fields });
const map = (of) => ({ t: 'map', of });

const SCHEMA_SHAPE = object({
  type: oneOf(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']),
  format: { t: 'format' },
  description: STRING,
  enum: list(STRING),
  examples: list({ t: 'any' }),
  nullable: BOOL,
  properties: map(SCHEMA),
  required: list({ t: 'propertyName' }),
  items: SCHEMA,
  $ref: { t: 'ref' },
  anyOf: list(SCHEMA),
  oneOf: list(SCHEMA),
});

const MESSAGE = object({
  name: STRING,
  direction: oneOf(['client', 'server'], { client: 'client → server', server: 'server → client' }),
  summary: STRING,
  description: STRING,
  reply: { t: 'reply' },
  payload: SCHEMA,
});

export const SHAPES = {
  endpoint: object({
    method: oneOf(HTTP_METHODS),
    path: STRING,
    summary: STRING,
    description: STRING,
    tags: list(STRING),
    operationId: STRING,
    auth: BOOL,
    parameters: list(object({ name: STRING, in: oneOf(PARAM_LOCATIONS), required: BOOL, description: STRING, schema: SCHEMA })),
    requestBody: object({ contentType: { t: 'contentType' }, required: BOOL, description: STRING, schema: SCHEMA }),
    responses: list(object({ status: { t: 'status' }, description: STRING, contentType: { t: 'contentType' }, schema: SCHEMA })),
  }),
  method: object({
    name: STRING,
    summary: STRING,
    description: STRING,
    notification: BOOL,
    params: list(object({ name: STRING, required: BOOL, description: STRING, schema: SCHEMA })),
    result: object({ name: STRING, description: STRING, schema: SCHEMA }),
    errors: list(object({ code: INTEGER, message: STRING, description: STRING })),
  }),
  channel: object({ address: STRING, description: STRING, messages: list(MESSAGE) }),
  message: MESSAGE,
  model: object({ name: STRING, description: STRING, schema: SCHEMA }),
};

const expand = (s) => (s?.t === 'schema' ? SCHEMA_SHAPE : s);

/** Shape at a path of keys and list indices. */
function resolve(shape, path) {
  let s = expand(shape);
  for (const p of path) {
    if (!s) return null;
    if (s.t === 'object') s = s.fields[p];
    else if (s.t === 'list') s = typeof p === 'number' ? s.of : null;
    else if (s.t === 'map') s = s.of;
    else return null;
    s = expand(s);
  }
  return s || null;
}

const getAt = (data, path) => path.reduce((v, p) => (v && typeof v === 'object' ? v[p] : undefined), data);

const STATUS_TEXT = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 301: 'Moved Permanently', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 422: 'Unprocessable Content', 429: 'Too Many Requests', 500: 'Internal Server Error', 503: 'Service Unavailable', default: 'any other status' };

/** Values a shape takes: [{ label, value, detail }]. `env` knows the models, messages and neighbouring data. */
function valuesOf(shape, env) {
  const v = (value, detail = '', label = String(value)) => ({ label, value, detail });
  switch (shape?.t) {
    case 'enum':
      return shape.values.map((x) => v(x, shape.details[x]));
    case 'bool':
      return [v(true), v(false)];
    case 'status':
      return STATUSES.map((s) => v(s, STATUS_TEXT[s]));
    case 'contentType':
      return CONTENT_TYPES.map((c) => v(c));
    case 'format': {
      const type = [env.holder?.type].flat().find((t) => t && t !== 'null');
      const formats = SCHEMA_FORMATS[type] ? { [type]: SCHEMA_FORMATS[type] } : SCHEMA_FORMATS;
      return Object.entries(formats).flatMap(([t, fs]) => fs.map((f) => v(f, t)));
    }
    case 'ref':
      return env.models.map((m) => v(`#/components/schemas/${m.name}`, m.description || 'model', m.name));
    case 'reply':
      return env.serverMessages.map((n) => v(n, 'server → client'));
    case 'propertyName':
      return Object.keys(env.schema?.properties || {}).map((n) => v(n, 'property'));
    default:
      return [];
  }
}

function shapeLabel(s) {
  switch (s?.t) {
    case 'object':
    case 'map':
      return '{…}';
    case 'schema':
      return 'JSON Schema';
    case 'list':
      return '[…]';
    case 'bool':
      return 'true | false';
    case 'enum':
      return s.values.length > 4 ? `${s.values.slice(0, 3).join(' | ')} | …` : s.values.join(' | ');
    case 'ref':
      return 'model';
    default:
      return s?.t || '';
  }
}

// ── Where the cursor is ─────────────────────────────────────────────────────

/** One YAML line: indentation, a leading "- ", and "key: value" when present. */
function yamlLine(line) {
  const m = /^(\s*)(-\s+)?(.*)$/.exec(line);
  const indent = m[1].length;
  const dash = !!m[2];
  const rest = m[3];
  const km = /^("[^"]*"|'[^']*'|[^\s:#"'][^:#]*?)\s*:(?:\s+|$)(.*)$/.exec(rest);
  return {
    indent,
    dash,
    keyCol: indent + (m[2] || '').length,
    key: km ? km[1].replace(/^["']|["']$/g, '') : null,
    value: km ? km[2].replace(/\s+#.*$/, '').trim() : null,
    rest,
    blank: !rest.trim() || rest.trim().startsWith('#'),
  };
}

/**
 * Path of the mapping (or list item) a YAML line belongs to, from the lines above it (nearest first),
 * plus the keys already used in that mapping above the line.
 */
function yamlPath(above, cur) {
  const path = [];
  const siblings = [];
  let collecting = true;
  let mode = cur.dash ? 'list' : 'map';
  let bound = cur.keyCol;
  let listCol = cur.indent;
  let items = 0;
  if (cur.dash) collecting = false;
  for (const l of above) {
    if (l.blank) continue;
    if (mode === 'map') {
      if (l.keyCol === bound) {
        if (collecting && l.key) siblings.push(l.key);
        if (l.dash) {
          mode = 'list';
          listCol = l.indent;
          items = 0;
          collecting = false;
        }
      } else if (l.keyCol < bound) {
        if (l.key === null || l.value !== '') return null;
        path.unshift(l.key);
        collecting = false;
        if (l.dash) {
          mode = 'list';
          listCol = l.indent;
          items = 0;
        } else bound = l.keyCol;
      }
    } else if (l.dash && l.indent === listCol) {
      items++;
    } else if (l.key !== null && l.value === '' && l.keyCol <= listCol) {
      path.unshift(l.key, items);
      if (l.dash) {
        listCol = l.indent;
        items = 0;
      } else {
        mode = 'map';
        bound = l.keyCol;
      }
    }
  }
  // Our items are mappings at the top level; a top-level list isn't one of them.
  return mode === 'map' ? { path, siblings } : null;
}

function yamlContext(text, cursor) {
  const lineStart = text.lastIndexOf('\n', cursor - 1) + 1;
  const nl = text.indexOf('\n', cursor);
  const lineEnd = nl < 0 ? text.length : nl;
  const before = text.slice(lineStart, cursor);
  const cur = yamlLine(before);
  const lines = text.slice(0, lineStart).split('\n');
  lines.pop();
  const where = yamlPath(lines.reverse().map(yamlLine), cur);
  if (!where) return null;

  // Keys of the same mapping further down count as used too.
  for (const line of text.slice(lineEnd + 1).split('\n')) {
    const l = yamlLine(line);
    if (l.blank) continue;
    if (l.keyCol < cur.keyCol || (l.keyCol === cur.keyCol && l.dash)) break;
    if (l.keyCol === cur.keyCol && l.key) where.siblings.push(l.key);
  }

  if (cur.key !== null) {
    const colon = before.indexOf(':', cur.keyCol + (cur.rest.startsWith('"') || cur.rest.startsWith("'") ? cur.key.length + 2 : cur.key.length));
    let from = lineStart + colon + 1;
    while (text[from] === ' ' && from < cursor) from++;
    const value = text.slice(from, cursor);
    if (/^\[|^\{|^[|>]/.test(value)) return null; // flow collections and block scalars
    return { mode: 'value', path: where.path, key: cur.key, from, to: lineEnd, partial: value.replace(/^["']/, ''), space: from === cursor && !before.endsWith(' ') };
  }
  if (!/^["']?[\w$.-]*$/.test(cur.rest)) return null;
  const from = lineStart + cur.keyCol;
  const to = cursor + /^[\w$.-]*["']?/.exec(text.slice(cursor, lineEnd))[0].length;
  return {
    mode: cur.dash ? 'item' : 'key',
    path: where.path,
    from,
    to,
    partial: cur.rest.replace(/^["']/, ''),
    siblings: where.siblings,
    keyCol: cur.keyCol,
    keyFollows: /^\s*:/.test(text.slice(to, lineEnd)),
  };
}

function jsonContext(text, cursor) {
  const stack = [];
  const top = () => stack[stack.length - 1];
  const finish = (at) => {
    const frame = top();
    if (!frame) return null;
    const path = stack.slice(1).map((f) => f.at);
    if (frame.type === 'obj' && frame.expectKey) return { ...at, mode: 'key', path, siblings: [...frame.keys] };
    if (frame.type === 'obj') return frame.key === null ? null : { ...at, mode: 'value', path, key: frame.key };
    return { ...at, mode: 'item', path: [...path, frame.index] };
  };
  let i = 0;
  while (i < cursor) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < cursor && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      if (j >= cursor) {
        let k = cursor;
        while (k < text.length && text[k] !== '"' && text[k] !== '\n') k += text[k] === '\\' ? 2 : 1;
        const to = text[k] === '"' ? k + 1 : cursor;
        return finish({ from: i, to, partial: text.slice(i + 1, cursor), inString: true, keyFollows: /^\s*:/.test(text.slice(to)) });
      }
      let str;
      try {
        str = JSON.parse(text.slice(i, j + 1));
      } catch {
        str = text.slice(i + 1, j);
      }
      const f = top();
      if (f?.type === 'obj' && f.expectKey) {
        f.key = str;
        f.keys.add(str);
        f.expectKey = false;
      }
      i = j + 1;
      continue;
    }
    if (ch === '{' || ch === '[') {
      const f = top();
      stack.push({ type: ch === '{' ? 'obj' : 'arr', expectKey: ch === '{', key: null, keys: new Set(), index: 0, at: f ? (f.type === 'obj' ? f.key : f.index) : undefined });
    } else if (ch === '}' || ch === ']') stack.pop();
    else if (ch === ',') {
      const f = top();
      if (f?.type === 'obj') {
        f.expectKey = true;
        f.key = null;
      } else if (f) f.index++;
    }
    i++;
  }
  const partial = /[\w.$#/-]*$/.exec(text.slice(0, cursor))[0];
  return finish({ from: cursor - partial.length, to: cursor + /^[\w.$#/-]*/.exec(text.slice(cursor))[0].length, partial, inString: false });
}

// ── Suggestions ─────────────────────────────────────────────────────────────

const PLAIN_YAML = /^[A-Za-z_][\w./-]*$/;
const YAML_RESERVED = /^(true|false|null|yes|no|on|off|y|n|~)$/i;
const yamlScalar = (v) => (typeof v !== 'string' ? String(v) : PLAIN_YAML.test(v) && !YAML_RESERVED.test(v) ? v : JSON.stringify(v));

function keyInsert(key, child, at, format) {
  const s = expand(child);
  if (format === 'yaml') {
    if (at.keyFollows) return { insert: key };
    const pad = ' '.repeat(at.keyCol + 2);
    if (s?.t === 'object' || s?.t === 'map') return { insert: `${key}:\n${pad}` };
    if (s?.t === 'list') return { insert: `${key}:\n${pad}- ` };
    return { insert: `${key}: ` };
  }
  if (at.keyFollows) return { insert: JSON.stringify(key) };
  const head = `${JSON.stringify(key)}: `;
  if (s?.t === 'object' || s?.t === 'map') return { insert: `${head}{}`, caret: head.length + 1 };
  if (s?.t === 'list') return { insert: `${head}[]`, caret: head.length + 1 };
  if (s?.t === 'string') return { insert: `${head}""`, caret: head.length + 1 };
  return { insert: head };
}

/**
 * Suggestions at `cursor` in the text of an item.
 * Returns { from, to, items: [{ label, detail, insert, caret? }] } — replacing text[from, to) with an
 * item's `insert` (cursor at `caret`, else after it) applies it — or null when nothing fits.
 * options: { kind, format, models, serverMessages, data } where `data` is the last parsed text, used
 * for suggestions that depend on neighbouring values (formats of the type, names in `properties`).
 */
export function completionsAt(text, cursor, { kind, format = 'json', models = [], serverMessages = [], data } = {}) {
  const at = format === 'yaml' ? yamlContext(text, cursor) : jsonContext(text, cursor);
  if (!at) return null;
  const root = SHAPES[kind];
  const env = { models, serverMessages: kind === 'channel' ? (data?.messages || []).filter((m) => m?.direction === 'server').map((m) => m.name) : serverMessages };
  let items = [];

  let mode = at.mode;
  let container;
  if (mode === 'item') {
    // A list item: a value for lists of scalars, keys for lists of objects.
    container = resolve(root, at.path);
    if (container?.t === 'object') mode = 'key';
    else {
      env.schema = getAt(data, at.path.slice(0, -2));
      items = valuesOf(container, env);
    }
  } else container = resolve(root, at.path);

  if (mode === 'key') {
    if (container?.t !== 'object') return null;
    const used = new Set(at.siblings);
    items = Object.entries(container.fields)
      .filter(([k]) => !used.has(k))
      .map(([k, child]) => ({ label: k, detail: shapeLabel(child), ...keyInsert(k, child, at, format) }));
  } else if (mode === 'value') {
    if (container?.t !== 'object') return null;
    env.holder = getAt(data, at.path);
    items = valuesOf(container.fields[at.key], env);
  }
  if (mode !== 'key') {
    items = items.map((it) => {
      if (format === 'yaml') return { ...it, insert: `${at.space ? ' ' : ''}${yamlScalar(it.value)}` };
      return { ...it, insert: JSON.stringify(it.value) };
    });
  }

  const q = at.partial.toLowerCase();
  const text_ = (it) => `${it.label} ${typeof it.value === 'string' ? it.value : ''}`.toLowerCase();
  items = items
    .filter((it) => !q || text_(it).includes(q))
    .sort((a, b) => Number(!a.label.toLowerCase().startsWith(q)) - Number(!b.label.toLowerCase().startsWith(q)));
  if (!items.length) return null;
  // A value typed in full needs no menu.
  if (mode !== 'key' && items.length === 1 && String(items[0].value).toLowerCase() === q) return null;
  return { from: at.from, to: at.to, items: items.map(({ value, ...it }) => it) };
}
