import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHAPES, completionsAt } from '../shared/completion.js';
import { ITEM_KEYS, itemToText } from '../shared/item-text.js';
import { templateSpec } from '../server/model.js';

// Auto-completion in the item text editor. "|" marks the cursor.
const models = [{ name: 'Order', description: 'An order' }, { name: 'Error' }];
const at = (marked, options) => {
  const cursor = marked.indexOf('|');
  return completionsAt(marked.replace('|', ''), cursor, { models, ...options });
};
const labels = (r) => r?.items.map((i) => i.label) ?? null;
const apply = (marked, options, label) => {
  const r = at(marked, options);
  const item = r.items.find((i) => i.label === label);
  const text = marked.replace('|', '');
  return text.slice(0, r.from) + item.insert + text.slice(r.to);
};

test('YAML: values after "key: " and keys that fit where the cursor is', () => {
  const yaml = { kind: 'endpoint', format: 'yaml' };
  assert.deepEqual(labels(at('method: |\npath: /a\n', yaml)), ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
  assert.deepEqual(labels(at('method: PO|\n', yaml)), ['POST']);
  assert.equal(apply('method:|', yaml, 'GET'), 'method: GET', 'adds the space after the colon');
  assert.equal(apply('method: P|UT', yaml, 'POST'), 'method: POST', 'replaces the whole value');
  assert.equal(at('method: GET|', yaml), null, 'a complete value needs no menu');

  // Keys: the used ones are left out; nested keys open the next line.
  assert.deepEqual(labels(at('method: GET\npa|\nsummary: x\n', yaml)), ['path', 'parameters']);
  assert.equal(apply('method: GET\nparam|', yaml, 'parameters'), 'method: GET\nparameters:\n  - ');
  assert.deepEqual(labels(at('parameters:\n  - name: id\n    re|\n', yaml)), ['required']);
  assert.deepEqual(labels(at('parameters:\n  - name: id\n    in: path\n  - |\n', yaml)), ['name', 'in', 'required', 'description', 'schema'], 'a new list item');
  assert.deepEqual(labels(at('method: GET\nparameters:\n  - name: id\n    in: |\n', yaml)), ['query', 'path', 'header', 'cookie']);
});

test('YAML: schema values follow the schema around the cursor', () => {
  const yaml = { kind: 'endpoint', format: 'yaml' };
  assert.deepEqual(labels(at('responses:\n  - status: "200"\n    schema:\n      $ref: |\n', yaml)), ['Order', 'Error']);
  assert.equal(apply('responses:\n  - schema:\n      $ref: |', yaml, 'Order'), 'responses:\n  - schema:\n      $ref: "#/components/schemas/Order"');
  assert.equal(apply('responses:\n  - status: |', yaml, '404'), 'responses:\n  - status: "404"', 'statuses stay strings');
  const data = { parameters: [{ name: 'id', schema: { type: 'integer' } }] };
  assert.deepEqual(labels(at('parameters:\n  - name: id\n    schema:\n      type: integer\n      format: |\n', { ...yaml, data })), ['int32', 'int64']);
  assert.deepEqual(labels(at('payload:\n  properties:\n    token:\n      ty|\n', { kind: 'message', format: 'yaml' })), ['type']);
  const msg = { payload: { type: 'object', properties: { a: {}, b: {} } } };
  assert.deepEqual(labels(at('payload:\n  type: object\n  required:\n    - |\n', { kind: 'message', format: 'yaml', data: msg })), ['a', 'b'], 'required lists property names');
  assert.deepEqual(labels(at('name: hi\ndirection: client\nreply: |\n', { kind: 'message', format: 'yaml', serverMessages: ['welcome'] })), ['welcome']);
  assert.deepEqual(labels(at('address: /a\nmessages:\n  - name: x\n    direction: |\n', { kind: 'channel', format: 'yaml' })), ['client', 'server']);
  assert.equal(at('description: |\n', yaml), null, 'free text has no suggestions');
});

test('JSON: inside and outside strings', () => {
  const json = { kind: 'endpoint', format: 'json' };
  assert.equal(apply('{\n  "method": "P|",\n  "path": "/a"\n}', json, 'PATCH'), '{\n  "method": "PATCH",\n  "path": "/a"\n}');
  assert.deepEqual(labels(at('{\n  "parameters": [\n    { "name": "id", "in": |', json)), ['query', 'path', 'header', 'cookie']);
  assert.equal(apply('{\n  "method": "GET",\n  "|\n}', json, 'parameters'), '{\n  "method": "GET",\n  "parameters": []\n}');
  assert.ok(!labels(at('{\n  "method": "GET",\n  "|\n}', json)).includes('method'), 'used keys are left out');
  assert.equal(apply('{ "notification": t|', { kind: 'method', format: 'json' }, 'true'), '{ "notification": true');
  assert.equal(apply('{ "na|me": "x" }', { kind: 'model', format: 'json' }, 'name'), '{ "name": "x" }', 'renaming a key keeps its value');
  assert.deepEqual(labels(at('{ "schema": { "$ref": "#/c|" } }', { kind: 'model', format: 'json' })), ['Order', 'Error']);
});

test('the completion shapes know exactly the keys the checks allow', () => {
  for (const kind of Object.keys(SHAPES)) assert.deepEqual(Object.keys(SHAPES[kind].fields), ITEM_KEYS[kind], kind);
  assert.deepEqual(Object.keys(SHAPES.endpoint.fields.parameters.of.fields), ITEM_KEYS.parameter);
  assert.deepEqual(Object.keys(SHAPES.endpoint.fields.responses.of.fields), ITEM_KEYS.response);
  assert.deepEqual(Object.keys(SHAPES.method.fields.errors.of.fields), ITEM_KEYS.error);

  // Every line of real item text resolves to a place the completion understands.
  const ep = templateSpec('rest').endpoints[1];
  const yaml = itemToText('endpoint', ep, 'yaml');
  const statusLine = yaml.indexOf('status: ') + 'status: '.length;
  assert.deepEqual(labels(completionsAt(yaml, statusLine, { kind: 'endpoint', format: 'yaml', models })).slice(0, 2), ['200', '201']);
});
