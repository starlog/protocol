import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { connectDb, createStore } from '../server/store.js';
import { fakeGitHub } from './helpers.js';

// Uses the local MongoDB (docker container "mongodb") with a throwaway database.
const dbName = `protocol_designer_test_${process.pid}`;
let client;
let db;
let server;
let base;
let github;

before(async () => {
  ({ client, db } = await connectDb({ dbName }));
  github = fakeGitHub();
  const app = createApp({ store: createStore(db), fetchImpl: github.fetchImpl, serveClient: false });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  server.close();
  await db.dropDatabase();
  await client.close();
});

async function api(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('protocol CRUD with optimistic concurrency', async () => {
  const created = await api('POST', '/protocols', { name: 'Orders API', type: 'rest' });
  assert.equal(created.status, 201);
  assert.equal(created.body.revision, 1);
  assert.ok(created.body.spec.endpoints.length > 0);

  const id = created.body._id;
  const updated = await api('PUT', `/protocols/${id}`, { ...created.body, name: 'Orders API v2' });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.revision, 2);

  const stale = await api('PUT', `/protocols/${id}`, { ...created.body, name: 'stale' });
  assert.equal(stale.status, 409);

  const list = await api('GET', '/protocols');
  assert.equal(list.body.find((p) => p._id === id).name, 'Orders API v2');

  const dup = await api('POST', `/protocols/${id}/duplicate`);
  assert.equal(dup.body.name, 'Orders API v2 copy');

  assert.equal((await api('DELETE', `/protocols/${dup.body._id}`)).status, 204);
  assert.equal((await api('GET', `/protocols/${dup.body._id}`)).status, 404);
});

test('rejects invalid input', async () => {
  assert.equal((await api('POST', '/protocols', { name: 'x', type: 'grpc' })).status, 400);
  assert.equal((await api('POST', '/protocols', { type: 'rest' })).status, 400);
});

test('export returns files and issues for a draft', async () => {
  const created = await api('POST', '/protocols', { name: 'Chat', type: 'websocket' });
  const draft = { ...created.body };
  draft.spec.channels[0].address = '';
  const res = await api('POST', '/export', draft);
  assert.deepEqual(res.body.files.map((f) => f.name), ['asyncapi.yaml', 'README.md', 'design.json']);
  assert.ok(res.body.issues.some((i) => i.level === 'error' && i.message === 'Channel address is required'));
});

test('GitHub settings never expose the token', async () => {
  const saved = await api('PUT', '/github/settings', { owner: 'acme', repo: 'specs', branch: 'main', basePath: '/protocols/', token: 'ghp_secret1234' });
  assert.equal(saved.body.hasToken, true);
  assert.equal(saved.body.token, undefined);
  assert.equal(saved.body.basePath, 'protocols');
  assert.equal(saved.body.tokenPreview, 'ghp_…1234');

  // Saving without a token keeps the stored one.
  const again = await api('PUT', '/github/settings', { owner: 'acme', repo: 'specs', token: '' });
  assert.equal(again.body.hasToken, true);

  const t = await api('POST', '/github/test');
  assert.equal(t.body.fullName, 'acme/specs');
  assert.equal(t.body.canPush, true);
});

test('commit to GitHub, then pull the design back', async () => {
  await api('PUT', '/github/settings', { owner: 'acme', repo: 'specs', branch: 'main', basePath: 'protocols', token: 'ghp_secret1234' });
  const rpc = (await api('POST', '/protocols', { name: 'User Service', type: 'jsonrpc' })).body;

  const res = await api('POST', '/github/commit', { protocolIds: [rpc._id], message: 'Add user service' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const files = github.state.filesAt('main');
  assert.ok(files['protocols/user-service/openrpc.json']);
  assert.ok(files['protocols/user-service/README.md']);
  assert.ok(files['protocols/user-service/design.json']);

  const after = (await api('GET', `/protocols/${rpc._id}`)).body;
  assert.equal(after.github.path, 'protocols/user-service');
  assert.equal(after.github.committedRevision, 1);

  // Local edit, then pull overwrites it with the committed version.
  await api('PUT', `/protocols/${rpc._id}`, { ...after, name: 'Renamed locally' });
  const remote = await api('GET', '/github/remote');
  assert.ok(remote.body.paths.includes('protocols/user-service/design.json'));
  const pulled = await api('POST', '/github/pull', { paths: ['protocols/user-service/design.json'] });
  assert.equal(pulled.body[0].status, 'updated');
  assert.equal((await api('GET', `/protocols/${rpc._id}`)).body.name, 'User Service');
});

test('commit is blocked by validation errors', async () => {
  const p = (await api('POST', '/protocols', { name: 'Broken', type: 'rest' })).body;
  p.spec.endpoints[0].path = 'no-slash';
  await api('PUT', `/protocols/${p._id}`, p);
  const res = await api('POST', '/github/commit', { protocolIds: [p._id], message: 'try' });
  assert.equal(res.status, 422);
  assert.equal(res.body.blocked[0].name, 'Broken');
});
