import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiError } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { botPaused, displayPhone, hoursMinutes, replyTimeLeft, senderOf } from '../../lib/inbox';
import { useAuth } from '../../store/auth';
import RefundAlerts from '../components/RefundAlerts.jsx';

// The inbox follows new messages while it is open.
const POLL_MS = 10_000;

const timeOf = (value, lang) => new Date(value).toLocaleTimeString(lang === 'ar' ? 'ar-KW' : 'en-GB', { hour: '2-digit', minute: '2-digit' });

/**
 * The support inbox: the WhatsApp conversations the bot copies here, with complaints and "talk to our team"
 * requests marked, for the call centre and the owner. An answer is sent on WhatsApp from the restaurant's number;
 * the bot keeps quiet for that customer meanwhile, until it is handed back.
 */
export default function Inbox() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [tab, setTab] = useState('chats');
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-extrabold">{t('admin.inbox.title')}</h1>
      {/* Urgent before any chat: a customer paid for an order that was already cancelled. */}
      {/* Refund decisions are the owner's and staff's: the call centre does not get them. */}
      {user?.role === 'CALL_CENTER' ? null : <RefundAlerts />}
      <div className="flex gap-2">
        <button type="button" className={tab === 'chats' ? 'btn-primary' : 'btn-ghost'} onClick={() => setTab('chats')}>
          {t('admin.inbox.chats')}
        </button>
        <button type="button" className={tab === 'complaints' ? 'btn-primary' : 'btn-ghost'} onClick={() => setTab('complaints')}>
          {t('admin.inbox.complaints')}
        </button>
      </div>
      {tab === 'chats' ? <Conversations /> : <Complaints />}
    </div>
  );
}

function Conversations() {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState('attention');
  const [search, setSearch] = useState('');
  const [list, setList] = useState({ data: [], total: 0, attention: 0, openComplaints: 0, connected: true });
  const [selected, setSelected] = useState(null);
  const [open, setOpen] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const bottom = useRef(null);

  const loadList = useCallback(async () => {
    try {
      const { data } = await api.get('/support/threads', { params: { filter, search: search || undefined, pageSize: 50 } });
      setList(data);
    } catch (err) {
      setError(apiError(err));
    }
  }, [filter, search]);

  const loadThread = useCallback(async () => {
    if (!selected) return;
    try {
      const { data } = await api.get(`/support/threads/${selected}`);
      setOpen(data);
    } catch (err) {
      setError(apiError(err));
    }
  }, [selected]);

  useEffect(() => {
    loadList();
    const timer = setInterval(loadList, POLL_MS);
    return () => clearInterval(timer);
  }, [loadList]);

  useEffect(() => {
    setOpen(null);
    loadThread();
    const timer = setInterval(loadThread, POLL_MS);
    return () => clearInterval(timer);
  }, [loadThread]);

  const count = open?.messages?.length || 0;
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [count, selected]);

  const act = async (run) => {
    setBusy(true);
    setError(null);
    try {
      await run();
      await Promise.all([loadThread(), loadList()]);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };
  const send = () =>
    act(async () => {
      await api.post(`/support/threads/${selected}/reply`, { text });
      setText('');
    });

  const thread = open?.thread;
  const left = replyTimeLeft(thread?.lastInboundAt);
  const { hours, minutes } = hoursMinutes(left);

  return (
    <div className="space-y-3">
      {!list.connected ? <p className="card text-sm font-semibold text-amber-700">{t('admin.inbox.notConnected')}</p> : null}
      {error ? <p className="text-sm font-semibold text-brand">{error}</p> : null}
      <div className="grid gap-4 md:grid-cols-[320px_1fr]">
        <div className="card space-y-3">
          <div className="flex gap-2">
            <button type="button" className={filter === 'attention' ? 'btn-primary' : 'btn-ghost'} onClick={() => setFilter('attention')}>
              {t('admin.inbox.needsReply')}
              {list.attention ? <span className="chip bg-red-600 text-white">{list.attention}</span> : null}
            </button>
            <button type="button" className={filter === 'all' ? 'btn-primary' : 'btn-ghost'} onClick={() => setFilter('all')}>
              {t('admin.inbox.all')}
            </button>
          </div>
          <input className="input" value={search} placeholder={t('admin.inbox.searchPlaceholder')} onChange={(e) => setSearch(e.target.value)} />
          <ul className="max-h-[65vh] divide-y divide-gray-100 overflow-y-auto">
            {list.data.map((row) => (
              <li key={row.phone}>
                <button
                  type="button"
                  onClick={() => setSelected(row.phone)}
                  className={`w-full px-2 py-3 text-start ${selected === row.phone ? 'rounded-xl bg-surface' : ''}`}
                >
                  <span className="flex items-center gap-2">
                    <span className={`truncate ${row.unread ? 'font-extrabold' : 'font-semibold'}`}>{row.name || displayPhone(row.phone)}</span>
                    {row.needsReply ? <span className="chip bg-red-100 text-red-700">{t('admin.inbox.needsReply')}</span> : null}
                    {row.unread ? <span className="chip ms-auto bg-red-600 text-white">{row.unread}</span> : null}
                  </span>
                  <span className="block truncate text-xs text-gray-500">{row.lastText}</span>
                  <span className="block text-[11px] text-gray-400">{dateTime(row.lastMessageAt, i18n.language)}</span>
                </button>
              </li>
            ))}
            {!list.data.length ? <li className="py-6 text-center text-sm text-gray-500">{t('admin.inbox.empty')}</li> : null}
          </ul>
        </div>

        <div className="card flex min-h-[60vh] flex-col">
          {!selected || !thread ? (
            <p className="m-auto text-sm text-gray-500">{t('admin.inbox.pick')}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 pb-3">
                <div className="me-auto">
                  <p className="font-extrabold">{thread.name || displayPhone(thread.phone)}</p>
                  <a className="text-xs text-gray-500 underline" href={`tel:+${thread.phone}`}>
                    {t('admin.inbox.call')} {displayPhone(thread.phone)}
                  </a>
                </div>
                {botPaused(thread) ? (
                  <>
                    <span className="chip bg-amber-100 text-amber-800">{t('admin.inbox.botPaused', { time: timeOf(thread.botPausedUntil, i18n.language) })}</span>
                    <button type="button" className="btn-ghost" disabled={busy} onClick={() => act(() => api.post(`/support/threads/${selected}/release`))}>
                      {t('admin.inbox.handBack')}
                    </button>
                  </>
                ) : null}
                {thread.needsReply ? (
                  <button type="button" className="btn-ghost" disabled={busy} onClick={() => act(() => api.post(`/support/threads/${selected}/done`))}>
                    {t('admin.inbox.markDone')}
                  </button>
                ) : null}
              </div>

              <div className="flex-1 space-y-2 overflow-y-auto py-3" style={{ maxHeight: '55vh' }}>
                {open.messages.map((message) => (
                  <Bubble key={message.id} message={message} />
                ))}
                <div ref={bottom} />
              </div>

              <div className="space-y-2 border-t border-gray-100 pt-3">
                {!open.connected ? (
                  <p className="text-xs font-semibold text-amber-700">{t('admin.inbox.notConnected')}</p>
                ) : left > 0 ? (
                  <p className="text-xs text-gray-500">{t('admin.inbox.windowLeft', { hours, minutes })}</p>
                ) : (
                  <p className="text-xs font-semibold text-amber-700">{t('admin.inbox.windowClosed')}</p>
                )}
                <textarea
                  className="input min-h-[80px]"
                  value={text}
                  maxLength={4096}
                  placeholder={t('admin.inbox.replyPlaceholder')}
                  disabled={!open.connected || left <= 0}
                  onChange={(e) => setText(e.target.value)}
                />
                <button type="button" className="btn-primary" disabled={busy || !text.trim() || !open.connected || left <= 0} onClick={send}>
                  {busy ? t('admin.inbox.sending') : t('admin.inbox.send')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Bubble({ message }) {
  const { t, i18n } = useTranslation();
  const sender = senderOf(message);
  const mine = sender !== 'customer';
  const tone =
    message.kind === 'COMPLAINT'
      ? 'border border-red-300 bg-red-50'
      : message.kind === 'HANDOFF'
        ? 'border border-amber-300 bg-amber-50'
        : sender === 'staff'
          ? 'bg-brand/10'
          : sender === 'bot'
            ? 'bg-gray-100'
            : 'bg-surface';
  const label = sender === 'staff' ? message.author : t(`admin.inbox.${sender}`);
  return (
    <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${tone}`}>
        <p className="text-[11px] font-bold text-gray-500">
          {label}
          {message.kind === 'COMPLAINT' ? ` · ${t('admin.inbox.complaint')}${message.ref ? ` ${message.ref}` : ''}` : ''}
          {message.kind === 'HANDOFF' ? ` · ${t('admin.inbox.handoff')}` : ''}
          {message.kind === 'NOTE' ? ` · ${t('admin.inbox.voiceNote')}` : ''}
        </p>
        <p className={`whitespace-pre-wrap break-words ${message.kind === 'NOTE' ? 'italic' : ''}`}>{message.body}</p>
        <p className="mt-1 text-end text-[10px] text-gray-400">{dateTime(message.createdAt, i18n.language)}</p>
      </div>
    </div>
  );
}

function Complaints() {
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState('OPEN');
  const [result, setResult] = useState({ data: [], total: 0 });
  const [notes, setNotes] = useState({});
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/support/complaints', { params: { status, pageSize: 100 } });
      setResult(data);
    } catch (err) {
      setError(apiError(err));
    }
  }, [status]);

  useEffect(() => {
    load();
    const timer = setInterval(load, POLL_MS * 3);
    return () => clearInterval(timer);
  }, [load]);

  const resolve = async (id) => {
    setError(null);
    try {
      await api.post(`/support/complaints/${id}/resolve`, { note: notes[id] || null });
      await load();
    } catch (err) {
      setError(apiError(err));
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        {['OPEN', 'RESOLVED', 'ALL'].map((value) => (
          <button key={value} type="button" className={status === value ? 'btn-primary' : 'btn-ghost'} onClick={() => setStatus(value)}>
            {value === 'OPEN' ? t('admin.inbox.open') : value === 'RESOLVED' ? t('admin.inbox.resolved') : t('admin.inbox.all')}
          </button>
        ))}
      </div>
      {error ? <p className="text-sm font-semibold text-brand">{error}</p> : null}
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-start text-xs uppercase text-gray-500">
            <tr>
              <th className="py-2 text-start">{t('admin.inbox.ref')}</th>
              <th className="py-2 text-start">{t('admin.inbox.customer')}</th>
              <th className="py-2 text-start">{t('admin.inbox.order')}</th>
              <th className="py-2 text-start">{t('admin.inbox.text')}</th>
              <th className="py-2 text-start">{t('admin.inbox.date')}</th>
              <th className="py-2 text-start">{t('admin.inbox.status')}</th>
            </tr>
          </thead>
          <tbody>
            {result.data.map((row) => (
              <tr key={row.id} className="border-t border-gray-100 align-top">
                <td className="py-2 font-semibold">{row.ref}</td>
                <td className="py-2">
                  {row.name || '—'}
                  <a className="block text-xs text-gray-500 underline" href={`tel:+${row.phone}`}>
                    {displayPhone(row.phone)}
                  </a>
                </td>
                <td className="py-2">{row.orderNumber || '—'}</td>
                <td className="py-2 text-gray-700">{row.text}</td>
                <td className="py-2 text-gray-500">{dateTime(row.createdAt, i18n.language)}</td>
                <td className="py-2">
                  {row.status === 'RESOLVED' ? (
                    <div className="space-y-1">
                      <span className="chip bg-green-100 text-green-800">{t('admin.inbox.resolved')}</span>
                      {row.note ? <p className="text-xs text-gray-600">{row.note}</p> : null}
                      {row.resolvedBy ? <p className="text-[11px] text-gray-400">{t('admin.inbox.resolvedBy', { name: row.resolvedBy })}</p> : null}
                    </div>
                  ) : (
                    <div className="flex min-w-[220px] flex-col gap-2">
                      <input
                        className="input"
                        value={notes[row.id] || ''}
                        placeholder={t('admin.inbox.note')}
                        onChange={(e) => setNotes((current) => ({ ...current, [row.id]: e.target.value }))}
                      />
                      <button type="button" className="btn-ghost" onClick={() => resolve(row.id)}>
                        {t('admin.inbox.resolve')}
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
            {!result.data.length ? (
              <tr>
                <td colSpan={6} className="py-6 text-center text-gray-500">
                  {t('admin.inbox.noComplaints')}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
