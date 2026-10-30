import { useT } from '../i18n.jsx';
import { cloneWithNewIds, countRefs, renameRefs, uid } from '../util.js';
import { SchemaEditor } from './SchemaEditor.jsx';
import { TextEditButton } from './TextEditor.jsx';
import { CommitInput, Field, MasterDetail } from './ui.jsx';

const newModel = (existing) => {
  let name = 'NewModel';
  for (let n = 2; existing.includes(name); n++) name = `NewModel${n}`;
  return { id: uid(), name, description: '', schema: { type: 'object', properties: [] } };
};

export function ModelsEditor({ spec, setSpec, type }) {
  const t = useT();
  const names = spec.models.map((m) => m.name);

  // Renaming a model rewrites every reference to it, unless the new name collides with another model.
  const rename = (model, name) =>
    setSpec((s) => {
      const collision = s.models.some((m) => m.id !== model.id && m.name === name);
      const models = s.models.map((m) => (m.id === model.id ? { ...m, name } : m));
      const next = { ...s, models };
      return collision || !model.name ? next : renameRefs(next, model.name, name);
    });

  // Text edits replace the model; a new name also rewrites references to it.
  const applyText = (model, next) =>
    setSpec((s) => {
      const updated = { ...s, models: s.models.map((m) => (m.id === model.id ? next : m)) };
      return model.name && next.name !== model.name ? renameRefs(updated, model.name, next.name) : updated;
    });

  return (
    <MasterDetail
      items={spec.models}
      setItems={(fn) => setSpec((s) => ({ ...s, models: fn(s.models) }))}
      createItem={() => newModel(names)}
      duplicateItem={(m) => ({ ...cloneWithNewIds(m), name: `${m.name}Copy` })}
      searchText={(m) => `${m.name} ${m.description}`}
      storageKey="models"
      addLabel={t('models.model')}
      emptyText={t('models.empty')}
      renderItem={(m) => (
        <span className="item-main">
          <span className="mono item-title">{m.name || t('rpc.unnamed')}</span>
          <span className="item-sub">
            {m.schema?.type === 'object' ? t('count.fields', { n: m.schema.properties?.length || 0 }) : m.schema?.type}
            {' · '}
            {t('count.refs', { n: countRefs({ ...spec, models: spec.models.filter((x) => x.id !== m.id) }, m.name) })}
          </span>
        </span>
      )}
    >
      {(m, update) => (
        <div className="detail-form" key={m.id}>
          <div className="detail-toolbar">
            <TextEditButton
              protocolType={type}
              kind="model"
              item={m}
              name={m.name}
              label={t('textEdit.short')}
              context={{ models: spec.models.filter((x) => x.id !== m.id), otherNames: spec.models.filter((x) => x.id !== m.id).map((x) => x.name) }}
              onApply={(next) => applyText(m, next)}
            />
          </div>
          <div className="grid-2">
            <Field label={t('models.name')} hint={t('models.renameHint')}>
              <CommitInput className="mono" value={m.name} onCommit={(name) => rename(m, name.trim())} />
            </Field>
            <Field label={t('common.description')}>
              <input value={m.description} onChange={(e) => update({ description: e.target.value })} />
            </Field>
          </div>
          <SchemaEditor value={m.schema} onChange={(schema) => update({ schema })} models={spec.models} />
        </div>
      )}
    </MasterDetail>
  );
}
