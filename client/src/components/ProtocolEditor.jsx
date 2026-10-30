import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n.jsx';
import { TYPE_INFO, commitState, downloadFile, relativeTime, slugify } from '../util.js';
import { JsonRpcEditor } from './JsonRpcEditor.jsx';
import { ModelsEditor } from './ModelsEditor.jsx';
import { PacketsPanel } from './PacketsPanel.jsx';
import { PreviewPanel } from './PreviewPanel.jsx';
import { RestEditor } from './RestEditor.jsx';
import { SettingsEditor } from './SettingsEditor.jsx';
import { VersionViewer, VersionsPanel } from './VersionsPanel.jsx';
import { WebSocketEditor } from './WebSocketEditor.jsx';
import { Badge, useResizable } from './ui.jsx';

const ITEM_EDITORS = { rest: RestEditor, jsonrpc: JsonRpcEditor, websocket: WebSocketEditor };

/** Debounced server-side generation of spec files + validation issues for the draft. */
function useExport(draft) {
  const [result, setResult] = useState(null);
  const [stale, setStale] = useState(true);
  const seq = useRef(0);
  useEffect(() => {
    setStale(true);
    const n = ++seq.current;
    const t = setTimeout(() => {
      api
        .exportDraft(draft)
        .then((r) => n === seq.current && (setResult(r), setStale(false)))
        .catch((err) => n === seq.current && setResult({ files: [], issues: [{ level: 'error', location: 'Preview', message: err.message }] }));
    }, 350);
    return () => clearTimeout(t);
  }, [draft]);
  return { result, stale };
}

/** Released versions of the protocol, reloaded after releases and saves. */
function useVersions(protocolId, revision, tick) {
  const [versions, setVersions] = useState([]);
  useEffect(() => {
    let cancelled = false;
    api.versions.list(protocolId).then((v) => !cancelled && setVersions(v), () => {});
    return () => {
      cancelled = true;
    };
  }, [protocolId, revision, tick]);
  return versions;
}

export function ProtocolEditor({ draft, onChange, dirty, saving, onSave, onRevert, onDelete, onDuplicate, onCommit, onRelease, githubReady, versionsTick, onVersionsChanged, confirm, toast }) {
  const { t, locale } = useI18n();
  const info = TYPE_INFO[draft.type];
  const [tab, setTab] = useState('items');
  const [showPreview, setShowPreview] = useState(() => {
    try {
      return localStorage.getItem('preview') !== 'off';
    } catch {
      return true;
    }
  });
  const [previewTab, setPreviewTab] = useState('issues');
  const [menu, setMenu] = useState(false);
  const [viewing, setViewing] = useState(null);
  const [compareRequest, setCompareRequest] = useState(null);
  const { result, stale } = useExport(draft);
  const [previewWidth, previewSplitter] = useResizable('width:preview', { min: 280, max: () => window.innerWidth * 0.6, edge: 'left' });
  // Re-render once a minute so "saved 3 minutes ago" stays true.
  const [, setClock] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setClock((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);
  const versions = useVersions(draft._id, draft.revision, versionsTick);
  const latest = versions[0];
  const unreleased = !latest || draft.revision > latest.sourceRevision;

  useEffect(() => {
    try {
      localStorage.setItem('preview', showPreview ? 'on' : 'off');
    } catch {
      /* storage unavailable */
    }
  }, [showPreview]);

  const setSpec = (fn) => onChange((d) => ({ ...d, spec: fn(d.spec) }));
  const set = (patch) => onChange((d) => ({ ...d, ...patch }));
  const issues = result?.issues || [];
  const errors = issues.filter((i) => i.level === 'error').length;
  const warnings = issues.length - errors;
  const ItemEditor = ITEM_EDITORS[draft.type];
  // These tabs need the whole width, so the preview panel is hidden there.
  const fullWidth = tab === 'versions' || tab === 'packets';
  const state = commitState(draft);

  const openIssues = () => {
    setShowPreview(true);
    setPreviewTab('issues');
  };

  const tagVersion = async (version) => {
    try {
      const git = await api.versions.tag(draft._id, version);
      toast('ok', t('editor.tagged', { version, tag: git.tag }), git.tagUrl && { href: git.tagUrl, label: t('app.viewOnGithub') });
      onVersionsChanged();
    } catch (err) {
      toast('error', t('editor.tagFailed', { error: err.message }));
    }
  };

  const deleteVersion = async (version) => {
    const ok = await confirm({ title: t('editor.deleteVersionTitle', { version }), message: t('editor.deleteVersionMessage'), confirmLabel: t('common.delete'), danger: true });
    if (!ok) return;
    try {
      await api.versions.remove(draft._id, version);
      onVersionsChanged();
    } catch (err) {
      toast('error', err.message);
    }
  };

  const restoreVersion = (v) => {
    onChange((d) => ({ ...d, name: v.name, description: v.description, spec: structuredClone(v.spec) }));
    setViewing(null);
    setTab('items');
    toast('ok', t('editor.restored', { version: v.version }));
  };

  return (
    <div className="editor">
      <div className="editor-header">
        <div className="title-row">
          <Badge kind={draft.type}>{info.long}</Badge>
          <input className="title-input" value={draft.name} placeholder={t('editor.namePlaceholder')} onChange={(e) => set({ name: e.target.value })} />
          <button className="version-chip" onClick={() => setTab('versions')} title={t(unreleased ? 'editor.versionTitleChanged' : 'editor.versionTitle')}>
            v{draft.version}
            {latest && !unreleased && <span className="released">{t('editor.released')}</span>}
            {unreleased && <span className="unreleased">{t(latest ? 'editor.unreleased' : 'editor.notReleased')}</span>}
          </button>
          <span className="spacer" />
          {dirty && <span className="dirty-dot">{t('editor.unsaved')}</span>}
          <button className="btn" onClick={onRevert} disabled={!dirty || saving}>
            {t('editor.revert')}
          </button>
          <button className="btn primary" onClick={onSave} disabled={!dirty || saving} title={t('editor.saveTitle')}>
            {saving ? t('editor.saving') : t('common.save')}
          </button>
          <button className="btn" onClick={onCommit} disabled={!githubReady} title={t(githubReady ? 'editor.commitTitle' : 'editor.commitDisabled')}>
            {t('editor.commit')}
          </button>
          <button className="btn primary-outline" onClick={onRelease} title={t('editor.releaseTitle')}>
            {t('editor.release')}
          </button>
          <div className="menu-wrap">
            <button className="icon-btn" onClick={() => setMenu(!menu)} aria-label={t('editor.moreActions')}>
              ⋮
            </button>
            {menu && (
              <div className="menu" onMouseLeave={() => setMenu(false)}>
                <button onClick={() => (setMenu(false), onDuplicate())}>{t('common.duplicate')}</button>
                <button
                  onClick={() => {
                    setMenu(false);
                    const design = result?.files.find((f) => f.name === 'design.json');
                    if (design) downloadFile(`${slugify(draft.name)}.design.json`, design.content, 'application/json');
                  }}
                >
                  {t('editor.exportDesign')}
                </button>
                <button className="danger" onClick={() => (setMenu(false), onDelete())}>
                  {t('editor.deleteMenu')}
                </button>
              </div>
            )}
          </div>
        </div>
        <textarea
          className="description-input"
          rows={1}
          placeholder={t('editor.descriptionPlaceholder')}
          value={draft.description}
          onChange={(e) => set({ description: e.target.value })}
        />
        <div className="meta-row muted small">
          <span>{info.file}</span>
          <span>·</span>
          <span>{t('editor.savedAgo', { time: relativeTime(draft.updatedAt, t, locale) })}</span>
          {state !== 'never' && (
            <>
              <span>·</span>
              {draft.github.lastCommitUrl ? (
                <a href={draft.github.lastCommitUrl} target="_blank" rel="noreferrer">
                  {draft.github.path}
                </a>
              ) : (
                <span>{draft.github.path}</span>
              )}
              <span className={`sync sync-${state}`}>{t(state === 'committed' ? 'editor.inSync' : 'editor.changed')}</span>
            </>
          )}
        </div>
      </div>

      <div className="tabs">
        <button className={tab === 'items' ? 'active' : ''} onClick={() => setTab('items')}>
          {t(`tab.${info.items}`)}
          <span className="count">{(draft.spec.endpoints || draft.spec.methods || draft.spec.channels).length}</span>
        </button>
        <button className={tab === 'models' ? 'active' : ''} onClick={() => setTab('models')}>
          {t('tab.models')}
          <span className="count">{draft.spec.models.length}</span>
        </button>
        <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>
          {t('tab.settings')}
        </button>
        {draft.type === 'websocket' && (
          <button className={tab === 'packets' ? 'active' : ''} onClick={() => setTab('packets')}>
            {t('tab.packets')}
          </button>
        )}
        <button className={tab === 'versions' ? 'active' : ''} onClick={() => setTab('versions')}>
          {t('tab.versions')}
          <span className="count">{versions.length}</span>
        </button>
        <span className="spacer" />
        <button className={`issue-summary ${errors ? 'has-errors' : warnings ? 'has-warnings' : 'ok'}`} onClick={openIssues}>
          {errors ? t('count.errors', { n: errors }) : t('editor.valid')}
          {warnings > 0 && ` · ${t('count.warnings', { n: warnings })}`}
        </button>
        {!showPreview && !fullWidth && (
          <button className="btn sm" onClick={() => setShowPreview(true)}>
            {t('editor.showPreview')}
          </button>
        )}
      </div>

      <div
        className={`editor-body ${showPreview && !fullWidth ? 'with-preview' : ''}`}
        style={showPreview && !fullWidth && previewWidth ? { gridTemplateColumns: `minmax(0, 1fr) auto ${previewWidth}px` } : undefined}
      >
        <div className="editor-main">
          {tab === 'items' && <ItemEditor spec={draft.spec} setSpec={setSpec} />}
          {tab === 'models' && <ModelsEditor spec={draft.spec} setSpec={setSpec} type={draft.type} />}
          {tab === 'settings' && <SettingsEditor type={draft.type} spec={draft.spec} setSpec={setSpec} />}
          {tab === 'packets' && <PacketsPanel spec={draft.spec} setSpec={setSpec} />}
          {tab === 'versions' && (
            <VersionsPanel
              protocol={draft}
              versions={versions}
              dirty={dirty}
              githubReady={githubReady}
              tick={versionsTick}
              onRelease={onRelease}
              onView={setViewing}
              onTag={tagVersion}
              onDelete={deleteVersion}
              compareRequest={compareRequest}
            />
          )}
        </div>
        {showPreview && !fullWidth && previewSplitter}
        {showPreview && !fullWidth && <PreviewPanel result={result} stale={stale} tab={previewTab} setTab={setPreviewTab} onClose={() => setShowPreview(false)} />}
      </div>
      {viewing && (
        <VersionViewer
          protocolId={draft._id}
          version={viewing}
          onClose={() => setViewing(null)}
          onRestore={restoreVersion}
          onCompare={(version) => {
            setViewing(null);
            setCompareRequest({ from: version, to: 'current', at: Date.now() });
            setTab('versions');
          }}
        />
      )}
    </div>
  );
}
