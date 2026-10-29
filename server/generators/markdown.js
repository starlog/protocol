import { sampleValue, wireSettings, wrapEnvelope } from '../../shared/wire.js';
import { flattenFields, typeLabel } from './schema.js';
import { normalizePath } from './openapi.js';

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

function table(headers, rows) {
  if (!rows.length) return '';
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
    '',
  ].join('\n');
}

function schemaBlock(title, node) {
  if (!node) return '';
  const fields = flattenFields(node);
  const out = [`**${title}:** \`${typeLabel(node)}\``, ''];
  if (fields.length) {
    out.push(table(['Field', 'Type', 'Required', 'Description'], fields.map((f) => [`\`${f.name}\``, `\`${f.type}\``, f.required ? 'yes' : '', f.description])));
  }
  return out.join('\n');
}

function modelsSection(models) {
  if (!models?.length) return [];
  const out = ['## Models', ''];
  for (const m of models) {
    out.push(`### ${m.name}`, '');
    if (m.description) out.push(m.description, '');
    const fields = flattenFields(m.schema);
    if (fields.length) {
      out.push(table(['Field', 'Type', 'Required', 'Description'], fields.map((f) => [`\`${f.name}\``, `\`${f.type}\``, f.required ? 'yes' : '', f.description])));
    } else {
      out.push(`Type: \`${typeLabel(m.schema)}\``, '');
    }
  }
  return out;
}

function restSections(spec) {
  const out = [];
  if (spec.auth?.type && spec.auth.type !== 'none') out.push(`**Authentication:** ${spec.auth.type}${spec.auth.type === 'apiKey' ? ` (\`${spec.auth.name || 'X-API-Key'}\` in ${spec.auth.in || 'header'})` : ''}`, '');
  out.push('## Endpoints', '');
  out.push(table(['Method', 'Path', 'Summary'], (spec.endpoints || []).map((e) => [`\`${e.method}\``, `\`${normalizePath(e.path)}\``, e.summary || ''])));
  for (const e of spec.endpoints || []) {
    out.push(`### \`${e.method} ${normalizePath(e.path)}\``, '');
    if (e.summary) out.push(`_${e.summary}_`, '');
    if (e.description) out.push(e.description, '');
    if (spec.auth?.type !== 'none' && e.auth === false) out.push('No authentication required.', '');
    const params = (e.parameters || []).filter((p) => p.name);
    if (params.length) {
      out.push('**Parameters**', '');
      out.push(table(['Name', 'In', 'Type', 'Required', 'Description'], params.map((p) => [`\`${p.name}\``, p.in, `\`${typeLabel(p.schema)}\``, p.in === 'path' || p.required ? 'yes' : '', p.description])));
    }
    if (e.requestBody) out.push(schemaBlock(`Request body (${e.requestBody.contentType || 'application/json'})`, e.requestBody.schema));
    for (const r of e.responses || []) {
      out.push(r.schema ? schemaBlock(`Response ${r.status} ${r.description || ''}`.trim(), r.schema) : `**Response ${r.status}** ${r.description || ''}\n`);
    }
  }
  return out;
}

function jsonRpcSections(spec) {
  const out = ['## Methods', ''];
  out.push(table(['Method', 'Kind', 'Summary'], (spec.methods || []).map((m) => [`\`${m.name}\``, m.notification ? 'notification' : 'request', m.summary || ''])));
  for (const m of spec.methods || []) {
    out.push(`### \`${m.name}\``, '');
    if (m.summary) out.push(`_${m.summary}_`, '');
    if (m.description) out.push(m.description, '');
    const params = (m.params || []).filter((p) => p.name);
    if (params.length) {
      out.push(`**Params** (${spec.paramStructure || 'by-name'})`, '');
      out.push(table(['#', 'Name', 'Type', 'Required', 'Description'], params.map((p, i) => [i, `\`${p.name}\``, `\`${typeLabel(p.schema)}\``, p.required ? 'yes' : '', p.description])));
    }
    if (m.notification) out.push('Notification — no response is sent.', '');
    else if (m.result) out.push(schemaBlock(`Result \`${m.result.name || 'result'}\``, m.result.schema));
    const errors = (m.errors || []).filter((e) => e.message);
    if (errors.length) {
      out.push('**Errors**', '');
      out.push(table(['Code', 'Message', 'Description'], errors.map((e) => [e.code, e.message, e.description])));
    }
  }
  return out;
}

function wireSection(spec) {
  const wire = wireSettings(spec);
  const first = (spec.channels || []).flatMap((c) => c.messages || [])[0];
  const out = ['## Wire format', '', 'Messages are UTF-8 JSON in WebSocket text frames (opcode `0x1`, RFC 6455). Client → server frames are masked; server → client frames are not.', ''];
  if (wire.envelope === 'typed') out.push(`Every message is wrapped as \`{ "${wire.typeField}": "<message name>", "${wire.dataField}": <payload> }\`.`, '');
  if (wire.envelope === 'flat') out.push(`Every message is the payload object with an added \`"${wire.typeField}": "<message name>"\` field.`, '');
  if (wire.envelope === 'none') out.push('Messages are sent without an envelope; the payload is the whole frame.', '');
  if (first) out.push('Example:', '', '```json', JSON.stringify(wrapEnvelope(first.name, sampleValue(first.payload, spec.models, first.name), wire)), '```', '');
  return out;
}

function webSocketSections(spec) {
  const out = [...wireSection(spec), '## Channels', ''];
  for (const ch of spec.channels || []) {
    out.push(`### \`${ch.address}\``, '');
    if (ch.description) out.push(ch.description, '');
    out.push(table(['Message', 'Direction', 'Reply', 'Summary'], (ch.messages || []).map((m) => [`\`${m.name}\``, m.direction === 'client' ? 'client → server' : 'server → client', m.reply ? `\`${m.reply}\`` : '', m.summary || ''])));
    for (const m of ch.messages || []) {
      out.push(`#### \`${m.name}\``, '');
      if (m.description) out.push(m.description, '');
      out.push(schemaBlock('Payload', m.payload));
    }
  }
  return out;
}

const KIND = { rest: 'REST API', jsonrpc: 'JSON-RPC 2.0', websocket: 'WebSocket' };

export function toMarkdown(protocol) {
  const spec = protocol.spec || {};
  const out = [`# ${protocol.name}`, '', `${KIND[protocol.type]} · version \`${protocol.version || '1.0.0'}\``, ''];
  if (protocol.description) out.push(protocol.description, '');
  const servers = (spec.servers || []).filter((s) => s.url);
  if (servers.length) {
    out.push('## Servers', '');
    out.push(table(['URL', 'Description'], servers.map((s) => [s.url, s.description])));
  }
  if (protocol.type === 'rest') out.push(...restSections(spec));
  if (protocol.type === 'jsonrpc') out.push(...jsonRpcSections(spec));
  if (protocol.type === 'websocket') out.push(...webSocketSections(spec));
  out.push(...modelsSection(spec.models));
  out.push('---', '', '_Generated by Protocol Designer._', '');
  return out.join('\n');
}
