import { useRef, useState } from 'react';
import { useT } from '../i18n.jsx';
import { TYPE_INFO, commitState } from '../util.js';

const GROUPS = ['rest', 'jsonrpc', 'websocket'];

export function Sidebar({ protocols, selectedId, dirty, onSelect, onNew, onImportFile }) {
  const t = useT();
  const [query, setQuery] = useState('');
  const fileRef = useRef(null);
  const q = query.trim().toLowerCase();
  const visible = protocols.filter((p) => !q || `${p.name} ${p.description}`.toLowerCase().includes(q));

  return (
    <nav className="sidebar">
      <div className="sidebar-actions">
        <button className="btn primary block" onClick={onNew}>
          {t('sidebar.new')}
        </button>
        <button className="btn block ghost" onClick={() => fileRef.current.click()} title={t('sidebar.importTitle')}>
          {t('sidebar.import')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const file = e.target.files[0];
            e.target.value = '';
            if (file) onImportFile(file);
          }}
        />
      </div>
      <input className="search" placeholder={t('sidebar.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="sidebar-list">
        {GROUPS.map((type) => {
          const items = visible.filter((p) => p.type === type);
          if (!items.length) return null;
          return (
            <div key={type} className="sidebar-group">
              <div className="sidebar-group-title">
                <span className={`badge badge-${type}`}>{TYPE_INFO[type].label}</span>
                {TYPE_INFO[type].long}
              </div>
              {items.map((p) => {
                const state = commitState(p);
                return (
                  <button key={p._id} className={`sidebar-item ${p._id === selectedId ? 'active' : ''}`} onClick={() => onSelect(p._id)}>
                    <span className="sidebar-item-name">{p.name}</span>
                    <span className="sidebar-item-meta">
                      v{p.version} · {t(`count.${TYPE_INFO[type].items}`, { n: p.itemCount })}
                    </span>
                    {p._id === selectedId && dirty ? (
                      <span className="status-dot unsaved" title={t('state.unsaved')} />
                    ) : (
                      state !== 'never' && <span className={`status-dot ${state}`} title={t(state === 'committed' ? 'state.inSync' : 'state.changed')} />
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
        {!protocols.length && <p className="muted small pad">{t('sidebar.empty')}</p>}
        {protocols.length > 0 && !visible.length && <p className="muted small pad">{t('sidebar.noMatches')}</p>}
      </div>
    </nav>
  );
}
