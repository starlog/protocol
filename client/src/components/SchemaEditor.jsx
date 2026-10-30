import { useState } from 'react';
import { SCHEMA_FORMATS } from '../../../shared/schema.js';
import { useT } from '../i18n.jsx';
import { inferSchema, moveItem, newField, removeItem, replaceItem } from '../util.js';
import { ModelInfoDialog } from './ModelInfo.jsx';

const FORMATS = SCHEMA_FORMATS;

const keepMeta = ({ description, nullable, example } = {}) => ({
  ...(description && { description }),
  ...(nullable && { nullable }),
  ...(example && { example }),
});

export function TypeSelect({ node, onChange, models, className = '' }) {
  const t = useT();
  const current = node?.type === 'ref' ? `ref:${node.ref}` : node?.type || 'any';
  const modelNames = models.map((m) => m.name).filter(Boolean);
  const missing = node?.type === 'ref' && !modelNames.includes(node.ref);
  const [info, setInfo] = useState(null);
  // A model reference opens the model's details with Alt+click (Option+click on a Mac) or the ⓘ button.
  const refName = node?.type === 'ref' && node.ref ? node.ref : null;

  const change = (v) => {
    const meta = keepMeta(node);
    if (v.startsWith('ref:')) onChange({ ...meta, type: 'ref', ref: v.slice(4) });
    else if (v === 'object') onChange({ ...meta, type: 'object', properties: node?.properties || [] });
    else if (v === 'array') onChange({ ...meta, type: 'array', items: node?.items || { type: 'string' } });
    else onChange({ ...meta, type: v });
  };

  const select = (
    <select
      className={`type-select type-${node?.type || 'any'} ${missing ? 'invalid' : ''} ${className}`}
      value={current}
      title={refName ? t('modelInfo.altClick') : undefined}
      onMouseDown={(e) => {
        if (refName && e.altKey) {
          e.preventDefault();
          setInfo(refName);
        }
      }}
      onChange={(e) => change(e.target.value)}
    >
      <optgroup label={t('schema.primitive')}>
        <option value="string">string</option>
        <option value="number">number</option>
        <option value="integer">integer</option>
        <option value="boolean">boolean</option>
      </optgroup>
      <optgroup label={t('schema.structure')}>
        <option value="object">object</option>
        <option value="array">array</option>
        <option value="any">any</option>
      </optgroup>
      {(modelNames.length > 0 || missing) && (
        <optgroup label={t('schema.models')}>
          {modelNames.map((n) => (
            <option key={n} value={`ref:${n}`}>
              → {n}
            </option>
          ))}
          {missing && (
            <option value={current}>
              → {node.ref || '?'} ({t('common.missing')})
            </option>
          )}
        </optgroup>
      )}
    </select>
  );
  if (!refName) return select;
  return (
    <span className="type-cell">
      {select}
      <button className="icon-btn sm model-info-btn" title={t('modelInfo.open', { name: refName })} onClick={() => setInfo(refName)}>
        ⓘ
      </button>
      {info && <ModelInfoDialog name={info} models={models} onClose={() => setInfo(null)} />}
    </span>
  );
}

/** Format / enum / example / nullable controls for one node. */
function NodeDetails({ node, onChange, showDescription }) {
  const t = useT();
  const formats = FORMATS[node.type];
  const primitive = ['string', 'number', 'integer'].includes(node.type);
  return (
    <div className="node-details">
      {showDescription && (
        <label>
          <span>{t('common.description')}</span>
          <input value={node.description || ''} onChange={(e) => onChange({ ...node, description: e.target.value })} />
        </label>
      )}
      {formats && (
        <label>
          <span>{t('schema.format')}</span>
          <input list={`formats-${node.type}`} value={node.format || ''} placeholder={t('schema.none')} onChange={(e) => onChange({ ...node, format: e.target.value })} />
          <datalist id={`formats-${node.type}`}>
            {formats.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </label>
      )}
      {primitive && (
        <label>
          <span>{t('schema.enum')}</span>
          <input
            placeholder={t('schema.commaSeparated')}
            value={(node.enum || []).join(', ')}
            onChange={(e) => {
              const values = e.target.value.split(',').map((v) => v.trim());
              onChange({ ...node, enum: values.every((v) => !v) ? [] : values });
            }}
            onBlur={() => onChange({ ...node, enum: (node.enum || []).filter(Boolean) })}
          />
        </label>
      )}
      {node.type !== 'object' && node.type !== 'array' && (
        <label>
          <span>{t('schema.example')}</span>
          <input value={node.example || ''} placeholder={node.type === 'ref' ? t('schema.jsonValue') : ''} onChange={(e) => onChange({ ...node, example: e.target.value })} />
        </label>
      )}
      <label className="inline">
        <input type="checkbox" checked={!!node.nullable} onChange={(e) => onChange({ ...node, nullable: e.target.checked })} />
        <span>{t('schema.nullable')}</span>
      </label>
    </div>
  );
}

/** Nested fields (object) or item type (array) below a node. */
function NodeChildren({ node, onChange, models, depth }) {
  if (node?.type === 'object') {
    return <FieldList items={node.properties || []} onChange={(properties) => onChange({ ...node, properties })} models={models} depth={depth + 1} />;
  }
  if (node?.type === 'array') {
    return <ArrayItems node={node.items || { type: 'any' }} onChange={(items) => onChange({ ...node, items })} models={models} depth={depth + 1} />;
  }
  return null;
}

function ArrayItems({ node, onChange, models, depth }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="nested" style={{ '--depth': depth }}>
      <div className="field-row items-row">
        <span className="items-label">{t('schema.items')}</span>
        <TypeSelect node={node} onChange={onChange} models={models} />
        <span />
        <span />
        <button className={`icon-btn sm ${open ? 'on' : ''}`} title={t('schema.moreOptions')} onClick={() => setOpen(!open)}>
          ⋯
        </button>
        <span />
      </div>
      {open && <NodeDetails node={node} onChange={onChange} showDescription />}
      <NodeChildren node={node} onChange={onChange} models={models} depth={depth} />
    </div>
  );
}

function FieldRow({ field, onChange, onRemove, onUp, onDown, models, depth, ownDescription, extraColumn }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const schema = field.schema || { type: 'string' };
  const setSchema = (s) => onChange({ ...field, schema: s });
  const description = ownDescription ? field.description : schema.description;
  const setDescription = (v) => (ownDescription ? onChange({ ...field, description: v }) : setSchema({ ...schema, description: v }));
  const hasDetails = schema.format || schema.enum?.length || schema.example || schema.nullable;

  return (
    <div className="field-block">
      <div className={`field-row ${extraColumn ? 'with-extra' : ''}`}>
        <input className={`field-name mono ${field.name ? '' : 'invalid'}`} placeholder={t('schema.namePlaceholder')} value={field.name} onChange={(e) => onChange({ ...field, name: e.target.value })} />
        {extraColumn?.render(field, onChange)}
        <TypeSelect node={schema} onChange={setSchema} models={models} />
        <label className="req" title={t('schema.requiredTitle')}>
          <input type="checkbox" checked={!!field.required} disabled={extraColumn?.forceRequired?.(field)} onChange={(e) => onChange({ ...field, required: e.target.checked })} />
          <span>{t('schema.req')}</span>
        </label>
        <input className="field-desc" placeholder={t('schema.descriptionPlaceholder')} value={description || ''} onChange={(e) => setDescription(e.target.value)} />
        <button className={`icon-btn sm ${open ? 'on' : hasDetails ? 'dot' : ''}`} title={t('schema.detailsTitle')} onClick={() => setOpen(!open)}>
          ⋯
        </button>
        <span className="row-actions">
          <button className="icon-btn sm" title={t('common.moveUp')} onClick={onUp} disabled={!onUp}>
            ↑
          </button>
          <button className="icon-btn sm" title={t('common.moveDown')} onClick={onDown} disabled={!onDown}>
            ↓
          </button>
          <button className="icon-btn sm danger" title={t('common.remove')} onClick={onRemove}>
            ×
          </button>
        </span>
      </div>
      {open && <NodeDetails node={schema} onChange={setSchema} />}
      <NodeChildren node={schema} onChange={setSchema} models={models} depth={depth} />
    </div>
  );
}

/** Editable list of named fields: object properties, RPC params or HTTP parameters. */
export function FieldList({ items, onChange, models, depth = 0, ownDescription, extraColumn, addLabel, createField = newField }) {
  const t = useT();
  return (
    <div className={depth ? 'nested' : 'field-list'} style={{ '--depth': depth }}>
      {items.map((f, i) => (
        <FieldRow
          key={f.id}
          field={f}
          depth={depth}
          models={models}
          ownDescription={ownDescription}
          extraColumn={extraColumn}
          onChange={(next) => onChange(replaceItem(items, f.id, next))}
          onRemove={() => onChange(removeItem(items, f.id))}
          onUp={i > 0 ? () => onChange(moveItem(items, f.id, -1)) : undefined}
          onDown={i < items.length - 1 ? () => onChange(moveItem(items, f.id, 1)) : undefined}
        />
      ))}
      <button className="add-link" onClick={() => onChange([...items, createField()])}>
        {t('schema.add', { what: addLabel || t('schema.field') })}
      </button>
    </div>
  );
}

function FromJson({ onApply, onClose }) {
  const t = useT();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const apply = () => {
    try {
      onApply(inferSchema(JSON.parse(text)));
      onClose();
    } catch (e) {
      setError(e.message);
    }
  };
  return (
    <div className="from-json">
      <textarea className="mono" rows={6} autoFocus placeholder={t('schema.fromJsonPlaceholder')} value={text} onChange={(e) => setText(e.target.value)} />
      {error && <div className="error-text">{error}</div>}
      <div className="row-end">
        <button className="btn sm" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button className="btn primary sm" onClick={apply} disabled={!text.trim()}>
          {t('schema.generate')}
        </button>
      </div>
    </div>
  );
}

/** Root schema editor: type picker, detail options and the nested field tree. */
export function SchemaEditor({ value, onChange, models, allowNone, noneLabel }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [fromJson, setFromJson] = useState(false);
  const node = value;

  return (
    <div className="schema-editor">
      <div className="schema-root">
        {allowNone && (
          <label className="inline">
            <input type="checkbox" checked={!node} onChange={(e) => onChange(e.target.checked ? null : { type: 'object', properties: [] })} />
            <span>{noneLabel || t('schema.noBody')}</span>
          </label>
        )}
        {node && (
          <>
            <span className="schema-root-label">{t('schema.type')}</span>
            <TypeSelect node={node} onChange={onChange} models={models} />
            <button className={`icon-btn sm ${open ? 'on' : ''}`} title={t('schema.moreOptions')} onClick={() => setOpen(!open)}>
              ⋯
            </button>
            <span className="spacer" />
            <button className="btn ghost sm" onClick={() => setFromJson(!fromJson)}>
              {t('schema.fromJson')}
            </button>
          </>
        )}
      </div>
      {node && open && <NodeDetails node={node} onChange={onChange} showDescription />}
      {fromJson && <FromJson onApply={(n) => onChange({ ...n, ...(node?.description && { description: node.description }) })} onClose={() => setFromJson(false)} />}
      {node?.type === 'object' && (
        <FieldList items={node.properties || []} onChange={(properties) => onChange({ ...node, properties })} models={models} />
      )}
      {node?.type === 'array' && <ArrayItems node={node.items || { type: 'any' }} onChange={(items) => onChange({ ...node, items })} models={models} depth={1} />}
    </div>
  );
}
