import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../../components/Modal.jsx';
import { api, apiError } from '../../lib/api';
import { dateTime, kwd, localized } from '../../lib/format';
import { useAuth } from '../../store/auth';
import DriverPicker from '../components/DriverPicker.jsx';
import OrderReceipt from '../components/OrderReceipt.jsx';
import RefundAlerts, { RefundBadge, RefundButtons } from '../components/RefundAlerts.jsx';
import { thermalLogo } from '../../lib/receiptLogo';
import { useOrderFeed } from '../OrderFeed.jsx';

const STATUSES = ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'];
// Asked for on every cancellation, so Reports can show why orders are lost.
const CANCEL_REASONS = ['CUSTOMER_REQUEST', 'OUT_OF_STOCK', 'BRANCH_BUSY', 'NO_DRIVER', 'ADDRESS_ISSUE', 'DUPLICATE', 'TEST', 'OTHER'];
// The rider's step means nothing for an order collected at the counter.
const RIDER_STATUSES = ['OUT_FOR_DELIVERY'];
const statusesFor = (order) =>
  order.orderType === 'PICKUP' ? STATUSES.filter((s) => !RIDER_STATUSES.includes(s) || s === order.status) : STATUSES;
// Where the order came from. The WhatsApp bot's orders are stored as website orders (they pay on the website's
// page) and carry "whatsapp / bot" as their source; the server's orderSource.js has the same rule. Worked out here
// as well, because the order a status change sends back has no `shownChannel`.
const channelOf = (order) =>
  order.shownChannel || (order.utmSource === 'whatsapp' && order.utmMedium === 'bot' ? 'WHATSAPP' : order.channel);

/**
 * The order list. `channel` fixes it to one source: Admin → WhatsApp orders is this same page with channel
 * WHATSAPP, so status changes, printing and drivers work there exactly as here.
 */
export default function Orders({ channel: fixedChannel = '' } = {}) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  // A branch account is confined to its own branch by the server, so it gets
  // no branch filter; the owner and staff can narrow the list to one.
  const canPickBranch = user?.role !== 'BRANCH';
  // The call centre looks orders up for customers and changes nothing: no status, refund, reprint, printing, Foodics
  // or driver controls (the server refuses those calls too).
  const viewOnly = user?.role === 'CALL_CENTER';
  const [branches, setBranches] = useState([]);
  const [filters, setFilters] = useState({ status: '', channel: fixedChannel, branchId: '', from: '', to: '', search: '' });
  const [result, setResult] = useState({ data: [], total: 0, page: 1, pageSize: 20 });
  const [detail, setDetail] = useState(null);
  // The drivers this desk may give a delivery to; read again each time an order is opened, so "in hand" is current.
  const [drivers, setDrivers] = useState(null);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(1);
  const [live, setLive] = useState(true);
  const [newIds, setNewIds] = useState(() => new Set());
  const [restaurantName, setRestaurantName] = useState('');
  const [receiptLogo, setReceiptLogo] = useState(null);
  const seenIds = useRef(null);
  const feed = useOrderFeed();
  const lastVersion = useRef(null);

  useEffect(() => {
    api
      .get('/tenants/current')
      .then(({ data }) => {
        setRestaurantName(data.nameEn);
        return thermalLogo(data.logoUrl).then(setReceiptLogo);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!canPickBranch) return;
    // The call centre has no branch admin: it filters by the branches customers see.
    api
      .get(viewOnly ? '/pickup-locations' : '/pickup-locations/all')
      .then(({ data }) => setBranches(data))
      .catch(() => setBranches([]));
  }, [canPickBranch, viewOnly]);

  const detailId = detail?.id;
  const detailIsDelivery = detail?.orderType === 'DELIVERY';
  const loadDrivers = () =>
    api
      .get('/drivers')
      .then(({ data }) => setDrivers(data))
      .catch(() => setDrivers([]));
  useEffect(() => {
    if (detailId && detailIsDelivery && !viewOnly) loadDrivers();
  }, [detailId, detailIsDelivery, viewOnly]);

  const lang = i18n.language;
  const statusLabel = (status) => t(`admin.statuses.${status}`, status);
  // Delivery orders name their zone; older ones, and restaurants without zones, the typed area.
  const areaOf = (order) => (order.zone ? localized(order.zone, 'name', lang) : order.area || '—');
  const branchOf = (order) => {
    const branch = order.branch || order.pickupLocation;
    return branch ? localized(branch, 'name', lang) : '—';
  };

  const load = async () => {
    try {
      const params = { page, pageSize: 20 };
      for (const [key, value] of Object.entries(filters)) if (value) params[key] = value;
      const { data } = await api.get('/orders', { params });

      // First load only establishes a baseline — no alert for existing orders.
      const ids = new Set(data.data.map((order) => order.id));
      if (seenIds.current) {
        const fresh = data.data.filter((order) => !seenIds.current.has(order.id)).map((order) => order.id);
        if (fresh.length) setNewIds((current) => new Set([...current, ...fresh]));
      }
      seenIds.current = ids;

      setResult(data);
      setError(null);
    } catch (err) {
      setError(apiError(err));
    }
  };

  useEffect(() => {
    // Filter or page change invalidates the baseline.
    seenIds.current = null;
    setNewIds(new Set());
    load();
  }, [filters, page]);

  // The feed's version moves whenever an order arrives or changes status, so the
  // list reloads only then — no fixed-interval refreshing of an unchanged page.
  // While paused the last version is kept, so resuming catches up on whatever changed meanwhile.
  useEffect(() => {
    const version = feed?.version || null;
    if (!live) return;
    if (lastVersion.current && version && version !== lastVersion.current) load();
    lastVersion.current = version;
  }, [feed?.version, live]);

  const [cancelling, setCancelling] = useState(null);
  // The order whose ticket was just sent to the branch printer again, and how many copies are now waiting there
  // (shown on its button for a moment). Pressing it again before the ticket comes out adds a copy.
  const [sent, setSent] = useState(null);
  const sentTimer = useRef(null);
  const reprint = async (order) => {
    try {
      const { data } = await api.post(`/orders/${order.id}/reprint`);
      setSent({ id: order.id, copies: data?.printCopies || 1 });
      clearTimeout(sentTimer.current);
      sentTimer.current = setTimeout(() => setSent(null), 3000);
    } catch (err) {
      setError(apiError(err));
    }
  };
  const [cancelForm, setCancelForm] = useState({ reason: '', note: '' });

  /** Every status change goes through here; cancelling first asks why. */
  const requestStatus = (order, status) => {
    if (status === 'CANCELLED' && order.status !== 'CANCELLED') {
      setCancelForm({ reason: '', note: '' });
      setCancelling(order);
      return;
    }
    setStatus(order.id, status);
  };

  const setStatus = async (id, status, extra = {}) => {
    try {
      const { data } = await api.patch(`/orders/${id}/status`, { status, ...extra });
      setDetail((current) => (current?.id === id ? data : current));
      await load();
    } catch (err) {
      setError(apiError(err));
    }
  };

  const pushToFoodics = async (id) => {
    try {
      const { data } = await api.post(`/orders/${id}/foodics`);
      setDetail((current) => (current?.id === id ? data : current));
      await load();
    } catch (err) {
      setError(apiError(err));
    }
  };

  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {fixedChannel === 'WHATSAPP' ? (
          <div>
            <h1 className="text-xl font-extrabold">{t('admin.whatsappOrders.title')}</h1>
            <p className="text-xs text-gray-500">{t('admin.whatsappOrders.intro', { total: result.total })}</p>
          </div>
        ) : (
          <h1 className="text-xl font-extrabold">{t('admin.orders')}</h1>
        )}
        <div className="flex items-center gap-3">
          {newIds.size ? (
            <button
              type="button"
              onClick={() => {
                setNewIds(new Set());
                feed?.markAllSeen();
              }}
              className="rounded-full bg-accent px-3 py-1 text-xs font-bold text-white"
            >
              {t('admin.newCount', { count: newIds.size })} · {t('admin.markSeen')}
            </button>
          ) : null}
          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-gray-600">
            <span className={`h-2 w-2 rounded-full ${live ? 'animate-pulse bg-green-500' : 'bg-gray-300'}`} />
            <input type="checkbox" className="sr-only" checked={live} onChange={() => setLive((v) => !v)} />
            {live ? t('admin.liveOn') : t('admin.liveOff')}
          </label>
        </div>
      </div>

      {viewOnly ? null : <RefundAlerts refreshKey={feed?.version} onDecided={() => load()} />}

      <div
        className={`card grid gap-3 ${
          canPickBranch && branches.length
            ? fixedChannel
              ? 'sm:grid-cols-3 lg:grid-cols-5'
              : 'sm:grid-cols-3 lg:grid-cols-6'
            : fixedChannel
              ? 'sm:grid-cols-4'
              : 'sm:grid-cols-5'
        }`}
      >
        <div>
          <label className="label">{t('admin.status')}</label>
          <select className="input" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
            <option value="">{t('common.all')}</option>
            {STATUSES.map((status) => (
              <option key={status} value={status}>
                {statusLabel(status)}
              </option>
            ))}
          </select>
        </div>
        {fixedChannel ? null : (
          <div>
            <label className="label">{t('admin.channel')}</label>
            <select className="input" value={filters.channel} onChange={(e) => setFilters({ ...filters, channel: e.target.value })}>
              <option value="">{t('common.all')}</option>
              <option value="WEB">WEB</option>
              <option value="WHATSAPP">WHATSAPP</option>
            </select>
          </div>
        )}
        {canPickBranch && branches.length ? (
          <div>
            <label className="label">{t('admin.branch')}</label>
            <select className="input" value={filters.branchId} onChange={(e) => setFilters({ ...filters, branchId: e.target.value })}>
              <option value="">{t('admin.allBranches')}</option>
              {branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {localized(branch, 'name', lang)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div>
          <label className="label">{t('admin.from')}</label>
          <input type="date" className="input" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
        </div>
        <div>
          <label className="label">{t('admin.to')}</label>
          <input type="date" className="input" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
        </div>
        <div>
          <label className="label">{t('common.search')}</label>
          <input className="input" value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} />
        </div>
      </div>

      {error ? <p className="text-sm font-semibold text-brand">{error}</p> : null}

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-start text-xs uppercase text-gray-500">
            <tr>
              <th className="py-2 text-start">{t('admin.orderNumber')}</th>
              <th className="py-2 text-start">{t('admin.customer')}</th>
              <th className="py-2 text-start">{t('admin.area')}</th>
              <th className="py-2 text-start">{t('admin.branch')}</th>
              <th className="py-2 text-start">{t('admin.placedAt')}</th>
              <th className="py-2 text-start">{t('admin.channel')}</th>
              <th className="py-2 text-start">{t('admin.status')}</th>
              <th className="py-2 text-end">{t('admin.total')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {result.data.map((order) => (
              <tr key={order.id} className={`border-t border-gray-100 ${newIds.has(order.id) ? 'bg-brand-light' : ''}`}>
                <td className="py-2 font-semibold">
                  {order.orderNumber}
                  {newIds.has(order.id) ? (
                    <span className="ms-2 rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold text-white">{t('admin.newBadge')}</span>
                  ) : null}
                </td>
                <td className="py-2">
                  {order.customerName}
                  <span className="block text-xs text-gray-500">{order.customerPhone}</span>
                </td>
                <td className="py-2">
                  {order.orderType === 'PICKUP' ? <span className="text-gray-500">{t('checkout.pickup')}</span> : areaOf(order)}
                  {order.driver ? <span className="block text-xs text-gray-500">🛵 {order.driver.name}</span> : null}
                </td>
                <td className="py-2">{branchOf(order)}</td>
                <td className="py-2 text-gray-500">{dateTime(order.createdAt, lang)}</td>
                <td className="py-2">
                  <span
                    className={`rounded-full px-2 py-1 text-xs font-semibold ${
                      channelOf(order) === 'WHATSAPP' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'
                    }`}
                  >
                    {channelOf(order)}
                  </span>
                  <span className="block text-xs text-gray-500">
                    {order.paymentMethod} · {order.paymentStatus}
                    <RefundBadge order={order} />
                  </span>
                </td>
                <td className="py-2">
                  {viewOnly ? (
                    <span className="rounded-full bg-gray-100 px-2 py-1 text-xs font-semibold text-gray-700">{statusLabel(order.status)}</span>
                  ) : (
                    <select className="input py-1 text-xs" value={order.status} onChange={(e) => requestStatus(order, e.target.value)}>
                      {statusesFor(order).map((status) => (
                        <option key={status} value={status}>
                          {statusLabel(status)}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
                <td className="py-2 text-end font-semibold">{kwd(order.total)}</td>
                <td className="py-2 text-end">
                  <button type="button" className="text-xs underline" onClick={() => setDetail(order)}>
                    {t('admin.view')}
                  </button>
                </td>
              </tr>
            ))}
            {!result.data.length ? (
              <tr>
                <td colSpan={9} className="py-6 text-center text-gray-500">
                  {t('common.noResults')}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        {pages > 1 ? (
          <div className="mt-3 flex items-center justify-center gap-2 text-sm">
            <button type="button" className="btn-ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              ‹
            </button>
            <span>
              {page} / {pages}
            </span>
            <button type="button" className="btn-ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              ›
            </button>
          </div>
        ) : null}
      </div>

      <Modal open={Boolean(detail)} onClose={() => setDetail(null)} title={detail?.orderNumber} size="lg">
        {detail ? (
          <div className="space-y-4 text-sm">
            <div className="grid gap-2 sm:grid-cols-2">
              <p>
                <span className="text-gray-500">{t('admin.customer')}:</span> {detail.customerName} · {detail.customerPhone}
              </p>
              <p>
                <span className="text-gray-500">{t('checkout.paymentMethod')}:</span> {detail.paymentMethod} · {detail.paymentStatus}
                <RefundBadge order={detail} size="sm" />
              </p>
              {detail.status === 'CANCELLED' && detail.paymentStatus === 'PAID' ? (
                <div className="space-y-1 rounded-lg bg-red-50 p-2 sm:col-span-2">
                  <p className="text-xs text-red-800">
                    {detail.refundStatus === 'REFUNDED'
                      ? t('admin.refunds.refundedBy', { name: detail.refundDecidedBy || '—', time: dateTime(detail.refundDecidedAt, lang) })
                      : detail.refundStatus === 'NEEDED'
                        ? t('admin.refunds.latePayment')
                        : t('admin.refunds.paidThenCancelled')}
                    {detail.refundNote ? ` · ${detail.refundNote}` : ''}
                  </p>
                  {viewOnly ? null : <RefundButtons
                    order={detail}
                    onDone={(data) => {
                      setDetail(data);
                      load();
                    }}
                  />}
                </div>
              ) : null}
              {detail.cancelReason ? (
                <p>
                  <span className="text-gray-500">{t('admin.refunds.cancelReason')}:</span> {t(`admin.reports.reasons.${detail.cancelReason}`, detail.cancelReason)}
                  {detail.cancelNote ? ` · ${detail.cancelNote}` : ''}
                </p>
              ) : null}
              {/* The payment as Tap knows it: what the manager looks up in Tap's dashboard. */}
              {detail.paymentRef ? (
                <p>
                  <span className="text-gray-500">{t('admin.closing.reference')}:</span>{' '}
                  <span className="font-mono text-xs" dir="ltr">
                    {detail.paymentRef}
                  </span>
                </p>
              ) : null}
              <p>
                <span className="text-gray-500">{t('admin.channel')}:</span> {channelOf(detail)}
              </p>
              {detail.foodicsOrderId || detail.foodicsError ? (
                <p>
                  <span className="text-gray-500">Foodics:</span>{' '}
                  {detail.foodicsOrderId ? (
                    <span className="text-green-700">sent ({detail.foodicsOrderId.slice(0, 8)}…)</span>
                  ) : (
                    <>
                      <span className="text-red-600">{detail.foodicsError}</span>{' '}
                      {viewOnly ? null : (
                        <button type="button" className="text-brand underline" onClick={() => pushToFoodics(detail.id)}>
                          Retry
                        </button>
                      )}
                    </>
                  )}
                </p>
              ) : null}
              {detail.pickupLocation ? (
                <p>
                  <span className="text-gray-500">{t('admin.pickupBranch')}:</span> {localized(detail.pickupLocation, 'name', lang)}
                </p>
              ) : detail.branch ? (
                <p>
                  <span className="text-gray-500">{t('admin.branch')}:</span> {localized(detail.branch, 'name', lang)}
                </p>
              ) : null}
              {detail.utmSource || detail.utmMedium || detail.utmCampaign || detail.referrer ? (
                <p className="sm:col-span-2">
                  <span className="text-gray-500">{t('admin.cameFrom')}:</span>{' '}
                  {[detail.utmSource, detail.utmMedium, detail.utmCampaign, detail.utmTerm, detail.utmContent]
                    .filter(Boolean)
                    .join(' / ') || detail.referrer}
                </p>
              ) : null}
              {detail.feedback ? (
                <p>
                  <span className="text-gray-500">{t('admin.feedback')}:</span> {'⭐'.repeat(detail.feedback.rating)}{' '}
                  {detail.feedback.comment || ''}
                </p>
              ) : null}
              {detail.orderType !== 'PICKUP' && (detail.zone || detail.area) ? (
                <p>
                  <span className="text-gray-500">{t('admin.area')}:</span> {areaOf(detail)}
                </p>
              ) : null}
              {detail.address ? (
                <p>
                  <span className="text-gray-500">{t('checkout.address')}:</span> {detail.address}
                </p>
              ) : null}
              {/* The structured parts, so a rider can read them without parsing the line above. */}
              {detail.block || detail.street || detail.building ? (
                <p>
                  {[
                    [t('checkout.block'), detail.block],
                    [t('checkout.street'), detail.street],
                    [t('checkout.building'), detail.building],
                  ]
                    .filter(([, value]) => value)
                    .map(([label, value]) => `${label}: ${value}`)
                    .join(' · ')}
                </p>
              ) : null}
              {detail.deliveryLat && detail.deliveryLng ? (
                <p>
                  <span className="text-gray-500">{t('admin.pinnedLocation')}:</span>{' '}
                  <a
                    className="text-brand underline"
                    target="_blank"
                    rel="noreferrer"
                    href={`https://www.google.com/maps/search/?api=1&query=${detail.deliveryLat},${detail.deliveryLng}`}
                  >
                    {t('admin.openInMaps')}
                  </a>
                </p>
              ) : null}
              {detail.notes ? (
                <p>
                  <span className="text-gray-500">{t('checkout.notes')}:</span> {detail.notes}
                </p>
              ) : null}
              {detail.orderType === 'DELIVERY' ? (
                <DriverPicker
                  order={detail}
                  drivers={drivers}
                  readOnly={viewOnly}
                  onChanged={(data) => {
                    setDetail((current) => (current?.id === data.id ? data : current));
                    load();
                    loadDrivers();
                  }}
                />
              ) : null}
            </div>
            <ul className="divide-y divide-gray-100">
              {detail.items.map((item) => (
                <li key={item.id} className="flex items-start justify-between py-2">
                  <div>
                    <p className="font-semibold">
                      {item.quantity} × {item.nameEn}
                    </p>
                    {item.customizations?.length ? (
                      <p className="text-xs text-gray-500">{item.customizations.map((c) => c.nameEn).join(', ')}</p>
                    ) : null}
                  </div>
                  <span>{kwd(item.lineTotal)}</span>
                </li>
              ))}
            </ul>
            <div className="space-y-1">
              <Row label={t('cart.subtotal')} value={kwd(detail.subtotal)} />
              {Number(detail.discount) > 0 ? <Row label={t('cart.couponDiscount')} value={`− ${kwd(detail.discount)}`} /> : null}
              <Row label={t('cart.deliveryFee')} value={kwd(detail.deliveryFee)} />
              {Number(detail.serviceCharge) > 0 ? <Row label={t('cart.serviceCharge')} value={kwd(detail.serviceCharge)} /> : null}
              {Number(detail.tax) > 0 ? <Row label={t('cart.tax')} value={kwd(detail.tax)} /> : null}
              {/* The one line that was missing here — a tip folds silently into
                  the total otherwise, which is exactly what read as a wrong
                  calculation on a printed ticket that never showed it. */}
              {Number(detail.tip) > 0 ? <Row label={t('checkout.tipTitle')} value={kwd(detail.tip)} /> : null}
              <Row label={t('cart.total')} value={kwd(detail.total)} bold />
            </div>
            {viewOnly ? (
              <p className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-brand px-3 py-1 text-xs font-semibold text-white">{statusLabel(detail.status)}</span>
                <span className="text-xs text-gray-500">{t('admin.viewOnly')}</span>
              </p>
            ) : (
            <div className="flex flex-wrap items-center gap-2">
              {statusesFor(detail).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => requestStatus(detail, status)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${
                    detail.status === status ? 'bg-brand text-white' : 'bg-gray-100 text-gray-600'
                  }`}
                >
                  {statusLabel(status)}
                </button>
              ))}
              <span className="ms-auto flex flex-wrap gap-2">
                <button type="button" className="btn-ghost" onClick={() => reprint(detail)}>
                  {sent?.id === detail.id
                    ? `${t('admin.printing.sent')}${sent.copies > 1 ? ` · ${t('admin.printing.copies', { count: sent.copies })}` : ''}`
                    : `🖨️ ${t('admin.printing.reprint')}`}
                </button>
                <button type="button" className="btn-ghost" onClick={() => window.print()}>
                  🖨️ {t('admin.printTicket')}
                </button>
              </span>
            </div>
            )}
          </div>
        ) : null}
      </Modal>

      {/* After the order detail, so it opens on top of it when cancelling from there. */}
      <Modal open={Boolean(cancelling)} onClose={() => setCancelling(null)} title={t('admin.reports.cancel.title', { number: cancelling?.orderNumber })}>
        {cancelling ? (
          <form
            className="space-y-4 text-sm"
            onSubmit={async (event) => {
              event.preventDefault();
              const order = cancelling;
              setCancelling(null);
              await setStatus(order.id, 'CANCELLED', {
                cancelReason: cancelForm.reason,
                ...(cancelForm.note.trim() ? { cancelNote: cancelForm.note.trim() } : {}),
              });
            }}
          >
            <fieldset>
              <legend className="label">{t('admin.reports.cancel.reason')}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {CANCEL_REASONS.map((reason) => (
                  <label
                    key={reason}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 ${cancelForm.reason === reason ? 'border-brand bg-brand-light' : 'border-gray-200'}`}
                  >
                    <input
                      type="radio"
                      name="cancelReason"
                      value={reason}
                      required
                      checked={cancelForm.reason === reason}
                      onChange={() => setCancelForm((f) => ({ ...f, reason }))}
                    />
                    {t(`admin.reports.reasons.${reason}`)}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="block">
              <span className="label">{t('admin.reports.cancel.note')}</span>
              <textarea
                className="input"
                rows={2}
                maxLength={300}
                value={cancelForm.note}
                onChange={(e) => setCancelForm((f) => ({ ...f, note: e.target.value }))}
              />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={() => setCancelling(null)}>
                {t('admin.reports.cancel.keep')}
              </button>
              <button type="submit" className="btn-primary" disabled={!cancelForm.reason}>
                {t('admin.reports.cancel.confirm')}
              </button>
            </div>
          </form>
        ) : null}
      </Modal>

      {/* Off-screen until printed — index.css's print rule hides everything
          else on the page and reveals only this. */}
      <OrderReceipt order={detail} restaurantName={restaurantName} logo={receiptLogo} lang={lang} />
    </div>
  );
}

const Row = ({ label, value, bold }) => (
  <div className={`flex justify-between ${bold ? 'font-bold' : 'text-gray-600'}`}>
    <span>{label}</span>
    <span>{value}</span>
  </div>
);
