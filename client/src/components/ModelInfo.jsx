import { Fragment, useState } from 'react';
import { createPortal } from 'react-dom';
import { fromNode, typeLabel } from '../../../shared/schema.js';
import { useT } from '../i18n.jsx';
import { Modal } from './ui.jsx';

/** Type of a node, with referenced models as links that open them in the dialog. */
function TypeText({ node, onOpen }) {
  if (node?.type === 'ref') {
    return (
      <>
        <button className="link mono model-link" onClick={() => onOpen(node.ref)}>
          {node.ref}
        </button>
        {node.nullable && <span className="mono"> | null</span>}
      </>
    );
  }
  if (node?.type === 'array') {
    return (
      <>
        <TypeText node={node.items} onOpen={onOpen} />
        <span className="mono">[]</span>
        {node.nullable && <span className="mono"> | null</span>}
      </>
    );
  }
  return <span className="mono">{typeLabel(node)}</span>;
}

const details = (node) =>
  [node?.format && !node.enum?.length && `format: ${node.format}`, node?.example && `e.g. ${node.example}`].filter(Boolean).join(' · ');

/** Field rows of an object (or array of objects), nested fields indented below their parent. */
function FieldRows({ node, onOpen, depth = 0 }) {
  const t = useT();
  const target = node?.type === 'array' && node.items?.type === 'object' ? node.items : node;
  if (target?.type !== 'object') return null;
  return (target.properties || []).map((p) => (
    <Fragment key={p.id || p.name}>
      <tr>
        <td className="mono" style={{ paddingLeft: 8 + depth * 18 }}>
          {depth > 0 && <span className="muted">└ </span>}
          {p.name}
        </td>
        <td>
          <TypeText node={p.schema} onOpen={onOpen} />
        </td>
        <td>{p.required && <span className="req-tag">{t('schema.req')}</span>}</td>
        <td>
          {p.schema?.description}
          {details(p.schema) && <div className="muted small">{details(p.schema)}</div>}
        </td>
      </tr>
      <FieldRows node={p.schema} onOpen={onOpen} depth={depth + 1} />
    </Fragment>
  ));
}

/** Read-only view of a model; referenced models open in the same dialog, with a way back. */
export function ModelInfoDialog({ name, models, onClose }) {
  const t = useT();
  const [stack, setStack] = useState([name]);
  const [view, setView] = useState('fields');
  const current = stack.at(-1);
  const model = models.find((m) => m.name === current);
  const open = (n) => setStack((s) => [...s, n]);
  const usedBy = models.filter((m) => m.name !== current && JSON.stringify(m.schema).includes(`"ref":${JSON.stringify(current)}`)).map((m) => m.name);
  const schema = model?.schema;
  const hasFields = schema?.type === 'object' || (schema?.type === 'array' && schema.items?.type === 'object');

  return createPortal(
    <Modal
      title={t('modelInfo.title', { name: current })}
      onClose={onClose}
      wide
      footer={
        <>
          {stack.length > 1 && (
            <button className="btn ghost" onClick={() => setStack((s) => s.slice(0, -1))}>
              {t('modelInfo.back', { name: stack.at(-2) })}
            </button>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            {t('common.close')}
          </button>
        </>
      }
    >
      {stack.length > 1 && (
        <div className="model-trail small">
          {stack.map((n, i) => (
            <Fragment key={`${n}${i}`}>
              {i > 0 && <span className="muted"> › </span>}
              {i < stack.length - 1 ? (
                <button className="link mono" onClick={() => setStack((s) => s.slice(0, i + 1))}>
                  {n}
                </button>
              ) : (
                <strong className="mono">{n}</strong>
              )}
            </Fragment>
          ))}
        </div>
      )}
      {!model ? (
        <div className="callout callout-error">{t('modelInfo.missing', { name: current })}</div>
      ) : (
        <>
          <div className="model-info-head">
            <span className="muted small">{t('schema.type')}</span>
            <TypeText node={schema} onOpen={open} />
            {schema?.type === 'object' && <span className="muted small">{t('modelInfo.fieldCount', { n: (schema.properties || []).length })}</span>}
            <span className="spacer" />
            <div className="view-toggle" role="group">
              <button className={view === 'fields' ? 'on' : ''} onClick={() => setView('fields')}>
                {t('modelInfo.fields')}
              </button>
              <button className={view === 'schema' ? 'on' : ''} onClick={() => setView('schema')}>
                JSON Schema
              </button>
            </div>
          </div>
          {(model.description || schema?.description) && <p className="model-info-desc">{model.description || schema.description}</p>}
          {view === 'schema' ? (
            <pre className="code model-info-schema">{JSON.stringify(fromNode(schema), null, 2)}</pre>
          ) : hasFields ? (
            <table className="model-info-table">
              <thead>
                <tr>
                  <th>{t('common.name')}</th>
                  <th>{t('schema.type')}</th>
                  <th />
                  <th>{t('common.description')}</th>
                </tr>
              </thead>
              <tbody>
                <FieldRows node={schema} onOpen={open} />
              </tbody>
            </table>
          ) : (
            <p className="muted">{details(schema) || t('modelInfo.noFields')}</p>
          )}
          {usedBy.length > 0 && (
            <p className="muted small model-info-used">
              {t('modelInfo.usedBy')}{' '}
              {usedBy.map((n, i) => (
                <Fragment key={n}>
                  {i > 0 && ', '}
                  <button className="link mono" onClick={() => open(n)}>
                    {n}
                  </button>
                </Fragment>
              ))}
            </p>
          )}
        </>
      )}
    </Modal>,
    document.body,
  );
}
