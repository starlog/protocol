import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { LANGUAGES, useI18n, useT } from '../i18n.jsx';
import { TYPE_INFO, commitState, slugify } from '../util.js';
import { Field, GitHubIcon, Modal } from './ui.jsx';

export function NewProtocolDialog({ onClose, onCreate }) {
  const tr = useT();
  const [form, setForm] = useState({ name: '', type: 'rest', version: '1.0.0', template: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await onCreate(form);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={tr('new.title')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {tr('common.cancel')}
          </button>
          <button className="btn primary" form="new-protocol" disabled={!form.name.trim() || busy}>
            {tr('new.create')}
          </button>
        </>
      }
    >
      <form id="new-protocol" onSubmit={submit} className="stack">
        <div className="type-cards">
          {Object.keys(TYPE_INFO).map((t) => (
            <button type="button" key={t} className={`type-card ${form.type === t ? 'active' : ''}`} onClick={() => setForm({ ...form, type: t })}>
              <span className={`badge badge-${t}`}>{TYPE_INFO[t].label}</span>
              <strong>{TYPE_INFO[t].long}</strong>
              <span className="muted small">{tr(`new.desc.${t}`)}</span>
            </button>
          ))}
        </div>
        <div className="grid-2">
          <Field label={tr('common.name')}>
            <input autoFocus value={form.name} placeholder={tr('new.namePlaceholder')} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label={tr('common.version')}>
            <input value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} />
          </Field>
        </div>
        <label className="inline">
          <input type="checkbox" checked={form.template} onChange={(e) => setForm({ ...form, template: e.target.checked })} />
          <span>{tr('new.template')}</span>
        </label>
        {error && <div className="error-text">{error}</div>}
      </form>
    </Modal>
  );
}

/** Callback URL to register in the GitHub OAuth app (the server must be reachable at this origin). */
const oauthCallbackUrl = () => `${window.location.origin}/api/github/oauth/callback`;

export function GitHubSettingsDialog({ settings, onClose, onSaved }) {
  const t = useT();
  const [form, setForm] = useState({ ...settings, token: '', oauthClientSecret: '' });
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState(null);
  const [authTab, setAuthTab] = useState(settings.tokenSource === 'settings' || settings.tokenSource === 'env' ? 'token' : 'oauth');
  const [repos, setRepos] = useState(null);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const connectedAs = settings.tokenSource === 'oauth' ? settings.oauth?.login : null;

  // Once connected, offer the account's repositories instead of typing owner / repo.
  useEffect(() => {
    if (!settings.hasToken) {
      setRepos(null);
      return undefined;
    }
    let cancelled = false;
    api.github.repos().then(
      (list) => !cancelled && setRepos(list),
      () => !cancelled && setRepos([]),
    );
    return () => {
      cancelled = true;
    };
  }, [settings.hasToken, settings.tokenPreview]);

  const save = async () => {
    setBusy(true);
    try {
      const saved = await api.github.saveSettings(form);
      onSaved(saved);
      setForm({ ...saved, token: '', oauthClientSecret: '' });
      return saved;
    } finally {
      setBusy(false);
    }
  };
  const saveAndTest = async () => {
    setTest({ pending: true });
    try {
      await save();
      setTest({ ok: true, ...(await api.github.test()) });
    } catch (err) {
      setTest({ ok: false, error: err.message });
    }
  };
  // The settings (client ID / secret, repository) are saved first: the browser leaves the page.
  const signIn = async () => {
    try {
      await save();
      api.github.signIn(window.location.hash);
    } catch (err) {
      setTest({ ok: false, error: err.message });
    }
  };
  const signOut = async () => {
    setBusy(true);
    try {
      const saved = await api.github.disconnect();
      onSaved(saved);
      setTest(saved.revoked === false ? { ok: false, error: t('gh.revokeFailed') } : null);
    } catch (err) {
      setTest({ ok: false, error: err.message });
    } finally {
      setBusy(false);
    }
  };

  const pickedRepo = repos?.find((r) => r.owner === form.owner && r.repo === form.repo)?.fullName || '';
  const canSignIn = !!form.oauthClientId?.trim() && (settings.hasOAuthClient || !!form.oauthClientSecret.trim());
  const secretPlaceholder = settings.hasOAuthClient ? t(settings.oauthClientSource === 'env' ? 'gh.secretStoredEnv' : 'gh.secretStored') : '';

  return (
    <Modal
      title={t('gh.title')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={saveAndTest} disabled={busy}>
            {t('gh.saveTest')}
          </button>
          <button className="btn primary" onClick={() => save().then(onClose, (e) => setTest({ ok: false, error: e.message }))} disabled={busy}>
            {t('common.save')}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="auth-box">
          <div className="auth-head">
            <span className="field-label">{t('gh.connection')}</span>
            {settings.hasToken ? (
              <span className="auth-state ok">
                {connectedAs ? (
                  <>
                    <GitHubIcon /> {t('gh.signedInAs', { login: connectedAs })}
                    {settings.oauth.scopes.length > 0 && <span className="muted"> · {t('gh.scopes', { scopes: settings.oauth.scopes.join(', ') })}</span>}
                  </>
                ) : (
                  t(settings.tokenSource === 'env' ? 'gh.usingEnvToken' : 'gh.usingToken', { preview: settings.tokenPreview })
                )}
              </span>
            ) : (
              <span className="auth-state muted">{t('gh.notConnected')}</span>
            )}
            <span className="spacer" />
            {settings.hasToken && settings.tokenSource !== 'env' && (
              <button className="btn sm" onClick={signOut} disabled={busy}>
                {t(connectedAs ? 'gh.signOut' : 'gh.removeToken')}
              </button>
            )}
          </div>
          <div className="subtabs">
            <button className={authTab === 'oauth' ? 'active' : ''} onClick={() => setAuthTab('oauth')}>
              {t('gh.tabOAuth')}
            </button>
            <button className={authTab === 'token' ? 'active' : ''} onClick={() => setAuthTab('token')}>
              {t('gh.tabToken')}
            </button>
          </div>
          {authTab === 'oauth' ? (
            <div className="stack">
              {!settings.hasOAuthClient && (
                <p className="muted small">
                  {t('gh.oauthSetupBefore')}
                  <a href={`${settings.webUrl}/settings/applications/new`} target="_blank" rel="noreferrer">
                    {t('gh.oauthSetupLink')}
                  </a>
                  {t('gh.oauthSetupAfter')}
                </p>
              )}
              <Field label={t('gh.callbackUrl')} hint={t('gh.callbackUrlHint')}>
                <input className="mono" readOnly value={oauthCallbackUrl()} onFocus={(e) => e.target.select()} />
              </Field>
              <div className="grid-2">
                <Field label={t('gh.clientId')}>
                  <input className="mono" value={form.oauthClientId || ''} placeholder="Ov23li…" autoComplete="off" onChange={set('oauthClientId')} />
                </Field>
                <Field label={t('gh.clientSecret')} hint={t('gh.clientSecretHint')}>
                  <input type="password" className="mono" autoComplete="off" value={form.oauthClientSecret} placeholder={secretPlaceholder} onChange={set('oauthClientSecret')} />
                </Field>
              </div>
              <div className="signin-row">
                <button className="btn github-signin" onClick={signIn} disabled={busy || !canSignIn}>
                  <GitHubIcon size={16} /> {t(connectedAs ? 'gh.signInAgain' : 'gh.signIn')}
                </button>
                <span className="muted small">{t('gh.signInHint')}</span>
              </div>
            </div>
          ) : (
            <Field
              label={t('gh.token')}
              hint={
                <>
                  {t('gh.tokenHintBefore')}
                  <b>{t('gh.tokenHintScope')}</b>
                  {t('gh.tokenHintMiddle')}
                  <a href={`${settings.webUrl}/settings/personal-access-tokens/new`} target="_blank" rel="noreferrer">
                    {t('gh.tokenHintLink')}
                  </a>
                  {t('gh.tokenHintAfter')}
                </>
              }
            >
              <input
                type="password"
                autoComplete="off"
                value={form.token}
                placeholder={settings.hasToken && !connectedAs ? t(settings.tokenSource === 'env' ? 'gh.tokenStoredEnv' : 'gh.tokenStored', { preview: settings.tokenPreview }) : 'github_pat_…'}
                onChange={set('token')}
              />
            </Field>
          )}
        </div>
        {repos?.length > 0 && (
          <Field label={t('gh.pickRepo')} hint={t('gh.pickRepoHint')}>
            <select
              value={pickedRepo}
              onChange={(e) => {
                const r = repos.find((x) => x.fullName === e.target.value);
                if (r) setForm({ ...form, owner: r.owner, repo: r.repo });
              }}
            >
              <option value="">{t('gh.pickRepoPlaceholder')}</option>
              {repos.map((r) => (
                <option key={r.fullName} value={r.fullName}>
                  {r.fullName}
                  {r.private ? ` (${t('gh.private')})` : ''}
                </option>
              ))}
            </select>
          </Field>
        )}
        <div className="grid-2">
          <Field label={t('gh.owner')} hint={t('gh.ownerHint')}>
            <input value={form.owner} placeholder="acme" onChange={set('owner')} />
          </Field>
          <Field label={t('gh.repo')}>
            <input value={form.repo} placeholder="api-specs" onChange={set('repo')} />
          </Field>
          <Field label={t('gh.branch')}>
            <input value={form.branch} placeholder="main" onChange={set('branch')} />
          </Field>
          <Field label={t('gh.basePath')} hint={t('gh.basePathHint')}>
            <input value={form.basePath} placeholder="protocols" onChange={set('basePath')} />
          </Field>
        </div>
        <div className="grid-2">
          <Field label={t('gh.authorName')} hint={t('gh.authorNameHint')}>
            <input value={form.authorName} onChange={set('authorName')} />
          </Field>
          <Field label={t('gh.authorEmail')}>
            <input value={form.authorEmail} onChange={set('authorEmail')} />
          </Field>
        </div>
        <Field label={t('gh.tagFormat')} hint={t('gh.tagFormatHint')}>
          <input className="mono" value={form.tagFormat || ''} placeholder="{name}/v{version}" onChange={set('tagFormat')} />
        </Field>
        <Field label={t('gh.apiUrl')} hint={t('gh.apiUrlHint')}>
          <input className="mono" value={form.apiUrl} onChange={set('apiUrl')} />
        </Field>
        {test?.pending && <div className="callout">{t('gh.testing')}</div>}
        {test?.ok === true && (
          <div className={`callout ${test.canPush ? 'callout-ok' : 'callout-warn'}`}>
            {t('gh.connected')}{' '}
            <a href={test.url} target="_blank" rel="noreferrer">
              {test.fullName}
            </a>{' '}
            {t('gh.repoInfo', { visibility: t(test.private ? 'gh.private' : 'gh.public'), branch: test.defaultBranch })}{' '}
            {t(test.canPush ? 'gh.canPush' : 'gh.cannotPush')}
          </div>
        )}
        {test?.ok === false && <div className="callout callout-error">{test.error}</div>}
      </div>
    </Modal>
  );
}

/** What a commit or release did to the repository README.md (and whether Claude wrote its summaries). */
export function ReadmeNote({ readme }) {
  const t = useT();
  if (!readme || readme.status === 'unchanged') return null;
  if (readme.status === 'kept') return <div className="callout small">{t('readmeNote.kept')}</div>;
  const language = LANGUAGES.find((l) => l.code === readme.lang)?.label || readme.lang;
  return (
    <div className={`callout small ${readme.ai === 'failed' ? 'callout-warn' : ''}`}>
      {t(readme.status === 'created' ? 'readmeNote.created' : 'readmeNote.updated', { language })}{' '}
      {readme.ai === 'claude' && t('readmeNote.ai')}
      {readme.ai === 'off' && t('readmeNote.aiOff')}
      {readme.ai === 'failed' && t('readmeNote.aiFailed', { error: readme.aiError })}
    </div>
  );
}

export function CommitDialog({ protocols, currentId, settings, onClose, onCommitted }) {
  const { t, lang } = useI18n();
  const [selected, setSelected] = useState(() => new Set([currentId, ...protocols.filter((p) => commitState(p) === 'changed').map((p) => p._id)].filter(Boolean)));
  const [branch, setBranch] = useState(settings.branch || 'main');
  const [branches, setBranches] = useState([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  useEffect(() => {
    api.github.branches().then(setBranches, () => {});
  }, []);

  const chosen = protocols.filter((p) => selected.has(p._id));
  const defaultMessage = chosen.length === 1 ? t('commit.defaultOne', { name: chosen[0].name, version: chosen[0].version }) : t('commit.defaultMany', { n: chosen.length });
  const dirFor = (p) => p.github?.path || [settings.basePath, slugify(p.name)].filter(Boolean).join('/');

  const toggle = (id) => {
    const next = new Set(selected);
    next.has(id) ? next.delete(id) : next.add(id);
    setSelected(next);
  };

  const commit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.github.commit({ protocolIds: [...selected], branch, message: message.trim() || defaultMessage, lang });
      setResult(r);
      onCommitted(r);
    } catch (err) {
      setError({ message: err.message, blocked: err.data?.blocked });
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    return (
      <Modal
        title={t('commit.doneTitle')}
        onClose={onClose}
        footer={
          <button className="btn primary" onClick={onClose}>
            {t('common.done')}
          </button>
        }
      >
        <div className="stack">
          <div className={`callout ${result.noChanges ? 'callout-warn' : 'callout-ok'}`}>
            {result.noChanges ? (
              <>{t('commit.noChanges', { branch: result.branch })}</>
            ) : (
              <>
                {t('commit.created')}{' '}
                <a href={result.url} target="_blank" rel="noreferrer">
                  <code>{result.sha.slice(0, 7)}</code>
                </a>{' '}
                {t('commit.on')} <code>{result.branch}</code>
                {result.createdBranch && t('commit.newBranch')}.
              </>
            )}
          </div>
          <ReadmeNote readme={result.readme} />
          <ul className="file-list">
            {result.files.map((f) => (
              <li key={f} className="mono small">
                {f}
              </li>
            ))}
          </ul>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title={t('commit.title', { repo: `${settings.owner}/${settings.repo}` })}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" onClick={commit} disabled={busy || !selected.size}>
            {busy ? t('commit.committing') : t('commit.submit', { n: selected.size })}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="commit-list">
          {protocols.map((p) => {
            const state = commitState(p);
            return (
              <label key={p._id} className={`commit-item ${selected.has(p._id) ? 'on' : ''}`}>
                <input type="checkbox" checked={selected.has(p._id)} onChange={() => toggle(p._id)} />
                <span className={`badge badge-${p.type}`}>{TYPE_INFO[p.type].label}</span>
                <span className="grow">
                  <strong>{p.name}</strong> <span className="muted small">v{p.version}</span>
                  <span className="mono small muted block">{dirFor(p)}/</span>
                </span>
                <span className={`sync sync-${state}`}>{t(state === 'never' ? 'commit.new' : state === 'changed' ? 'commit.changed' : 'commit.inSync')}</span>
              </label>
            );
          })}
        </div>
        <div className="grid-2">
          <Field label={t('common.branch')} hint={t('commit.branchHint')}>
            <input className="mono" list="branch-list" value={branch} onChange={(e) => setBranch(e.target.value)} />
            <datalist id="branch-list">
              {branches.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
          </Field>
          <Field label={t('commit.files')}>
            <span className="muted small file-kinds">{t('commit.filesList')}</span>
          </Field>
        </div>
        <Field label={t('commit.message')}>
          <textarea rows={3} value={message} placeholder={defaultMessage} onChange={(e) => setMessage(e.target.value)} />
        </Field>
        {error && (
          <div className="callout callout-error">
            <div>{error.message}</div>
            {error.blocked?.map((b) => (
              <div key={b.id} className="blocked">
                <strong>{b.name}</strong>
                <ul>
                  {b.issues.map((i, n) => (
                    <li key={n}>
                      {i.location}: {i.message}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function PullDialog({ settings, protocols, onClose, onPulled }) {
  const t = useT();
  const [branch, setBranch] = useState(settings.branch || 'main');
  const [remote, setRemote] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState(null);

  const load = (b) => {
    setRemote(null);
    setError('');
    api.github.remote(b).then(
      (r) => {
        setRemote(r.paths);
        setSelected(new Set(r.paths));
      },
      (err) => setError(err.message),
    );
  };
  useEffect(() => load(branch), []); // eslint-disable-line react-hooks/exhaustive-deps

  const localFor = (path) => protocols.find((p) => p.github?.path && `${p.github.path}/design.json` === path);

  const pull = async () => {
    setBusy(true);
    try {
      const r = await api.github.pull({ paths: [...selected], branch });
      setResults(r);
      onPulled(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t('pull.title', { repo: `${settings.owner}/${settings.repo}` })}
      onClose={onClose}
      footer={
        results ? (
          <button className="btn primary" onClick={onClose}>
            {t('common.done')}
          </button>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button className="btn primary" onClick={pull} disabled={busy || !selected.size}>
              {busy ? t('pull.pulling') : t('pull.submit', { n: selected.size })}
            </button>
          </>
        )
      }
    >
      <div className="stack">
        {!results && (
          <>
            <div className="row">
              <Field label={t('common.branch')} className="grow">
                <input className="mono" value={branch} onChange={(e) => setBranch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load(branch)} />
              </Field>
              <button className="btn" onClick={() => load(branch)}>
                {t('pull.refresh')}
              </button>
            </div>
            <p className="muted small">{t('pull.warning')}</p>
            {remote === null && !error && <div className="muted">{t('common.loading')}</div>}
            {remote?.length === 0 && <div className="muted">{t('pull.empty', { path: settings.basePath || '/' })}</div>}
            {remote?.length > 0 && (
              <div className="commit-list">
                {remote.map((path) => {
                  const local = localFor(path);
                  return (
                    <label key={path} className={`commit-item ${selected.has(path) ? 'on' : ''}`}>
                      <input
                        type="checkbox"
                        checked={selected.has(path)}
                        onChange={() => {
                          const next = new Set(selected);
                          next.has(path) ? next.delete(path) : next.add(path);
                          setSelected(next);
                        }}
                      />
                      <span className="mono small grow">{path}</span>
                      <span className="muted small">{local ? t('pull.overwrites', { name: local.name }) : t('pull.new')}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </>
        )}
        {results && (
          <ul className="file-list">
            {results.map((r) => (
              <li key={r.path}>
                <span className={`sync sync-${r.status === 'failed' ? 'error' : 'committed'}`}>{t(`pull.status.${r.status}`)}</span> <span className="mono small">{r.path}</span>
                {r.error && <div className="error-text small">{r.error}</div>}
              </li>
            ))}
          </ul>
        )}
        {error && <div className="callout callout-error">{error}</div>}
      </div>
    </Modal>
  );
}
