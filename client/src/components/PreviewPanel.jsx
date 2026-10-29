import { useState } from 'react';
import { issueText, locationText, useT } from '../i18n.jsx';
import { downloadFile } from '../util.js';

const TOKEN = /("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

/** Tiny highlighter for JSON / YAML: keys, strings, numbers, literals. */
export function highlight(content, language) {
  if (language === 'markdown') return content;
  const lines = content.split('\n');
  return lines.map((line, i) => {
    const parts = [];
    let last = 0;
    const push = (text, cls) => parts.push(cls ? <span key={parts.length} className={cls}>{text}</span> : text);

    if (language === 'yaml') {
      const m = line.match(/^(\s*(?:- )?)([^:#'"\s][^:#]*?|'[^']*'|"[^"]*")(:)(\s|$)(.*)$/);
      if (m) {
        push(m[1]);
        push(m[2], 'tk-key');
        push(m[3] + m[4]);
        const value = m[5];
        if (/^['"]/.test(value)) push(value, 'tk-str');
        else if (/^-?\d+(\.\d+)?$/.test(value)) push(value, 'tk-num');
        else if (/^(true|false|null)$/.test(value)) push(value, 'tk-lit');
        else push(value);
        return <div key={i}>{parts.length ? parts : ' '}</div>;
      }
      const item = line.match(/^(\s*- )(.*)$/);
      if (item) {
        push(item[1]);
        push(item[2], /^-?\d/.test(item[2]) ? 'tk-num' : 'tk-str');
        return <div key={i}>{parts}</div>;
      }
      return <div key={i}>{line || ' '}</div>;
    }

    for (const m of line.matchAll(TOKEN)) {
      push(line.slice(last, m.index));
      if (m[1]) {
        push(m[1], m[2] ? 'tk-key' : 'tk-str');
        if (m[2]) push(m[2]);
      } else if (m[3]) push(m[3], 'tk-lit');
      else push(m[4], 'tk-num');
      last = m.index + m[0].length;
    }
    push(line.slice(last));
    return <div key={i}>{parts.length ? parts : ' '}</div>;
  });
}

export function IssuesList({ issues }) {
  const t = useT();
  if (!issues.length) return <div className="issues-ok">{t('preview.noProblems')}</div>;
  const sorted = [...issues].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
  return (
    <ul className="issues">
      {sorted.map((i, n) => (
        <li key={n} className={`issue issue-${i.level}`}>
          <span className="issue-icon">{i.level === 'error' ? '✕' : '!'}</span>
          <span>
            <span className="issue-loc">{locationText(t, i.location)}</span>
            <span className="issue-msg">{issueText(t, i)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function PreviewPanel({ result, tab, setTab, onClose, stale }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const files = result?.files || [];
  const issues = result?.issues || [];
  const file = files.find((f) => f.name === tab);
  const errors = issues.filter((i) => i.level === 'error').length;

  const copy = async () => {
    await navigator.clipboard.writeText(file.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <aside className="preview">
      <div className="preview-tabs">
        <button className={tab === 'issues' ? 'active' : ''} onClick={() => setTab('issues')}>
          {t('preview.problems')}
          {issues.length > 0 && <span className={`count ${errors ? 'count-error' : 'count-warn'}`}>{issues.length}</span>}
        </button>
        {files.map((f) => (
          <button key={f.name} className={tab === f.name ? 'active' : ''} onClick={() => setTab(f.name)}>
            {f.name}
          </button>
        ))}
        <span className="spacer" />
        <button className="icon-btn" onClick={onClose} title={t('preview.hide')}>
          ×
        </button>
      </div>
      {file && (
        <div className="preview-toolbar">
          <span className="muted small">{t(stale ? 'preview.updating' : 'preview.generated')}</span>
          <span className="spacer" />
          <button className="btn sm" onClick={copy}>
            {t(copied ? 'common.copied' : 'common.copy')}
          </button>
          <button className="btn sm" onClick={() => downloadFile(file.name, file.content)}>
            {t('common.download')}
          </button>
        </div>
      )}
      <div className="preview-body">
        {tab === 'issues' && <IssuesList issues={issues} />}
        {file && <pre className={`code ${file.language}`}>{highlight(file.content, file.language)}</pre>}
        {tab !== 'issues' && !file && <div className="muted">{t('preview.generating')}</div>}
      </div>
    </aside>
  );
}
