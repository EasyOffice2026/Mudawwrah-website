import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiError } from '../../lib/api';
import { dateTime, kwd, localized } from '../../lib/format';
import { useAuth } from '../../store/auth';

const POLL_MS = 30_000;

/** Only the owner and staff decide about money; a branch account sees the notice. */
const useCanDecide = () => {
  const { user } = useAuth();
  return user?.role === 'ADMIN' || user?.role === 'STAFF';
};

/** Money taken for a cancelled order: still to give back, or already given back. */
export function RefundBadge({ order, size = 'xs' }) {
  const { t } = useTranslation();
  if (order.status !== 'CANCELLED' || order.paymentStatus !== 'PAID') return null;
  const done = order.refundStatus === 'REFUNDED';
  return (
    <span className={`ms-1 rounded px-1.5 py-0.5 font-bold ${size === 'xs' ? 'text-[11px]' : 'text-xs'} ${done ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-700'}`}>
      {done ? t('admin.refunds.refunded') : t('admin.refundNeeded')}
    </span>
  );
}

/**
 * The two decisions for a payment that arrived after its order was cancelled. Nothing is refunded by the website:
 * "Refunded" records that staff gave the money back in Tap's dashboard; "Make it after all" sends the order to the
 * kitchen. A cancelled order paid before it was cancelled can only be marked refunded.
 */
export function RefundButtons({ order, onDone }) {
  const { t } = useTranslation();
  const canDecide = useCanDecide();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  if (!canDecide || order.status !== 'CANCELLED' || order.paymentStatus !== 'PAID' || order.refundStatus === 'REFUNDED') return null;

  const decide = async (decision) => {
    const question = decision === 'KEEP' ? t('admin.refunds.confirmKeep', { number: order.orderNumber }) : t('admin.refunds.confirmRefunded', { number: order.orderNumber, amount: kwd(order.total) });
    if (!window.confirm(question)) return;
    const note = decision === 'REFUNDED' ? window.prompt(t('admin.refunds.notePrompt')) : null;
    setBusy(true);
    setError(null);
    try {
      const { data } = await api.post(`/orders/${order.id}/refund`, { decision, note: note || undefined });
      onDone?.(data);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="btn-primary px-3 py-1.5 text-xs" disabled={busy} onClick={() => decide('REFUNDED')}>
        {t('admin.refunds.markRefunded')}
      </button>
      {order.refundStatus === 'NEEDED' ? (
        <button type="button" className="btn-ghost px-3 py-1.5 text-xs" disabled={busy} onClick={() => decide('KEEP')}>
          {t('admin.refunds.keep')}
        </button>
      ) : null}
      {error ? <span className="text-xs font-semibold text-brand">{error}</span> : null}
    </div>
  );
}

/**
 * Urgent, at the top of Orders and Inbox: payments that arrived after their order was cancelled. Such an order
 * never went to the kitchen, the printer or Foodics; it stays here until someone decides.
 */
export default function RefundAlerts({ refreshKey, onDecided }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [rows, setRows] = useState([]);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/orders/refunds');
      setRows(data.data || []);
    } catch {
      /* keep what we have; the next check tries again */
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [load, refreshKey]);

  if (!rows.length) return null;
  return (
    <section className="card border-2 border-red-300 bg-red-50" data-testid="refund-alerts" role="alert">
      <h2 className="font-extrabold text-red-800">
        ⚠ {t('admin.refunds.title', { count: rows.length })}
      </h2>
      <p className="mt-1 text-xs text-red-800">{t('admin.refunds.intro')}</p>
      <ul className="mt-3 divide-y divide-red-200">
        {rows.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2 text-sm">
            <span className="font-mono font-bold" dir="ltr">
              {row.orderNumber}
            </span>
            <span>
              {row.customerName} ·{' '}
              <a className="underline" href={`tel:${row.customerPhone}`} dir="ltr">
                {row.customerPhone}
              </a>
            </span>
            <span className="font-semibold">{kwd(row.total)}</span>
            <span className="text-xs text-gray-600">
              {t('admin.refunds.paidAt', { time: dateTime(row.paidAt, lang) })}
              {row.cancelReason ? ` · ${t(`admin.reports.reasons.${row.cancelReason}`, row.cancelReason)}` : ''}
              {row.branch ? ` · ${localized(row.branch, 'name', lang)}` : ''}
            </span>
            {row.paymentRef ? (
              <span className="font-mono text-[11px] text-gray-500" dir="ltr">
                {row.paymentRef}
              </span>
            ) : null}
            <span className="ms-auto">
              <RefundButtons
                order={{ ...row, status: 'CANCELLED', paymentStatus: 'PAID', refundStatus: 'NEEDED' }}
                onDone={(order) => {
                  load();
                  onDecided?.(order);
                }}
              />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
