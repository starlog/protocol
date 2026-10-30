import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n.jsx';
import { TYPE_INFO, commitState } from '../util.js';

const GROUPS = ['rest', 'jsonrpc', 'websocket'];

/** Protocol switcher in the top bar: the current protocol, and a pull-down with the list, search, new and import. */
export function ProtocolMenu({ protocols, selectedId, current, dirty, onSelect, onNew, onImportFile }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef(null);
  const searchRef = useRef(null);
  const fileRef = useRef(null);
  const q = query.trim().toLowerCase();
  const visible = protocols.filter((p) => !q || `${p.name} ${p.description}`.toLowerCase().includes(q));

  useEffect(() => {
    if (!open) return undefined;
    searchRef.current?.focus();
    const onPointer = (e) => !rootRef.current?.contains(e.target) && setOpen(false);
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const pick = (id) => {
    close();
    onSelect(id);
  };
  const currentState = current && (dirty ? 'unsaved' : commitState(current));

  return (
    <div className="protocol-menu" ref={rootRef}>
      <button className={`protocol-menu-trigger ${open ? 'open' : ''}`} onClick={() => (open ? close() : setOpen(true))} aria-haspopup="listbox" aria-expanded={open} title={t('sidebar.switch')}>
        {current ? (
          <>
            <span className={`badge badge-${current.type}`}>{TYPE_INFO[current.type].label}</span>
            <span className="protocol-menu-name">{current.name}</span>
            <span className="protocol-menu-version">v{current.version}</span>
            {currentState !== 'never' && <span className={`status-dot inline ${currentState}`} />}
          </>
        ) : (
          <span className="protocol-menu-name placeholder">{t('sidebar.pick')}</span>
        )}
        <span className="protocol-menu-count">{protocols.length}</span>
        <span className="protocol-menu-caret" aria-hidden>
          ▾
        </span>
      </button>

      {open && (
        <div className="protocol-menu-panel">
          <div className="protocol-menu-toolbar">
            <input ref={searchRef} className="search" placeholder={t('sidebar.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
            <button
              className="btn primary"
              onClick={() => {
                close();
                onNew();
              }}
            >
              {t('sidebar.new')}
            </button>
            <button className="btn ghost" onClick={() => fileRef.current.click()} title={t('sidebar.importTitle')}>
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
                if (file) {
                  close();
                  onImportFile(file);
                }
              }}
            />
          </div>
          <div className="protocol-menu-list" role="listbox">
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
                      <button key={p._id} role="option" aria-selected={p._id === selectedId} className={`sidebar-item ${p._id === selectedId ? 'active' : ''}`} onClick={() => pick(p._id)}>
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
        </div>
      )}
    </div>
  );
}
