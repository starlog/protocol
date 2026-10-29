// Translates between the editor's schema nodes and plain JSON Schema, so MCP
// clients can read and write payload schemas in a format they already know.
import { newId } from '../model.js';
import { toJsonSchema } from '../generators/schema.js';

export const REF_BASE = '#/components/schemas/';

const PRIMITIVES = ['string', 'number', 'integer', 'boolean', 'object', 'array'];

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

/**
 * Applies `fn` to every schema slot of a spec (models, params, bodies, results, payloads)
 * and returns a new spec. Used to convert whole specs in either direction.
 */
export function mapSchemas(type, spec, fn) {
  const s = structuredClone(spec);
  const field = (f) => ({ ...f, schema: fn(f.schema) });
  s.models = (s.models || []).map((m) => ({ ...m, schema: fn(m.schema) }));
  if (type === 'rest') {
    s.endpoints = (s.endpoints || []).map((e) => ({
      ...e,
      parameters: (e.parameters || []).map(field),
      requestBody: e.requestBody ? { ...e.requestBody, schema: fn(e.requestBody.schema) } : null,
      responses: (e.responses || []).map((r) => ({ ...r, schema: r.schema ? fn(r.schema) : null })),
    }));
  }
  if (type === 'jsonrpc') {
    s.methods = (s.methods || []).map((m) => ({
      ...m,
      params: (m.params || []).map(field),
      result: m.result ? { ...m.result, schema: fn(m.result.schema) } : null,
    }));
  }
  if (type === 'websocket') {
    s.channels = (s.channels || []).map((c) => ({ ...c, messages: (c.messages || []).map((m) => ({ ...m, payload: fn(m.payload) })) }));
  }
  return s;
}

/**
 * Removes editor-only `id` fields from list items for compact, readable output.
 * Only array elements carry editor ids; an `id` key elsewhere (e.g. a JSON Schema property) is data.
 */
export function stripIds(value, inList = false) {
  if (Array.isArray(value)) return value.map((v) => stripIds(v, true));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!(inList && k === 'id')) out[k] = stripIds(v);
    return out;
  }
  return value;
}

/** Ensures every list item in a spec has an id (the GUI uses them as keys). */
export function ensureIds(value) {
  if (Array.isArray(value)) return value.map((v) => (v && typeof v === 'object' && !Array.isArray(v) ? { id: v.id || newId(), ...ensureIds(v) } : ensureIds(v)));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = k === 'enum' || k === 'tags' ? v : ensureIds(v);
    return out;
  }
  return value;
}

/** Spec as MCP clients see it: JSON Schema payloads, no editor ids. */
export const specForClient = (type, spec) => stripIds(mapSchemas(type, spec, fromNode));

/** Spec from an MCP client: JSON Schema (or nodes) in, editor nodes with ids out. */
export const specFromClient = (type, spec) => ensureIds(mapSchemas(type, spec, toNode));

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URI = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;

/** JSON Schema inferred from a sample value (all object keys are treated as required). */
export function inferJsonSchema(value) {
  if (value === null) return { type: ['string', 'null'] };
  if (Array.isArray(value)) return { type: 'array', items: value.length ? inferJsonSchema(value[0]) : {} };
  switch (typeof value) {
    case 'object': {
      const keys = Object.keys(value);
      return {
        type: 'object',
        properties: Object.fromEntries(keys.map((k) => [k, inferJsonSchema(value[k])])),
        ...(keys.length && { required: keys }),
      };
    }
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

/** Rewrites every reference to model `from` so it points at `to`. */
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
 * or list through MCP doesn't churn ids (which would show up as noise in design.json diffs).
 */
export function preserveIds(before, after) {
  if (Array.isArray(after)) {
    if (!Array.isArray(before)) return after;
    const old = new Map(before.filter((b) => b?.id).map((b) => [itemKey(b), b]));
    return after.map((item) => {
      const match = old.get(itemKey(item));
      return match && item && typeof item === 'object' ? { ...preserveIds(match, item), id: match.id } : item;
    });
  }
  if (after && typeof after === 'object' && before && typeof before === 'object' && !Array.isArray(before)) {
    const out = {};
    for (const [k, v] of Object.entries(after)) out[k] = preserveIds(before[k], v);
    return out;
  }
  return after;
}
