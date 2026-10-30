import { useT } from '../i18n.jsx';
import { cloneWithNewIds, moveItem, removeItem, replaceItem, uid } from '../util.js';
import { FieldList, SchemaEditor } from './SchemaEditor.jsx';
import { TextEditButton } from './TextEditor.jsx';
import { Badge, Field, ItemActions, MasterDetail, Section } from './ui.jsx';

const newMethod = () => ({
  id: uid(),
  name: 'namespace.method',
  summary: '',
  description: '',
  notification: false,
  params: [],
  result: { name: 'result', description: '', schema: { type: 'object', properties: [] } },
  errors: [],
});

const newParam = () => ({ id: uid(), name: '', required: true, description: '', schema: { type: 'string' } });

function Errors({ errors, onChange }) {
  const t = useT();
  const add = () => {
    // Application codes count up from 1000, outside the range JSON-RPC reserves (-32768..-32000).
    const codes = errors.map((e) => Number(e.code)).filter((c) => Number.isFinite(c) && (c < -32768 || c > -32000));
    const code = codes.length ? Math.max(...codes) + 1 : 1000;
    onChange([...errors, { id: uid(), code, message: '', description: '' }]);
  };
  return (
    <Section
      title={t('rpc.errors')}
      count={errors.length}
      actions={
        <button className="btn sm" onClick={add}>
          {t('rpc.addError')}
        </button>
      }
    >
      {errors.length > 0 && (
        <div className="table errors-table">
          <div className="table-head">
            <span>{t('rpc.code')}</span>
            <span>{t('rpc.message')}</span>
            <span>{t('rpc.data')}</span>
            <span />
          </div>
          {errors.map((e, i) => (
            <div className="table-row" key={e.id}>
              <input
                className="mono"
                type="number"
                value={e.code}
                onChange={(ev) => onChange(replaceItem(errors, e.id, { code: ev.target.value === '' ? '' : Number(ev.target.value) }))}
              />
              <input value={e.message} placeholder={t('rpc.shortMessage')} onChange={(ev) => onChange(replaceItem(errors, e.id, { message: ev.target.value }))} />
              <input value={e.description} onChange={(ev) => onChange(replaceItem(errors, e.id, { description: ev.target.value }))} />
              <ItemActions
                onUp={i > 0 ? () => onChange(moveItem(errors, e.id, -1)) : undefined}
                onDown={i < errors.length - 1 ? () => onChange(moveItem(errors, e.id, 1)) : undefined}
                onRemove={() => onChange(removeItem(errors, e.id))}
              />
            </div>
          ))}
        </div>
      )}
      <p className="muted small">{t('rpc.reservedNote')}</p>
    </Section>
  );
}

function MethodDetail({ m, update, models, paramStructure, methods }) {
  const t = useT();
  return (
    <div className="detail-form">
      <div className="endpoint-line">
        <span className={`rpc-kind ${m.notification ? 'notify' : ''}`}>{t(m.notification ? 'rpc.notify' : 'rpc.call')}</span>
        <input className="path-input mono" value={m.name} placeholder="namespace.method" onChange={(e) => update({ name: e.target.value })} />
        <TextEditButton
          protocolType="jsonrpc"
          kind="method"
          item={m}
          name={m.name}
          label={t('textEdit.short')}
          context={{ models, otherNames: methods.filter((x) => x.id !== m.id).map((x) => x.name) }}
          onApply={update}
        />
      </div>
      <div className="grid-2">
        <Field label={t('common.summary')}>
          <input value={m.summary} onChange={(e) => update({ summary: e.target.value })} />
        </Field>
        <Field label={t('rpc.kind')} hint={t('rpc.kindHint')}>
          <label className="inline toggle">
            <input type="checkbox" checked={!!m.notification} onChange={(e) => update({ notification: e.target.checked })} />
            <span>{t('rpc.notification')}</span>
          </label>
        </Field>
      </div>
      <Field label={t('common.description')}>
        <textarea rows={2} value={m.description} onChange={(e) => update({ description: e.target.value })} />
      </Field>

      <Section title={t('rpc.params', { structure: paramStructure })} count={m.params.length}>
        <FieldList items={m.params} onChange={(params) => update({ params })} models={models} ownDescription addLabel={t('schema.param')} createField={newParam} />
      </Section>

      {!m.notification && (
        <Section title={t('rpc.result')}>
          <label className="inline toggle">
            <input
              type="checkbox"
              checked={!!m.result}
              onChange={(e) => update({ result: e.target.checked ? { name: 'result', description: '', schema: { type: 'object', properties: [] } } : null })}
            />
            <span>{t('rpc.returnsResult')}</span>
          </label>
          {m.result && (
            <div className="card">
              <div className="card-header">
                <input className="mono name-input" placeholder={t('rpc.resultName')} value={m.result.name} onChange={(e) => update({ result: { ...m.result, name: e.target.value } })} />
                <input className="grow" placeholder={t('common.description')} value={m.result.description} onChange={(e) => update({ result: { ...m.result, description: e.target.value } })} />
              </div>
              <SchemaEditor value={m.result.schema} onChange={(schema) => update({ result: { ...m.result, schema } })} models={models} />
            </div>
          )}
        </Section>
      )}

      <Errors errors={m.errors} onChange={(errors) => update({ errors })} />
    </div>
  );
}

export function JsonRpcEditor({ spec, setSpec }) {
  const t = useT();
  return (
    <MasterDetail
      items={spec.methods}
      setItems={(fn) => setSpec((s) => ({ ...s, methods: fn(s.methods) }))}
      createItem={newMethod}
      duplicateItem={(m) => ({ ...cloneWithNewIds(m), name: `${m.name}Copy` })}
      searchText={(m) => `${m.name} ${m.summary}`}
      groupBy={(m) => (m.name.includes('.') ? m.name.slice(0, m.name.indexOf('.')) : t('rpc.noNamespace'))}
      storageKey="methods"
      addLabel={t('rpc.method')}
      emptyText={t('rpc.noMethods')}
      renderItem={(m) => (
        <>
          <span className="item-main">
            <span className="mono item-title">{m.name || t('rpc.unnamed')}</span>
            {m.summary && <span className="item-sub">{m.summary}</span>}
          </span>
          {m.notification && <Badge kind="muted">{t('rpc.notify')}</Badge>}
        </>
      )}
    >
      {(m, update) => <MethodDetail key={m.id} m={m} update={update} models={spec.models} paramStructure={spec.paramStructure || 'by-name'} methods={spec.methods} />}
    </MasterDetail>
  );
}
