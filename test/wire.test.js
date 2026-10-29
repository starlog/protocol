import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { templateSpec } from '../server/model.js';
import { closePacket, encodeFrame, handshake, messagePacket, sampleValue, serializeWithMap, toHex, wrapEnvelope } from '../shared/wire.js';

const bytes = (...b) => Uint8Array.from(b);

// RFC 6455 §5.7 examples.
test('single-frame unmasked text message', () => {
  const f = encodeFrame('Hello');
  assert.deepEqual(f.bytes, bytes(0x81, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f));
  assert.equal(f.payloadOffset, 2);
});

test('single-frame masked text message', () => {
  const f = encodeFrame('Hello', { masked: true, maskKey: [0x37, 0xfa, 0x21, 0x3d] });
  assert.deepEqual(f.bytes, bytes(0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58));
  assert.deepEqual(
    f.fields.map((x) => [x.name, x.startBit, x.bits]),
    [
      ['FIN', 0, 1],
      ['RSV1', 1, 1],
      ['RSV2', 2, 1],
      ['RSV3', 3, 1],
      ['opcode', 4, 4],
      ['MASK', 8, 1],
      ['Payload len', 9, 7],
      ['Masking key', 16, 32],
      ['Payload data', 48, 40],
    ],
  );
});

test('16-bit and 64-bit extended payload lengths', () => {
  const f256 = encodeFrame(new Uint8Array(256), { opcode: 0x2 });
  assert.equal(toHex(f256.bytes.slice(0, 4)), '82 7e 01 00');
  assert.equal(f256.fields.find((x) => x.name === 'Extended payload length').bits, 16);
  const f64k = encodeFrame(new Uint8Array(65536), { opcode: 0x2 });
  assert.equal(toHex(f64k.bytes.slice(0, 10)), '82 7f 00 00 00 00 00 01 00 00');
  assert.equal(f64k.payloadOffset, 10);
});

test('close frame carries a big-endian status code', () => {
  const c = closePacket({ code: 1000, reason: 'bye', fromClient: false });
  assert.equal(toHex(c.frame.bytes), '88 05 03 e8 62 79 65');
});

test('handshake uses the RFC sample key/accept pair', () => {
  const h = handshake('wss://rt.example.com/v1', '/trips/{tripId}');
  const key = /Sec-WebSocket-Key: (\S+)/.exec(h.request)[1];
  const accept = /Sec-WebSocket-Accept: (\S+)/.exec(h.response)[1];
  const expected = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  assert.equal(accept, expected);
  assert.match(h.request, /^GET \/v1\/trips\/trip_[0-9a-f]{6} HTTP\/1\.1\r\nHost: rt\.example\.com\r\n/);
});

test('serializeWithMap reports UTF-8 byte ranges of every member', () => {
  const { text, bytes: b, spans } = serializeWithMap({ type: 'chat', data: { text: '안녕', n: 1 } });
  assert.equal(text, '{"type":"chat","data":{"text":"안녕","n":1}}');
  const dec = (s, e) => new TextDecoder().decode(b.slice(s, e));
  const at = (path) => spans.find((s) => s.path === path);
  assert.equal(dec(at('type').start, at('type').end), '"type":"chat"');
  assert.equal(dec(at('data.text').valueStart, at('data.text').end), '"안녕"');
  assert.equal(at('data.text').end - at('data.text').valueStart, 8, 'two Hangul syllables are 3 bytes each plus quotes');
  assert.equal(dec(at('data.n').start, at('data.n').end), '"n":1');
});

test('envelopes', () => {
  assert.deepEqual(wrapEnvelope('ping', { ts: 1 }), { type: 'ping', data: { ts: 1 } });
  assert.deepEqual(wrapEnvelope('ping', { ts: 1 }, { envelope: 'flat', typeField: 'op' }), { op: 'ping', ts: 1 });
  assert.deepEqual(wrapEnvelope('ping', { ts: 1 }, { envelope: 'none' }), { ts: 1 });
});

test('sample payloads follow schemas and models deterministically', () => {
  const spec = templateSpec('websocket');
  const received = spec.channels[0].messages.find((m) => m.name === 'messageReceived');
  const value = sampleValue(received.payload, spec.models, received.name);
  assert.deepEqual(Object.keys(value), ['id', 'author', 'text', 'sentAt']);
  assert.match(value.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(value.sentAt, '2026-10-28T09:30:00Z');
  assert.deepEqual(sampleValue(received.payload, spec.models, received.name), value);
});

test('client messages are masked, server messages are not', () => {
  const spec = templateSpec('websocket');
  const [send, , received] = spec.channels[0].messages;
  const c = messagePacket(send, { models: spec.models, channelAddress: '/rooms/{roomId}' });
  const s = messagePacket(received, { models: spec.models });
  assert.equal(c.frame.masked, true);
  assert.equal(c.frame.bytes[1] & 0x80, 0x80);
  assert.equal(s.frame.masked, false);
  assert.equal(c.text, '{"type":"sendMessage","data":{"text":"Hello"}}');
  // Unmasking the payload restores the JSON text.
  const p = c.frame.bytes.slice(c.frame.payloadOffset).map((b, i) => b ^ c.frame.maskKey[i % 4]);
  assert.equal(new TextDecoder().decode(p), c.text);
});

// ── MCP and validation ────────────────────────────────────────────────────────
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../server/mcp/server.js';
import { createService } from '../server/service.js';
import { connectDb, createStore } from '../server/store.js';
import { validateProtocol } from '../server/validator.js';
import { diffProtocols } from '../server/versioning.js';
import { toMarkdown } from '../server/generators/markdown.js';

test('wire format validation, diff and docs', () => {
  const p = { name: 'WS', type: 'websocket', version: '1.0.0', spec: templateSpec('websocket') };
  assert.match(toMarkdown(p), /## Wire format[\s\S]*\{"type":"sendMessage","data":\{"text":"Hello"\}\}/);
  const flat = structuredClone(p);
  flat.spec.wire = { envelope: 'flat', typeField: 'text' };
  assert.ok(validateProtocol(flat).some((i) => i.level === 'error' && /collides/.test(i.message)));
  const none = structuredClone(p);
  none.spec.wire = { envelope: 'none' };
  assert.ok(validateProtocol(none).some((i) => /cannot tell them apart/.test(i.message)));
  const change = diffProtocols(p, none).find((c) => c.section === 'Wire format');
  assert.equal(change.breaking, true);
});

test('describe_ws_packets and set_wire_format over MCP', async () => {
  const dbName = `protocol_designer_wire_test_${process.pid}`;
  const { client: mongo, db } = await connectDb({ dbName });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await createMcpServer(createService(createStore(db))).connect(s);
  const mcp = new Client({ name: 't', version: '1' });
  await mcp.connect(c);
  const call = async (name, args) => {
    const r = await mcp.callTool({ name, arguments: args });
    if (r.isError) throw new Error(r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  try {
    await call('create_protocol', { name: 'Chat', type: 'websocket', template: true });
    const seq = await call('describe_ws_packets', { protocol: 'Chat' });
    assert.deepEqual(seq.sequence.map((x) => x.step), ['HTTP Upgrade request', '101 Switching Protocols', 'sendMessage', 'messageAck', 'messageReceived', 'Close 1000']);
    assert.equal(seq.sequence[2].frameBytes, 6 + seq.sequence[2].payloadBytes, 'masked small frame: 2 header + 4 mask');

    const one = await call('describe_ws_packets', { protocol: 'Chat', message: 'messageReceived', include_hex: true });
    assert.equal(one.frame.masked, false);
    assert.ok(one.frame.payloadBytes > 125);
    assert.deepEqual(one.frame.headerFields.map((f) => f.field), ['FIN', 'RSV1', 'RSV2', 'RSV3', 'opcode', 'MASK', 'Payload len', 'Extended payload length', 'Payload data']);
    assert.match(one.frame.hex, /^81 7e /);
    const type = one.payloadFields.find((f) => f.field === 'type');
    assert.equal(type.frameOffset, 4 + 1, 'after the 4-byte header and the opening brace');

    await call('set_wire_format', { protocol: 'Chat', envelope: 'flat', typeField: 'op' });
    const flat = await call('describe_ws_packets', { protocol: 'Chat', message: 'sendMessage' });
    assert.equal(flat.json, '{"op":"sendMessage","text":"Hello"}');
  } finally {
    await mcp.close();
    await db.dropDatabase();
    await mongo.close();
  }
});
