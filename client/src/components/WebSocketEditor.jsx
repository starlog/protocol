import { useState } from 'react';
import { useT } from '../i18n.jsx';
import { cloneWithNewIds, moveItem, removeItem, replaceItem, uid } from '../util.js';
import { SchemaEditor } from './SchemaEditor.jsx';
import { TextEditButton } from './TextEditor.jsx';
import { Field, ItemActions, MasterDetail, Section } from './ui.jsx';

const newChannel = () => ({ id: uid(), address: '/channel', description: '', messages: [] });

const newMessage = (direction, existing) => {
  let name = direction === 'client' ? 'clientMessage' : 'serverEvent';
  for (let n = 2; existing.has(name); n++) name = `${direction === 'client' ? 'clientMessage' : 'serverEvent'}${n}`;
  return { id: uid(), name, direction, summary: '', reply: '', payload: { type: 'object', properties: [] } };
};

function MessageCard({ msg, onChange, onRemove, onUp, onDown, onDuplicate, models, serverMessages, siblings, otherNames }) {
  const t = useT();
  const [open, setOpen] = useState(true);
  const fromClient = msg.direction === 'client';
  return (
    <div className={`message-card ${fromClient ? 'from-client' : 'from-server'}`}>
      <div className="card-header">
        <button className="icon-btn sm" onClick={() => setOpen(!open)} title={t(open ? 'ws.collapse' : 'ws.expand')}>
          {open ? '▾' : '▸'}
        </button>
        <div className="direction-toggle" role="group" aria-label={t('ws.direction')}>
          <button className={fromClient ? 'on' : ''} onClick={() => onChange({ direction: 'client' })} title={t('ws.clientSends')}>
            {t('ws.clientToServer')}
          </button>
          <button className={!fromClient ? 'on' : ''} onClick={() => onChange({ direction: 'server', reply: '' })} title={t('ws.serverSends')}>
            {t('ws.serverToClient')}
          </button>
        </div>
        <input className={`mono name-input ${msg.name ? '' : 'invalid'}`} value={msg.name} placeholder="messageName" onChange={(e) => onChange({ name: e.target.value })} />
        <input className="grow" value={msg.summary} placeholder={t('common.summary')} onChange={(e) => onChange({ summary: e.target.value })} />
        <TextEditButton kind="message" protocolType="websocket" item={msg} name={msg.name} context={{ models, siblings, otherNames }} onApply={onChange} />
        <ItemActions onUp={onUp} onDown={onDown} onDuplicate={onDuplicate} onRemove={onRemove} />
      </div>
      {open && (
        <>
          {fromClient && (
            <div className="reply-line">
              <span>{t('ws.repliesWith')}</span>
              <select value={msg.reply || ''} onChange={(e) => onChange({ reply: e.target.value })}>
                <option value="">{t('ws.noReply')}</option>
                {serverMessages.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
                {msg.reply && !serverMessages.includes(msg.reply) && (
                  <option value={msg.reply}>
                    {msg.reply} ({t('common.missing')})
                  </option>
                )}
              </select>
            </div>
          )}
          <SchemaEditor value={msg.payload} onChange={(payload) => onChange({ payload })} models={models} />
        </>
      )}
    </div>
  );
}

function ChannelDetail({ ch, update, models, allMessageNames, allMessages, channels }) {
  const t = useT();
  const messages = ch.messages;
  const setMessages = (next) => update({ messages: next });
  const serverMessages = messages.filter((m) => m.direction === 'server' && m.name).map((m) => m.name);

  return (
    <div className="detail-form">
      <div className="endpoint-line">
        <span className="rpc-kind ws">WS</span>
        <input className="path-input mono" value={ch.address} placeholder="/rooms/{roomId}" onChange={(e) => update({ address: e.target.value })} />
        <TextEditButton
          protocolType="websocket"
          kind="channel"
          item={ch}
          name={ch.address}
          label={t('textEdit.short')}
          context={{
            models,
            otherAddresses: channels.filter((c) => c.id !== ch.id).map((c) => c.address),
            otherMessageNames: channels.filter((c) => c.id !== ch.id).flatMap((c) => c.messages.map((m) => m.name)),
          }}
          onApply={update}
        />
      </div>
      <Field label={t('common.description')}>
        <textarea rows={2} value={ch.description} onChange={(e) => update({ description: e.target.value })} />
      </Field>

      <Section
        title={t('ws.messages')}
        count={messages.length}
        actions={
          <>
            <button className="btn sm" onClick={() => setMessages([...messages, newMessage('client', allMessageNames)])}>
              {t('ws.addClient')}
            </button>
            <button className="btn sm" onClick={() => setMessages([...messages, newMessage('server', allMessageNames)])}>
              {t('ws.addServer')}
            </button>
          </>
        }
      >
        <div className="sequence-legend">
          <span>{t('ws.client')}</span>
          <span>{t('ws.server')}</span>
        </div>
        <div className="sequence">
          {messages.map((m, i) => (
            <MessageCard
              key={m.id}
              msg={m}
              models={models}
              serverMessages={serverMessages}
              siblings={messages.filter((x) => x.id !== m.id)}
              otherNames={allMessages.filter((x) => x.id !== m.id).map((x) => x.name)}
              onChange={(patch) => setMessages(replaceItem(messages, m.id, patch))}
              onRemove={() => setMessages(removeItem(messages, m.id))}
              onUp={i > 0 ? () => setMessages(moveItem(messages, m.id, -1)) : undefined}
              onDown={i < messages.length - 1 ? () => setMessages(moveItem(messages, m.id, 1)) : undefined}
              onDuplicate={() => setMessages([...messages.slice(0, i + 1), { ...cloneWithNewIds(m), name: `${m.name}Copy` }, ...messages.slice(i + 1)])}
            />
          ))}
          {!messages.length && <p className="muted">{t('ws.emptyMessages')}</p>}
        </div>
      </Section>
    </div>
  );
}

export function WebSocketEditor({ spec, setSpec }) {
  const t = useT();
  const allMessages = spec.channels.flatMap((c) => c.messages);
  const allMessageNames = new Set(allMessages.map((m) => m.name));
  return (
    <MasterDetail
      items={spec.channels}
      setItems={(fn) => setSpec((s) => ({ ...s, channels: fn(s.channels) }))}
      createItem={newChannel}
      duplicateItem={(c) => ({
        ...cloneWithNewIds(c),
        address: `${c.address}-copy`,
        messages: c.messages.map((m) => ({ ...cloneWithNewIds(m), name: `${m.name}Copy`, reply: m.reply ? `${m.reply}Copy` : '' })),
      })}
      searchText={(c) => `${c.address} ${c.description} ${c.messages.map((m) => m.name).join(' ')}`}
      storageKey="channels"
      addLabel={t('ws.channel')}
      emptyText={t('ws.noChannels')}
      renderItem={(c) => (
        <>
          <span className="item-main">
            <span className="mono item-title">{c.address || t('ws.noAddress')}</span>
            <span className="item-sub">
              {t('ws.inOut', { in: c.messages.filter((m) => m.direction === 'client').length, out: c.messages.filter((m) => m.direction === 'server').length })}
            </span>
          </span>
        </>
      )}
    >
      {(ch, update) => <ChannelDetail key={ch.id} ch={ch} update={update} models={spec.models} allMessageNames={allMessageNames} allMessages={allMessages} channels={spec.channels} />}
    </MasterDetail>
  );
}
