import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DICTS } from '../client/src/i18n-core.js';
import { itemToText, jsonOffsets, parseItemText } from '../shared/item-text.js';
import { templateSpec } from '../server/model.js';

// Editing design items as text in the web UI.
const rest = templateSpec('rest');
const rpc = templateSpec('jsonrpc');
const ws = templateSpec('websocket');
const others = (list, item) => list.filter((x) => x !== item);

const contexts = {
  endpoint: (ep) => ({ original: ep, models: rest.models, otherEndpoints: others(rest.endpoints, ep) }),
  method: (m) => ({ original: m, models: rpc.models, otherNames: others(rpc.methods, m).map((x) => x.name) }),
  channel: (ch) => ({ original: ch, models: ws.models, otherAddresses: others(ws.channels, ch).map((c) => c.address), otherMessageNames: others(ws.channels, ch).flatMap((c) => c.messages.map((m) => m.name)) }),
  message: (msg, ch) => ({ original: msg, models: ws.models, siblings: others(ch.messages, msg), otherNames: others(ws.channels.flatMap((c) => c.messages), msg).map((m) => m.name) }),
  model: (m, spec) => ({ original: m, models: others(spec.models, m), otherNames: others(spec.models, m).map((x) => x.name) }),
};

const roundTrip = (kind, item, ctx, format = 'json') => {
  const { item: back, issues } = parseItemText(kind, itemToText(kind, item, format), { ...ctx, format });
  assert.deepEqual(issues.filter((i) => i.level === 'error'), [], `${kind} ${item.name || item.path || item.address}`);
  assert.deepEqual(back, item, `${kind} ${item.name || item.path || item.address}`);
  assert.equal(JSON.stringify(back), JSON.stringify(item), 'same key order, so design.json diffs stay clean');
};

test('every template item survives a round trip through JSON and YAML text, ids included', () => {
  for (const format of ['json', 'yaml']) {
    for (const ep of rest.endpoints) roundTrip('endpoint', ep, contexts.endpoint(ep), format);
    for (const m of rpc.methods) roundTrip('method', m, contexts.method(m), format);
    for (const ch of ws.channels) {
      roundTrip('channel', ch, contexts.channel(ch), format);
      for (const msg of ch.messages) roundTrip('message', msg, contexts.message(msg, ch), format);
    }
    for (const spec of [rest, rpc, ws]) for (const m of spec.models) roundTrip('model', m, contexts.model(m, spec), format);
  }
});

test('YAML text: problems and syntax errors point at their line', () => {
  const ep = rest.endpoints.find((e) => e.path.includes('{'));
  const yaml = itemToText('endpoint', ep, 'yaml');
  assert.match(yaml, /^method: GET\npath: \/items\/\{id\}\n/);
  assert.match(yaml, /\$ref: "#\/components\/schemas\/Item"/);
  const lineOf = (needle) => yaml.split('\n').findIndex((l) => l.includes(needle)) + 1;
  const r = parseItemText('endpoint', yaml.replace('method: GET', 'method: FETCH').replace('in: path', 'in: body'), { ...contexts.endpoint(ep), format: 'yaml' });
  assert.deepEqual(
    r.issues.map((i) => `${i.code}@${i.line}`),
    [`text.httpMethod@1`, `text.pathParamMissing@2`, `text.paramIn@${lineOf('in: path')}`],
  );

  const broken = parseItemText('endpoint', 'method: GET\npath: [/a\nsummary: x\n', { format: 'yaml' });
  assert.equal(broken.issues[0].code, 'text.syntax');
  assert.equal(broken.issues[0].params.format, 'YAML');
  const dup = parseItemText('model', 'name: A\nname: B\nschema: {}\n', { format: 'yaml' });
  assert.equal(dup.issues[0].code, 'text.syntax', 'duplicate keys are rejected');
  assert.equal(dup.issues[0].line, 2);
});

test('message edits are applied and checked, with the line of each problem', () => {
  const ch = ws.channels.find((c) => c.messages.some((m) => m.direction === 'client' && m.payload?.type === 'object'));
  const msg = ch.messages.find((m) => m.direction === 'client' && m.payload?.type === 'object');
  const data = JSON.parse(itemToText('message', msg));
  data.summary = 'Edited';
  data.payload.properties.extra = { type: ['integer', 'null'], description: 'New field' };
  data.payload.required = [...(data.payload.required || []), 'extra'];
  const { item, issues } = parseItemText('message', JSON.stringify(data, null, 2), contexts.message(msg, ch));
  assert.deepEqual(issues, []);
  assert.equal(item.summary, 'Edited');
  const extra = item.payload.properties.find((p) => p.name === 'extra');
  assert.deepEqual({ ...extra, id: undefined }, { id: undefined, name: 'extra', required: true, schema: { type: 'integer', nullable: true, description: 'New field' } });
  assert.equal(item.payload.properties[0].id, msg.payload.properties[0].id, 'existing fields keep their ids');

  const bad = JSON.stringify(
    {
      name: '1bad',
      direction: 'client',
      reply: 'nope',
      colour: 'red',
      payload: { type: 'object', properties: { a: { type: 'strin' }, b: { $ref: '#/components/schemas/Missing' }, c: { type: 'string', minLength: 2 } }, required: ['z'] },
    },
    null,
    2,
  );
  const r = parseItemText('message', bad, contexts.message(msg, ch));
  assert.equal(r.item, null);
  assert.deepEqual(
    r.issues.map((i) => `${i.level}:${i.code}@${i.line}`),
    ['error:text.nameInvalid@2', 'error:text.replyMissing@4', 'error:text.unknownKey@5', 'error:text.typeUnknown@10', 'error:text.refUnknown@13', 'error:text.requiredUnknown@20', 'warning:text.keywordDropped@17'],
  );
});

test('endpoint checks: method, path parameters, duplicates and responses', () => {
  const ep = rest.endpoints.find((e) => e.path.includes('{'));
  const data = JSON.parse(itemToText('endpoint', ep));
  const other = rest.endpoints.find((e) => e !== ep);
  const check = (patch) => parseItemText('endpoint', JSON.stringify({ ...data, ...patch }, null, 2), contexts.endpoint(ep)).issues.map((i) => i.code);

  assert.deepEqual(check({ method: 'FETCH' }), ['text.httpMethod']);
  assert.deepEqual(check({ path: `${ep.path}/{extra}` }), ['text.pathParamMissing']);
  assert.deepEqual(check({ method: other.method, path: other.path, parameters: [] }).filter((c) => c === 'text.endpointDuplicate'), ['text.endpointDuplicate']);
  assert.deepEqual(check({ responses: [{ status: '2000' }, { status: 204, schema: { type: 'string' } }, { status: '204' }] }), ['text.status', 'text.statusDuplicate', 'text.noContentBody']);
  assert.deepEqual(check({ parameters: [...data.parameters, { name: 'ghost', in: 'path' }, { name: 'q', in: 'body' }] }), ['text.paramNotInPath', 'text.paramIn']);

  // A new response gets an id; existing parameters keep theirs; path parameters are always required.
  const { item } = parseItemText('endpoint', JSON.stringify({ ...data, parameters: data.parameters.map((p) => ({ ...p, required: false })), responses: [...data.responses, { status: '409', description: 'Conflict' }] }), contexts.endpoint(ep));
  assert.equal(item.parameters[0].id, ep.parameters[0].id);
  assert.ok(item.parameters.filter((p) => p.in === 'path').every((p) => p.required));
  assert.ok(item.responses.at(-1).id);
  assert.deepEqual({ ...item.responses.at(-1), id: 1 }, { id: 1, status: '409', description: 'Conflict', contentType: 'application/json', schema: null });
});

test('method, channel and model checks', () => {
  const m = rpc.methods[0];
  const mdata = { ...JSON.parse(itemToText('method', m)), errors: [] };
  const checkMethod = (patch) => parseItemText('method', JSON.stringify({ ...mdata, ...patch }), contexts.method(m)).issues.map((i) => i.code);
  assert.deepEqual(checkMethod({ name: 'rpc.discover' }), ['text.rpcReserved']);
  assert.deepEqual(checkMethod({ name: rpc.methods[1].name }), ['text.nameDuplicate']);
  assert.deepEqual(checkMethod({ errors: [{ code: 'x', message: 'a' }, { code: 1, message: '' }, { code: 1, message: 'b' }, { code: -32001, message: 'c' }] }), [
    'text.errorCode',
    'text.required',
    'text.errorDuplicate',
    'text.errorReserved',
  ]);
  assert.deepEqual(checkMethod({ params: [{ name: 'a' }, { name: 'a' }], notification: 'yes' }), ['text.mustBeBoolean', 'text.fieldDuplicate', 'text.notificationResult']);

  const ch = ws.channels[0];
  const cdata = JSON.parse(itemToText('channel', ch));
  const checkChannel = (patch) => parseItemText('channel', JSON.stringify({ ...cdata, ...patch }), { ...contexts.channel(ch), otherAddresses: ['/taken'] }).issues.map((i) => i.code);
  assert.deepEqual(checkChannel({ address: '/taken' }), ['text.addressDuplicate']);
  assert.deepEqual(checkChannel({ messages: [...cdata.messages, { ...cdata.messages[0] }] }), ['text.nameDuplicate']);

  const model = rest.models[0];
  const checkModel = (patch) => parseItemText('model', JSON.stringify({ ...JSON.parse(itemToText('model', model)), ...patch }), contexts.model(model, rest)).issues.map((i) => i.code);
  assert.deepEqual(checkModel({ name: rest.models[1].name }), ['text.nameDuplicate']);
  assert.deepEqual(checkModel({ name: 'Tree', schema: { type: 'object', properties: { children: { type: 'array', items: { $ref: '#/components/schemas/Tree' } } } } }), [], 'a model may refer to itself');
});

test('syntax errors point at their line; warnings alone still allow applying', () => {
  const ch = ws.channels[0];
  const msg = ch.messages[0];
  const r = parseItemText('message', itemToText('message', msg).replace('"direction"', '"direction" "'), contexts.message(msg, ch));
  assert.equal(r.item, null);
  assert.equal(r.issues[0].code, 'text.syntax');
  assert.equal(r.issues[0].line, 3);

  const warned = parseItemText('message', JSON.stringify({ name: msg.name, direction: msg.direction, payload: { type: 'string', pattern: '^a' } }), contexts.message(msg, ch));
  assert.equal(warned.issues[0].code, 'text.keywordDropped');
  assert.deepEqual(warned.item.payload, { type: 'string' });
  assert.equal(jsonOffsets('{"a": [1, {"b": 2}]}').get('a.1.b'), 11);
});

test('every check of the text editor has a message in the web UI', () => {
  const code = ['../shared/item-text.js', '../shared/schema.js'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
  const codes = [...new Set([...code.matchAll(/'(text\.\w+)'/g)].map((m) => m[1]))];
  assert.ok(codes.length > 30, `found ${codes.length}`);
  for (const lang of ['en', 'ko']) assert.deepEqual(codes.filter((c) => !(c in DICTS[lang])), [], lang);
});
