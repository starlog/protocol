import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { completionsAt } from '../../../shared/completion.js';
import { TEXT_FORMATS, dataToText, itemToText, parseItemText, readText } from '../../../shared/item-text.js';
import { useT } from '../i18n.jsx';
import { Modal, useStoredState } from './ui.jsx';

const LINE_HEIGHT = 20;
const FORMAT_LABEL = { json: 'JSON', yaml: 'YAML' };
const SPEC_NAME = { rest: 'OpenAPI', jsonrpc: 'OpenRPC', websocket: 'AsyncAPI' };

/**
 * Edits part of a design as JSON or YAML text.
 * - `toText(format)` is the untouched text in a format; `parse(text, format)` returns { value, issues }
 *   (value is null when there are errors). Errors block applying; warnings are shown once, then accepted.
 * - `formats` lists the formats the user can switch between; switching converts the current text.
 * - `complete(text, cursor, format, data)` returns completions at the cursor (see completionsAt).
 */
export function TextEditDialog({ title, hint, formats, format: initialFormat, onFormatChange, formatNote, toText, parse, complete, onApply, onClose }) {
  const t = useT();
  const [format, setFormat] = useState(initialFormat);
  const [text, setText] = useState(() => toText(initialFormat));
  const [checked, setChecked] = useState(null); // { text, issues } of the last check
  const [menu, setMenu] = useState(null); // completions: { from, to, items, index, x, y, above }
  const areaRef = useRef(null);
  const gutterRef = useRef(null);
  const caretAfter = useRef(null); // cursor position to restore after a programmatic edit
  const lastData = useRef(null); // last text that parsed, for completions that depend on neighbouring values
  const pristine = useMemo(() => toText(format), [toText, format]);
  const dirty = text !== pristine;
  const lineCount = useMemo(() => text.split('\n').length, [text]);
  const current = checked?.text === text ? checked.issues : null;
  const errors = current?.filter((i) => i.level === 'error') || [];
  const warnings = current?.filter((i) => i.level === 'warning') || [];
  const markedLines = new Map((checked?.issues || []).map((i) => [i.line, i.level]).reverse());

  const jump = (issue) => {
    const area = areaRef.current;
    area.focus();
    area.setSelectionRange(issue.offset, issue.offset);
    area.scrollTop = Math.max(0, (issue.line - 1) * LINE_HEIGHT - area.clientHeight / 3);
  };

  /** Shows a syntax problem found while reformatting or converting. */
  const showSyntaxError = (issue) => {
    setChecked({ text, issues: [issue] });
    jump(issue);
  };

  useEffect(() => {
    const read = readText(text, format);
    if (!read.error) lastData.current = read.data;
  }, [text, format]);

  useEffect(() => {
    if (caretAfter.current === null) return;
    const area = areaRef.current;
    area.focus();
    area.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = null;
  });

  /** Opens (or refreshes) the completion menu for the cursor; closes it when nothing fits. */
  const suggest = (value, cursor) => {
    const found = complete?.(value, cursor, format, lastData.current);
    if (!found) return setMenu(null);
    const area = areaRef.current;
    const style = getComputedStyle(area);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `${style.fontSize} ${style.fontFamily}`;
    const charWidth = ctx.measureText('M').width;
    const lineStart = value.lastIndexOf('\n', found.from - 1) + 1;
    const line = value.slice(0, found.from).split('\n').length;
    const x = area.offsetLeft + parseFloat(style.paddingLeft) + (found.from - lineStart) * charWidth - area.scrollLeft;
    const top = area.offsetTop + parseFloat(style.paddingTop) + (line - 1) * LINE_HEIGHT - area.scrollTop;
    const above = top + LINE_HEIGHT + 220 > area.offsetTop + area.clientHeight;
    setMenu({ ...found, index: 0, x: Math.max(0, x), y: above ? top : top + LINE_HEIGHT, above });
  };

  const accept = (item) => {
    const next = text.slice(0, menu.from) + item.insert + text.slice(menu.to);
    const cursor = menu.from + (item.caret ?? item.insert.length);
    setText(next);
    caretAfter.current = cursor;
    // A key leads straight into its values ("method: " → GET, POST…).
    setTimeout(() => suggest(next, cursor));
  };

  const onChange = (e) => {
    const { value, selectionStart } = e.target;
    setText(value);
    const typed = e.nativeEvent.inputType === 'insertText';
    if (typed || (menu && e.nativeEvent.inputType?.startsWith('delete'))) suggest(value, selectionStart);
    else setMenu(null);
  };

  const check = () => {
    const result = parse(text, format);
    setChecked({ text, issues: result.issues });
    const firstError = result.issues.find((i) => i.level === 'error');
    if (firstError) jump(firstError);
    return result;
  };

  const apply = () => {
    // Warnings that were already shown for this exact text don't stop the second attempt.
    const acknowledged = current && !errors.length;
    const result = check();
    if (!result.value) return;
    if (result.issues.length && !acknowledged) return;
    onApply(result.value);
    onClose();
  };

  const reformat = () => {
    const read = readText(text, format);
    if (read.error) showSyntaxError(read.error);
    else setText(dataToText(read.data, format));
  };

  const switchTo = (next) => {
    if (next === format) return;
    let converted = toText(next);
    if (dirty) {
      const read = readText(text, format);
      if (read.error) return showSyntaxError({ ...read.error, code: 'textEdit.format.switchFailed' });
      converted = dataToText(read.data, next);
    }
    setFormat(next);
    setText(converted);
    setChecked(null);
    setMenu(null);
    onFormatChange?.(next);
  };

  const onKeyDown = (e) => {
    if (menu) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = menu.items.length;
        return setMenu({ ...menu, index: (menu.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n });
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        return accept(menu.items[menu.index]);
      }
      if (e.key === 'Escape') {
        // Close the menu only, not the dialog.
        e.preventDefault();
        e.stopPropagation();
        return setMenu(null);
      }
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) setMenu(null);
    }
    if (e.ctrlKey && e.code === 'Space') {
      e.preventDefault();
      return suggest(text, e.currentTarget.selectionStart);
    }
    if ((e.metaKey || e.ctrlKey) && (e.key === 'Enter' || e.key === 's')) {
      e.preventDefault();
      apply();
    } else if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const el = e.currentTarget;
      const { selectionStart: a, selectionEnd: b } = el;
      setText(`${text.slice(0, a)}  ${text.slice(b)}`);
      requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2));
    }
  };

  const issueLine = (issue) => (
    <li key={`${issue.level}${issue.code}${issue.offset}${issue.path.join('.')}`} className={`text-issue ${issue.level}`}>
      <button className="link" onClick={() => jump(issue)}>
        {t('textEdit.line', { n: issue.line })}
      </button>
      {issue.path.length > 0 && <code>{issue.path.join(' › ')}</code>}
      <span>
        {t(issue.code, issue.params)}
        {issue.code === 'textEdit.format.switchFailed' && issue.params.error && <> ({issue.params.error})</>}
      </span>
    </li>
  );

  return createPortal(
    <Modal
      title={title}
      onClose={onClose}
      className="modal-text"
      dismissable={!dirty}
      footer={
        <>
          <button className="btn ghost" onClick={reformat}>
            {t('textEdit.format')}
          </button>
          <button className="btn ghost" onClick={check}>
            {t('textEdit.check')}
          </button>
          <button className="btn ghost" onClick={() => setText(pristine)} disabled={!dirty}>
            {t('textEdit.reset')}
          </button>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className={`btn ${current && !errors.length && warnings.length ? 'warn' : 'primary'}`} onClick={apply}>
            {current && !errors.length && warnings.length ? t('textEdit.applyAnyway') : t('textEdit.apply')}
          </button>
        </>
      }
    >
      <div className="text-toolbar">
        <p className="muted small text-hint">{hint?.(format)}</p>
        <span className="muted small">{t('textEdit.format.label')}</span>
        {formats.length > 1 ? (
          <div className="view-toggle" role="group" aria-label={t('textEdit.format.label')} title={format === 'yaml' ? t('textEdit.format.commentsLost') : undefined}>
            {formats.map((f) => (
              <button key={f} className={f === format ? 'on' : ''} onClick={() => switchTo(f)}>
                {FORMAT_LABEL[f]}
              </button>
            ))}
          </div>
        ) : (
          <span className="format-chip" title={formatNote}>
            {FORMAT_LABEL[format]}
          </span>
        )}
      </div>
      <div className="code-editor" style={{ '--line-height': `${LINE_HEIGHT}px` }}>
        <div className="code-gutter" ref={gutterRef} aria-hidden>
          {Array.from({ length: lineCount }, (_, i) => (
            <div key={i} className={markedLines.get(i + 1) || ''}>
              {i + 1}
            </div>
          ))}
        </div>
        <textarea
          ref={areaRef}
          className="code-area"
          value={text}
          spellCheck={false}
          wrap="off"
          autoFocus
          aria-label={FORMAT_LABEL[format]}
          aria-autocomplete="list"
          aria-expanded={!!menu}
          onChange={onChange}
          onKeyDown={onKeyDown}
          onClick={() => setMenu(null)}
          onBlur={() => setMenu(null)}
          onScroll={(e) => {
            gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            setMenu(null);
          }}
        />
        {menu && (
          <ul className={`completion-menu ${menu.above ? 'above' : ''}`} style={{ left: menu.x, top: menu.y }} role="listbox">
            {menu.items.map((item, i) => (
              <li
                key={item.label}
                role="option"
                aria-selected={i === menu.index}
                className={i === menu.index ? 'on' : ''}
                onMouseDown={(e) => {
                  e.preventDefault();
                  accept(item);
                }}
                onMouseEnter={() => setMenu({ ...menu, index: i })}
                ref={i === menu.index ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              >
                <span className="completion-label">{item.label}</span>
                {item.detail && <span className="completion-detail">{item.detail}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="text-status">
        {!checked && <span className="muted small">{t('textEdit.shortcut')}</span>}
        {checked && checked.text !== text && <span className="muted small">{t('textEdit.stale')}</span>}
        {current && !current.length && <span className="ok-text small">{t('textEdit.valid')}</span>}
        {current && errors.length > 0 && <span className="error-text small">{t('textEdit.hasErrors', { n: errors.length })}</span>}
        {current && !errors.length && warnings.length > 0 && <span className="warn-text small">{t('textEdit.hasWarnings', { n: warnings.length })}</span>}
      </div>
      {checked?.issues.length > 0 && <ul className={`text-issues ${checked.text !== text ? 'stale' : ''}`}>{checked.issues.map(issueLine)}</ul>}
    </Modal>,
    document.body,
  );
}

/**
 * `{ }` button that edits one design item (kind: endpoint, method, channel, message, model) as text,
 * in the formats the protocol type is written in (JSON/YAML for OpenAPI and AsyncAPI, JSON for OpenRPC).
 * `context` feeds the checks (see parseItemText); `onApply` receives the updated item.
 */
export function TextEditButton({ kind, item, name, protocolType, context, onApply, label }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const formats = TEXT_FORMATS[protocolType] || ['json'];
  // The last format used for this protocol type, per browser.
  const [stored, setStored] = useStoredState(`textFormat.${protocolType}`, formats[0]);
  const format = formats.includes(stored) ? stored : formats[0];
  const models = (context.models || []).map((m) => m.name).filter(Boolean);
  const example = `#/components/schemas/${models[0] || 'ModelName'}`;
  const toText = useMemo(() => (f) => itemToText(kind, item, f), [kind, item]);

  return (
    <>
      <button className={label ? 'btn sm text-edit-label' : 'icon-btn sm text-edit-btn'} onClick={() => setOpen(true)} title={t('textEdit.button')}>
        {'{ }'}
        {label && <span>{label}</span>}
      </button>
      {open && (
        <TextEditDialog
          title={t('textEdit.title', { name: name || '?' })}
          hint={(f) => (
            <>
              {t(`textEdit.hint.${kind}`)} {t('textEdit.refHint', { ref: '' })}
              <code>{f === 'yaml' ? `$ref: "${example}"` : `{"$ref": "${example}"}`}</code>
              {models.length > 0 && <> · {t('textEdit.models', { names: models.join(', ') })}</>}
            </>
          )}
          formats={formats}
          format={format}
          onFormatChange={setStored}
          formatNote={t('textEdit.format.only', { protocol: SPEC_NAME[protocolType] || protocolType, format: FORMAT_LABEL[formats[0]] })}
          toText={toText}
          parse={(text, f) => {
            const { item: value, issues } = parseItemText(kind, text, { original: item, ...context, format: f });
            return { value, issues };
          }}
          complete={(text, cursor, f, data) =>
            completionsAt(text, cursor, {
              kind,
              format: f,
              // A model may refer to itself.
              models: kind === 'model' && data?.name ? [...(context.models || []), { name: data.name, description: data.description }] : context.models || [],
              serverMessages: (context.siblings || []).filter((m) => m.direction === 'server').map((m) => m.name),
              data,
            })
          }
          onApply={onApply}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
