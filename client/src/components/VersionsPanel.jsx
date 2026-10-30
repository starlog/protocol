import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useI18n, useT } from '../i18n.jsx';
import { bumpVersion, formatDate, isSemver, notesFromChanges, tagName } from '../util.js';
import { DiffSummary, DiffView } from './DiffView.jsx';
import { highlight } from './PreviewPanel.jsx';
import { ReadmeNote } from './Dialogs.jsx';
import { Field, Modal } from './ui.jsx';

/** Loads a diff whenever the pair changes. */
function useDiff(protocolId, from, to, tick) {
  const [state, setState] = useState({ diff: null, loading: false, error: '' });
  useEffect(() => {
    if (!from || !to || from === to) {
      setState({ diff: null, loading: false, error: '' });
      return;
    }
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: '' }));
    api.versions.diff(protocolId, from, to).then(
      (diff) => !cancelled && setState({ diff, loading: false, error: '' }),
      (err) => !cancelled && setState({ diff: null, loading: false, error: err.message }),
    );
    return () => {
      cancelled = true;
    };
  }, [protocolId, from, to, tick]);
  return state;
}

function VersionSelect({ value, onChange, versions, label }) {
  const t = useT();
  return (
    <label className="version-select">
      <span>{label}</span>
      <select className="mono" value={value || ''} onChange={(e) => onChange(e.target.value)}>
        <option value="current">{t('versions.currentOption')}</option>
        {versions.map((v) => (
          <option key={v.version} value={v.version}>
            v{v.version}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * What to compare when nothing was asked for: unreleased work against the latest release, or, when the
 * working copy is exactly the latest release, that release against the one before it.
 */
function defaultPair(versions, unreleased) {
  if (!versions.length) return ['', 'current'];
  if (unreleased || versions.length < 2) return [versions[0].version, 'current'];
  return [versions[1].version, versions[0].version];
}

export function VersionsPanel({ protocol, versions, dirty, githubReady, onRelease, onView, onTag, onDelete, tick, compareRequest }) {
  const { t, locale } = useI18n();
  const latest = versions[0];
  const unreleased = latest ? protocol.revision > latest.sourceRevision : true;
  const [from, setFrom] = useState(() => compareRequest?.from || defaultPair(versions, unreleased)[0]);
  const [to, setTo] = useState(() => compareRequest?.to || defaultPair(versions, unreleased)[1]);

  useEffect(() => {
    if (!compareRequest) return;
    setFrom(compareRequest.from);
    setTo(compareRequest.to);
  }, [compareRequest]);

  // Keep a sensible default pair when versions appear or disappear.
  useEffect(() => {
    const known = (v) => v === 'current' || versions.some((x) => x.version === v);
    if (!versions.length) setFrom('');
    else if (!from || !known(from) || !known(to)) {
      const [f, t2] = defaultPair(versions, unreleased);
      setFrom(f);
      setTo(t2);
    }
  }, [versions]); // eslint-disable-line react-hooks/exhaustive-deps

  const { diff, loading, error } = useDiff(protocol._id, from, to, `${tick}:${protocol.revision}`);

  return (
    <div className="versions-panel">
      <aside className="versions-list">
        <button className="btn primary block" onClick={onRelease}>
          {t('versions.releaseNew')}
        </button>
        <ul>
          <li className={`version-item current ${to === 'current' || from === 'current' ? 'in-compare' : ''}`}>
            <div className="version-head">
              <span className="mono strong">{t('versions.current')}</span>
              <span className="muted small">v{protocol.version}</span>
              {unreleased && <span className="sync sync-changed">{t(latest ? 'versions.unreleased' : 'versions.neverReleased')}</span>}
            </div>
            <div className="muted small">
              {t('versions.workingCopy')}
              {dirty ? t('versions.unsavedNote') : ''}
            </div>
          </li>
          {versions.map((v, i) => (
            <li key={v.version} className={`version-item ${[from, to].includes(v.version) ? 'in-compare' : ''}`}>
              <div className="version-head">
                <span className="mono strong">v{v.version}</span>
                {i === 0 && <span className="badge badge-muted">{t('versions.latest')}</span>}
                <span className="spacer" />
                {v.git?.tag ? (
                  <a className="tag-chip" href={v.git.tagUrl || undefined} target="_blank" rel="noreferrer" title={t('versions.tagTitle', { tag: v.git.tag, sha: v.git.commitSha?.slice(0, 7) })}>
                    🏷 {v.git.tag}
                  </a>
                ) : (
                  <span className="tag-chip untagged">{t('versions.notTagged')}</span>
                )}
              </div>
              <div className="muted small">{formatDate(v.createdAt, locale)}</div>
              {v.notes && <div className="version-notes">{v.notes}</div>}
              <div className="version-actions">
                <button className="btn sm" onClick={() => onView(v.version)}>
                  {t('versions.view')}
                </button>
                <button
                  className="btn sm"
                  onClick={() => {
                    setFrom(v.version);
                    setTo(i > 0 ? versions[i - 1].version : 'current');
                  }}
                  title={i > 0 ? t('versions.compareWith', { version: versions[i - 1].version }) : t('versions.compareWithCurrent')}
                >
                  {i > 0 ? t('versions.compareTo', { version: versions[i - 1].version }) : t('versions.compareCurrent')}
                </button>
                {!v.git?.tag && githubReady && (
                  <button className="btn sm" onClick={() => onTag(v.version)}>
                    {t('versions.tagOnGithub')}
                  </button>
                )}
                {!v.git?.tag && (
                  <button className="btn sm ghost danger-text" onClick={() => onDelete(v.version)}>
                    {t('common.delete')}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        {!versions.length && <p className="muted small pad">{t('versions.empty')}</p>}
      </aside>

      <section className="compare">
        <div className="compare-bar">
          <VersionSelect label={t('versions.from')} value={from} onChange={setFrom} versions={versions} />
          <button
            className="icon-btn"
            title={t('versions.swap')}
            onClick={() => {
              setFrom(to);
              setTo(from);
            }}
            disabled={!from}
          >
            ⇄
          </button>
          <VersionSelect label={t('versions.to')} value={to} onChange={setTo} versions={versions} />
        </div>
        {!versions.length ? (
          <div className="empty">{t('versions.emptyCompare')}</div>
        ) : from === to ? (
          <div className="empty">{t('versions.samePair')}</div>
        ) : (
          <DiffView key={`${from}→${to}`} diff={diff} loading={loading} error={error} />
        )}
      </section>
    </div>
  );
}

export function ReleaseDialog({ protocol, settings, githubReady, onClose, onReleased }) {
  const { t, lang } = useI18n();
  const [suggestion, setSuggestion] = useState(null);
  const [diff, setDiff] = useState(null);
  const [version, setVersion] = useState('');
  const [notes, setNotes] = useState('');
  const [push, setPush] = useState(githubReady);
  const [branch, setBranch] = useState(settings?.branch || 'main');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  useEffect(() => {
    api.versions.suggest(protocol._id).then((s) => {
      setSuggestion(s);
      setVersion(s.version);
      if (s.latest) api.versions.diff(protocol._id, s.latest, 'current').then(setDiff, () => {});
    }, (err) => setError({ message: err.message }));
  }, [protocol._id]);

  const latest = suggestion?.latest;
  const valid = isSemver(version);
  const tag = tagName(settings?.tagFormat, protocol, settings, version || '…');

  const release = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.versions.release(protocol._id, { version: version.trim(), notes, revision: protocol.revision, push: push && githubReady, branch, lang });
      setResult(r);
      onReleased(r);
    } catch (err) {
      setError({ message: err.message, blocked: err.data?.blocked });
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    const v = result.version;
    return (
      <Modal
        title={t('release.doneTitle', { version: v.version })}
        onClose={onClose}
        footer={
          <button className="btn primary" onClick={onClose}>
            {t('common.done')}
          </button>
        }
      >
        <div className="stack">
          <div className="callout callout-ok">
            {t('release.frozen', { name: protocol.name, version: v.version })}
          </div>
          {v.git && (
            <div className="callout">
              {t('release.committed')}{' '}
              <a href={v.git.commitUrl} target="_blank" rel="noreferrer">
                <code>{v.git.commitSha.slice(0, 7)}</code>
              </a>{' '}
              {t('release.to')} <code>{v.git.branch}</code> {t('release.andTagged')}{' '}
              <a href={v.git.tagUrl} target="_blank" rel="noreferrer">
                <code>{v.git.tag}</code>
              </a>
              .
            </div>
          )}
          {result.gitError && (
            <div className="callout callout-warn">
              {t('release.gitError', { error: result.gitError })}
            </div>
          )}
          <ReadmeNote readme={v.git?.readme} />
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title={t('release.title', { name: protocol.name })}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" onClick={release} disabled={busy || !valid || !suggestion}>
            {busy ? t('release.releasing') : t('release.submit', { version: version || '…' })}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="release-version">
          <Field label={t('common.version')} hint={latest ? t('release.latestHint', { version: latest }) : t('release.firstHint')}>
            <input className={`mono version-input ${version && !valid ? 'invalid' : ''}`} value={version} onChange={(e) => setVersion(e.target.value)} />
          </Field>
          {latest && (
            <div className="bump-buttons">
              {['patch', 'minor', 'major'].map((b) => (
                <button key={b} className={`btn sm ${bumpVersion(latest, b) === version ? 'on' : ''} ${suggestion?.bump === b ? 'suggested' : ''}`} onClick={() => setVersion(bumpVersion(latest, b))}>
                  {t(`release.bump.${b}`)} <span className="mono">{bumpVersion(latest, b)}</span>
                  {suggestion?.bump === b && <span className="suggested-label">{t('release.suggested')}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
        {version && !valid && <div className="error-text">{t('release.invalid')}</div>}

        {diff && (
          <div className="release-diff">
            <div className="muted small">
              {t('release.changesSince', { version: latest })} {diff.changes.length === 0 && t('release.none')}
            </div>
            {diff.changes.length > 0 && <DiffSummary summary={diff.summary} />}
          </div>
        )}

        <Field label={t('release.notes')} hint={t('release.notesHint')}>
          <textarea rows={6} value={notes} placeholder={t('release.notesPlaceholder')} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        {diff?.changes.length > 0 && (
          <button className="btn sm ghost self-start" onClick={() => setNotes(notesFromChanges(diff.changes, t))}>
            {t('release.draftNotes')}
          </button>
        )}

        <div className={`release-git ${githubReady ? '' : 'disabled'}`}>
          <label className="inline">
            <input type="checkbox" checked={push && githubReady} disabled={!githubReady} onChange={(e) => setPush(e.target.checked)} />
            <span>
              {t('release.pushLabel')} <code>{tag}</code>
            </span>
          </label>
          {githubReady && push && (
            <Field label={t('common.branch')} className="branch-field">
              <input className="mono" value={branch} onChange={(e) => setBranch(e.target.value)} />
            </Field>
          )}
          {!githubReady && <span className="muted small">{t('release.configureGithub')}</span>}
        </div>

        {error && (
          <div className="callout callout-error">
            <div>{error.message}</div>
            {error.blocked?.map((b) => (
              <ul key={b.id} className="blocked">
                {b.issues.map((i, n) => (
                  <li key={n}>
                    {i.location}: {i.message}
                  </li>
                ))}
              </ul>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function VersionViewer({ protocolId, version, onClose, onCompare, onRestore }) {
  const { t, locale } = useI18n();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState(null);

  useEffect(() => {
    api.versions.get(protocolId, version).then(
      (v) => {
        setData(v);
        setTab(v.files[0]?.name);
      },
      (err) => setError(err.message),
    );
  }, [protocolId, version]);

  const file = data?.files.find((f) => f.name === tab);
  return (
    <Modal
      title={`v${version}`}
      onClose={onClose}
      wide
      footer={
        data && (
          <>
            <button className="btn" onClick={() => onRestore(data)}>
              {t('viewer.restore')}
            </button>
            <button className="btn primary" onClick={() => onCompare(version)}>
              {t('viewer.compare')}
            </button>
          </>
        )
      }
    >
      {error && <div className="callout callout-error">{error}</div>}
      {data && (
        <div className="stack">
          <div className="version-meta">
            <span>
              <strong>{data.name}</strong> · {t('viewer.released', { date: formatDate(data.createdAt, locale) })}
            </span>
            {data.git?.tag && (
              <a className="tag-chip" href={data.git.tagUrl} target="_blank" rel="noreferrer">
                🏷 {data.git.tag}
              </a>
            )}
          </div>
          {data.notes && <pre className="version-notes-full">{data.notes}</pre>}
          <div className="file-pills">
            {data.files.map((f) => (
              <button key={f.name} className={`file-pill ${f.name === tab ? 'active' : ''}`} onClick={() => setTab(f.name)}>
                <span className="mono">{f.name}</span>
              </button>
            ))}
          </div>
          {file && <pre className={`code ${file.language} viewer-code`}>{highlight(file.content, file.language)}</pre>}
        </div>
      )}
    </Modal>
  );
}
