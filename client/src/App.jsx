import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { CommitDialog, GitHubSettingsDialog, NewProtocolDialog, PullDialog } from './components/Dialogs.jsx';
import { ProtocolEditor } from './components/ProtocolEditor.jsx';
import { ProtocolMenu } from './components/ProtocolMenu.jsx';
import { ReleaseDialog } from './components/VersionsPanel.jsx';
import { LANGUAGES, useI18n } from './i18n.jsx';
import { ConfirmDialog, GitHubIcon, Toasts } from './components/ui.jsx';
import { TYPE_INFO, uid } from './util.js';

const initialId = () => decodeURIComponent(window.location.hash.slice(1)) || null;

/** Outcome of "Sign in with GitHub": the server redirects back with ?github=connected|error. */
function readSignInResult() {
  const q = new URLSearchParams(window.location.search);
  if (!q.has('github')) return null;
  return { ok: q.get('github') === 'connected', login: q.get('login'), message: q.get('message') };
}

export default function App() {
  const { t, lang, setLang } = useI18n();
  const [protocols, setProtocols] = useState([]);
  const [selectedId, setSelectedId] = useState(initialId);
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [confirmState, setConfirmState] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [versionsTick, setVersionsTick] = useState(0);

  const dirty = useMemo(() => !!draft && !!saved && JSON.stringify(draft) !== JSON.stringify(saved), [draft, saved]);
  const githubReady = !!(settings?.hasToken && settings.owner && settings.repo);

  const toast = useCallback((kind, message, link) => {
    const id = uid();
    setToasts((t) => [...t, { id, kind, message, link }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);

  const confirm = (opts) => new Promise((resolve) => setConfirmState({ ...opts, resolve }));

  const refreshList = useCallback(() => api.listProtocols().then(setProtocols), []);

  useEffect(() => {
    refreshList().catch((err) => setLoadError(err.message));
    api.github.getSettings().then(setSettings, () => {});
  }, [refreshList]);

  // Back from GitHub's consent screen: report it and reopen the settings to pick a repository.
  const [signInResult, setSignInResult] = useState(readSignInResult);
  useEffect(() => {
    if (!signInResult || !settings) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    if (signInResult.ok) toast('ok', t('gh.signedInToast', { login: signInResult.login }));
    else toast('error', t('gh.signInFailed', { error: signInResult.message }));
    setSignInResult(null);
    setDialog('settings');
  }, [signInResult, settings, toast, t]);

  useEffect(() => {
    window.history.replaceState(null, '', selectedId ? `#${encodeURIComponent(selectedId)}` : window.location.pathname);
    if (!selectedId) {
      setSaved(null);
      setDraft(null);
      return;
    }
    let cancelled = false;
    api.getProtocol(selectedId).then(
      (p) => {
        if (cancelled) return;
        setSaved(p);
        setDraft(p);
      },
      () => !cancelled && setSelectedId(null),
    );
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const reloadCurrent = useCallback(async () => {
    const fresh = await api.getProtocol(selectedId);
    setSaved(fresh);
    setDraft(fresh);
  }, [selectedId]);

  // Pick up changes made elsewhere (another tab, or an MCP client) while the page is visible.
  // A protocol with unsaved edits is never replaced; saving it reports the conflict instead.
  const pollState = useRef({});
  pollState.current = { dirty, savedRevision: saved?.revision, selectedId };
  useEffect(() => {
    const poll = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const list = await api.listProtocols();
        setProtocols(list);
        const { dirty: isDirty, savedRevision, selectedId: id } = pollState.current;
        const current = list.find((p) => p._id === id);
        if (id && !current) setSelectedId(null);
        else if (current && !isDirty && savedRevision !== undefined && current.revision !== savedRevision) await reloadCurrent();
      } catch {
        /* server unreachable; try again on the next tick */
      }
    };
    const timer = setInterval(poll, 4000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [reloadCurrent]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const select = async (id) => {
    if (id === selectedId) return;
    if (dirty && !(await confirm({ title: t('app.discardTitle'), message: t('app.discardMessage', { name: draft.name }), confirmLabel: t('app.discard'), danger: true }))) return;
    setSelectedId(id);
  };

  const save = async () => {
    if (!dirty || saving) return true;
    const sent = draft;
    setSaving(true);
    try {
      const p = await api.saveProtocol(sent);
      setSaved(p);
      // Keep edits made while the request was in flight.
      setDraft((cur) => (cur === sent ? p : { ...cur, revision: p.revision, updatedAt: p.updatedAt, github: p.github }));
      await refreshList();
      return true;
    } catch (err) {
      if (err.status === 409) {
        const reload = await confirm({
          title: t('app.conflictTitle'),
          message: t('app.conflictMessage', { name: sent.name }),
          confirmLabel: t('app.reloadLatest'),
          danger: true,
        });
        if (reload) await reloadCurrent();
      } else {
        toast('error', t('app.saveFailed', { error: err.message }));
      }
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveRef = useRef(save);
  const tRef = useRef(t);
  tRef.current = t;
  saveRef.current = save;
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveRef.current().then((ok) => ok && toast('ok', tRef.current('app.saved')));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toast]);

  const create = async (form) => {
    const p = await api.createProtocol(form);
    await refreshList();
    setDialog(null);
    setSelectedId(p._id);
  };

  const importFile = async (file) => {
    try {
      const p = await api.importProtocol(JSON.parse(await file.text()));
      await refreshList();
      setSelectedId(p._id);
      toast('ok', t('app.imported', { name: p.name }));
    } catch (err) {
      toast('error', t('app.importFailed', { error: err.message }));
    }
  };

  const remove = async () => {
    const ok = await confirm({
      title: t('app.deleteTitle'),
      message: t('app.deleteMessage', { name: saved.name }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    await api.deleteProtocol(saved._id);
    setSelectedId(null);
    await refreshList();
    toast('ok', t('app.deleted'));
  };

  const duplicate = async () => {
    if (!(await save())) return;
    const p = await api.duplicateProtocol(saved._id);
    await refreshList();
    setSelectedId(p._id);
  };

  const openCommit = async () => {
    if (await save()) setDialog('commit');
  };

  // Releases snapshot the saved protocol, so unsaved edits are saved first.
  const openRelease = async () => {
    if (await save()) setDialog('release');
  };

  const afterRelease = async (r) => {
    await reloadCurrent();
    await refreshList();
    setVersionsTick((n) => n + 1);
    const v = r.version;
    if (r.gitError) toast('error', t('app.releaseTagFailed', { version: v.version, error: r.gitError }));
    else toast('ok', v.git ? t('app.releasedTagged', { version: v.version, tag: v.git.tag }) : t('app.released', { version: v.version }), v.git?.tagUrl && { href: v.git.tagUrl, label: t('app.viewTag') });
  };

  const afterCommit = async () => {
    await refreshList();
    if (selectedId) {
      const fresh = await api.getProtocol(selectedId);
      setSaved((s) => s && { ...s, github: fresh.github });
      setDraft((d) => d && { ...d, github: fresh.github });
    }
  };

  const afterPull = async (results) => {
    await refreshList();
    if (results.some((r) => r.id === selectedId && r.status !== 'failed')) {
      const fresh = await api.getProtocol(selectedId);
      setSaved(fresh);
      setDraft(fresh);
    }
    const failed = results.filter((r) => r.status === 'failed').length;
    toast(failed ? 'error' : 'ok', t('app.pulled', { ok: results.length - failed, total: results.length }));
  };

  const quickCreate = (type) => create({ name: t('welcome.new', { kind: TYPE_INFO[type].long }), type, template: true });

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>
            ⟨⟩
          </span>
          Protocol Designer
        </div>
        <ProtocolMenu
          protocols={protocols}
          selectedId={selectedId}
          current={draft && draft._id === selectedId ? { ...protocols.find((p) => p._id === selectedId), ...draft } : null}
          dirty={dirty}
          onSelect={select}
          onNew={() => setDialog('new')}
          onImportFile={importFile}
        />
        <span className="spacer" />
        {githubReady ? (
          <a className="gh-chip" href={`https://github.com/${settings.owner}/${settings.repo}/tree/${settings.branch}/${settings.basePath}`} target="_blank" rel="noreferrer">
            <GitHubIcon /> {settings.owner}/{settings.repo} <span className="muted">· {settings.branch}</span>
          </a>
        ) : (
          <span className="gh-chip muted">
            <GitHubIcon /> {t('app.notConnected')}
          </span>
        )}
        <button className="btn dark" onClick={() => setDialog('pull')} disabled={!githubReady}>
          {t('app.pull')}
        </button>
        <button className="btn dark" onClick={() => setDialog('settings')} disabled={!settings}>
          {t('app.githubSettings')}
        </button>
        <select className="lang-select" value={lang} onChange={(e) => setLang(e.target.value)} aria-label={t('common.language')} title={t('common.language')}>
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
      </header>

      <div className="workspace">
        <main className="main">
          {loadError && <div className="callout callout-error">{t('app.apiError', { error: loadError })}</div>}
          {draft ? (
            <ProtocolEditor
              key={draft._id}
              draft={draft}
              onChange={setDraft}
              dirty={dirty}
              saving={saving}
              onSave={() => save().then((ok) => ok && toast('ok', t('app.saved')))}
              onRevert={() => setDraft(saved)}
              onDelete={remove}
              onDuplicate={duplicate}
              onCommit={openCommit}
              onRelease={openRelease}
              versionsTick={versionsTick}
              onVersionsChanged={() => setVersionsTick((n) => n + 1)}
              confirm={confirm}
              toast={toast}
              githubReady={githubReady}
            />
          ) : (
            !selectedId && (
              <div className="welcome">
                <h1>{t('welcome.title')}</h1>
                <p className="muted">{t('welcome.text')}</p>
                <div className="type-cards">
                  {Object.entries(TYPE_INFO).map(([type, info]) => (
                    <button key={type} className="type-card" onClick={() => quickCreate(type)}>
                      <span className={`badge badge-${type}`}>{info.label}</span>
                      <strong>{t('welcome.new', { kind: info.long })}</strong>
                      <span className="muted small">{t('welcome.exports', { file: info.file })}</span>
                    </button>
                  ))}
                </div>
                {!githubReady && settings && (
                  <p className="muted small">
                    {t('welcome.tipBefore')}
                    <button className="link" onClick={() => setDialog('settings')}>
                      {t('welcome.tipLink')}
                    </button>
                    {t('welcome.tipAfter')}
                  </p>
                )}
              </div>
            )
          )}
        </main>
      </div>

      {dialog === 'new' && <NewProtocolDialog onClose={() => setDialog(null)} onCreate={create} />}
      {dialog === 'settings' && <GitHubSettingsDialog settings={settings} onClose={() => setDialog(null)} onSaved={setSettings} />}
      {dialog === 'commit' && (
        <CommitDialog
          protocols={protocols}
          currentId={selectedId}
          settings={settings}
          onClose={() => setDialog(null)}
          onCommitted={(r) => {
            afterCommit();
            if (!r.noChanges) toast('ok', t('app.committed', { sha: r.sha.slice(0, 7), branch: r.branch }), { href: r.url, label: t('app.viewOnGithub') });
          }}
        />
      )}
      {dialog === 'release' && saved && (
        <ReleaseDialog protocol={saved} settings={settings} githubReady={githubReady} onClose={() => setDialog(null)} onReleased={afterRelease} />
      )}
      {dialog === 'pull' && <PullDialog settings={settings} protocols={protocols} onClose={() => setDialog(null)} onPulled={afterPull} />}
      {confirmState && (
        <ConfirmDialog
          {...confirmState}
          onResult={(ok) => {
            confirmState.resolve(ok);
            setConfirmState(null);
          }}
        />
      )}
      <Toasts toasts={toasts} dismiss={(id) => setToasts((t) => t.filter((x) => x.id !== id))} />
    </div>
  );
}
