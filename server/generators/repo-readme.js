// Root README.md of the GitHub repository: what the repository contains, a note that Protocol Designer
// generated it, and a "What's new" log that grows with every commit. Written in the designer's language.
// Translation is the React-free lookup shared with the web UI (same diff wording as the Versions tab).
import { changeDetail, locationText, translate } from '../../client/src/i18n-core.js';
import { diffProtocols, summarize } from '../versioning.js';
import { normalizePath } from './openapi.js';

export const README_PATH = 'README.md';
const MARKER = '<!-- protocol-designer:readme -->';
const CHANGES_START = '<!-- protocol-designer:changes -->';
const CHANGES_END = '<!-- /protocol-designer:changes -->';
/** Older "What's new" entries beyond this are dropped; the git history keeps them. */
const MAX_ENTRIES = 30;
const MAX_HIGHLIGHTS = 12;

const SPEC_FILE = { rest: 'openapi.yaml', jsonrpc: 'openrpc.json', websocket: 'asyncapi.yaml' };
const SPEC_FORMAT = { rest: 'OpenAPI 3.1', jsonrpc: 'OpenRPC 1.3', websocket: 'AsyncAPI 3.0' };
const TYPE_LABEL = { rest: 'REST', jsonrpc: 'JSON-RPC 2.0', websocket: 'WebSocket' };
const ICON = { added: '➕', removed: '➖', changed: '✏️' };

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
const link = (path) => encodeURI(path);
const code = (s) => `\`${String(s).replace(/`/g, "'")}\``;
/** First sentence of a description, for the overview table (the full text is in the details). */
const firstSentence = (s) => {
  const line = String(s || '').split('\n')[0].trim();
  const m = line.match(/^.+?[.!?。](?=\s|$)/);
  return m ? m[0] : line;
};

function table(headers, rows) {
  if (!rows.length) return [];
  return [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`), ''];
}

/** True for a README written by Protocol Designer; any other README is left alone. */
export const isGeneratedReadme = (text) => typeof text === 'string' && text.includes(MARKER);

/** "What's new" entries (markdown, newest first) of a generated README. */
export function readmeEntries(text) {
  if (!isGeneratedReadme(text)) return [];
  const start = text.indexOf(CHANGES_START);
  const end = text.indexOf(CHANGES_END);
  if (start < 0 || end < start) return [];
  return text
    .slice(start + CHANGES_START.length, end)
    .split(/\n(?=### )/)
    .map((s) => s.trim())
    .filter((s) => s.startsWith('### '));
}

const sameDesign = (a, b) => !!a && JSON.stringify(a) === JSON.stringify(b);

/**
 * Designs of a commit that differ from what the branch had (or that get a release tag).
 * items: [{ dir, design (as committed), previous (design.json on the branch before, or null), tag? }]
 */
export const changedItems = (items) => items.filter((i) => !sameDesign(i.previous, i.design) || i.tag);

/** The same changes as plain English facts, for the README writer. */
export function changeFacts(items) {
  return changedItems(items).map(({ dir, design, previous, tag }) => {
    const changes = previous ? diffProtocols(previous, design) : [];
    const ordered = [...changes.filter((c) => c.breaking), ...changes.filter((c) => !c.breaking)];
    return {
      folder: dir,
      name: design.name,
      from: previous?.version || null,
      to: design.version,
      added: !previous,
      tag: tag || null,
      summary: previous ? summarize(changes) : null,
      highlights: ordered.slice(0, 40).map((c) => `${c.kind} ${c.location}${c.detail ? `: ${c.detail}` : ''}${c.breaking ? ' (breaking)' : ''}`),
    };
  });
}

/**
 * One "What's new" entry for a commit, or null when no design changed. `summary` is optional prose.
 */
export function whatsNewEntry(lang, { date = new Date(), message, items, summary }) {
  const t = (key, params) => translate(lang, key, params);
  const changed = changedItems(items);
  if (!changed.length) return null;

  const out = [`### ${date.toISOString().slice(0, 10)} · ${esc(String(message || '').split('\n')[0]) || t('readme.entry.untitled')}`, ''];
  if (summary) out.push(summary, '');
  for (const { design, previous, tag } of changed) {
    const name = `**${esc(design.name)}**`;
    const released = tag ? ` ${t('readme.entry.tagged', { tag: code(tag) })}` : '';
    if (!previous) {
      out.push(`- ${t('readme.entry.added', { name, version: design.version, type: TYPE_LABEL[design.type] })}${released}`);
      continue;
    }
    const version = previous.version !== design.version ? `v${previous.version} → v${design.version}` : `v${design.version}`;
    const changes = diffProtocols(previous, design);
    if (!changes.length) {
      out.push(`- ${name} ${version}: ${t('readme.entry.noContractChanges')}${released}`);
      continue;
    }
    const s = summarize(changes);
    const counts = [
      s.added && t('diff.added', { n: s.added }),
      s.removed && t('diff.removed', { n: s.removed }),
      s.changed && t('diff.changed', { n: s.changed }),
      s.breaking && t('diff.breakingCount', { n: s.breaking }),
    ].filter(Boolean);
    out.push(`- ${name} ${version}: ${counts.join(' · ')}${released}`);
    // Breaking changes first, then in diff order.
    const ordered = [...changes.filter((c) => c.breaking), ...changes.filter((c) => !c.breaking)];
    for (const c of ordered.slice(0, MAX_HIGHLIGHTS)) {
      const detail = c.detail ? ` — ${esc(changeDetail(t, c))}` : '';
      out.push(`  - ${ICON[c.kind]} ${code(locationText(t, c.location))}${detail}${c.breaking ? ` **(${t('diff.breaking')})**` : ''}`);
    }
    if (ordered.length > MAX_HIGHLIGHTS) out.push(`  - ${t('readme.entry.more', { n: ordered.length - MAX_HIGHLIGHTS })}`);
  }
  return out.join('\n');
}

function contentsText(t, spec, type) {
  const models = t('readme.count.models', { n: spec.models?.length || 0 });
  if (type === 'rest') return `${t('count.endpoints', { n: spec.endpoints?.length || 0 })} · ${models}`;
  if (type === 'jsonrpc') return `${t('count.methods', { n: spec.methods?.length || 0 })} · ${models}`;
  const messages = (spec.channels || []).reduce((n, c) => n + (c.messages?.length || 0), 0);
  return `${t('count.channels', { n: spec.channels?.length || 0 })} · ${t('readme.count.messages', { n: messages })} · ${models}`;
}

function protocolSection(t, { dir, design, latestTag }, summary) {
  const { spec = {}, type } = design;
  const out = [`### ${esc(design.name)}`, ''];
  if (design.description) out.push(...design.description.trim().split('\n').map((l) => `> ${l}`), '');
  if (summary) out.push(summary, '');

  const servers = (spec.servers || []).filter((s) => s.url).map((s) => `${code(s.url)}${s.description ? ` (${esc(s.description)})` : ''}`);
  const facts = [
    [t('readme.fact.type'), `${TYPE_LABEL[type]} · ${SPEC_FORMAT[type]}`],
    [t('readme.fact.version'), `v${design.version}`],
    [t('readme.fact.latestTag'), latestTag ? code(latestTag) : t('readme.none')],
    [t('readme.fact.servers'), servers.join(', ') || t('readme.none')],
  ];
  if (type === 'rest') facts.push([t('readme.fact.auth'), spec.auth?.type && spec.auth.type !== 'none' ? code(spec.auth.type) : t('readme.none')]);
  if (type === 'jsonrpc') facts.push([t('readme.fact.paramStructure'), code(spec.paramStructure || 'either')]);
  facts.push([t('readme.fact.folder'), `[${code(`${dir}/`)}](${link(`${dir}/`)})`]);
  out.push(...table([t('readme.col.item'), t('readme.col.value')], facts));

  if (type === 'rest') {
    out.push(`#### ${t('readme.endpoints')}`, '');
    out.push(...table([t('readme.col.method'), t('readme.col.path'), t('readme.col.tag'), t('readme.col.summary')], (spec.endpoints || []).map((e) => [code(e.method), code(normalizePath(e.path)), e.tags?.[0] || '', e.summary || ''])));
  }
  if (type === 'jsonrpc') {
    out.push(`#### ${t('readme.methods')}`, '');
    out.push(...table([t('readme.col.name'), t('readme.col.kind'), t('readme.col.summary')], (spec.methods || []).map((m) => [code(m.name), t(m.notification ? 'readme.kind.notification' : 'readme.kind.call'), m.summary || ''])));
  }
  if (type === 'websocket') {
    out.push(`#### ${t('readme.channels')}`, '');
    const rows = (spec.channels || []).flatMap((c) => (c.messages || []).map((m) => [code(c.address), code(m.name), t(`dir.${m.direction}`), m.summary || '']));
    out.push(...table([t('readme.col.channel'), t('readme.col.message'), t('readme.col.direction'), t('readme.col.summary')], rows));
  }
  if (spec.models?.length) out.push(`#### ${t('readme.models')}`, '', spec.models.map((m) => code(m.name)).join(', '), '');

  out.push(
    `**${t('readme.files')}:** [${SPEC_FILE[type]}](${link(`${dir}/${SPEC_FILE[type]}`)}) (${SPEC_FORMAT[type]}) · [README.md](${link(`${dir}/README.md`)}) (${t('readme.fullReference')}) · [design.json](${link(`${dir}/design.json`)}) (${t('readme.designFile')})`,
    '',
  );
  return out;
}

/**
 * The whole README. protocols: [{ dir, design, latestTag }]; entries: "What's new" markdown, newest first;
 * prose (optional, from the README writer): { overview, protocols: { [dir]: summary } }.
 */
export function buildRepoReadme(lang, { repo, branch, tagFormat, protocols, entries = [], prose = null }) {
  const t = (key, params) => translate(lang, key, params);
  const list = [...protocols].sort((a, b) => a.design.name.localeCompare(b.design.name));
  const out = [MARKER, `<!-- ${t('readme.notice')} -->`, '', `# ${repo}`, '', `> ${t('readme.generatedBy')}`, '', t('readme.intro', { n: list.length }), ''];
  if (prose?.overview) out.push(prose.overview, '');

  out.push(`## ${t('readme.protocols')}`, '');
  out.push(
    ...table(
      [t('readme.col.protocol'), t('readme.col.type'), t('readme.col.version'), t('readme.col.spec'), t('readme.col.contents'), t('readme.col.description')],
      list.map(({ dir, design }) => [
        `[${esc(design.name)}](${link(`${dir}/`)})`,
        TYPE_LABEL[design.type],
        `v${design.version}`,
        `[${SPEC_FILE[design.type]}](${link(`${dir}/${SPEC_FILE[design.type]}`)})`,
        contentsText(t, design.spec || {}, design.type),
        firstSentence(design.description),
      ]),
    ),
  );

  out.push(`## ${t('readme.details')}`, '');
  for (const p of list) out.push(...protocolSection(t, p, prose?.protocols?.[p.dir]));

  out.push(`## ${t('readme.layout')}`, '', '```text', `${repo}/`, `├── README.md   ${t('readme.layout.readme')}`);
  const dirs = list.map((p) => p.dir);
  dirs.forEach((dir, i) => {
    const last = i === dirs.length - 1;
    const p = list[i];
    out.push(`${last ? '└──' : '├──'} ${dir}/`);
    const indent = last ? '    ' : '│   ';
    out.push(`${indent}├── ${SPEC_FILE[p.design.type]}`, `${indent}├── README.md`, `${indent}└── design.json`);
  });
  out.push('```', '');

  out.push(`## ${t('readme.howTo')}`, '');
  out.push(`- ${t('readme.howTo.specs')}`, `- ${t('readme.howTo.edit', { branch: code(branch) })}`, `- ${t('readme.howTo.tags', { format: code(tagFormat) })}`, '');

  out.push(`## ${t('readme.whatsNew')}`, '', CHANGES_START, '', entries.slice(0, MAX_ENTRIES).join('\n\n') || t('readme.whatsNew.empty'), '', CHANGES_END, '');
  out.push('---', '', `<sub>${t(prose ? 'readme.footer.ai' : 'readme.footer', { date: new Date().toISOString().slice(0, 10) })}</sub>`, '');
  return out.join('\n');
}
