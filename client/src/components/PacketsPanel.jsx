import { useMemo, useState } from 'react';
import { ENVELOPES, closePacket, handshake, messagePacket, wireSettings } from '../../../shared/wire.js';
import { frameFieldText, useT } from '../i18n.jsx';

const ROW = 50;
const TOP = 56;
const LEFT_X = 70;
const RIGHT_X = 390;
const WIDTH = 460;

const hex2 = (b) => b.toString(16).padStart(2, '0');
const offset = (n) => `0x${n.toString(16).padStart(4, '0')}`;
const segmentAt = (frame, i) => frame.segments.find((s) => i >= s.start && i < s.end)?.name;

/** Everything that crosses the wire on one channel, in order. */
function channelItems(spec, channel, t) {
  const wire = wireSettings(spec);
  const opts = { models: spec.models, wire, channelAddress: channel.address };
  const hs = handshake(spec.servers?.[0]?.url, channel.address);
  // A server message can answer several requests (e.g. goOnline and goOffline).
  const replyTo = new Map();
  for (const m of channel.messages) if (m.direction === 'client' && m.reply) replyTo.set(m.reply, [...(replyTo.get(m.reply) || []), m.name]);
  return [
    { key: 'hs-req', kind: 'http', phase: 'handshake', from: 'client', label: `GET ${hs.path}`, size: hs.requestBytes, sub: t('packets.upgrade'), text: hs.request },
    { key: 'hs-res', kind: 'http', phase: 'handshake', from: 'server', label: '101 Switching Protocols', size: hs.responseBytes, sub: 'HTTP/1.1', text: hs.response },
    ...channel.messages
      .filter((m) => m.name)
      .map((m) => {
        const packet = messagePacket(m, opts);
        return {
          key: m.id,
          kind: 'frame',
          phase: 'messages',
          from: m.direction,
          label: m.name,
          size: packet.frame.bytes.length,
          sub: [t('packets.text'), packet.frame.masked && t('packets.masked'), replyTo.has(m.name) && t('packets.replyTo', { names: replyTo.get(m.name).join(', ') })].filter(Boolean).join(' · '),
          summary: m.summary,
          packet,
        };
      }),
    (() => {
      const packet = closePacket({ seed: channel.address });
      return { key: 'close', kind: 'close', phase: 'closing', from: 'client', label: 'Close 1000', size: packet.frame.bytes.length, sub: `${t('packets.close')} · ${t('packets.masked')}`, packet: { ...packet, text: '', value: { code: 1000, reason: packet.reason } } };
    })(),
  ];
}

const PHASE_GAP = 20;

function SequenceDiagram({ items, selected, onSelect }) {
  const t = useT();
  // Each phase (handshake, messages, closing) gets its own heading row.
  let y = TOP;
  let lastPhase = null;
  const layout = items.map((item) => {
    const phase = item.phase !== lastPhase ? item.phase : null;
    lastPhase = item.phase;
    if (phase) y += PHASE_GAP;
    const row = { item, phase, y: y + 26 };
    y += ROW;
    return row;
  });
  const height = y + 16;
  return (
    <svg className="sequence-svg" viewBox={`0 0 ${WIDTH} ${height}`} role="img" aria-label={t('packets.sequenceLabel')}>
      <defs>
        <marker id="arrow-client" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" className="arrow-client" />
        </marker>
        <marker id="arrow-server" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" className="arrow-server" />
        </marker>
      </defs>
      {[
        [LEFT_X, t('ws.client')],
        [RIGHT_X, t('ws.server')],
      ].map(([x, label]) => (
        <g key={label}>
          <rect x={x - 44} y={8} width={88} height={28} rx={6} className="lifeline-box" />
          <text x={x} y={27} textAnchor="middle" className="lifeline-label">
            {label}
          </text>
          <line x1={x} y1={36} x2={x} y2={height - 8} className="lifeline" />
        </g>
      ))}
      {layout.map(({ item, phase, y: rowY }) => {
        const fromClient = item.from === 'client';
        const [x1, x2] = fromClient ? [LEFT_X, RIGHT_X] : [RIGHT_X, LEFT_X];
        return (
          <g key={item.key} className={`seq-row ${selected === item.key ? 'selected' : ''}`} onClick={() => onSelect(item.key)}>
            {phase && (
              <text x={WIDTH / 2} y={rowY - 34} textAnchor="middle" className="seq-phase">
                {t(`packets.phase.${phase}`)}
              </text>
            )}
            <rect x={4} y={rowY - 26} width={WIDTH - 8} height={ROW - 4} rx={6} className="seq-hit" />
            <text x={(LEFT_X + RIGHT_X) / 2} y={rowY - 8} textAnchor="middle" className="seq-label">
              {item.label}
              <tspan className="seq-size"> · {item.size} B</tspan>
            </text>
            <line x1={x1} y1={rowY} x2={x2} y2={rowY} className={`seq-arrow ${fromClient ? 'from-client' : 'from-server'} ${item.kind === 'http' ? 'http' : ''}`} markerEnd={`url(#arrow-${fromClient ? 'client' : 'server'})`} />
            <text x={(LEFT_X + RIGHT_X) / 2} y={rowY + 14} textAnchor="middle" className="seq-sub">
              {item.sub}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** RFC 6455-style diagram: 32 bits per row, each header field spanning its bits. */
function BitDiagram({ frame, onHover }) {
  const t = useT();
  const rows = [];
  let row = [];
  let col = 0;
  const push = (cell) => {
    row.push(cell);
    col += cell.bits;
    if (col === 32) {
      rows.push(row);
      row = [];
      col = 0;
    }
  };
  for (const f of frame.fields) {
    let remaining = f.name === 'Payload data' ? Math.min(f.bits, 32 - col + 32) : f.bits;
    let first = true;
    while (remaining > 0) {
      const take = Math.min(remaining, 32 - col);
      push({ field: f, bits: take, first, truncated: f.name === 'Payload data' && remaining === take && f.bits > take });
      remaining -= take;
      first = false;
    }
  }
  if (row.length) rows.push(row);

  const byteRange = (f) => [Math.floor(f.startBit / 8), Math.ceil((f.startBit + f.bits) / 8)];
  return (
    <div className="bit-diagram">
      <div className="bit-ruler">
        {Array.from({ length: 32 }, (_, i) => (
          <span key={i} className={i % 8 === 0 ? 'major' : ''}>
            {i % 10}
          </span>
        ))}
      </div>
      {rows.map((cells, r) => (
        <div key={r} className="bit-row">
          {cells.map((c, i) => (
            <div
              key={i}
              className={`bit-cell seg-${c.field.segment} ${c.bits < 4 ? 'narrow' : ''}`}
              style={{ gridColumn: `span ${c.bits}` }}
              title={`${c.field.name} (${t('packets.bits', { n: c.field.bits })}, ${t('packets.bitRange', { from: c.field.startBit, to: c.field.startBit + c.field.bits - 1 })}): ${c.field.display} — ${frameFieldText(t, c.field)}`}
              onMouseEnter={() => onHover(byteRange(c.field))}
              onMouseLeave={() => onHover(null)}
            >
              <span className="bit-name">{c.first ? c.field.name : `${c.field.name} ${t('packets.cont')}`}</span>
              <span className="bit-value">{c.field.name === 'Payload data' ? (c.first ? t('packets.bytesCount', { n: frame.payloadLength }) : '') : c.field.display}</span>
              {c.truncated && <span className="bit-more">{t('packets.bytesTotal', { n: frame.payloadLength })}</span>}
            </div>
          ))}
        </div>
      ))}
      <div className="bit-legend">
        {frame.fields
          .filter((f) => f.name !== 'Payload data')
          .map((f) => (
            <span key={f.name}>
              <b>{f.name}</b> {f.display} — {frameFieldText(t, f)}
            </span>
          ))}
      </div>
    </div>
  );
}

function HexDump({ frame, highlight, onHover, unmasked }) {
  const t = useT();
  const bytes = unmasked && frame.masked ? frame.bytes.map((b, i) => (i >= frame.payloadOffset ? b ^ frame.maskKey[(i - frame.payloadOffset) % 4] : b)) : frame.bytes;
  const rows = [];
  for (let i = 0; i < bytes.length; i += 16) rows.push(i);
  const lit = (i) => highlight && i >= highlight[0] && i < highlight[1];
  return (
    <div className="hex-dump">
      <div className="hex-row hex-head">
        <span className="hex-off">{t('packets.offset')}</span>
        <span className="hex-bytes">
          {Array.from({ length: 16 }, (_, i) => (
            <span key={i} className="hex-b">
              {hex2(i)}
            </span>
          ))}
        </span>
        <span className="hex-ascii">{t('packets.ascii')}</span>
      </div>
      {rows.map((start) => (
        <div key={start} className="hex-row">
          <span className="hex-off">{offset(start)}</span>
          <span className="hex-bytes">
            {Array.from(bytes.slice(start, start + 16), (b, j) => {
              const i = start + j;
              return (
                <span key={i} className={`hex-b seg-${segmentAt(frame, i)} ${lit(i) ? 'lit' : ''}`} onMouseEnter={() => onHover([i, i + 1])} onMouseLeave={() => onHover(null)} title={`${offset(i)} · ${t(`packets.segment.${segmentAt(frame, i)}`)} · ${b} (0b${b.toString(2).padStart(8, '0')})`}>
                  {hex2(b)}
                </span>
              );
            })}
          </span>
          <span className="hex-ascii">
            {Array.from(bytes.slice(start, start + 16), (b, j) => (
              <span key={j} className={`seg-${segmentAt(frame, start + j)} ${lit(start + j) ? 'lit' : ''}`}>
                {b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '·'}
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}

function FieldMap({ packet, onHover, highlight }) {
  const t = useT();
  const base = packet.frame.payloadOffset;
  const rows = [
    ...packet.frame.segments.filter((s) => s.name !== 'payload').map((s) => ({ key: s.name, label: t(`packets.segment.${s.name}`), depth: 0, start: s.start, end: s.end, kind: 'frame', segment: s.name })),
    ...packet.spans.map((sp) => ({ key: sp.path, label: sp.path.split('.').pop(), path: sp.path, depth: sp.path.split(/[.[]/).length - 1, start: base + sp.start, end: base + sp.end, valueStart: base + sp.valueStart, kind: sp.kind, segment: 'payload' })),
  ];
  return (
    <table className="field-map">
      <thead>
        <tr>
          <th>{t('packets.field')}</th>
          <th>{t('packets.type')}</th>
          <th>{t('packets.size')}</th>
          <th>{t('packets.offsetCol')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr
            key={r.key}
            className={highlight && highlight[0] === r.start && highlight[1] === r.end ? 'active' : ''}
            onMouseEnter={() => onHover([r.start, r.end])}
            onMouseLeave={() => onHover(null)}
          >
            <td>
              <span className={`seg-dot seg-${r.segment}`} />
              <span className="mono" style={{ paddingLeft: r.depth * 14 }} title={r.path}>
                {r.label}
              </span>
            </td>
            <td className="muted">{r.kind}</td>
            <td className="mono">{r.end - r.start}</td>
            <td className="mono muted">
              {offset(r.start)}–{offset(r.end - 1)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PacketDetail({ item }) {
  const t = useT();
  const [highlight, setHighlight] = useState(null);
  const [unmasked, setUnmasked] = useState(false);

  if (item.kind === 'http') {
    return (
      <div className="packet-detail">
        <div className="packet-summary">
          <span className={`chip ${item.from === 'client' ? 'chip-client' : 'chip-server'}`}>{t(`dir.${item.from}`)}</span>
          <span className="chip chip-plain">HTTP/1.1</span>
          <span className="chip chip-plain">{t('packets.bytesCount', { n: item.size })}</span>
        </div>
        <p className="muted small">
          {t(item.from === 'client' ? 'packets.httpRequestNote' : 'packets.httpResponseNote')}
        </p>
        <pre className="http-text">{item.text.replace(/\r\n/g, '↵\n')}</pre>
      </div>
    );
  }

  const { packet } = item;
  const { frame } = packet;
  return (
    <div className="packet-detail">
      <div className="packet-summary">
        <span className={`chip ${item.from === 'client' ? 'chip-client' : 'chip-server'}`}>{t(`dir.${item.from}`)}</span>
        <span className="chip chip-plain">{t('packets.opcode', { code: frame.opcode.toString(16), kind: t(item.kind === 'close' ? 'packets.close' : 'packets.text') })}</span>
        <span className="chip chip-plain">{t(frame.masked ? 'packets.masked' : 'packets.unmasked')}</span>
        <span className="chip seg-header">{t('packets.header', { n: frame.headerLength })}</span>
        <span className="chip seg-payload">{t('packets.payload', { n: frame.payloadLength })}</span>
        <span className="chip chip-plain strong">{t('packets.total', { n: frame.bytes.length })}</span>
      </div>
      {item.summary && <p className="muted small">{item.summary}</p>}

      <h4 className="packet-h">{t('packets.frameLayout')}</h4>
      <BitDiagram frame={frame} onHover={setHighlight} />

      <div className="packet-cols">
        <div>
          <div className="packet-h-row">
            <h4 className="packet-h">{t('packets.bytes')}</h4>
            {frame.masked && (
              <label className="inline small">
                <input type="checkbox" checked={unmasked} onChange={(e) => setUnmasked(e.target.checked)} />
                <span>{t('packets.showUnmasked')}</span>
              </label>
            )}
          </div>
          <HexDump frame={frame} highlight={highlight} onHover={setHighlight} unmasked={unmasked} />
          <div className="seg-legend">
            {frame.segments.map((s) => (
              <span key={s.name}>
                <span className={`seg-dot seg-${s.name}`} /> {t(`packets.segment.${s.name}`)} ({s.end - s.start} B)
              </span>
            ))}
          </div>
        </div>
        <div>
          <h4 className="packet-h">{t('packets.fieldMap')}</h4>
          <FieldMap packet={packet} onHover={setHighlight} highlight={highlight} />
        </div>
      </div>

      {item.kind === 'frame' && (
        <>
          <h4 className="packet-h">{t('packets.payloadJson')}</h4>
          <pre className="json-payload">{packet.text}</pre>
          <pre className="json-pretty">{JSON.stringify(packet.value, null, 2)}</pre>
        </>
      )}
    </div>
  );
}

export function PacketsPanel({ spec, setSpec }) {
  const t = useT();
  const [channelId, setChannelId] = useState(spec.channels[0]?.id);
  const [selected, setSelected] = useState(null);
  const channel = spec.channels.find((c) => c.id === channelId) || spec.channels[0];
  const wire = wireSettings(spec);
  const items = useMemo(() => (channel ? channelItems(spec, channel, t) : []), [spec, channel, t]);
  const item = items.find((x) => x.key === selected) || items.find((x) => x.kind === 'frame') || items[0];
  const setWire = (patch) => setSpec((s) => ({ ...s, wire: { ...wireSettings(s), ...patch } }));

  if (!channel) return <div className="empty">{t('packets.noChannel')}</div>;
  return (
    <div className="packets-panel">
      <div className="packets-toolbar">
        <label className="version-select">
          <span>{t('packets.channel')}</span>
          <select
            className="mono"
            value={channel.id}
            onChange={(e) => {
              setChannelId(e.target.value);
              setSelected(null);
            }}
          >
            {spec.channels.map((c) => (
              <option key={c.id} value={c.id}>
                {c.address}
              </option>
            ))}
          </select>
        </label>
        <span className="spacer" />
        <label className="version-select" title={t(`packets.envelopeHint.${wire.envelope}`)}>
          <span>{t('packets.envelope')}</span>
          <select value={wire.envelope} onChange={(e) => setWire({ envelope: e.target.value })}>
            {Object.keys(ENVELOPES).map((k) => (
              <option key={k} value={k}>
                {t(`packets.envelope.${k}`)}
              </option>
            ))}
          </select>
        </label>
        {wire.envelope !== 'none' && (
          <label className="version-select">
            <span>{t('packets.typeKey')}</span>
            <input className="mono key-input" value={wire.typeField} onChange={(e) => setWire({ typeField: e.target.value })} />
          </label>
        )}
        {wire.envelope === 'typed' && (
          <label className="version-select">
            <span>{t('packets.dataKey')}</span>
            <input className="mono key-input" value={wire.dataField} onChange={(e) => setWire({ dataField: e.target.value })} />
          </label>
        )}
      </div>
      <div className="packets-body">
        <div className="sequence-col">
          <SequenceDiagram items={items} selected={item?.key} onSelect={setSelected} />
          <p className="muted small pad">{t('packets.footnote')}</p>
        </div>
        <div className="detail-col">{item && <PacketDetail key={`${channel.id}:${item.key}`} item={item} />}</div>
      </div>
    </div>
  );
}
