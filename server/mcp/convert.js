// Translates between the editor's schema nodes and plain JSON Schema, so MCP
// clients can read and write payload schemas in a format they already know.
import { REF_BASE, fromNode, preserveIds, toNode } from '../../shared/schema.js';
import { newId } from '../model.js';

export { REF_BASE, fromNode, preserveIds, toNode };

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
