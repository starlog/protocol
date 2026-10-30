import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../i18n.jsx';
import { moveItem, removeItem, replaceItem } from '../util.js';

/** `dismissable={false}` keeps the dialog open on Escape and backdrop clicks (e.g. while it holds unsaved text). */
export function Modal({ title, onClose, children, footer, wide, className = '', dismissable = true }) {
  const t = useT();
  useEffect(() => {
    if (!dismissable) return undefined;
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, dismissable]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => dismissable && e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''} ${className}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-header">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

export function Field({ label, hint, children, className = '' }) {
  return (
    <label className={`field ${className}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Section({ title, actions, children, count }) {
  return (
    <section className="section">
      <div className="section-header">
        <h3>
          {title}
          {count !== undefined && <span className="count">{count}</span>}
        </h3>
        <div className="section-actions">{actions}</div>
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>;
}

export function Badge({ kind, children }) {
  return <span className={`badge badge-${kind}`}>{children}</span>;
}

export function GitHubIcon({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export function MethodBadge({ method }) {
  return <span className={`method method-${method?.toLowerCase()}`}>{method}</span>;
}

/** Row of reorder / duplicate / delete buttons for list items. */
export function ItemActions({ onUp, onDown, onDuplicate, onRemove }) {
  const t = useT();
  const stop = (fn) => (e) => {
    e.stopPropagation();
    fn();
  };
  return (
    <span className="item-actions">
      {onUp && (
        <button className="icon-btn sm" title={t('common.moveUp')} onClick={stop(onUp)}>
          ↑
        </button>
      )}
      {onDown && (
        <button className="icon-btn sm" title={t('common.moveDown')} onClick={stop(onDown)}>
          ↓
        </button>
      )}
      {onDuplicate && (
        <button className="icon-btn sm" title={t('common.duplicate')} onClick={stop(onDuplicate)}>
          ⧉
        </button>
      )}
      {onRemove && (
        <button className="icon-btn sm danger" title={t('common.delete')} onClick={stop(onRemove)}>
          ×
        </button>
      )}
    </span>
  );
}

function readStored(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

function writeStored(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable: the setting lasts for this page only */
  }
}

/** State that survives reloads (per browser). */
export function useStoredState(key, fallback) {
  const [value, setValue] = useState(() => readStored(key, fallback));
  useEffect(() => writeStored(key, value), [key, value]);
  return [value, setValue];
}

/**
 * Drag handle that resizes a neighbouring panel. `edge` is the side of the panel the handle sits on:
 * 'right' grows the panel when dragged right, 'left' grows it when dragged left. Double-click resets.
 * Returns [width or null (= CSS default), handle element].
 */
export function useResizable(key, { min, max, edge = 'right' }) {
  const t = useT();
  const [width, setWidth] = useStoredState(key, null);
  const drag = useRef(null);

  const onPointerDown = (e) => {
    const panel = edge === 'right' ? e.currentTarget.previousElementSibling : e.currentTarget.nextElementSibling;
    if (!panel) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, w: panel.getBoundingClientRect().width };
    document.body.classList.add('resizing');
  };
  const onPointerMove = (e) => {
    if (!drag.current) return;
    const dx = e.clientX - drag.current.x;
    const limit = typeof max === 'function' ? max() : max;
    setWidth(Math.round(Math.min(limit, Math.max(min, drag.current.w + (edge === 'right' ? dx : -dx)))));
  };
  const onPointerUp = () => {
    drag.current = null;
    document.body.classList.remove('resizing');
  };

  const handle = (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      title={t('common.resizeHint')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => setWidth(null)}
    />
  );
  return [width, handle];
}

/**
 * List of items on the left, editor for the selected item on the right.
 * `setItems` receives an updater function so concurrent edits never go stale.
 * With `groupBy` (item → group label) the list can be shown in collapsible groups; `storageKey` names the
 * per-browser settings (grouping on/off, list width).
 */
export function MasterDetail({ items, setItems, createItem, duplicateItem, renderItem, searchText, groupBy, storageKey, addLabel, emptyText, children }) {
  const t = useT();
  const [selectedId, setSelectedId] = useState(items[0]?.id);
  const [query, setQuery] = useState('');
  const [grouped, setGrouped] = useStoredState(`group:${storageKey}`, true);
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [listWidth, splitter] = useResizable(`width:master`, { min: 180, max: () => Math.max(240, window.innerWidth * 0.45) });
  const listRef = useRef(null);
  const selected = items.find((x) => x.id === selectedId) || items[0];
  const isGrouped = Boolean(groupBy && grouped);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((x) => searchText(x).toLowerCase().includes(q)) : items;
  }, [items, query, searchText]);

  // Groups keep the order in which they first appear in the list.
  const groups = useMemo(() => {
    if (!isGrouped) return [{ name: null, items: visible }];
    const map = new Map();
    for (const item of visible) {
      const name = groupBy(item);
      map.set(name, [...(map.get(name) || []), item]);
    }
    return [...map].map(([name, list]) => ({ name, items: list }));
  }, [visible, isGrouped, groupBy]);

  // Searching always shows matches, even inside collapsed groups.
  const isOpen = (name) => Boolean(query.trim()) || !collapsed.has(name);
  const navigable = groups.flatMap((g) => (isOpen(g.name) ? g.items : []));

  useEffect(() => {
    listRef.current?.querySelector('li.active')?.scrollIntoView({ block: 'nearest' });
  }, [selected?.id]);

  const add = () => {
    const item = createItem();
    setItems((list) => [...list, item]);
    setSelectedId(item.id);
    setQuery('');
  };
  const update = (patch) => setItems((list) => replaceItem(list, selected.id, patch));
  const remove = (id) => {
    const idx = items.findIndex((x) => x.id === id);
    if (id === selected?.id) setSelectedId(items[idx + 1]?.id || items[idx - 1]?.id);
    setItems((list) => removeItem(list, id));
  };
  const duplicate = (item) => {
    const copy = duplicateItem(item);
    setItems((list) => {
      const i = list.findIndex((x) => x.id === item.id);
      return [...list.slice(0, i + 1), copy, ...list.slice(i + 1)];
    });
    setSelectedId(copy.id);
  };
  const toggleGroup = (name) =>
    setCollapsed((s) => {
      const next = new Set(s);
      next.has(name) ? next.delete(name) : next.add(name);
      return next;
    });
  const onKeyDown = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = navigable.findIndex((x) => x.id === selected?.id);
    const next = navigable[Math.min(navigable.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) setSelectedId(next.id);
  };
  // Reordering only makes sense on the plain, unfiltered list.
  const canMove = !query && !isGrouped;

  const row = (item) => {
    const active = item.id === selected?.id;
    return (
      <li key={item.id} className={active ? 'active' : ''} onClick={() => setSelectedId(item.id)} title={searchText(item)}>
        <div className="master-item">{renderItem(item)}</div>
        {active && (
          <ItemActions
            onUp={canMove ? () => setItems((l) => moveItem(l, item.id, -1)) : undefined}
            onDown={canMove ? () => setItems((l) => moveItem(l, item.id, 1)) : undefined}
            onDuplicate={() => duplicate(item)}
            onRemove={() => remove(item.id)}
          />
        )}
      </li>
    );
  };

  return (
    <div className="master-detail">
      <div className="master" style={listWidth ? { width: listWidth } : undefined}>
        <div className="master-toolbar">
          <input className="search" placeholder={t('common.filter')} value={query} onChange={(e) => setQuery(e.target.value)} />
          {groupBy && (
            <button className={`icon-btn ${grouped ? 'on' : ''}`} onClick={() => setGrouped(!grouped)} title={t(grouped ? 'common.ungroup' : 'common.group')} aria-pressed={grouped}>
              ☰
            </button>
          )}
          <button className="btn primary sm" onClick={add}>
            + {addLabel}
          </button>
        </div>
        <ul className="master-list" ref={listRef} tabIndex={0} onKeyDown={onKeyDown} aria-label={addLabel}>
          {groups.map((g) =>
            g.name === null ? (
              g.items.map(row)
            ) : (
              <li key={`group:${g.name}`} className="master-group">
                <button className="master-group-head" onClick={() => toggleGroup(g.name)} aria-expanded={isOpen(g.name)}>
                  <span className="chevron">{isOpen(g.name) ? '▾' : '▸'}</span>
                  <span className="grow">{g.name}</span>
                  <span className="count">{g.items.length}</span>
                </button>
                {isOpen(g.name) && <ul>{g.items.map(row)}</ul>}
              </li>
            ),
          )}
          {!visible.length && <li className="master-empty">{items.length ? t('common.noMatches') : emptyText}</li>}
        </ul>
      </div>
      {splitter}
      <div className="detail">{selected ? children(selected, update) : <Empty>{emptyText}</Empty>}</div>
    </div>
  );
}

/** Text input that keeps its own state and only reports on blur / Enter. */
export function CommitInput({ value, onCommit, ...props }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => text !== value && onCommit(text);
  return (
    <input
      {...props}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') setText(value);
      }}
    />
  );
}

export function Toasts({ toasts, dismiss }) {
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => dismiss(t.id)}>
          <span>{t.message}</span>
          {t.link && (
            <a href={t.link.href} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
              {t.link.label}
            </a>
          )}
        </div>
      ))}
    </div>
  );
}

export function ConfirmDialog({ title, message, confirmLabel, danger, onResult }) {
  const t = useT();
  return (
    <Modal
      title={title}
      onClose={() => onResult(false)}
      footer={
        <>
          <button className="btn" onClick={() => onResult(false)}>
            {t('common.cancel')}
          </button>
          <button className={`btn ${danger ? 'danger' : 'primary'}`} autoFocus onClick={() => onResult(true)}>
            {confirmLabel || t('common.confirm')}
          </button>
        </>
      }
    >
      <p className="confirm-message">{message}</p>
    </Modal>
  );
}
