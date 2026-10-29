import { useMemo, useState } from 'react';
import { changeDetail, locationText, useT } from '../i18n.jsx';

const ICON = { added: '+', removed: '−', changed: '~' };
export function DiffSummary({ summary }) {
  const t = useT();
  if (!summary) return null;
  return (
    <div className="diff-summary">
      <span className="chip chip-added">{t('diff.added', { n: summary.added })}</span>
      <span className="chip chip-removed">{t('diff.removed', { n: summary.removed })}</span>
      <span className="chip chip-changed">{t('diff.changed', { n: summary.changed })}</span>
      {summary.breaking > 0 && <span className="chip chip-breaking">{t('diff.breakingCount', { n: summary.breaking })}</span>}
      <span className="spacer" />
      {summary.suggestedBump ? (
        <span className="muted small">
          {t('diff.suggestedBump')} <strong className={`bump bump-${summary.suggestedBump}`}>{t(`diff.bump.${summary.suggestedBump}`)}</strong>
        </span>
      ) : (
        <span className="muted small">{t('diff.noDifferences')}</span>
      )}
    </div>
  );
}

function ChangeList({ changes }) {
  const t = useT();
  const [onlyBreaking, setOnlyBreaking] = useState(false);
  const visible = onlyBreaking ? changes.filter((c) => c.breaking) : changes;
  const sections = useMemo(() => {
    const map = new Map();
    for (const c of visible) map.set(c.section, [...(map.get(c.section) || []), c]);
    return [...map];
  }, [visible]);

  if (!changes.length) return <div className="issues-ok">{t('diff.sameContract')}</div>;
  return (
    <div className="change-list">
      {changes.some((c) => c.breaking) && (
        <label className="inline small muted">
          <input type="checkbox" checked={onlyBreaking} onChange={(e) => setOnlyBreaking(e.target.checked)} />
          <span>{t('diff.onlyBreaking')}</span>
        </label>
      )}
      {sections.map(([section, list]) => (
        <section key={section} className="change-section">
          <h4>
            {locationText(t, section)} <span className="count">{list.length}</span>
          </h4>
          <ul>
            {list.map((c, i) => (
              <li key={i} className={`change change-${c.kind}`}>
                <span className="change-icon" aria-label={t(`diff.kind.${c.kind}`)}>
                  {ICON[c.kind]}
                </span>
                <span className="change-loc mono">{locationText(t, c.location)}</span>
                {c.detail && <span className="change-detail">{changeDetail(t, c)}</span>}
                {c.breaking && <span className="breaking-badge">{t('diff.breaking')}</span>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Unified diff of one file with old/new line numbers and coloured +/- lines. */
function FileDiff({ file }) {
  const t = useT();
  if (!file.changed) return <div className="issues-ok">{t('diff.identical', { name: file.name })}</div>;
  return (
    <div className="file-diff">
      <table>
        <tbody>
          {file.hunks.map((h, hi) => {
            let oldNo = h.oldStart;
            let newNo = h.newStart;
            return [
              <tr key={`h${hi}`} className="hunk-header">
                <td className="ln" />
                <td className="ln" />
                <td colSpan={2}>
                  @@ -{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@
                </td>
              </tr>,
              ...h.lines.map((line, li) => {
                const sign = line[0];
                const cls = sign === '+' ? 'add' : sign === '-' ? 'del' : 'ctx';
                const left = sign === '+' ? '' : oldNo++;
                const right = sign === '-' ? '' : newNo++;
                return (
                  <tr key={`${hi}-${li}`} className={`dl dl-${cls}`}>
                    <td className="ln">{left}</td>
                    <td className="ln">{right}</td>
                    <td className="sign">{sign === ' ' ? '' : sign}</td>
                    <td className="code-line">{line.slice(1) || ' '}</td>
                  </tr>
                );
              }),
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

export function DiffView({ diff, loading, error }) {
  const t = useT();
  const [view, setView] = useState('changes');
  const [fileName, setFileName] = useState(null);
  if (error) return <div className="callout callout-error">{error}</div>;
  if (!diff) return <div className="muted pad">{loading ? t('diff.comparing') : ''}</div>;

  const changedFiles = diff.files.filter((f) => f.changed);
  const file = diff.files.find((f) => f.name === fileName) || changedFiles[0] || diff.files[0];

  return (
    <div className={`diff-view ${loading ? 'loading' : ''}`}>
      <DiffSummary summary={diff.summary} />
      <div className="subtabs">
        <button className={view === 'changes' ? 'active' : ''} onClick={() => setView('changes')}>
          {t('diff.changes')}
          <span className="count">{diff.changes.length}</span>
        </button>
        <button className={view === 'files' ? 'active' : ''} onClick={() => setView('files')}>
          {t('diff.fileDiff')}
          <span className="count">{changedFiles.length}</span>
        </button>
      </div>
      {view === 'changes' && <ChangeList changes={diff.changes} />}
      {view === 'files' && (
        <>
          <div className="file-pills">
            {diff.files.map((f) => (
              <button key={f.name} className={`file-pill ${f.name === file?.name ? 'active' : ''}`} onClick={() => setFileName(f.name)}>
                <span className="mono">{f.name}</span>
                {f.changed ? (
                  <>
                    <span className="adds">+{f.additions}</span>
                    <span className="dels">−{f.deletions}</span>
                  </>
                ) : (
                  <span className="muted">{t('diff.unchanged')}</span>
                )}
              </button>
            ))}
          </div>
          {file && <FileDiff file={file} />}
        </>
      )}
    </div>
  );
}
