// Semantic versions and the differences between two protocol snapshots.
import { createTwoFilesPatch, structuredPatch } from 'diff';
import { english } from '../shared/messages.js';
import { wireSettings } from '../shared/wire.js';
import { generateFiles } from './generators/index.js';
import { normalizePath } from './generators/openapi.js';
import { typeLabel, walkSchema } from './generators/schema.js';
import { HttpError } from './model.js';

// ── Semver ────────────────────────────────────────────────────────────────────

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function parseSemver(version) {
  const m = SEMVER.exec(String(version || '').trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.') : [] };
}

export function assertSemver(version) {
  if (!parseSemver(version)) throw new HttpError(400, `"${version}" is not a semantic version (MAJOR.MINOR.PATCH, e.g. 1.4.0 or 2.0.0-beta.1)`);
}

/** Semver precedence: negative when a < b. */
export function compareSemver(a, b) {
  const x = parseSemver(a);
  const y = parseSemver(b);
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return x[k] - y[k];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length; // a release outranks its pre-releases
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn && +p !== +q) return +p - +q;
    if (pn !== qn) return pn ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

export function bumpVersion(version, bump) {
  const v = parseSemver(version) || { major: 0, minor: 0, patch: 0, pre: [] };
  if (bump === 'major') return `${v.major + 1}.0.0`;
  if (bump === 'minor') return `${v.major}.${v.minor + 1}.0`;
  // A patch bump of a pre-release finalizes it (1.2.0-rc.1 → 1.2.0).
  return v.pre.length ? `${v.major}.${v.minor}.${v.patch}` : `${v.major}.${v.minor}.${v.patch + 1}`;
}

export const sortVersionsDesc = (list) => [...list].sort((a, b) => compareSemver(b.version, a.version));

/** Tag name from a format such as "{name}/v{version}". */
export function formatTag(format, name, version) {
  return (format || '{name}/v{version}').replaceAll('{name}', name).replaceAll('{version}', version);
}

// ── Semantic diff ─────────────────────────────────────────────────────────────

/**
 * Compares two protocol snapshots ({ name, description, type, spec }) and returns
 * a list of { kind: added|removed|changed, section, location, detail, breaking, code?, params? }.
 * `detail` is English; `code` + `params` (shared/messages.js "diff.<code>") let the UI translate it.
 *
 * "breaking" is a conservative hint for existing clients: removals, type changes,
 * newly required inputs and weakened guarantees on outputs.
 */
export function diffProtocols(a, b) {
  const changes = [];
  // detail is plain text, or { code, params, text? } where text overrides the English template.
  const add = (kind, section, location, detail = '', breaking = false) => {
    if (detail && typeof detail === 'object') {
      changes.push({ kind, section, location, detail: detail.text ?? english(`diff.${detail.code}`, detail.params), breaking, code: detail.code, params: detail.params });
    } else changes.push({ kind, section, location, detail, breaking });
  };

  const text = (section, location, field, x, y) => {
    if ((x || '') !== (y || '')) add('changed', section, location, msg('text', { field, from: short(x), to: short(y) }));
  };

  /** Matches two lists by key and reports added / removed items; calls `changed` for pairs. */
  const keyed = (xs = [], ys = [], key, { added, removed, changed }) => {
    const before = new Map(xs.map((x) => [key(x), x]));
    const after = new Map(ys.map((y) => [key(y), y]));
    for (const [k, y] of after) if (!before.has(k)) added(y, k);
    for (const [k, x] of before) if (!after.has(k)) removed(x, k);
    for (const [k, y] of after) if (before.has(k)) changed(before.get(k), y, k);
  };

  /**
   * Schema node diff. io = input (sent by clients), output (sent to clients) or both (models).
   */
  const schema = (x, y, section, location, io) => {
    const isIn = io !== 'output';
    const isOut = io !== 'input';
    if (!x && !y) return;
    if (!x) return add('added', section, location, msg('schema', { type: typeLabel(y) }), isIn);
    if (!y) return add('removed', section, location, msg('schema', { type: typeLabel(x) }), isOut);

    if (coreType(x) !== coreType(y)) return add('changed', section, location, msg('type', { from: typeLabel(x), to: typeLabel(y) }), true);
    if (!!x.nullable !== !!y.nullable) {
      add('changed', section, location, msg(y.nullable ? 'nullable' : 'notNullable'), (y.nullable && isOut) || (!y.nullable && isIn));
    }
    const ex = new Set(x.enum || []);
    const ey = new Set(y.enum || []);
    const gone = [...ex].filter((v) => !ey.has(v));
    const fresh = [...ey].filter((v) => !ex.has(v));
    if (gone.length) add('removed', section, location, msg('enum', { values: gone.join(', ') }), isIn || !ey.size);
    if (fresh.length) add('added', section, location, msg('enum', { values: fresh.join(', ') }), isOut && ex.size > 0);
    text(section, location, 'description', x.description, y.description);
    text(section, location, 'example', x.example, y.example);

    if (y.type === 'object') {
      keyed(x.properties, y.properties, (p) => p.name, {
        added: (p) => add('added', section, `${location}.${p.name}`, msg(p.required ? 'requiredField' : 'optionalField', { type: typeLabel(p.schema) }), isIn && p.required),
        removed: (p) => add('removed', section, `${location}.${p.name}`, typeLabel(p.schema), true),
        changed: (p, q) => {
          if (!!p.required !== !!q.required) {
            add('changed', section, `${location}.${q.name}`, msg(q.required ? 'nowRequired' : 'nowOptional'), (q.required && isIn) || (!q.required && isOut));
          }
          schema(p.schema, q.schema, section, `${location}.${q.name}`, io);
        },
      });
    }
    if (y.type === 'array') schema(x.items, y.items, section, `${location}[]`, io);
  };

  text('Info', 'protocol', 'name', a.name, b.name);
  text('Info', 'protocol', 'description', a.description, b.description);

  const sa = a.spec || {};
  const sb = b.spec || {};

  keyed(sa.servers, sb.servers, (s) => s.url, {
    added: (s) => add('added', 'Servers', s.url),
    removed: (s) => add('removed', 'Servers', s.url, '', true),
    changed: (x, y) => text('Servers', y.url, 'description', x.description, y.description),
  });

  // A model only sent to clients follows output rules, one only sent by clients input rules.
  const usage = mergeUsage(modelUsage(a.type, sa), modelUsage(b.type, sb));
  keyed(sa.models, sb.models, (m) => m.name, {
    added: (m) => add('added', 'Models', m.name, typeLabel(m.schema)),
    removed: (m) => add('removed', 'Models', m.name, '', true),
    changed: (x, y) => {
      text('Models', y.name, 'description', x.description, y.description);
      schema(x.schema, y.schema, 'Models', y.name, ioOf(usage.get(y.name)));
    },
  });

  if (b.type === 'rest') diffRest(sa, sb, { add, text, keyed, schema });
  if (b.type === 'jsonrpc') diffJsonRpc(sa, sb, { add, text, keyed, schema });
  if (b.type === 'websocket') diffWebSocket(sa, sb, { add, text, keyed, schema });
  return changes;
}

function diffRest(sa, sb, { add, text, keyed, schema }) {
  const S = 'Endpoints';
  const authA = sa.auth?.type || 'none';
  const authB = sb.auth?.type || 'none';
  if (authA !== authB) add('changed', 'Auth', 'scheme', `${authA} → ${authB}`, authB !== 'none');
  else if (authB === 'apiKey' && (sa.auth.name !== sb.auth.name || sa.auth.in !== sb.auth.in)) {
    add('changed', 'Auth', 'api key', `${sa.auth.in}:${sa.auth.name} → ${sb.auth.in}:${sb.auth.name}`, true);
  }

  keyed(sa.endpoints, sb.endpoints, (e) => `${e.method} ${normalizePath(e.path)}`, {
    added: (e, k) => add('added', S, k, e.summary || ''),
    removed: (e, k) => add('removed', S, k, e.summary || '', true),
    changed: (x, y, k) => {
      text(S, k, 'summary', x.summary, y.summary);
      text(S, k, 'description', x.description, y.description);
      text(S, k, 'operationId', x.operationId, y.operationId);
      text(S, k, 'tags', (x.tags || []).join(', '), (y.tags || []).join(', '));
      if ((x.auth !== false) !== (y.auth !== false)) add('changed', S, k, msg(y.auth === false ? 'nowPublic' : 'nowAuth'), y.auth !== false);

      keyed(x.parameters, y.parameters, (p) => `${p.in} ${p.name}`, {
        added: (p) => add('added', S, `${k} › ${p.in} param ${p.name}`, msg(p.required || p.in === 'path' ? 'requiredField' : 'optionalField', { type: typeLabel(p.schema) }), p.required || p.in === 'path'),
        removed: (p) => add('removed', S, `${k} › ${p.in} param ${p.name}`, typeLabel(p.schema), true),
        changed: (p, q) => {
          const loc = `${k} › ${q.in} param ${q.name}`;
          if (!!p.required !== !!q.required && q.in !== 'path') add('changed', S, loc, msg(q.required ? 'nowRequired' : 'nowOptional'), q.required);
          text(S, loc, 'description', p.description, q.description);
          schema(p.schema, q.schema, S, loc, 'input');
        },
      });

      const rx = x.requestBody;
      const ry = y.requestBody;
      if (!rx && ry) add('added', S, `${k} › request body`, typeLabel(ry.schema), !!ry.required);
      else if (rx && !ry) add('removed', S, `${k} › request body`, '', true);
      else if (rx && ry) {
        if (rx.contentType !== ry.contentType) add('changed', S, `${k} › request body`, msg('contentType', { from: rx.contentType, to: ry.contentType }), true);
        if (!!rx.required !== !!ry.required) add('changed', S, `${k} › request body`, msg(ry.required ? 'nowRequired' : 'nowOptional'), !!ry.required);
        text(S, `${k} › request body`, 'description', rx.description, ry.description);
        schema(rx.schema, ry.schema, S, `${k} › request body`, 'input');
      }

      keyed(x.responses, y.responses, (r) => String(r.status), {
        added: (r) => add('added', S, `${k} › response ${r.status}`, r.description || ''),
        removed: (r) => add('removed', S, `${k} › response ${r.status}`, r.description || '', true),
        changed: (p, q) => {
          const loc = `${k} › response ${q.status}`;
          text(S, loc, 'description', p.description, q.description);
          if (p.schema && q.schema && p.contentType !== q.contentType) add('changed', S, loc, msg('contentType', { from: p.contentType, to: q.contentType }), true);
          schema(p.schema, q.schema, S, loc, 'output');
        },
      });
    },
  });
}

function diffJsonRpc(sa, sb, { add, text, keyed, schema }) {
  const S = 'Methods';
  if ((sa.paramStructure || 'by-name') !== (sb.paramStructure || 'by-name')) {
    add('changed', 'Settings', 'param structure', `${sa.paramStructure} → ${sb.paramStructure}`, sb.paramStructure !== 'either');
  }
  keyed(sa.methods, sb.methods, (m) => m.name, {
    added: (m) => add('added', S, m.name, m.summary || ''),
    removed: (m) => add('removed', S, m.name, m.summary || '', true),
    changed: (x, y, k) => {
      text(S, k, 'summary', x.summary, y.summary);
      text(S, k, 'description', x.description, y.description);
      if (!!x.notification !== !!y.notification) add('changed', S, k, msg(y.notification ? 'nowNotification' : 'nowRequest'), true);

      if ((sb.paramStructure || 'by-name') !== 'by-name') {
        const order = (ps) => (ps || []).map((p) => p.name).join(', ');
        if (order(x.params) !== order(y.params)) add('changed', S, `${k} › params`, msg('order', { from: order(x.params), to: order(y.params) }), true);
      }
      keyed(x.params, y.params, (p) => p.name, {
        added: (p) => add('added', S, `${k} › param ${p.name}`, msg(p.required ? 'requiredField' : 'optionalField', { type: typeLabel(p.schema) }), !!p.required),
        removed: (p) => add('removed', S, `${k} › param ${p.name}`, typeLabel(p.schema), true),
        changed: (p, q) => {
          const loc = `${k} › param ${q.name}`;
          if (!!p.required !== !!q.required) add('changed', S, loc, msg(q.required ? 'nowRequired' : 'nowOptional'), !!q.required);
          text(S, loc, 'description', p.description, q.description);
          schema(p.schema, q.schema, S, loc, 'input');
        },
      });

      const resX = x.notification ? null : x.result;
      const resY = y.notification ? null : y.result;
      if (!resX && resY) add('added', S, `${k} › result`, typeLabel(resY.schema));
      else if (resX && !resY) add('removed', S, `${k} › result`, '', true);
      else if (resX && resY) {
        text(S, `${k} › result`, 'name', resX.name, resY.name);
        schema(resX.schema, resY.schema, S, `${k} › result`, 'output');
      }

      keyed(x.errors, y.errors, (e) => String(e.code), {
        added: (e) => add('added', S, `${k} › error ${e.code}`, e.message),
        removed: (e) => add('removed', S, `${k} › error ${e.code}`, e.message),
        changed: (p, q) => {
          text(S, `${k} › error ${q.code}`, 'message', p.message, q.message);
          text(S, `${k} › error ${q.code}`, 'description', p.description, q.description);
        },
      });
    },
  });
}

function diffWebSocket(sa, sb, { add, text, keyed, schema }) {
  const S = 'Channels';
  const wa = wireSettings(sa);
  const wb = wireSettings(sb);
  const wireText = (w) => (w.envelope === 'none' ? 'none' : w.envelope === 'flat' ? `flat (${w.typeField})` : `typed (${w.typeField}, ${w.dataField})`);
  if (wireText(wa) !== wireText(wb)) add('changed', 'Wire format', 'envelope', `${wireText(wa)} → ${wireText(wb)}`, true);
  const arrow = (m) => (m.direction === 'client' ? 'client → server' : 'server → client');
  const direction = (m) => ({ code: 'direction', params: { dir: m.direction }, text: arrow(m) });
  keyed(sa.channels, sb.channels, (c) => c.address, {
    added: (c) => add('added', S, c.address, msg('messageCount', { n: c.messages?.length || 0 })),
    removed: (c) => add('removed', S, c.address, '', true),
    changed: (x, y, k) => {
      text(S, k, 'description', x.description, y.description);
      keyed(x.messages, y.messages, (m) => m.name, {
        added: (m) => add('added', S, `${k} › ${m.name}`, direction(m)),
        removed: (m) => add('removed', S, `${k} › ${m.name}`, direction(m), true),
        changed: (p, q) => {
          const loc = `${k} › ${q.name}`;
          if (p.direction !== q.direction) add('changed', S, loc, { code: 'directionChange', params: { from: p.direction, to: q.direction }, text: `direction: ${arrow(p)} → ${arrow(q)}` }, true);
          if ((p.reply || '') !== (q.reply || '')) add('changed', S, loc, { code: 'reply', params: { from: p.reply || '', to: q.reply || '' }, text: `reply: ${p.reply || 'none'} → ${q.reply || 'none'}` }, true);
          text(S, loc, 'summary', p.summary, q.summary);
          text(S, loc, 'description', p.description, q.description);
          schema(p.payload, q.payload, S, `${loc} › payload`, q.direction === 'client' ? 'input' : 'output');
        },
      });
    },
  });
}

/** For every model, whether it is reachable from input slots, output slots, or both. */
export function modelUsage(type, spec = {}) {
  const usage = new Map();
  const models = new Map((spec.models || []).map((m) => [m.name, m]));
  const visit = (node, io) =>
    walkSchema(node, (n) => {
      if (n.type !== 'ref' || !models.has(n.ref)) return;
      const set = usage.get(n.ref) || new Set();
      if (set.has(io)) return;
      usage.set(n.ref, set.add(io));
      visit(models.get(n.ref).schema, io);
    });
  if (type === 'rest') {
    for (const e of spec.endpoints || []) {
      for (const p of e.parameters || []) visit(p.schema, 'input');
      if (e.requestBody) visit(e.requestBody.schema, 'input');
      for (const r of e.responses || []) visit(r.schema, 'output');
    }
  }
  if (type === 'jsonrpc') {
    for (const m of spec.methods || []) {
      for (const p of m.params || []) visit(p.schema, 'input');
      if (m.result && !m.notification) visit(m.result.schema, 'output');
    }
  }
  if (type === 'websocket') {
    for (const c of spec.channels || []) for (const m of c.messages || []) visit(m.payload, m.direction === 'client' ? 'input' : 'output');
  }
  return usage;
}

/**
 * Models every operation references (transitively), split into the slots clients send (input)
 * and receive (output). Keys match diffProtocols locations: REST `METHOD /path`, JSON-RPC method
 * name, WebSocket `channel › message`. Same slots as modelUsage.
 */
export function operationModelRefs(type, spec = {}) {
  const models = new Map((spec.models || []).map((m) => [m.name, m]));
  const collect = (node, into) =>
    walkSchema(node, (n) => {
      if (n.type !== 'ref' || !models.has(n.ref) || into.has(n.ref)) return;
      into.add(n.ref);
      collect(models.get(n.ref).schema, into);
    });
  const op = (key, kind, inputs, outputs, extra = {}) => {
    const input = new Set();
    const output = new Set();
    for (const node of inputs) collect(node, input);
    for (const node of outputs) collect(node, output);
    return { key, kind, ...extra, input: [...input].sort(), output: [...output].sort() };
  };
  if (type === 'rest') {
    return (spec.endpoints || []).map((e) =>
      op(`${e.method} ${normalizePath(e.path)}`, 'endpoint', [...(e.parameters || []).map((p) => p.schema), e.requestBody?.schema], (e.responses || []).map((r) => r.schema)),
    );
  }
  if (type === 'jsonrpc') {
    return (spec.methods || []).map((m) => op(m.name, 'method', (m.params || []).map((p) => p.schema), m.result && !m.notification ? [m.result.schema] : []));
  }
  if (type === 'websocket') {
    return (spec.channels || []).flatMap((c) =>
      (c.messages || []).map((m) => {
        const client = m.direction === 'client';
        return op(`${c.address} › ${m.name}`, 'message', client ? [m.payload] : [], client ? [] : [m.payload], { direction: m.direction });
      }),
    );
  }
  return [];
}

const mergeUsage = (x, y) => {
  const out = new Map(x);
  for (const [k, v] of y) out.set(k, new Set([...(out.get(k) || []), ...v]));
  return out;
};

// Unused models, or models used in both directions, get the strictest rules.
const ioOf = (set) => (set?.size === 1 ? [...set][0] : 'both');

const msg = (code, params = {}) => ({ code, params });

const coreType = (n) => (!n?.type ? 'any' : n.type === 'ref' ? `ref:${n.ref}` : n.type === 'array' ? 'array' : `${n.type}:${n.format || ''}`);

const short = (s) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '(empty)';
  return t.length > 60 ? `“${t.slice(0, 57)}…”` : `“${t}”`;
};

/** major when anything breaks, minor for additions, patch for other changes. */
export function suggestBump(changes) {
  if (!changes.length) return null;
  if (changes.some((c) => c.breaking)) return 'major';
  if (changes.some((c) => c.kind === 'added')) return 'minor';
  return 'patch';
}

export function summarize(changes) {
  return {
    added: changes.filter((c) => c.kind === 'added').length,
    removed: changes.filter((c) => c.kind === 'removed').length,
    changed: changes.filter((c) => c.kind === 'changed').length,
    breaking: changes.filter((c) => c.breaking).length,
    suggestedBump: suggestBump(changes),
  };
}

// ── File diff ─────────────────────────────────────────────────────────────────

/** Line diff of every generated file; `unified` adds a git-style patch text (for MCP clients). */
export function diffFiles(a, b, { unified = false, labels = ['a', 'b'] } = {}) {
  const before = new Map(generateFiles(a).map((f) => [f.name, f]));
  const after = new Map(generateFiles(b).map((f) => [f.name, f]));
  const names = [...new Set([...after.keys(), ...before.keys()])];
  return names.map((name) => {
    const x = before.get(name)?.content ?? '';
    const y = after.get(name)?.content ?? '';
    const file = { name, language: (after.get(name) || before.get(name)).language, changed: x !== y };
    if (!file.changed) return { ...file, additions: 0, deletions: 0, hunks: [] };
    const patch = structuredPatch(name, name, x, y, '', '', { context: 3 });
    const hunks = patch.hunks.map((h) => ({ ...h, lines: h.lines.filter((l) => !l.startsWith('\\')) }));
    const count = (sign) => hunks.reduce((n, h) => n + h.lines.filter((l) => l[0] === sign).length, 0);
    return {
      ...file,
      additions: count('+'),
      deletions: count('-'),
      hunks,
      ...(unified && { patch: createTwoFilesPatch(`${labels[0]}/${name}`, `${labels[1]}/${name}`, x, y, '', '', { context: 3 }) }),
    };
  });
}
