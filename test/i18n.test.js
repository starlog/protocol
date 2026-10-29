import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { changeDetail, DEFAULT_LANG, DICTS, frameFieldText, issueText, locationText, translate } from '../client/src/i18n-core.js';
import en from '../client/src/locales/en.js';
import ko from '../client/src/locales/ko.js';
import { templateSpec } from '../server/model.js';
import { validateProtocol } from '../server/validator.js';
import { diffProtocols } from '../server/versioning.js';
import { MESSAGES } from '../shared/messages.js';
import { encodeFrame } from '../shared/wire.js';

const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const src = (dir) => readdirSync(new URL(dir, import.meta.url)).filter((f) => /\.jsx?$/.test(f)).map((f) => readFileSync(new URL(dir + f, import.meta.url), 'utf8'));

test('Korean is the default language', () => {
  assert.equal(DEFAULT_LANG, 'ko');
});

test('English and Korean define the same keys with the same placeholders', () => {
  for (const [a, b] of [
    [en, ko],
    [MESSAGES.en, MESSAGES.ko],
  ]) {
    assert.deepEqual(Object.keys(b).filter((k) => !(k in a)), [], 'keys only in Korean');
    assert.deepEqual(Object.keys(a).filter((k) => !(k in b)), [], 'keys missing in Korean');
    for (const k of Object.keys(a)) assert.deepEqual(placeholders(b[k]), placeholders(a[k]), `placeholders of ${k}`);
  }
});

test('every literal t("…") key used by the UI exists', () => {
  const code = [...src('../client/src/'), ...src('../client/src/components/')].join('\n');
  const keys = new Set([...code.matchAll(/\bt[r]?\(\s*'([\w.\- ]+)'/g)].map((m) => m[1]));
  assert.ok(keys.size > 250, `found ${keys.size} keys`);
  const missing = [...keys].filter((k) => !(k in DICTS.en) && !(`${k}_one` in DICTS.en));
  assert.deepEqual(missing, []);
});

test('every server message code has a template in both languages', () => {
  const validator = readFileSync(new URL('../server/validator.js', import.meta.url), 'utf8');
  const issueCodes = [...validator.matchAll(/add\('(?:error|warning)', [^,]+, (?:[^']*\? )?'([\w.]+)'(?: : '([\w.]+)')?/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean);
  assert.ok(issueCodes.length > 45, `found ${issueCodes.length} issue codes`);
  for (const c of issueCodes) for (const lang of ['en', 'ko']) assert.ok(MESSAGES[lang][`issue.${c}`], `${lang} issue.${c}`);

  const versioning = readFileSync(new URL('../server/versioning.js', import.meta.url), 'utf8');
  const diffCodes = [...versioning.matchAll(/msg\('(\w+)'|msg\(\w[^?]*\? '(\w+)' : '(\w+)'|code: '(\w+)'/g)].flatMap((m) => m.slice(1)).filter(Boolean);
  for (const c of diffCodes) for (const lang of ['en', 'ko']) assert.ok(MESSAGES[lang][`diff.${c}`], `${lang} diff.${c}`);
});

test('validation issues render in Korean', () => {
  const p = { name: '', type: 'rest', version: '1.0.0', spec: templateSpec('rest') };
  p.spec.endpoints[0].path = '/items/{missing}';
  p.spec.models[0].schema.properties[0].schema = { type: 'ref', ref: 'Ghost' };
  const t = (k, params) => translate('ko', k, params);
  const issues = validateProtocol(p);
  const text = issues.map((i) => `${locationText(t, i.location)}: ${issueText(t, i)}`);
  assert.ok(text.includes('정보: 프로토콜 이름은 필수입니다'), text.join('\n'));
  assert.ok(text.includes('GET /items/{missing}: 경로의 {missing}에 해당하는 경로 파라미터가 없습니다'));
  assert.ok(text.includes('모델 Item › id: 존재하지 않는 모델 "Ghost"을(를) 참조합니다'));
  // The English text stays available to API and MCP clients.
  assert.ok(issues.some((i) => i.message === 'Protocol name is required'));
});

test('diff changes render in Korean', () => {
  const a = { name: 'WS', type: 'websocket', spec: templateSpec('websocket') };
  const b = structuredClone(a);
  b.spec.channels[0].messages[0].direction = 'server';
  b.spec.channels[0].messages[0].reply = '';
  b.spec.models[0].description = '';
  b.spec.models[0].schema.properties.push({ id: 'x', name: 'pinned', required: true, schema: { type: 'boolean' } });
  const t = (k, params) => translate('ko', k, params);
  const lines = diffProtocols(a, b).map((c) => `${locationText(t, c.section)} | ${locationText(t, c.location)} | ${changeDetail(t, c)}`);
  assert.ok(lines.includes('모델 | ChatMessage | 설명: “A message posted to a room” → (비어 있음)'), lines.join('\n'));
  assert.ok(lines.includes('모델 | ChatMessage.pinned | 필수 boolean'));
  assert.ok(lines.includes('채널 | /rooms/{roomId} › sendMessage | 방향: 클라이언트 → 서버 → 서버 → 클라이언트'));
  assert.ok(lines.includes('채널 | /rooms/{roomId} › sendMessage | 응답: messageAck → 없음'));
});

test('frame field descriptions render in Korean', () => {
  const t = (k, params) => translate('ko', k, params);
  const f = encodeFrame('x'.repeat(200), { masked: true, maskKey: [1, 2, 3, 4] });
  const text = Object.fromEntries(f.fields.map((x) => [x.name, frameFieldText(t, x)]));
  assert.equal(text['Payload len'], '126 → 다음 2바이트에 길이 기록');
  assert.equal(text['Extended payload length'], '200바이트 (빅엔디언)');
  assert.equal(text.MASK, '페이로드가 마스킹됨 (클라이언트 → 서버 프레임은 필수)');
  assert.equal(f.fields[0].desc, 'Final fragment of the message');
});

test('translate: plurals, params and fallbacks', () => {
  assert.equal(translate('en', 'count.endpoints', { n: 1 }), '1 endpoint');
  assert.equal(translate('en', 'count.endpoints', { n: 3 }), '3 endpoints');
  assert.equal(translate('ko', 'count.endpoints', { n: 3 }), '엔드포인트 3개');
  assert.equal(translate('fr', 'common.save'), 'Save', 'unknown language falls back to English');
  assert.equal(translate('ko', 'no.such.key'), 'no.such.key');
});
