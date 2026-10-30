import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { connectDb, createStore } from '../server/store.js';
import { fakeGitHub, OAUTH_APP } from './helpers.js';

// "Sign in with GitHub" over the HTTP API, against the local MongoDB with throwaway databases.
const dbNames = [];
const handles = [];

after(async () => {
  for (const { server, db, client } of handles) {
    server.close();
    await db.dropDatabase();
    await client.close();
  }
});

async function startApp(options) {
  const dbName = `protocol_designer_oauth_${process.pid}_${dbNames.push(1)}`;
  const { client, db } = await connectDb({ dbName });
  const github = fakeGitHub(options);
  const server = createApp({ store: createStore(db), fetchImpl: github.fetchImpl, serveClient: false }).listen(0);
  handles.push({ server, db, client });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, path, body) => {
    const res = await fetch(origin + '/api' + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  /** Follows the sign-in like a browser whose user approves the app on GitHub; returns where the app sends it back. */
  const signIn = async (returnTo = '#abc') => {
    const start = await fetch(`${origin}/api/github/oauth/start?return=${encodeURIComponent(returnTo)}`, { redirect: 'manual' });
    assert.equal(start.status, 302);
    const authorize = start.headers.get('location');
    assert.ok(authorize.startsWith('https://github.com/login/oauth/authorize?'), authorize);
    const back = github.state.authorize(authorize);
    assert.equal(back.url, `${origin}/api/github/oauth/callback`);
    const callback = await fetch(`${back.url}?code=${back.code}&state=${back.state}`, { redirect: 'manual' });
    assert.equal(callback.status, 302);
    return { location: callback.headers.get('location'), authorize, back };
  };
  return { api, github, origin, signIn };
}

test('signs in with GitHub (authorization code + PKCE) and uses the token', async () => {
  const { api, github, signIn } = await startApp();
  await api('PUT', '/github/settings', { oauthClientId: OAUTH_APP.clientId, oauthClientSecret: OAUTH_APP.clientSecret });
  let settings = (await api('GET', '/github/settings')).body;
  assert.equal(settings.hasOAuthClient, true);
  assert.equal(settings.oauthClientSecret, undefined, 'the client secret never leaves the server');
  assert.equal(settings.webUrl, 'https://github.com');

  const { location, authorize } = await signIn('#p1');
  assert.equal(new URL(authorize).searchParams.get('scope'), 'repo');
  assert.equal(location, '/?github=connected&login=octocat#p1');

  settings = (await api('GET', '/github/settings')).body;
  assert.equal(settings.hasToken, true);
  assert.equal(settings.tokenSource, 'oauth');
  assert.equal(settings.token, undefined);
  assert.equal(settings.oauth.login, 'octocat');
  assert.deepEqual(settings.oauth.scopes, ['repo']);
  assert.equal(settings.oauth.refreshToken, undefined);
  assert.equal(settings.owner, 'octocat', 'a fresh setup points at the signed-in account');

  // Repositories the account can push to.
  assert.deepEqual((await api('GET', '/github/repos')).body.map((r) => r.fullName), ['acme/specs']);

  await api('PUT', '/github/settings', { owner: 'acme', repo: 'specs' });
  const t = await api('POST', '/github/test');
  assert.equal(t.body.fullName, 'acme/specs');
  assert.match(github.state.oauth.lastToken, /^gho_/);

  // Signing out revokes the grant on GitHub.
  const out = await api('POST', '/github/oauth/disconnect');
  assert.equal(out.body.hasToken, false);
  assert.equal(out.body.oauth, null);
  assert.equal(out.body.revoked, true);
  assert.deepEqual(github.state.oauth.revoked, [github.state.oauth.lastToken]);
});

test('rejects a forged or replayed callback and reports GitHub errors', async () => {
  const { api, origin, signIn, github } = await startApp();
  const missing = await fetch(`${origin}/api/github/oauth/start`, { redirect: 'manual' });
  assert.match(decodeURIComponent(missing.headers.get('location')), /^\/\?github=error&message=GitHub\+OAuth\+app\+is\+not\+configured/);

  await api('PUT', '/github/settings', { oauthClientId: OAUTH_APP.clientId, oauthClientSecret: OAUTH_APP.clientSecret });
  const forged = await fetch(`${origin}/api/github/oauth/callback?code=x&state=forged`, { redirect: 'manual' });
  assert.match(forged.headers.get('location'), /^\/\?github=error/);

  const { back } = await signIn();
  const replay = await fetch(`${back.url}?code=${back.code}&state=${back.state}`, { redirect: 'manual' });
  assert.match(replay.headers.get('location'), /github=error/, 'a state is used once');

  // The user pressed "Cancel" on GitHub.
  const start = await fetch(`${origin}/api/github/oauth/start`, { redirect: 'manual' });
  const denied = github.state.authorize(start.headers.get('location'));
  const res = await fetch(`${denied.url}?error=access_denied&error_description=The+user+has+denied+your+application+access.&state=${denied.state}`, { redirect: 'manual' });
  assert.equal(new URL(res.headers.get('location'), origin).searchParams.get('message'), 'The user has denied your application access.');

  // A wrong client secret fails the code exchange.
  await api('PUT', '/github/settings', { oauthClientSecret: 'wrong' });
  const bad = await signIn();
  assert.match(new URL(bad.location, origin).searchParams.get('message'), /incorrect_client_credentials/);

  // Pasting a token replaces the sign-in.
  await api('PUT', '/github/settings', { oauthClientSecret: OAUTH_APP.clientSecret });
  await signIn();
  const pasted = (await api('PUT', '/github/settings', { token: 'ghp_pasted0000' })).body;
  assert.equal(pasted.tokenSource, 'settings');
  assert.equal(pasted.oauth, null);
});

test('refreshes an expiring GitHub App token before it runs out', async () => {
  const { api, github, signIn } = await startApp({ expiringTokens: true });
  await api('PUT', '/github/settings', { owner: 'acme', repo: 'specs', oauthClientId: OAUTH_APP.clientId, oauthClientSecret: OAUTH_APP.clientSecret });
  await signIn();
  await api('POST', '/github/test');
  const first = github.state.oauth.lastToken;
  assert.ok((await api('GET', '/github/settings')).body.oauth.expiresAt);

  // Pretend the token is about to expire.
  const { db } = handles.at(-1);
  await db.collection('settings').updateOne({ _id: 'github' }, { $set: { 'oauth.expiresAt': new Date(Date.now() + 1000) } });
  await api('POST', '/github/test');
  assert.notEqual(github.state.oauth.lastToken, first, 'a new token is used');
  const renewed = (await api('GET', '/github/settings')).body.oauth;
  assert.ok(new Date(renewed.expiresAt) - Date.now() > 60 * 60 * 1000);

  // A refresh token that no longer works asks for a new sign-in.
  await db.collection('settings').updateOne({ _id: 'github' }, { $set: { 'oauth.expiresAt': new Date(0), 'oauth.refreshToken': 'ghr_revoked' } });
  const expired = await api('POST', '/github/test');
  assert.equal(expired.status, 401);
  assert.match(expired.body.error, /Sign in again/);
});
