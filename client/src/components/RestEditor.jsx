import { CONTENT_TYPES, HTTP_METHODS, PARAM_LOCATIONS, STATUSES } from '../../../shared/http.js';
import { useT } from '../i18n.jsx';
import { cloneWithNewIds, moveItem, removeItem, replaceItem, uid } from '../util.js';
import { FieldList, SchemaEditor } from './SchemaEditor.jsx';
import { TextEditButton } from './TextEditor.jsx';
import { Field, ItemActions, MasterDetail, MethodBadge, Section } from './ui.jsx';

const METHODS = HTTP_METHODS;
const LOCATIONS = PARAM_LOCATIONS;

const pathParams = (path) => [...String(path || '').replace(/:([A-Za-z_]\w*)/g, '{$1}').matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);

const newEndpoint = () => ({
  id: uid(),
  method: 'GET',
  path: '/resource',
  summary: '',
  description: '',
  tags: [],
  auth: true,
  parameters: [],
  requestBody: null,
  responses: [{ id: uid(), status: '200', description: 'OK', contentType: 'application/json', schema: null }],
});

const newParam = () => ({ id: uid(), name: '', in: 'query', required: false, description: '', schema: { type: 'string' } });

function ContentTypeInput({ value, onChange }) {
  return (
    <>
      <input className="mono" list="content-types" value={value || ''} onChange={(e) => onChange(e.target.value)} />
      <datalist id="content-types">
        {CONTENT_TYPES.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
    </>
  );
}

function Responses({ responses, onChange, models }) {
  const t = useT();
  const used = new Set(responses.map((r) => r.status));
  const add = () => {
    const status = ['200', '201', '400', '404', '500'].find((s) => !used.has(s)) || '';
    onChange([...responses, { id: uid(), status, description: '', contentType: 'application/json', schema: null }]);
  };
  return (
    <Section
      title={t('rest.responses')}
      count={responses.length}
      actions={
        <button className="btn sm" onClick={add}>
          {t('rest.addResponse')}
        </button>
      }
    >
      {responses.map((r, i) => (
        <div key={r.id} className={`card response status-${String(r.status)[0]}`}>
          <div className="card-header">
            <input className="status-input mono" list="statuses" value={r.status} onChange={(e) => onChange(replaceItem(responses, r.id, { status: e.target.value }))} />
            <input className="grow" placeholder={t('rest.responseDescription')} value={r.description} onChange={(e) => onChange(replaceItem(responses, r.id, { description: e.target.value }))} />
            {r.schema && (
              <span className="ct">
                <ContentTypeInput value={r.contentType} onChange={(v) => onChange(replaceItem(responses, r.id, { contentType: v }))} />
              </span>
            )}
            <ItemActions
              onUp={i > 0 ? () => onChange(moveItem(responses, r.id, -1)) : undefined}
              onDown={i < responses.length - 1 ? () => onChange(moveItem(responses, r.id, 1)) : undefined}
              onRemove={() => onChange(removeItem(responses, r.id))}
            />
          </div>
          <SchemaEditor value={r.schema} onChange={(schema) => onChange(replaceItem(responses, r.id, { schema }))} models={models} allowNone />
        </div>
      ))}
      <datalist id="statuses">
        {STATUSES.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </Section>
  );
}

function EndpointDetail({ ep, update, models, authEnabled, endpoints }) {
  const t = useT();
  const missing = pathParams(ep.path).filter((n) => !ep.parameters.some((p) => p.in === 'path' && p.name === n));
  const addMissing = () =>
    update({ parameters: [...ep.parameters, ...missing.map((name) => ({ ...newParam(), name, in: 'path', required: true }))] });

  return (
    <div className="detail-form">
      <div className="endpoint-line">
        <select className={`method-select method-${ep.method.toLowerCase()}`} value={ep.method} onChange={(e) => update({ method: e.target.value })}>
          {METHODS.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <input className="path-input mono" value={ep.path} placeholder="/resource/{id}" onChange={(e) => update({ path: e.target.value })} />
        <TextEditButton
          protocolType="rest"
          kind="endpoint"
          item={ep}
          name={`${ep.method} ${ep.path}`}
          label={t('textEdit.short')}
          context={{ models, otherEndpoints: endpoints.filter((e) => e.id !== ep.id) }}
          onApply={update}
        />
      </div>
      <div className="grid-2">
        <Field label={t('common.summary')}>
          <input value={ep.summary} onChange={(e) => update({ summary: e.target.value })} />
        </Field>
        <Field label={t('rest.tags')} hint={t('rest.commaSeparated')}>
          <input
            value={(ep.tags || []).join(', ')}
            onChange={(e) => update({ tags: e.target.value.split(',').map((t) => t.trimStart()) })}
            onBlur={() => update((x) => ({ tags: x.tags.map((t) => t.trim()).filter(Boolean) }))}
          />
        </Field>
        <Field label={t('rest.operationId')} hint={t('rest.operationIdHint')}>
          <input className="mono" value={ep.operationId || ''} onChange={(e) => update({ operationId: e.target.value })} />
        </Field>
        {authEnabled && (
          <Field label={t('rest.security')}>
            <label className="inline toggle">
              <input type="checkbox" checked={ep.auth !== false} onChange={(e) => update({ auth: e.target.checked })} />
              <span>{t('rest.requiresAuth')}</span>
            </label>
          </Field>
        )}
      </div>
      <Field label={t('common.description')}>
        <textarea rows={2} value={ep.description} onChange={(e) => update({ description: e.target.value })} />
      </Field>

      <Section title={t('rest.parameters')} count={ep.parameters.length}>
        {missing.length > 0 && (
          <div className="hint-bar">
            {t('rest.missingPathParams', { params: missing.map((m) => `{${m}}`).join(', ') })}
            <button className="btn sm" onClick={addMissing}>
              {t('rest.addPathParams')}
            </button>
          </div>
        )}
        <FieldList
          items={ep.parameters}
          onChange={(parameters) => update({ parameters })}
          models={models}
          ownDescription
          addLabel={t('schema.parameter')}
          createField={newParam}
          extraColumn={{
            forceRequired: (p) => p.in === 'path',
            render: (p, change) => (
              <select className="in-select" value={p.in} onChange={(e) => change({ ...p, in: e.target.value, required: e.target.value === 'path' ? true : p.required })}>
                {LOCATIONS.map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
            ),
          }}
        />
      </Section>

      <Section title={t('rest.requestBody')}>
        <label className="inline toggle">
          <input
            type="checkbox"
            checked={!!ep.requestBody}
            onChange={(e) =>
              update({ requestBody: e.target.checked ? { contentType: 'application/json', required: true, description: '', schema: { type: 'object', properties: [] } } : null })
            }
          />
          <span>{t('rest.hasBody')}</span>
        </label>
        {ep.requestBody && (
          <div className="card">
            <div className="card-header">
              <span className="ct">
                <ContentTypeInput value={ep.requestBody.contentType} onChange={(v) => update({ requestBody: { ...ep.requestBody, contentType: v } })} />
              </span>
              <input className="grow" placeholder={t('common.description')} value={ep.requestBody.description || ''} onChange={(e) => update({ requestBody: { ...ep.requestBody, description: e.target.value } })} />
              <label className="inline">
                <input type="checkbox" checked={!!ep.requestBody.required} onChange={(e) => update({ requestBody: { ...ep.requestBody, required: e.target.checked } })} />
                <span>{t('common.required')}</span>
              </label>
            </div>
            <SchemaEditor value={ep.requestBody.schema} onChange={(schema) => update({ requestBody: { ...ep.requestBody, schema } })} models={models} />
          </div>
        )}
      </Section>

      <Responses responses={ep.responses} onChange={(responses) => update({ responses })} models={models} />
    </div>
  );
}

export function RestEditor({ spec, setSpec }) {
  const t = useT();
  return (
    <MasterDetail
      items={spec.endpoints}
      setItems={(fn) => setSpec((s) => ({ ...s, endpoints: fn(s.endpoints) }))}
      createItem={newEndpoint}
      duplicateItem={(ep) => ({ ...cloneWithNewIds(ep), path: `${ep.path}-copy` })}
      searchText={(ep) => `${ep.method} ${ep.path} ${ep.summary} ${(ep.tags || []).join(' ')}`}
      groupBy={(ep) => ep.tags?.[0] || t('rest.untagged')}
      storageKey="endpoints"
      addLabel={t('rest.endpoint')}
      emptyText={t('rest.noEndpoints')}
      renderItem={(ep) => (
        <>
          <MethodBadge method={ep.method} />
          <span className="item-main">
            <span className="mono item-title">{ep.path || t('rest.noPath')}</span>
            {ep.summary && <span className="item-sub">{ep.summary}</span>}
          </span>
        </>
      )}
    >
      {(ep, update) => <EndpointDetail key={ep.id} ep={ep} update={update} models={spec.models} authEnabled={spec.auth?.type && spec.auth.type !== 'none'} endpoints={spec.endpoints} />}
    </MasterDetail>
  );
}
