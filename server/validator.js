import { english } from '../shared/messages.js';
import { ENVELOPES, wireSettings } from '../shared/wire.js';
import { walkSchema } from './generators/schema.js';
import { HTTP_METHODS, normalizePath, pathTemplateParams } from './generators/openapi.js';

const IDENT = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const STATUS = /^([1-5]\d\d|[1-5]XX|default)$/;

/**
 * Returns a list of { level: 'error' | 'warning', location, message, code, params }.
 * `message` is English; `code` + `params` let the UI show it in the user's language.
 * Errors block a GitHub commit; warnings are informational.
 */
export function validateProtocol(protocol) {
  const issues = [];
  const add = (level, location, code, params = {}) => issues.push({ level, location, message: english(`issue.${code}`, params), code, params });
  const spec = protocol.spec || {};

  if (!protocol.name?.trim()) add('error', 'Info', 'name.required');
  if (!protocol.version?.trim()) add('warning', 'Info', 'version.empty');

  const modelNames = new Set();
  for (const m of spec.models || []) {
    const loc = `Model ${m.name || '(unnamed)'}`;
    if (!IDENT.test(m.name || '')) add('error', loc, 'model.invalidName');
    else if (modelNames.has(m.name)) add('error', loc, 'model.duplicate');
    modelNames.add(m.name);
  }

  const checkSchema = (node, loc) => {
    walkSchema(node, (n, path) => {
      const where = path.length ? `${loc} › ${path.join('.')}` : loc;
      if (n.type === 'ref' && !n.ref) add('error', where, 'ref.empty');
      else if (n.type === 'ref' && !modelNames.has(n.ref)) add('error', where, 'ref.unknown', { name: n.ref });
      if (n.type === 'object') {
        const seen = new Set();
        for (const p of n.properties || []) {
          if (!p.name) add('error', where, 'field.unnamed');
          else if (seen.has(p.name)) add('error', where, 'field.duplicate', { name: p.name });
          seen.add(p.name);
        }
      }
    });
  };
  for (const m of spec.models || []) checkSchema(m.schema, `Model ${m.name}`);

  for (const s of spec.servers || []) {
    if (!s.url) add('warning', 'Servers', 'server.noUrl');
    else if (protocol.type === 'websocket' && !/^wss?:\/\//.test(s.url)) add('warning', 'Servers', 'server.wsScheme', { url: s.url });
    else if (protocol.type !== 'websocket' && !/^https?:\/\//.test(s.url) && !s.url.startsWith('/')) add('warning', 'Servers', 'server.httpScheme', { url: s.url });
  }

  if (protocol.type === 'rest') validateRest(spec, add, checkSchema);
  if (protocol.type === 'jsonrpc') validateJsonRpc(spec, add, checkSchema);
  if (protocol.type === 'websocket') validateWebSocket(spec, add, checkSchema);
  return issues;
}

function validateRest(spec, add, checkSchema) {
  if (spec.auth?.type === 'apiKey' && !spec.auth.name) add('error', 'Auth', 'auth.apiKeyName');
  if (!spec.endpoints?.length) add('warning', 'Endpoints', 'endpoints.none');

  const seen = new Set();
  for (const ep of spec.endpoints || []) {
    const path = normalizePath(ep.path);
    const loc = `${ep.method} ${path || '(no path)'}`;
    if (!HTTP_METHODS.includes(ep.method)) add('error', loc, 'endpoint.method', { method: ep.method });
    if (!path.startsWith('/')) add('error', loc, 'endpoint.pathSlash');
    const key = `${ep.method} ${path.replace(/\{[^}]+\}/g, '{}')}`;
    if (seen.has(key)) add('error', loc, 'endpoint.duplicate');
    seen.add(key);

    const templateParams = pathTemplateParams(path);
    const params = ep.parameters || [];
    const paramKeys = new Set();
    for (const p of params) {
      if (!p.name) {
        add('error', loc, 'param.unnamed');
        continue;
      }
      const k = `${p.in}:${p.name}`;
      if (paramKeys.has(k)) add('error', loc, 'param.duplicate', { in: p.in, name: p.name });
      paramKeys.add(k);
      if (p.in === 'path' && !templateParams.includes(p.name)) add('error', loc, 'param.notInPath', { name: p.name });
      checkSchema(p.schema, `${loc} › param ${p.name}`);
    }
    for (const t of templateParams) {
      if (!params.some((p) => p.in === 'path' && p.name === t)) add('error', loc, 'path.missingParam', { name: t });
    }

    if (ep.requestBody) {
      if (['GET', 'HEAD', 'DELETE'].includes(ep.method)) add('warning', loc, 'body.unusualMethod', { method: ep.method });
      checkSchema(ep.requestBody.schema, `${loc} › request body`);
    }

    if (!ep.responses?.length) add('warning', loc, 'responses.none');
    const statuses = new Set();
    for (const r of ep.responses || []) {
      const status = String(r.status || '');
      if (!STATUS.test(status)) add('error', loc, 'response.invalidStatus', { status });
      if (statuses.has(status)) add('error', loc, 'response.duplicate', { status });
      statuses.add(status);
      if (status === '204' && r.schema) add('warning', loc, 'response.noContent');
      checkSchema(r.schema, `${loc} › response ${status}`);
    }
  }
}

function validateJsonRpc(spec, add, checkSchema) {
  if (!spec.methods?.length) add('warning', 'Methods', 'methods.none');
  const names = new Set();
  for (const m of spec.methods || []) {
    const loc = `Method ${m.name || '(unnamed)'}`;
    if (!m.name) add('error', loc, 'method.nameRequired');
    else if (/^rpc\./.test(m.name)) add('error', loc, 'method.reserved');
    else if (names.has(m.name)) add('error', loc, 'method.duplicate');
    names.add(m.name);

    const paramNames = new Set();
    let sawOptional = false;
    for (const p of m.params || []) {
      if (!p.name) add('error', loc, 'rpcParam.unnamed');
      else if (paramNames.has(p.name)) add('error', loc, 'rpcParam.duplicate', { name: p.name });
      paramNames.add(p.name);
      if (spec.paramStructure === 'by-position' && p.required && sawOptional) {
        add('warning', loc, 'rpcParam.order', { name: p.name });
      }
      if (!p.required) sawOptional = true;
      checkSchema(p.schema, `${loc} › param ${p.name}`);
    }

    if (m.notification && m.result) add('warning', loc, 'method.notificationResult');
    if (!m.notification && !m.result) add('warning', loc, 'method.noResult');
    if (!m.notification && m.result) checkSchema(m.result.schema, `${loc} › result`);

    const codes = new Set();
    for (const e of m.errors || []) {
      if (!Number.isInteger(Number(e.code)) || e.code === '' || e.code === null) add('error', loc, 'error.codeInteger', { code: e.code });
      else if (codes.has(Number(e.code))) add('error', loc, 'error.duplicate', { code: e.code });
      else if (Number(e.code) >= -32768 && Number(e.code) <= -32000) add('warning', loc, 'error.reserved', { code: e.code });
      codes.add(Number(e.code));
      if (!e.message) add('error', loc, 'error.message', { code: e.code });
    }
  }
}

function validateWebSocket(spec, add, checkSchema) {
  if (!spec.channels?.length) add('warning', 'Channels', 'channels.none');
  const wire = wireSettings(spec);
  if (!ENVELOPES[wire.envelope]) add('error', 'Wire format', 'wire.envelope', { envelope: wire.envelope });
  if (wire.envelope !== 'none' && !/^[A-Za-z_$][\w$]*$/.test(wire.typeField || '')) add('error', 'Wire format', 'wire.typeField');
  if (wire.envelope === 'typed' && (!wire.dataField || wire.dataField === wire.typeField)) add('error', 'Wire format', 'wire.dataField');
  const addresses = new Set();
  const messageNames = new Set();
  for (const ch of spec.channels || []) {
    const loc = `Channel ${ch.address || '(no address)'}`;
    if (!ch.address) add('error', loc, 'channel.addressRequired');
    else if (addresses.has(ch.address)) add('error', loc, 'channel.duplicate');
    addresses.add(ch.address);
    if (!ch.messages?.length) add('warning', loc, 'channel.noMessages');

    for (const m of ch.messages || []) {
      const mloc = `${loc} › ${m.name || '(unnamed message)'}`;
      if (!IDENT.test(m.name || '')) add('error', mloc, 'message.invalidName');
      else if (messageNames.has(m.name)) add('error', mloc, 'message.duplicate');
      messageNames.add(m.name);
      if (!['client', 'server'].includes(m.direction)) add('error', mloc, 'message.direction');
      if (m.reply) {
        const target = (ch.messages || []).find((r) => r.name === m.reply);
        if (m.direction !== 'client') add('warning', mloc, 'message.replyServerOnly');
        else if (!target) add('error', mloc, 'message.replyMissing', { name: m.reply });
        else if (target.direction !== 'server') add('error', mloc, 'message.replyDirection', { name: m.reply });
      }
      checkSchema(m.payload, `${mloc} › payload`);
      if (wire.envelope === 'flat' && m.payload?.type === 'object' && (m.payload.properties || []).some((p) => p.name === wire.typeField)) {
        add('error', mloc, 'message.envelopeCollision', { field: wire.typeField });
      }
    }
    if (wire.envelope === 'none') {
      for (const dir of ['client', 'server']) {
        const same = (ch.messages || []).filter((m) => m.direction === dir);
        if (same.length > 1) add('warning', loc, dir === 'client' ? 'channel.ambiguousClient' : 'channel.ambiguousServer', { n: same.length });
      }
    }
  }
}
