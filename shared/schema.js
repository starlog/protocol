// Schema helpers shared by the server and the web UI: the editor's schema nodes ⇄ JSON Schema,
// human-readable summaries, and checks for JSON Schema written by hand.

export function parseExample(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Example value of a node; for strings, text like "64250.50" stays a string rather than becoming a number. */
function exampleFor(node) {
  const parsed = parseExample(node.example);
  if (node.type === 'string' && parsed !== undefined && typeof parsed !== 'string') return node.example;
  return parsed;
}

function withMeta(out, node) {
  if (node.description) out.description = node.description;
  const example = exampleFor(node);
  if (example !== undefined) out.examples = [example];
  return out;
}

export function toJsonSchema(node, refBase) {
  if (!node || !node.type || node.type === 'any') return withMeta({}, node || {});

  if (node.type === 'ref') {
    const target = { $ref: refBase + node.ref };
    if (node.nullable) return withMeta({ anyOf: [target, { type: 'null' }] }, node);
    return withMeta(target, node);
  }

  const out = { type: node.nullable ? [node.type, 'null'] : node.type };

  if (node.type === 'object') {
    const props = (node.properties || []).filter((p) => p.name);
    out.properties = {};
    for (const p of props) out.properties[p.name] = toJsonSchema(p.schema, refBase);
    const required = props.filter((p) => p.required).map((p) => p.name);
    if (required.length) out.required = required;
  } else if (node.type === 'array') {
    out.items = toJsonSchema(node.items, refBase);
  } else {
    if (node.format) out.format = node.format;
    if (Array.isArray(node.enum) && node.enum.length) {
      out.enum = node.type === 'string' ? node.enum : node.enum.map((v) => parseExample(v));
    }
  }
  return withMeta(out, node);
}

export function modelsToSchemas(models, refBase) {
  const schemas = {};
  for (const m of models || []) {
    if (!m.name) continue;
    const schema = toJsonSchema(m.schema, refBase);
    schemas[m.name] = m.description && !schema.description ? { description: m.description, ...schema } : schema;
  }
  return schemas;
}

/** Calls visit(node, path) for every node in the tree. */
export function walkSchema(node, visit, path = []) {
  if (!node) return;
  visit(node, path);
  if (node.type === 'object') {
    for (const p of node.properties || []) walkSchema(p.schema, visit, [...path, p.name || '?']);
  } else if (node.type === 'array') {
    walkSchema(node.items, visit, [...path, '[]']);
  }
}

/** Short type label such as `string(uuid)`, `Item[]` or `object`. */
export function typeLabel(node) {
  if (!node || !node.type) return 'any';
  let label;
  switch (node.type) {
    case 'ref':
      label = node.ref || '?';
      break;
    case 'array':
      label = `${typeLabel(node.items)}[]`;
      break;
    default:
      label = node.format ? `${node.type}(${node.format})` : node.type;
      if (node.enum?.length) label += ` enum: ${node.enum.join(' | ')}`;
  }
  return node.nullable ? `${label} | null` : label;
}

/** Flattens nested object fields into rows with dotted names, for docs tables. */
export function flattenFields(node, prefix = '') {
  const rows = [];
  let target = node;
  let base = prefix;
  if (target?.type === 'array' && target.items?.type === 'object') {
    target = target.items;
    base = prefix ? `${prefix}[]` : '[]';
  }
  if (target?.type !== 'object') return rows;
  for (const p of target.properties || []) {
    if (!p.name) continue;
    const name = base ? `${base}.${p.name}` : p.name;
    rows.push({ name, type: typeLabel(p.schema), required: !!p.required, description: p.schema?.description || '' });
    rows.push(...flattenFields(p.schema, name));
  }
  return rows;
}

/** Formats offered for each primitive type. */
export const SCHEMA_FORMATS = {
  string: ['date-time', 'date', 'time', 'email', 'uri', 'uuid', 'hostname', 'ipv4', 'ipv6', 'byte', 'binary', 'password'],
  integer: ['int32', 'int64'],
  number: ['float', 'double'],
};

// ── JSON Schema → editor nodes ──────────────────────────────────────────────

export const REF_BASE = '#/components/schemas/';

const PRIMITIVES = ['string', 'number', 'integer', 'boolean', 'object', 'array'];

const newId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const refName = (ref) => String(ref).replace(/^#\/(components\/schemas|definitions|\$defs)\//, '');
const exampleText = (v) => (typeof v === 'string' ? v : JSON.stringify(v));

/** True when the value already uses the editor's node format. */
function isNode(s) {
  return Array.isArray(s.properties) || s.type === 'ref' || s.type === 'any' || typeof s.ref === 'string';
}

/** Gives every object property of a native node an id. */
function withIds(node) {
  if (!node || typeof node !== 'object') return node;
  const out = { ...node };
  if (Array.isArray(out.properties)) {
    out.properties = out.properties.map((p) => ({ id: p.id || newId(), name: p.name, required: !!p.required, schema: withIds(p.schema || { type: 'string' }) }));
  }
  if (out.items) out.items = withIds(out.items);
  return out;
}

function meta(node, s) {
  if (s.description) node.description = s.description;
  const example = Array.isArray(s.examples) && s.examples.length ? s.examples[0] : s.example;
  if (example !== undefined) node.example = exampleText(example);
  return node;
}

function fromJsonSchema(s) {
  if (s === true || !s || typeof s !== 'object') return { type: 'any' };

  if (s.$ref) return meta({ type: 'ref', ref: refName(s.$ref) }, s);

  // `anyOf: [X, {type: null}]` is how nullable references are written.
  const union = s.anyOf || s.oneOf;
  if (Array.isArray(union)) {
    const nonNull = union.filter((u) => u?.type !== 'null');
    if (nonNull.length === 1 && nonNull.length < union.length) {
      return meta({ ...fromJsonSchema(nonNull[0]), nullable: true }, s);
    }
    return meta({ type: 'any' }, s);
  }

  let type = s.type;
  let nullable = !!s.nullable;
  if (Array.isArray(type)) {
    nullable = nullable || type.includes('null');
    type = type.find((t) => t !== 'null');
  }
  if (!type) type = s.properties ? 'object' : s.items ? 'array' : undefined;
  if (!PRIMITIVES.includes(type)) return meta({ type: 'any', ...(nullable && { nullable }) }, s);

  const node = { type };
  if (nullable) node.nullable = true;
  if (type === 'object') {
    const required = new Set(s.required || []);
    node.properties = Object.entries(s.properties || {}).map(([name, schema]) => ({ id: newId(), name, required: required.has(name), schema: fromJsonSchema(schema) }));
  } else if (type === 'array') {
    node.items = fromJsonSchema(s.items);
  } else {
    if (s.format) node.format = s.format;
    if (Array.isArray(s.enum) && s.enum.length) node.enum = s.enum.filter((v) => v !== null).map(String);
  }
  return meta(node, s);
}

/** Accepts JSON Schema (or the editor's own node format) and returns an editor node. */
export function toNode(schema) {
  if (schema === null || schema === undefined) return schema ?? null;
  if (typeof schema === 'string') return { type: 'ref', ref: refName(schema) };
  return isNode(schema) ? withIds(schema) : fromJsonSchema(schema);
}

/** Editor node → JSON Schema, with `$ref: "#/components/schemas/<Model>"`. */
export function fromNode(node) {
  return node ? toJsonSchema(node, REF_BASE) : null;
}

// ── Checks for JSON Schema written by hand ──────────────────────────────────

const JSON_TYPES = [...PRIMITIVES, 'null'];
// Keywords the editor keeps; anything else would be dropped when the schema is converted.
const KEPT = new Set(['type', 'nullable', 'properties', 'required', 'items', 'format', 'enum', 'description', 'examples', 'example', '$ref', 'anyOf', 'oneOf']);

/**
 * Checks a JSON Schema before it is turned into editor nodes.
 * Returns [{ level: 'error' | 'warning', path: ['payload', 'properties', 'token'], code, params }];
 * `code` is a `text.*` message key of the web UI. Errors mean the schema can't be stored as written.
 */
export function checkJsonSchema(schema, { models = [], path = [] } = {}) {
  const issues = [];
  const modelNames = new Set(models.map((m) => m.name).filter(Boolean));
  const add = (level, at, code, params = {}) => issues.push({ level, path: at, code, params });
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

  const visit = (s, at) => {
    if (s === true || (isObj(s) && !Object.keys(s).length)) return; // any value
    if (!isObj(s)) return add('error', at, 'text.schemaNotObject');
    for (const k of Object.keys(s)) if (!KEPT.has(k)) add('warning', [...at, k], 'text.keywordDropped', { keyword: k });
    if (s.description !== undefined && typeof s.description !== 'string') add('error', [...at, 'description'], 'text.mustBeString', { key: 'description' });

    if (s.$ref !== undefined) {
      if (typeof s.$ref !== 'string' || !refName(s.$ref)) return add('error', [...at, '$ref'], 'text.refInvalid');
      if (!modelNames.has(refName(s.$ref))) add('error', [...at, '$ref'], 'text.refUnknown', { name: refName(s.$ref) });
      return;
    }

    const union = s.anyOf ?? s.oneOf;
    if (union !== undefined) {
      const key = s.anyOf !== undefined ? 'anyOf' : 'oneOf';
      if (!Array.isArray(union)) return add('error', [...at, key], 'text.mustBeArray', { key });
      const nonNull = union.filter((u) => u?.type !== 'null');
      if (nonNull.length !== 1 || nonNull.length === union.length) return add('warning', [...at, key], 'text.unionAny', { key });
      return visit(nonNull[0], [...at, key, union.indexOf(nonNull[0])]);
    }

    let type = s.type;
    if (Array.isArray(type)) {
      const bad = type.find((t) => !JSON_TYPES.includes(t));
      if (bad !== undefined) return add('error', [...at, 'type'], 'text.typeUnknown', { type: String(bad) });
      const nonNull = type.filter((t) => t !== 'null');
      if (nonNull.length > 1) return add('error', [...at, 'type'], 'text.typeMany', { types: nonNull.join(', ') });
      type = nonNull[0];
    } else if (type !== undefined && !PRIMITIVES.includes(type)) {
      return add('error', [...at, 'type'], 'text.typeUnknown', { type: String(type) });
    }
    if (!type) type = s.properties ? 'object' : s.items ? 'array' : undefined;

    if (s.format !== undefined && typeof s.format !== 'string') add('error', [...at, 'format'], 'text.mustBeString', { key: 'format' });
    if (s.enum !== undefined) {
      if (!Array.isArray(s.enum)) add('error', [...at, 'enum'], 'text.mustBeArray', { key: 'enum' });
      else if (type === 'object' || type === 'array') add('warning', [...at, 'enum'], 'text.keywordDropped', { keyword: 'enum' });
    }
    if (s.examples !== undefined && !Array.isArray(s.examples)) add('error', [...at, 'examples'], 'text.mustBeArray', { key: 'examples' });

    if (type === 'object') {
      if (s.properties !== undefined && !isObj(s.properties)) return add('error', [...at, 'properties'], 'text.mustBeObject', { key: 'properties' });
      const props = s.properties || {};
      if (s.required !== undefined) {
        if (!Array.isArray(s.required) || s.required.some((r) => typeof r !== 'string')) add('error', [...at, 'required'], 'text.requiredList');
        else for (const r of s.required) if (!(r in props)) add('error', [...at, 'required'], 'text.requiredUnknown', { name: r });
      }
      for (const [name, child] of Object.entries(props)) {
        if (!name.trim()) add('error', [...at, 'properties'], 'text.fieldUnnamed');
        visit(child, [...at, 'properties', name]);
      }
    } else if (type === 'array') {
      if (s.items !== undefined) {
        if (Array.isArray(s.items)) add('error', [...at, 'items'], 'text.mustBeObject', { key: 'items' });
        else visit(s.items, [...at, 'items']);
      }
    } else if (type === undefined && Object.keys(s).some((k) => !['description', 'examples', 'example'].includes(k))) {
      add('warning', at, 'text.noType');
    }
  };

  visit(schema, path);
  return issues;
}

// ── Stable ids across edits ─────────────────────────────────────────────────

/** Natural key of a list item, used to recognise the same item across edits. */
function itemKey(item) {
  if (!item || typeof item !== 'object') return undefined;
  if (item.method && item.path !== undefined) return `${item.method} ${item.path}`;
  if (item.address !== undefined) return `address:${item.address}`;
  if (item.name !== undefined) return item.in ? `${item.in}:${item.name}` : `name:${item.name}`;
  if (item.status !== undefined) return `status:${item.status}`;
  if (item.code !== undefined) return `code:${item.code}`;
  if (item.url !== undefined) return `url:${item.url}`;
  return undefined;
}

/**
 * Copies editor ids from `before` onto matching items of `after`, so re-sending a schema
 * or list (through MCP or the text editor) doesn't churn ids, which would show up as noise in design.json diffs.
 */
export function preserveIds(before, after) {
  if (Array.isArray(after)) {
    if (!Array.isArray(before)) return after;
    const old = new Map(before.filter((b) => b?.id).map((b) => [itemKey(b), b]));
    return after.map((item) => {
      const match = old.get(itemKey(item));
      // The id keeps its place (first) so the stored JSON doesn't change key order.
      return match && item && typeof item === 'object' ? { id: match.id, ...preserveIds(match, item), id: match.id } : item;
    });
  }
  if (after && typeof after === 'object' && before && typeof before === 'object' && !Array.isArray(before)) {
    const out = {};
    for (const [k, v] of Object.entries(after)) out[k] = preserveIds(before[k], v);
    return out;
  }
  return after;
}
