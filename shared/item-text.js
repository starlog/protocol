// A design item (REST endpoint, JSON-RPC method, WebSocket channel or message, model) as editable
// text: JSON or YAML with every schema written as plain JSON Schema, and the checks run before the
// text is applied to the design. The checks mirror server/validator.js so applied text doesn't add errors.
import { isMap, isScalar, isSeq, parseDocument, stringify } from 'yaml';
import { HTTP_METHODS, PARAM_LOCATIONS, normalizePath, pathTemplateParams } from './http.js';
import { checkJsonSchema, fromNode, preserveIds, toNode } from './schema.js';

export const TEXT_KINDS = ['endpoint', 'method', 'channel', 'message', 'model'];

/** Text formats each protocol type is written in; the first is its export format and the default. */
export const TEXT_FORMATS = { rest: ['yaml', 'json'], websocket: ['yaml', 'json'], jsonrpc: ['json'] };

const IDENT = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const STATUS = /^([1-5]\d\d|[1-5]XX|default)$/;
const LOCATIONS = PARAM_LOCATIONS;

/** Keys allowed in each part of an item's text. */
export const ITEM_KEYS = {
  endpoint: ['method', 'path', 'summary', 'description', 'tags', 'operationId', 'auth', 'parameters', 'requestBody', 'responses'],
  parameter: ['name', 'in', 'required', 'description', 'schema'],
  requestBody: ['contentType', 'required', 'description', 'schema'],
  response: ['status', 'description', 'contentType', 'schema'],
  method: ['name', 'summary', 'description', 'notification', 'params', 'result', 'errors'],
  param: ['name', 'required', 'description', 'schema'],
  result: ['name', 'description', 'schema'],
  error: ['code', 'message', 'description'],
  channel: ['address', 'description', 'messages'],
  message: ['name', 'direction', 'summary', 'description', 'reply', 'payload'],
  model: ['name', 'description', 'schema'],
};

// ── Item → text ─────────────────────────────────────────────────────────────

const schemaText = (node) => fromNode(node) ?? {};

const messageData = (m) => ({
  name: m.name,
  direction: m.direction,
  summary: m.summary || '',
  ...(m.description !== undefined && { description: m.description }),
  ...(m.direction === 'client' && { reply: m.reply || '' }),
  payload: schemaText(m.payload),
});

const TO_DATA = {
  endpoint: (e) => ({
    method: e.method,
    path: e.path,
    summary: e.summary || '',
    description: e.description || '',
    tags: e.tags || [],
    operationId: e.operationId || '',
    auth: e.auth !== false,
    parameters: (e.parameters || []).map((p) => ({ name: p.name, in: p.in, required: !!p.required, description: p.description || '', schema: schemaText(p.schema) })),
    requestBody: e.requestBody
      ? { contentType: e.requestBody.contentType ?? '', required: !!e.requestBody.required, description: e.requestBody.description || '', schema: schemaText(e.requestBody.schema) }
      : null,
    responses: (e.responses || []).map((r) => ({ status: r.status, description: r.description || '', contentType: r.contentType ?? '', schema: r.schema ? fromNode(r.schema) : null })),
  }),
  method: (m) => ({
    name: m.name,
    summary: m.summary || '',
    description: m.description || '',
    notification: !!m.notification,
    params: (m.params || []).map((p) => ({ name: p.name, required: !!p.required, description: p.description || '', schema: schemaText(p.schema) })),
    result: m.result ? { name: m.result.name ?? '', description: m.result.description || '', schema: schemaText(m.result.schema) } : null,
    errors: (m.errors || []).map((e) => ({ code: e.code, message: e.message || '', description: e.description || '' })),
  }),
  channel: (c) => ({ address: c.address, description: c.description || '', messages: (c.messages || []).map(messageData) }),
  message: messageData,
  model: (m) => ({ name: m.name, description: m.description || '', schema: schemaText(m.schema) }),
};

/** Plain data as JSON or YAML text. */
export const dataToText = (data, format = 'json') =>
  format === 'yaml' ? stringify(data, { lineWidth: 0, aliasDuplicateObjects: false }) : `${JSON.stringify(data, null, 2)}\n`;

export const itemToText = (kind, item, format = 'json') => dataToText(TO_DATA[kind](item), format);

// ── Positions in the text ───────────────────────────────────────────────────

/** Offset in `text` of every value, keyed by its JSON path ("payload.properties.token"); object members point at their key. */
export function jsonOffsets(text) {
  const offsets = new Map();
  let i = 0;
  const ws = () => {
    while (/\s/.test(text[i] || '')) i++;
  };
  const string = () => {
    const start = i++;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    i++;
    return JSON.parse(text.slice(start, i));
  };
  const value = (path, at) => {
    ws();
    offsets.set(path.join('.'), at ?? i);
    if (text[i] === '{') {
      i++;
      ws();
      while (text[i] !== '}' && i < text.length) {
        ws();
        const keyAt = i;
        const key = string();
        ws();
        i++; // :
        value([...path, key], keyAt);
        ws();
        if (text[i] === ',') i++;
        ws();
      }
      i++;
    } else if (text[i] === '[') {
      i++;
      ws();
      for (let n = 0; text[i] !== ']' && i < text.length; n++) {
        value([...path, n]);
        ws();
        if (text[i] === ',') i++;
        ws();
      }
      i++;
    } else if (text[i] === '"') string();
    else while (i < text.length && !/[\s,\]}]/.test(text[i])) i++;
  };
  value([]);
  return offsets;
}

export const lineAt = (text, offset) => text.slice(0, offset).split('\n').length;

/** Position of a JSON.parse error: V8 reports "(line 5 column 3)" or "at position 123". */
function syntaxPosition(text, err) {
  const lc = /line (\d+) column (\d+)/.exec(err.message);
  if (lc) {
    const line = Number(lc[1]);
    const offset = text.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0) + Number(lc[2]) - 1;
    return { line, offset };
  }
  const pos = /position (\d+)/.exec(err.message);
  if (pos) return { line: lineAt(text, Number(pos[1])), offset: Number(pos[1]) };
  return { line: text.split('\n').length, offset: text.length };
}

/** Offset of every value in a YAML document, keyed like jsonOffsets. */
function yamlOffsets(doc) {
  const offsets = new Map();
  const visit = (node, path, at) => {
    offsets.set(path.join('.'), at ?? node?.range?.[0] ?? 0);
    if (isMap(node)) {
      for (const pair of node.items) visit(pair.value, [...path, isScalar(pair.key) ? String(pair.key.value) : String(pair.key)], pair.key?.range?.[0]);
    } else if (isSeq(node)) node.items.forEach((item, i) => visit(item, [...path, i]));
  };
  visit(doc.contents, []);
  return offsets;
}

/**
 * Reads JSON or YAML text. Returns { data, offsets } or { error } with the syntax problem as an issue.
 * `offsets` maps JSON paths ("payload.properties.token") to positions in the text.
 */
export function readText(text, format = 'json') {
  if (format === 'yaml') {
    const doc = parseDocument(text, { uniqueKeys: true, prettyErrors: false });
    const err = doc.errors[0];
    if (err) {
      const offset = err.pos?.[0] ?? 0;
      return { error: { level: 'error', code: 'text.syntax', params: { format: 'YAML', error: err.message.split('\n')[0] }, path: [], offset, line: err.linePos?.[0]?.line ?? lineAt(text, offset) } };
    }
    return { data: doc.toJS(), offsets: () => yamlOffsets(doc) };
  }
  try {
    return { data: JSON.parse(text), offsets: () => jsonOffsets(text) };
  } catch (err) {
    return { error: { level: 'error', code: 'text.syntax', params: { format: 'JSON', error: err.message.replace(/^JSON\.parse: /, '') }, path: [], ...syntaxPosition(text, err) } };
  }
}

// ── Checks ──────────────────────────────────────────────────────────────────

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const keyName = (path) => [...path].reverse().find((p) => typeof p === 'string') ?? '';

function createChecker(models) {
  const issues = [];
  const add = (level, path, code, params = {}) => issues.push({ level, path, code, params });
  const c = {
    issues,
    add,
    /** An object with only the allowed keys. */
    shape(v, path, kind) {
      if (!isObj(v)) {
        add('error', path, path.length ? 'text.mustBeObject' : 'text.notObject', { key: keyName(path) });
        return false;
      }
      for (const k of Object.keys(v)) if (!ITEM_KEYS[kind].includes(k)) add('error', [...path, k], 'text.unknownKey', { key: k, keys: ITEM_KEYS[kind].join(', ') });
      return true;
    },
    string(v, path, { required = false } = {}) {
      if (v === undefined || v === null) return required && add('error', path, 'text.required', { key: keyName(path) });
      if (typeof v !== 'string') return add('error', path, 'text.mustBeString', { key: keyName(path) });
      if (required && !v.trim()) add('error', path, 'text.required', { key: keyName(path) });
    },
    boolean(v, path) {
      if (v !== undefined && typeof v !== 'boolean') add('error', path, 'text.mustBeBoolean', { key: keyName(path) });
    },
    list(v, path) {
      if (v === undefined) return [];
      if (!Array.isArray(v)) {
        add('error', path, 'text.mustBeArray', { key: keyName(path) });
        return [];
      }
      return v;
    },
    schema(v, path, { required = true } = {}) {
      if (v === undefined || v === null) return required && add('error', path, 'text.required', { key: keyName(path) });
      issues.push(...checkJsonSchema(v, { models, path }));
    },
  };
  return c;
}

function checkMessage(c, m, path, { siblings, otherNames }) {
  if (!c.shape(m, path, 'message')) return;
  if (typeof m.name !== 'string' || !m.name) c.add('error', [...path, 'name'], 'text.required', { key: 'name' });
  else if (!IDENT.test(m.name)) c.add('error', [...path, 'name'], 'text.nameInvalid', { name: m.name });
  else if (otherNames.includes(m.name)) c.add('error', [...path, 'name'], 'text.nameDuplicate', { name: m.name });
  if (!['client', 'server'].includes(m.direction)) c.add('error', [...path, 'direction'], 'text.direction');
  c.string(m.summary, [...path, 'summary']);
  c.string(m.description, [...path, 'description']);
  if (m.reply !== undefined && m.reply !== '') {
    if (typeof m.reply !== 'string') c.add('error', [...path, 'reply'], 'text.mustBeString', { key: 'reply' });
    else if (m.direction === 'server') c.add('error', [...path, 'reply'], 'text.replyClientOnly');
    else if (m.direction === 'client') {
      const target = siblings.find((s) => s.name === m.reply);
      if (!target) c.add('error', [...path, 'reply'], 'text.replyMissing', { name: m.reply });
      else if (target.direction !== 'server') c.add('error', [...path, 'reply'], 'text.replyDirection', { name: m.reply });
    }
  }
  if (m.payload === undefined) c.add('error', path, 'text.payloadRequired');
  else c.schema(m.payload, [...path, 'payload']);
}

const CHECKS = {
  message(c, d, ctx) {
    checkMessage(c, d, [], { siblings: ctx.siblings || [], otherNames: ctx.otherNames || [] });
  },

  channel(c, d, ctx) {
    if (!c.shape(d, [], 'channel')) return;
    c.string(d.address, ['address'], { required: true });
    if (typeof d.address === 'string' && (ctx.otherAddresses || []).includes(d.address)) c.add('error', ['address'], 'text.addressDuplicate', { address: d.address });
    c.string(d.description, ['description']);
    const messages = c.list(d.messages, ['messages']);
    messages.forEach((m, i) => {
      const siblings = messages.filter((x, j) => j !== i && isObj(x));
      const before = messages.slice(0, i).filter(isObj).map((x) => x.name);
      checkMessage(c, m, ['messages', i], { siblings, otherNames: [...(ctx.otherMessageNames || []), ...before] });
    });
  },

  endpoint(c, d, ctx) {
    if (!c.shape(d, [], 'endpoint')) return;
    if (!HTTP_METHODS.includes(d.method)) c.add('error', ['method'], 'text.httpMethod', { methods: HTTP_METHODS.join(', ') });
    c.string(d.path, ['path'], { required: true });
    const path = typeof d.path === 'string' ? normalizePath(d.path) : '';
    if (path && !path.startsWith('/')) c.add('error', ['path'], 'text.pathSlash');
    const key = (method, p) => `${method} ${normalizePath(p).replace(/\{[^}]+\}/g, '{}')}`;
    if (path && (ctx.otherEndpoints || []).some((e) => key(e.method, e.path) === key(d.method, path))) c.add('error', ['path'], 'text.endpointDuplicate', { method: d.method, path });
    for (const k of ['summary', 'description', 'operationId']) c.string(d[k], [k]);
    c.list(d.tags, ['tags']).forEach((tag, i) => c.string(tag, ['tags', i]));
    c.boolean(d.auth, ['auth']);

    const params = c.list(d.parameters, ['parameters']);
    const seen = new Set();
    params.forEach((p, i) => {
      const at = ['parameters', i];
      if (!c.shape(p, at, 'parameter')) return;
      c.string(p.name, [...at, 'name'], { required: true });
      if (p.in !== undefined && !LOCATIONS.includes(p.in)) c.add('error', [...at, 'in'], 'text.paramIn', { locations: LOCATIONS.join(', ') });
      const where = p.in ?? 'query';
      if (typeof p.name === 'string' && p.name) {
        if (seen.has(`${where}:${p.name}`)) c.add('error', [...at, 'name'], 'text.paramDuplicate', { in: where, name: p.name });
        seen.add(`${where}:${p.name}`);
        if (where === 'path' && path && !pathTemplateParams(path).includes(p.name)) c.add('error', [...at, 'name'], 'text.paramNotInPath', { name: p.name });
      }
      c.boolean(p.required, [...at, 'required']);
      c.string(p.description, [...at, 'description']);
      c.schema(p.schema, [...at, 'schema'], { required: false });
    });
    for (const name of path ? pathTemplateParams(path) : []) {
      if (!params.some((p) => isObj(p) && p.in === 'path' && p.name === name)) c.add('error', ['path'], 'text.pathParamMissing', { name });
    }

    if (d.requestBody !== undefined && d.requestBody !== null && c.shape(d.requestBody, ['requestBody'], 'requestBody')) {
      c.string(d.requestBody.contentType, ['requestBody', 'contentType']);
      c.boolean(d.requestBody.required, ['requestBody', 'required']);
      c.string(d.requestBody.description, ['requestBody', 'description']);
      c.schema(d.requestBody.schema, ['requestBody', 'schema']);
      if (['GET', 'HEAD', 'DELETE'].includes(d.method)) c.add('warning', ['requestBody'], 'text.bodyMethod', { method: d.method });
    }

    const responses = c.list(d.responses, ['responses']);
    if (!responses.length) c.add('warning', ['responses'], 'text.noResponses');
    const statuses = new Set();
    responses.forEach((r, i) => {
      const at = ['responses', i];
      if (!c.shape(r, at, 'response')) return;
      const status = typeof r.status === 'number' ? String(r.status) : r.status;
      if (typeof status !== 'string' || !STATUS.test(status)) c.add('error', [...at, 'status'], 'text.status', { status: String(r.status) });
      else if (statuses.has(status)) c.add('error', [...at, 'status'], 'text.statusDuplicate', { status });
      statuses.add(status);
      c.string(r.description, [...at, 'description']);
      c.string(r.contentType, [...at, 'contentType']);
      c.schema(r.schema, [...at, 'schema'], { required: false });
      if (status === '204' && r.schema) c.add('warning', [...at, 'schema'], 'text.noContentBody');
    });
  },

  method(c, d, ctx) {
    if (!c.shape(d, [], 'method')) return;
    c.string(d.name, ['name'], { required: true });
    if (typeof d.name === 'string' && d.name) {
      if (/^rpc\./.test(d.name)) c.add('error', ['name'], 'text.rpcReserved');
      else if ((ctx.otherNames || []).includes(d.name)) c.add('error', ['name'], 'text.nameDuplicate', { name: d.name });
    }
    c.string(d.summary, ['summary']);
    c.string(d.description, ['description']);
    c.boolean(d.notification, ['notification']);

    const names = new Set();
    c.list(d.params, ['params']).forEach((p, i) => {
      const at = ['params', i];
      if (!c.shape(p, at, 'param')) return;
      c.string(p.name, [...at, 'name'], { required: true });
      if (typeof p.name === 'string' && p.name) {
        if (names.has(p.name)) c.add('error', [...at, 'name'], 'text.fieldDuplicate', { name: p.name });
        names.add(p.name);
      }
      c.boolean(p.required, [...at, 'required']);
      c.string(p.description, [...at, 'description']);
      c.schema(p.schema, [...at, 'schema'], { required: false });
    });

    if (d.result !== undefined && d.result !== null && c.shape(d.result, ['result'], 'result')) {
      c.string(d.result.name, ['result', 'name']);
      c.string(d.result.description, ['result', 'description']);
      c.schema(d.result.schema, ['result', 'schema']);
      if (d.notification) c.add('warning', ['result'], 'text.notificationResult');
    }

    const codes = new Set();
    c.list(d.errors, ['errors']).forEach((e, i) => {
      const at = ['errors', i];
      if (!c.shape(e, at, 'error')) return;
      if (!Number.isInteger(e.code)) c.add('error', [...at, 'code'], 'text.errorCode', { code: String(e.code) });
      else if (codes.has(e.code)) c.add('error', [...at, 'code'], 'text.errorDuplicate', { code: e.code });
      else if (e.code >= -32768 && e.code <= -32000) c.add('warning', [...at, 'code'], 'text.errorReserved', { code: e.code });
      codes.add(e.code);
      c.string(e.message, [...at, 'message'], { required: true });
      c.string(e.description, [...at, 'description']);
    });
  },

  model(c, d, ctx) {
    if (!c.shape(d, [], 'model')) return;
    if (typeof d.name !== 'string' || !d.name) c.add('error', ['name'], 'text.required', { key: 'name' });
    else if (!IDENT.test(d.name)) c.add('error', ['name'], 'text.nameInvalid', { name: d.name });
    else if ((ctx.otherNames || []).includes(d.name)) c.add('error', ['name'], 'text.nameDuplicate', { name: d.name });
    c.string(d.description, ['description']);
    c.schema(d.schema, ['schema']);
  },
};

// ── Text → item ─────────────────────────────────────────────────────────────

const buildMessage = (m) => ({
  name: m.name,
  direction: m.direction,
  summary: m.summary ?? '',
  ...(m.description !== undefined && { description: m.description }),
  reply: m.direction === 'client' ? (m.reply ?? '') : '',
  payload: toNode(m.payload),
});

/** List items matched to the original ones by `key` keep the fields the text doesn't show, in their original order. */
const withExtras = (before, after, key) =>
  after.map((a) => {
    const b = (before || []).find((x) => key(x) === key(a));
    return b ? { ...b, ...a } : a;
  });
const byName = (x) => x.name;

const BUILD = {
  message: buildMessage,
  channel: (d, original) => ({ address: d.address, description: d.description ?? '', messages: withExtras(original?.messages, (d.messages || []).map(buildMessage), byName) }),
  endpoint: (d, original) => ({
    method: d.method,
    path: d.path,
    summary: d.summary ?? '',
    description: d.description ?? '',
    tags: d.tags ?? [],
    // An empty operationId means "generated", which is how the editor stores it when it was never set.
    ...(d.operationId || original?.operationId !== undefined ? { operationId: d.operationId ?? '' } : {}),
    auth: d.auth ?? true,
    parameters: withExtras(original?.parameters, (d.parameters || []).map((p) => ({
      name: p.name,
      in: p.in ?? 'query',
      required: p.in === 'path' ? true : !!p.required,
      description: p.description ?? '',
      schema: toNode(p.schema ?? { type: 'string' }),
    })), (p) => `${p.in}:${p.name}`),
    requestBody: d.requestBody
      ? { contentType: d.requestBody.contentType ?? 'application/json', required: d.requestBody.required ?? true, description: d.requestBody.description ?? '', schema: toNode(d.requestBody.schema) }
      : null,
    responses: withExtras(
      original?.responses,
      (d.responses || []).map((r) => ({ status: String(r.status), description: r.description ?? '', contentType: r.contentType ?? 'application/json', schema: r.schema ? toNode(r.schema) : null })),
      (r) => String(r.status),
    ),
  }),
  method: (d, original) => ({
    name: d.name,
    summary: d.summary ?? '',
    description: d.description ?? '',
    notification: !!d.notification,
    params: withExtras(original?.params, (d.params || []).map((p) => ({ name: p.name, required: p.required ?? true, description: p.description ?? '', schema: toNode(p.schema ?? { type: 'string' }) })), byName),
    result: d.result ? { name: d.result.name ?? 'result', description: d.result.description ?? '', schema: toNode(d.result.schema) } : null,
    errors: withExtras(original?.errors, (d.errors || []).map((e) => ({ code: e.code, message: e.message ?? '', description: e.description ?? '' })), (e) => e.code),
  }),
  model: (d) => ({ name: d.name, description: d.description ?? '', schema: toNode(d.schema) }),
};

const newId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Gives new list items (parameters, responses, messages…) an id, keeping the key order of existing ones. */
function withListIds(value) {
  if (Array.isArray(value)) return value.map((v) => (isObj(v) ? (v.id ? withListIds(v) : { id: newId(), ...withListIds(v) }) : v));
  if (isObj(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'enum' || k === 'tags' ? v : withListIds(v)]));
  return value;
}

/**
 * Parses and checks the text of an item, written in context.format ('json', the default, or 'yaml').
 * context, by kind:
 *   endpoint: { models, otherEndpoints: [{ method, path }] }
 *   method:   { models, otherNames }
 *   channel:  { models, otherAddresses, otherMessageNames }
 *   message:  { models, siblings (other messages of the channel), otherNames (other message names in the protocol) }
 *   model:    { models (the other models), otherNames }
 * Returns { item, issues }; `item` is null when there are errors. Existing parts keep their editor ids.
 * Issues: { level, code, params, path, line, offset }; codes are `text.*` message keys of the web UI.
 */
export function parseItemText(kind, text, { original, models = [], format = 'json', ...context } = {}) {
  const read = readText(text, format);
  if (read.error) return { item: null, issues: [read.error] };
  const { data } = read;

  // A model may refer to itself (trees, linked lists) under its new name.
  const known = kind === 'model' && isObj(data) && typeof data.name === 'string' ? [...models, { name: data.name }] : models;
  const c = createChecker(known);
  CHECKS[kind](c, data, context);
  const { issues } = c;

  // Line of each issue, from the closest path that appears in the text.
  const offsets = read.offsets();
  for (const issue of issues) {
    let p = [...issue.path];
    while (p.length && !offsets.has(p.join('.'))) p = p.slice(0, -1);
    issue.offset = offsets.get(p.join('.')) ?? 0;
    issue.line = lineAt(text, issue.offset);
  }
  issues.sort((a, b) => (a.level === b.level ? a.line - b.line : a.level === 'error' ? -1 : 1));

  if (issues.some((i) => i.level === 'error')) return { item: null, issues };
  const built = { ...original, ...BUILD[kind](data, original) };
  return { item: withListIds(preserveIds(original, built)), issues };
}
