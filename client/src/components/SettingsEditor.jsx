import { useT } from '../i18n.jsx';
import { moveItem, removeItem, replaceItem, uid } from '../util.js';
import { Field, ItemActions, Section } from './ui.jsx';

const PLACEHOLDER = { rest: 'https://api.example.com/v1', jsonrpc: 'https://api.example.com/rpc', websocket: 'wss://api.example.com' };

export function SettingsEditor({ type, spec, setSpec }) {
  const t = useT();
  const servers = spec.servers;
  const setServers = (next) => setSpec((s) => ({ ...s, servers: next }));
  const auth = spec.auth || { type: 'none' };
  const setAuth = (patch) => setSpec((s) => ({ ...s, auth: { ...(s.auth || { type: 'none' }), ...patch } }));

  return (
    <div className="detail-form settings-form">
      <Section
        title={t('settings.servers')}
        count={servers.length}
        actions={
          <button className="btn sm" onClick={() => setServers([...servers, { id: uid(), url: '', description: '' }])}>
            {t('settings.addServer')}
          </button>
        }
      >
        {servers.length > 0 && (
          <div className="table servers-table">
            <div className="table-head">
              <span>{t('settings.url')}</span>
              <span>{t('common.description')}</span>
              <span />
            </div>
            {servers.map((s, i) => (
              <div className="table-row" key={s.id}>
                <input className="mono" placeholder={PLACEHOLDER[type]} value={s.url} onChange={(e) => setServers(replaceItem(servers, s.id, { url: e.target.value }))} />
                <input placeholder={t('settings.serverPlaceholder')} value={s.description} onChange={(e) => setServers(replaceItem(servers, s.id, { description: e.target.value }))} />
                <ItemActions
                  onUp={i > 0 ? () => setServers(moveItem(servers, s.id, -1)) : undefined}
                  onDown={i < servers.length - 1 ? () => setServers(moveItem(servers, s.id, 1)) : undefined}
                  onRemove={() => setServers(removeItem(servers, s.id))}
                />
              </div>
            ))}
          </div>
        )}
      </Section>

      {type === 'rest' && (
        <Section title={t('settings.auth')}>
          <div className="grid-3">
            <Field label={t('settings.scheme')} hint={t('settings.schemeHint')}>
              <select value={auth.type} onChange={(e) => setAuth({ type: e.target.value })}>
                <option value="none">{t('settings.authNone')}</option>
                <option value="bearer">{t('settings.authBearer')}</option>
                <option value="basic">{t('settings.authBasic')}</option>
                <option value="apiKey">{t('settings.authApiKey')}</option>
              </select>
            </Field>
            {auth.type === 'bearer' && (
              <Field label={t('settings.bearerFormat')} hint={t('settings.bearerFormatHint')}>
                <input value={auth.bearerFormat || ''} onChange={(e) => setAuth({ bearerFormat: e.target.value })} />
              </Field>
            )}
            {auth.type === 'apiKey' && (
              <>
                <Field label={t('settings.keyName')}>
                  <input className="mono" placeholder="X-API-Key" value={auth.name || ''} onChange={(e) => setAuth({ name: e.target.value })} />
                </Field>
                <Field label={t('settings.sentIn')}>
                  <select value={auth.in || 'header'} onChange={(e) => setAuth({ in: e.target.value })}>
                    <option value="header">header</option>
                    <option value="query">query</option>
                    <option value="cookie">cookie</option>
                  </select>
                </Field>
              </>
            )}
          </div>
        </Section>
      )}

      {type === 'jsonrpc' && (
        <Section title={t('settings.paramStructure')}>
          <div className="grid-3">
            <Field label={t('settings.paramsPassed')} hint={t('settings.paramsPassedHint')}>
              <select value={spec.paramStructure || 'by-name'} onChange={(e) => setSpec((s) => ({ ...s, paramStructure: e.target.value }))}>
                <option value="by-name">{t('settings.byName')}</option>
                <option value="by-position">{t('settings.byPosition')}</option>
                <option value="either">{t('settings.either')}</option>
              </select>
            </Field>
          </div>
        </Section>
      )}
    </div>
  );
}
