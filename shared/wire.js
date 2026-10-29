// WebSocket wire format (RFC 6455): sample payloads, envelopes, frame encoding and the
// HTTP upgrade handshake. Pure ESM without dependencies, shared by the web UI and the MCP server.

import { english } from './messages.js';

const utf8 = new TextEncoder();

export const OPCODES = {
  0x0: 'continuation',
  0x1: 'text',
  0x2: 'binary',
  0x8: 'close',
  0x9: 'ping',
  0xa: 'pong',
};

export const DEFAULT_WIRE = { envelope: 'typed', typeField: 'type', dataField: 'data' };

export const ENVELOPES = {
  typed: 'Typed envelope — { "<type>": name, "<data>": payload }',
  flat: 'Flat — { "<type>": name, ...payload fields }',
  none: 'None — payload only (one message type per channel direction)',
};

export const wireSettings = (spec) => ({ ...DEFAULT_WIRE, ...(spec?.wire || {}) });

/** FNV-1a, used to derive stable sample values and masking keys from names. */
export function hash32(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const hex = (n, width) => n.toString(16).padStart(width, '0');

function sampleUuid(seed) {
  const a = hash32(seed);
  const b = hash32(`${seed}:b`);
  const c = hash32(`${seed}:c`);
  const d = hash32(`${seed}:d`);
  return `${hex(a, 8)}-${hex(b >>> 16, 4)}-4${hex(b & 0xfff, 3)}-${hex(0x8000 | (c & 0x3fff), 4)}-${hex(c >>> 16, 4)}${hex(d, 8)}`;
}

function parseExample(node) {
  const raw = node.example;
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') return raw;
  try {
    const parsed = JSON.parse(raw);
    return node.type === 'string' && typeof parsed !== 'string' ? raw : parsed;
  } catch {
    return raw;
  }
}

function sampleString(node, name) {
  const key = name.toLowerCase();
  switch (node.format) {
    case 'uuid':
      return sampleUuid(name);
    case 'date-time':
      return '2026-10-28T09:30:00Z';
    case 'date':
      return '2026-10-28';
    case 'time':
      return '09:30:00';
    case 'email':
      return 'user@example.com';
    case 'uri':
      return 'https://example.com/resource';
    case 'hostname':
      return 'api.example.com';
    case 'ipv4':
      return '203.0.113.7';
    case 'ipv6':
      return '2001:db8::7';
    case 'byte':
      return 'SGVsbG8=';
    default:
  }
  if (key.includes('token')) return 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.sig';
  if (key === 'requestid') return `req-${hex(hash32(name) & 0xffff, 4)}`;
  if (key.endsWith('id')) return `${name.replace(/Id$/i, '').toLowerCase() || 'id'}_${hex(hash32(name) & 0xffffff, 6)}`;
  if (key.includes('currency')) return 'KRW';
  if (key.includes('symbol')) return 'BTC-KRW';
  if (key.includes('message') || key.includes('text') || key.includes('body')) return 'Hello';
  if (key.includes('reason')) return 'other';
  return name || 'text';
}

function sampleNumber(node, name, integer) {
  const key = name.toLowerCase();
  if (key === 'lat') return 37.4979;
  if (key === 'lng' || key === 'lon') return 127.0276;
  if (integer && (key === 'ts' || key.endsWith('ts'))) return 1793180400000;
  if (key.includes('pct') || key.includes('percent')) return integer ? 87 : 1.25;
  if (key.includes('sec')) return 120;
  return integer ? 42 : 12.5;
}

/** Deterministic sample value for a schema node, following model references. */
export function sampleValue(node, models = [], name = '', seen = new Set(), depth = 0) {
  if (!node) return null;
  const example = parseExample(node);
  if (example !== undefined) return example;
  if (node.enum?.length) {
    const v = node.enum[0];
    return node.type === 'integer' || node.type === 'number' ? Number(v) : v;
  }
  switch (node.type) {
    case 'ref': {
      const model = models.find((m) => m.name === node.ref);
      if (!model || seen.has(node.ref) || depth > 6) return {};
      return sampleValue(model.schema, models, name, new Set([...seen, node.ref]), depth + 1);
    }
    case 'object': {
      const out = {};
      for (const p of node.properties || []) if (p.name) out[p.name] = sampleValue(p.schema, models, p.name, seen, depth + 1);
      return out;
    }
    case 'array':
      return [sampleValue(node.items, models, name.replace(/s$/, ''), seen, depth + 1)];
    case 'string':
      return sampleString(node, name);
    case 'integer':
      return sampleNumber(node, name, true);
    case 'number':
      return sampleNumber(node, name, false);
    case 'boolean':
      return true;
    default:
      return null;
  }
}

/** Puts a message payload into the configured envelope. */
export function wrapEnvelope(messageName, payload, wire = DEFAULT_WIRE) {
  const w = { ...DEFAULT_WIRE, ...wire };
  if (w.envelope === 'none') return payload;
  if (w.envelope === 'flat' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    return { [w.typeField]: messageName, ...payload };
  }
  return { [w.typeField]: messageName, [w.dataField]: payload };
}

const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

/**
 * Compact JSON (as sent on the wire) plus the UTF-8 byte range of every member:
 * [{ path, start, valueStart, end, kind }]. `start` includes the key, `valueStart` the value only.
 */
export function serializeWithMap(value) {
  const parts = [];
  const spans = [];
  let offset = 0;
  const emit = (s) => {
    parts.push(s);
    offset += utf8.encode(s).length;
  };
  const walk = (v, path, start) => {
    const valueStart = offset;
    if (Array.isArray(v)) {
      emit('[');
      v.forEach((x, i) => {
        if (i) emit(',');
        walk(x, `${path}[${i}]`, offset);
      });
      emit(']');
    } else if (v && typeof v === 'object') {
      emit('{');
      Object.entries(v).forEach(([k, x], i) => {
        if (i) emit(',');
        const keyStart = offset;
        emit(JSON.stringify(k));
        emit(':');
        walk(x, path ? `${path}.${k}` : k, keyStart);
      });
      emit('}');
    } else {
      emit(JSON.stringify(v));
    }
    if (path) spans.push({ path, start, valueStart, end: offset, kind: kindOf(v) });
  };
  walk(value, '', 0);
  const text = parts.join('');
  return { text, bytes: utf8.encode(text), spans: spans.sort((a, b) => a.start - b.start || b.end - a.end) };
}

/** Stable 4-byte masking key for a message (real clients pick a random key per frame). */
export function maskingKeyFor(seed) {
  const h = hash32(seed);
  return [h >>> 24, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff];
}

/**
 * Encodes one WebSocket frame. Returns the bytes, the bit-level header fields
 * ({ name, startBit, bits, value, display, desc, segment }) and byte segments.
 */
export function encodeFrame(payload, { opcode = 0x1, fin = true, masked = false, maskKey = [0, 0, 0, 0], payloadKind } = {}) {
  const data = payload instanceof Uint8Array ? payload : utf8.encode(String(payload));
  const len = data.length;
  const lenCode = len <= 125 ? len : len <= 0xffff ? 126 : 127;
  const extBytes = lenCode === 126 ? 2 : lenCode === 127 ? 8 : 0;
  const headerLen = 2 + extBytes + (masked ? 4 : 0);
  const bytes = new Uint8Array(headerLen + len);

  bytes[0] = (fin ? 0x80 : 0) | (opcode & 0x0f);
  bytes[1] = (masked ? 0x80 : 0) | lenCode;
  let pos = 2;
  if (extBytes === 2) {
    bytes[2] = len >>> 8;
    bytes[3] = len & 0xff;
  } else if (extBytes === 8) {
    // JavaScript strings never reach 2^53 bytes, so the high 32 bits stay zero.
    const hi = Math.floor(len / 2 ** 32);
    const lo = len >>> 0;
    [hi >>> 24, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff, lo >>> 24, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff].forEach((b, i) => {
      bytes[2 + i] = b;
    });
  }
  pos += extBytes;
  if (masked) {
    bytes.set(maskKey, pos);
    pos += 4;
  }
  for (let i = 0; i < len; i++) bytes[pos + i] = masked ? data[i] ^ maskKey[i % 4] : data[i];

  const fields = [];
  let bit = 0;
  // Each description is a message code (shared/messages.js) so the UI can translate it.
  const field = (name, bits, value, display, descCode, descParams, segment) => {
    fields.push({ name, startBit: bit, bits, value, display, desc: english(`wire.${descCode}`, descParams), descCode, descParams, segment });
    bit += bits;
  };
  field('FIN', 1, fin ? 1 : 0, fin ? '1' : '0', fin ? 'fin.final' : 'fin.more', {}, 'header');
  field('RSV1', 1, 0, '0', 'rsv1', {}, 'header');
  field('RSV2', 1, 0, '0', 'rsv', {}, 'header');
  field('RSV3', 1, 0, '0', 'rsv', {}, 'header');
  field('opcode', 4, opcode, `0x${hex(opcode, 1)}`, 'opcode', { name: OPCODES[opcode] || 'reserved' }, 'header');
  field('MASK', 1, masked ? 1 : 0, masked ? '1' : '0', masked ? 'mask.on' : 'mask.off', {}, 'header');
  field('Payload len', 7, lenCode, String(lenCode), lenCode < 126 ? 'len.direct' : 'len.ext', { len, code: lenCode, bytes: extBytes }, 'header');
  if (extBytes) field('Extended payload length', extBytes * 8, len, String(len), 'extLen', { len }, 'length');
  if (masked) field('Masking key', 32, maskKey, maskKey.map((b) => hex(b, 2)).join(' '), 'maskKey', {}, 'mask');
  field('Payload data', len * 8, len, `${len} bytes`, payloadKind === 'close' ? 'payload.close' : masked ? 'payload.masked' : 'payload.plain', {}, 'payload');

  const segments = [{ name: 'header', start: 0, end: 2 }];
  if (extBytes) segments.push({ name: 'length', start: 2, end: 2 + extBytes });
  if (masked) segments.push({ name: 'mask', start: 2 + extBytes, end: headerLen });
  segments.push({ name: 'payload', start: headerLen, end: headerLen + len });

  return { bytes, fields, segments, headerLength: headerLen, payloadOffset: headerLen, payloadLength: len, opcode, masked, maskKey };
}

/** The frame a channel message produces on the wire, with its sample payload. */
export function messagePacket(message, { models = [], wire, channelAddress = '' } = {}) {
  const payload = sampleValue(message.payload, models, message.name);
  const envelope = wrapEnvelope(message.name, payload, wire);
  const json = serializeWithMap(envelope);
  const masked = message.direction === 'client';
  const maskKey = masked ? maskingKeyFor(`${channelAddress}:${message.name}`) : [0, 0, 0, 0];
  const frame = encodeFrame(json.bytes, { opcode: 0x1, masked, maskKey });
  return { message: message.name, direction: message.direction, value: envelope, text: json.text, spans: json.spans, frame };
}

/** Close frame with status code and reason. */
export function closePacket({ code = 1000, reason = 'normal closure', fromClient = true, seed = 'close' } = {}) {
  const reasonBytes = utf8.encode(reason);
  const payload = new Uint8Array(2 + reasonBytes.length);
  payload[0] = code >>> 8;
  payload[1] = code & 0xff;
  payload.set(reasonBytes, 2);
  const frame = encodeFrame(payload, { opcode: 0x8, masked: fromClient, maskKey: fromClient ? maskingKeyFor(seed) : [0, 0, 0, 0], payloadKind: 'close' });
  return { code, reason, frame, spans: [{ path: 'status code', start: 0, valueStart: 0, end: 2, kind: 'number' }, { path: 'reason', start: 2, valueStart: 2, end: payload.length, kind: 'string' }] };
}

/** Replaces {param} placeholders of a channel address with sample values. */
export function sampleAddress(address) {
  return String(address || '/').replace(/\{([^}]+)\}/g, (_, p) => (/id$/i.test(p) ? `${p.replace(/Id$/i, '').toLowerCase() || 'id'}_${hex(hash32(p) & 0xffffff, 6)}` : `sample-${p}`));
}

// The RFC 6455 example key and its accept value (accept = base64(sha1(key + GUID))).
const SAMPLE_KEY = 'dGhlIHNhbXBsZSBub25jZQ==';
const SAMPLE_ACCEPT = 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=';

/** HTTP/1.1 Upgrade request and 101 response that open the channel. */
export function handshake(serverUrl, channelAddress) {
  let host = 'api.example.com';
  let base = '';
  try {
    const u = new URL(serverUrl);
    host = u.host;
    base = u.pathname.replace(/\/$/, '');
  } catch {
    /* fall back to the defaults above */
  }
  const path = `${base}${sampleAddress(channelAddress)}`;
  const request = [`GET ${path} HTTP/1.1`, `Host: ${host}`, 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Key: ${SAMPLE_KEY}`, 'Sec-WebSocket-Version: 13', '', ''].join('\r\n');
  const response = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${SAMPLE_ACCEPT}`, '', ''].join('\r\n');
  return { path, host, request, response, requestBytes: utf8.encode(request).length, responseBytes: utf8.encode(response).length };
}

export const toHex = (bytes) => Array.from(bytes, (b) => hex(b, 2)).join(' ');
