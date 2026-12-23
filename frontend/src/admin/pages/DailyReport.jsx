import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { api, apiError } from '../../lib/api';
import { kwd, localized } from '../../lib/format';
import { useAuth } from '../../store/auth';

// The two hues the Reports page already uses (checked there with the dataviz validator against the white card).
const FIRST = '#2a78d6';
const SECOND = '#eb6834';

// The viewer's own calendar date (en-CA reads YYYY-MM-DD): just after midnight in Kuwait, UTC is still on yesterday.
const todayKey = () => new Date().toLocaleDateString('en-CA');
const number = (n) => (Number(n) || 0).toLocaleString('en-GB');
const timeOf = (value, timeZone, lang) =>
  // Latin digits in Arabic too, as on the Reports page.
  new Date(value).toLocaleTimeString(lang === 'ar' ? 'ar-u-nu-latn' : 'en-GB', { hour: '2-digit', minute: '2-digit', timeZone });

/**
 * The owner's daily report: one day, one branch or all, at a glance. Every sales figure comes from the server's
 * Reports and Closing services for that day, so this page, Reports and Daily closing always agree. A branch account
 * sees its own branch only (the server decides).
 */
export default function DailyReport() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { slug } = useParams();
  const { user } = useAuth();
  const canPickBranch = user?.role !== 'BRANCH';
  // Who may press "Refunded in Tap" / "Make it after all" (the server checks it too); a branch account may not.
  const canDecide = user?.role === 'ADMIN' || user?.role === 'STAFF';
  const [date, setDate] = useState(todayKey);
  const [branchId, setBranchId] = useState('');
  const [branches, setBranches] = useState([]);
  const [daily, setDaily] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (canPickBranch) api.get('/pickup-locations/all').then(({ data }) => setBranches(data)).catch(() => setBranches([]));
  }, [canPickBranch]);

  useEffect(() => {
    if (!date) return;
    setLoading(true);
    setError(null);
    api
      .get('/reports/daily', { params: { date, ...(branchId ? { branchId } : {}) } })
      .then(({ data }) => setDaily(data))
      .catch((err) => setError(apiError(err)))
      .finally(() => setLoading(false));
  }, [date, branchId, reload]);

  useEffect(() => {
    const after = () => document.body.classList.remove('print-report');
    window.addEventListener('afterprint', after);
    return () => window.removeEventListener('afterprint', after);
  }, []);

  const methodName = (method) => t(`admin.reports.methods.${method}`, method);
  const text = daily ? daily.text[lang === 'ar' ? 'ar' : 'en'] : '';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(t('admin.dailyReport.copyFailed'));
    }
  };
  const print = () => {
    document.body.classList.add('print-report');
    window.print();
  };

  const d = daily;
  const branchName = d?.branch ? localized(d.branch, 'name', lang) : canPickBranch ? t('admin.allBranches') : user?.name || '';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold">{t('admin.dailyReport.title')}</h1>
          <p className="text-sm text-gray-500">{t('admin.dailyReport.intro')}</p>
        </div>
        <div className="no-print flex flex-wrap items-end gap-2">
          <label className="text-sm">
            <span className="label">{t('admin.dailyReport.date')}</span>
            <input type="date" className="input" value={date} max={todayKey()} onChange={(e) => setDate(e.target.value)} />
          </label>
          {canPickBranch ? (
            <label className="text-sm">
              <span className="label">{t('admin.branch')}</span>
              <select className="input" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">{t('admin.allBranches')}</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {localized(b, 'name', lang)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <button type="button" className="btn-ghost" disabled={loading} onClick={() => setReload((n) => n + 1)}>
            {t('admin.dailyReport.refresh')}
          </button>
          <button type="button" className="btn-ghost" disabled={!d} onClick={copy}>
            {copied ? t('admin.dailyReport.copied') : t('admin.dailyReport.copyText')}
          </button>
          <button type="button" className="btn-ghost" disabled={!d} onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener')}>
            {t('admin.dailyReport.shareWhatsapp')}
          </button>
          <button type="button" className="btn-ghost" disabled={!d} onClick={print}>
            {t('admin.dailyReport.print')}
          </button>
        </div>
      </div>

      {error ? <p className="text-sm font-semibold text-brand">{error}</p> : null}
      {loading && !d ? <p className="text-sm text-gray-500">{t('common.loading')}</p> : null}

      {d ? (
        <div className={`space-y-5 transition-opacity ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
          <p className="text-sm font-semibold">
            {branchName} · {d.date}
            <span className="ms-2 font-normal text-gray-500">{t('admin.dailyReport.sameAs')}</span>
          </p>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label={t('admin.dailyReport.orders')} value={number(d.sales.orders)} />
            <Stat label={t('admin.dailyReport.sales')} value={kwd(d.sales.revenue)} />
            <Stat label={t('admin.dailyReport.averageOrder')} value={kwd(d.sales.averageOrder)} />
            <Stat
              label={t('admin.dailyReport.cancelled')}
              value={number(d.cancelled.orders)}
              hint={d.cancelled.placed ? t('admin.dailyReport.cancelledOf', { placed: d.cancelled.placed, rate: d.cancelled.rate }) : null}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title={t('admin.dailyReport.paidUnpaid')}>
              <Split
                parts={[
                  { label: t('admin.dailyReport.paid'), orders: d.sales.paid.orders, value: d.sales.paid.revenue },
                  { label: t('admin.dailyReport.unpaid'), orders: d.sales.unpaid.orders, value: d.sales.unpaid.revenue },
                ]}
                money
                t={t}
              />
              <p className="mt-2 text-xs text-gray-500">{t('admin.dailyReport.unpaidHint')}</p>
              <h3 className="mt-4 text-sm font-bold">{t('admin.dailyReport.byMethod')}</h3>
              {d.sales.methods.length ? (
                <ul className="mt-1 space-y-1 text-sm">
                  {d.sales.methods.map((m) => (
                    <li key={m.method} className="flex justify-between gap-3 tabular-nums">
                      <span>
                        {methodName(m.method)} ({m.orders})
                      </span>
                      <span className="font-semibold">{kwd(m.revenue)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-gray-500">{t('admin.dailyReport.noOrders')}</p>
              )}
            </Card>

            <Card title={t('admin.dailyReport.closingTitle')}>
              <p className="text-2xl font-extrabold tabular-nums">{kwd(d.closing.total)}</p>
              <p className="text-sm text-gray-500">{t('admin.closing.paymentsCount', { count: d.closing.payments })}</p>
              <ul className="mt-2 space-y-1 text-sm">
                {Object.entries(d.closing.byMethod).map(([method, row]) => (
                  <li key={method} className="flex justify-between gap-3 tabular-nums">
                    <span>
                      {methodName(method)} ({row.count})
                    </span>
                    <span className="font-semibold">{kwd(row.total)}</span>
                  </li>
                ))}
              </ul>
              {d.closing.refundNeeded.count || d.closing.refunded.count ? (
                // Money taken for cancelled orders is not a sale: taken off here, it leaves what the day keeps.
                <div className="mt-3 rounded-xl bg-gray-50 p-3 text-sm" data-testid="daily-refund-lines">
                  <ul className="space-y-1 tabular-nums">
                    <li className="flex justify-between gap-3">
                      <span>{t('admin.dailyReport.paidOnline')}</span>
                      <span className="font-semibold">{kwd(d.closing.total)}</span>
                    </li>
                    {d.closing.refundNeeded.count ? (
                      <li className="flex justify-between gap-3 text-red-800">
                        <span>
                          {t('admin.dailyReport.refundStillNeeded')} ({d.closing.refundNeeded.count})
                        </span>
                        <span className="font-semibold">− {kwd(d.closing.refundNeeded.total)}</span>
                      </li>
                    ) : null}
                    {d.closing.refunded.count ? (
                      <li className="flex justify-between gap-3">
                        <span>
                          {t('admin.dailyReport.refunded')} ({d.closing.refunded.count})
                        </span>
                        <span className="font-semibold">− {kwd(d.closing.refunded.total)}</span>
                      </li>
                    ) : null}
                    <li className="flex justify-between gap-3 border-t border-gray-200 pt-1 font-bold">
                      <span>{t('admin.dailyReport.kept')}</span>
                      <span>{kwd(d.closing.net)}</span>
                    </li>
                  </ul>
                  <p className="mt-1 text-xs text-gray-500">{t('admin.dailyReport.keptHint')}</p>
                </div>
              ) : null}
              <p className="mt-2 text-xs text-gray-500">{t('admin.dailyReport.closingHint')}</p>
              <RefundList
                list={d.paidAfterCancel}
                title={t('admin.dailyReport.paidAfterCancel')}
                hint={t(canDecide ? 'admin.dailyReport.paidAfterCancelHint' : 'admin.dailyReport.paidAfterCancelHintBranch')}
                emptyText={t('admin.dailyReport.none')}
                row={(o) => `${o.orderNumber} · ${methodName(o.method)} · ${timeOf(o.paidAt, d.timeZone, lang)}`}
              />
              {d.cancelledAfterPaying.count ? (
                <RefundList
                  list={d.cancelledAfterPaying}
                  title={t('admin.dailyReport.cancelledAfterPaying')}
                  hint={t(canDecide ? 'admin.dailyReport.cancelledAfterPayingHint' : 'admin.dailyReport.cancelledAfterPayingHintBranch')}
                  row={(o) => `${o.orderNumber} · ${methodName(o.method)} · ${timeOf(o.paidAt, d.timeZone, lang)}`}
                />
              ) : null}
              <div className="no-print mt-3 flex flex-wrap gap-x-4 gap-y-1">
                <Link to={`/r/${slug}/admin/closing`} className="text-sm font-semibold text-brand">
                  {t('admin.dailyReport.openClosing')}
                </Link>
                {canDecide && d.closing.refundNeeded.count ? (
                  <Link to={`/r/${slug}/admin/orders`} className="text-sm font-semibold text-brand">
                    {t('admin.dailyReport.openOrders')}
                  </Link>
                ) : null}
              </div>
            </Card>

            <Card title={t('admin.dailyReport.source')}>
              <Split
                parts={[
                  { label: t('admin.dailyReport.website'), orders: d.channels.WEB.orders, value: d.channels.WEB.revenue },
                  { label: t('admin.dailyReport.whatsapp'), orders: d.channels.WHATSAPP.orders, value: d.channels.WHATSAPP.revenue },
                ]}
                t={t}
              />
              <h3 className="mt-4 text-sm font-bold">{t('admin.dailyReport.orderType')}</h3>
              <Split
                parts={[
                  { label: t('admin.dailyReport.delivery'), orders: d.orderTypes.DELIVERY.orders, value: d.orderTypes.DELIVERY.revenue },
                  { label: t('admin.dailyReport.pickup'), orders: d.orderTypes.PICKUP.orders, value: d.orderTypes.PICKUP.revenue },
                ]}
                t={t}
              />
            </Card>

            <Card title={t('admin.dailyReport.topItems')}>
              {d.topItems.length ? (
                <table className="w-full text-sm">
                  <thead className="text-xs uppercase tracking-wide text-gray-500">
                    <tr>
                      <th className="py-1 text-start">#</th>
                      <th className="py-1 text-start">{t('admin.dailyReport.item')}</th>
                      <th className="py-1 text-end">{t('admin.dailyReport.qty')}</th>
                      <th className="py-1 text-end">{t('admin.dailyReport.sales')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.topItems.map((item, i) => (
                      <tr key={item.nameEn} className="border-t">
                        <td className="py-1.5 text-gray-500">{i + 1}</td>
                        <td className="py-1.5 font-semibold">{localized(item, 'name', lang)}</td>
                        <td className="py-1.5 text-end tabular-nums">{number(item.quantity)}</td>
                        <td className="py-1.5 text-end tabular-nums">{kwd(item.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-sm text-gray-500">{t('admin.dailyReport.noOrders')}</p>
              )}
            </Card>

            <Card title={t('admin.dailyReport.complaints')}>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-xs font-semibold text-gray-500">{t('admin.dailyReport.newComplaints')}</p>
                  <p className="text-2xl font-extrabold tabular-nums">{number(d.complaints.new)}</p>
                  <p className="text-xs text-gray-500">{t('admin.dailyReport.newStillOpen', { count: d.complaints.newStillOpen })}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-gray-500">{t('admin.dailyReport.openComplaints')}</p>
                  <p className={`text-2xl font-extrabold tabular-nums ${d.complaints.open ? 'text-red-700' : ''}`}>{number(d.complaints.open)}</p>
                </div>
              </div>
              {d.complaints.openList.length ? (
                <ul className="mt-3 space-y-2 text-sm">
                  {d.complaints.openList.map((c) => (
                    <li key={c.id} className="rounded-lg bg-gray-50 p-2">
                      <p className="text-xs text-gray-500">
                        <span className="font-mono" dir="ltr">
                          {c.ref}
                        </span>
                        {c.name ? ` · ${c.name}` : ''}
                        {c.orderNumber ? ` · ${c.orderNumber}` : ''}
                      </p>
                      {/* The customer's own words, in whichever language they wrote. */}
                      <p dir="auto">{c.text}</p>
                    </li>
                  ))}
                </ul>
              ) : null}
              {d.complaints.branchFiltered ? <p className="mt-2 text-xs text-gray-500">{t('admin.dailyReport.complaintsBranchNote')}</p> : null}
            </Card>

            <Card title={t('admin.dailyReport.inbox')}>
              {d.inbox ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <p className="text-xs font-semibold text-gray-500">{t('admin.dailyReport.chatsWaiting')}</p>
                      <p className={`text-2xl font-extrabold tabular-nums ${d.inbox.chatsWaiting ? 'text-amber-700' : ''}`}>{number(d.inbox.chatsWaiting)}</p>
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-gray-500">{t('admin.dailyReport.teamLate', { minutes: d.inbox.teamRequests.limitMinutes })}</p>
                      <p className={`text-2xl font-extrabold tabular-nums ${d.inbox.teamRequests.late ? 'text-red-700' : ''}`}>{number(d.inbox.teamRequests.late)}</p>
                    </div>
                  </div>
                  <p className="mt-2 text-xs text-gray-500">
                    {t('admin.dailyReport.teamSummary', {
                      requests: d.inbox.teamRequests.requests,
                      inTime: d.inbox.teamRequests.answeredInTime,
                      unanswered: d.inbox.teamRequests.stillUnanswered,
                    })}
                  </p>
                  {d.inbox.teamRequests.lateList.length ? (
                    <ul className="mt-2 space-y-1 text-sm">
                      {d.inbox.teamRequests.lateList.map((r) => (
                        <li key={`${r.phone}-${r.at}`} className="flex flex-wrap justify-between gap-2">
                          <span>
                            {r.name || ''}{' '}
                            <span className="font-mono text-xs" dir="ltr">
                              {r.phone}
                            </span>{' '}
                            · {timeOf(r.at, d.timeZone, lang)}
                          </span>
                          <span className="font-semibold text-red-700">
                            {r.answeredAt ? t('admin.dailyReport.waitedMinutes', { count: r.minutes }) : t('admin.dailyReport.notAnswered')}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <Link to={`/r/${slug}/admin/inbox`} className="no-print mt-3 inline-block text-sm font-semibold text-brand">
                    {t('admin.dailyReport.openInbox')}
                  </Link>
                </>
              ) : (
                <p className="text-sm text-gray-500">{t('admin.dailyReport.inboxBranchNote')}</p>
              )}
            </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const Stat = ({ label, value, hint }) => (
  <div className="card print-avoid-break min-w-0">
    <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{label}</p>
    <p className="mt-1.5 text-2xl font-extrabold text-gray-900 tabular-nums">{value}</p>
    {hint ? <p className="mt-1 text-xs text-gray-500">{hint}</p> : null}
  </div>
);

/** Payments to give back, of one kind: red while there are any, grey "none" (when given an emptyText) otherwise. */
const RefundList = ({ list, title, hint, emptyText, row }) => (
  <div className={`mt-3 rounded-xl p-3 text-sm ${list.count ? 'bg-red-50 text-red-800' : 'bg-gray-50 text-gray-600'}`}>
    <p className="font-bold">
      {list.count ? '⚠ ' : ''}
      {title}: {list.count ? `${list.count} · ${kwd(list.total)}` : emptyText}
    </p>
    {list.count ? (
      <>
        <ul className="mt-1 space-y-0.5">
          {list.orders.map((o) => (
            <li key={o.id} className="flex justify-between gap-3 tabular-nums">
              <span>{row(o)}</span>
              <span className="font-semibold">{kwd(o.amount)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs">{hint}</p>
      </>
    ) : null}
  </div>
);

const Card = ({ title, children }) => (
  <section className="card print-avoid-break min-w-0">
    <h2 className="mb-2 text-base font-extrabold">{title}</h2>
    {children}
  </section>
);

/**
 * Two parts of one whole: a thin bar split by share, each part named beside its swatch with its own figures, so
 * the colour is never the only way to tell them apart. `money` sizes by value, otherwise by order count.
 */
const Split = ({ parts, money = false, t }) => {
  const measure = (p) => (money ? p.value : p.orders);
  const whole = parts.reduce((n, p) => n + measure(p), 0);
  const colors = [FIRST, SECOND];
  return (
    <div>
      <div className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-gray-100" aria-hidden="true">
        {whole
          ? parts.map((p, i) =>
              measure(p) ? (
                <div key={p.label} title={`${p.label}: ${money ? kwd(p.value) : p.orders}`} style={{ width: `${(measure(p) / whole) * 100}%`, background: colors[i] }} />
              ) : null,
            )
          : null}
      </div>
      <ul className="mt-2 grid grid-cols-2 gap-2 text-sm">
        {parts.map((p, i) => (
          <li key={p.label}>
            <span className="flex items-center gap-1.5 text-gray-600">
              <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: colors[i] }} aria-hidden="true" />
              {p.label}
              {whole ? <span className="text-xs text-gray-400">({Math.round((measure(p) / whole) * 100)}%)</span> : null}
            </span>
            <span className="block font-bold tabular-nums">
              {money ? kwd(p.value) : t('admin.dailyReport.ordersCount', { count: p.orders })}
            </span>
            <span className="block text-xs text-gray-500 tabular-nums">{money ? t('admin.dailyReport.ordersCount', { count: p.orders }) : kwd(p.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};
