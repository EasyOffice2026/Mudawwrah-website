import { useEffect, useState } from 'react';
import { api, apiError } from '../../lib/api';

/**
 * WhatsApp team alerts: the number the WhatsApp bot sends new WhatsApp orders, payments, ratings, complaints and
 * requests for a person to, and the hours the team answers chats. Saved on its own (PUT /settings/team) and never part of the public settings, so
 * the number is not shown to customers. Owners only: anyone else gets a 403 and the section stays hidden.
 */
export default function TeamAlertsSection() {
  const [values, setValues] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    api
      .get('/settings/team')
      .then(({ data }) => setValues(data))
      .catch((err) => (err.response?.status === 403 ? setHidden(true) : setError(apiError(err))));
  }, []);

  if (hidden) return null;

  const save = async () => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const { data } = await api.put('/settings/team', { teamWhatsappNumber: values.teamWhatsappNumber, teamHours: values.teamHours });
      setValues(data);
      setStatus('Saved. The WhatsApp bot uses it within a few minutes.');
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card space-y-3">
      <h2 className="font-bold">WhatsApp team alerts</h2>
      {values ? (
        <>
          <div>
            <label className="label" htmlFor="team-whatsapp-number">
              Team WhatsApp number
            </label>
            <input
              id="team-whatsapp-number"
              className="input font-mono"
              dir="ltr"
              inputMode="tel"
              placeholder="965 5555 1234"
              value={values.teamWhatsappNumber || ''}
              onChange={(e) => setValues({ ...values, teamWhatsappNumber: e.target.value })}
            />
            <p className="mt-1 text-xs text-gray-500">
              Gets a WhatsApp message for each new WhatsApp order and payment, each rating and complaint, and when a
              customer asks to talk to the team. Customers never see it. WhatsApp only delivers these to a phone that has written to the restaurant&apos;s number in the last 24
              hours, so send it a message from this phone now and then. Leave empty for no alerts.
            </p>
          </div>
          <div>
            <label className="label" htmlFor="team-hours">
              Team hours (Kuwait time)
            </label>
            <input
              id="team-hours"
              className="input font-mono"
              dir="ltr"
              placeholder="Sat-Thu 10:00-23:00, Fri 14:00-23:00"
              value={values.teamHours || ''}
              onChange={(e) => setValues({ ...values, teamHours: e.target.value })}
            />
            <p className="mt-1 text-xs text-gray-500">
              When someone answers WhatsApp chats. Outside these hours a customer who asks for the team is told when
              someone will reply. A day not written is a day off; &quot;Fri closed&quot; and &quot;24h&quot; work too. Leave empty
              if someone is always there.
            </p>
          </div>
        </>
      ) : (
        <p className="text-sm text-gray-500">Loading…</p>
      )}
      {error ? <p className="text-sm font-semibold text-brand">{error}</p> : null}
      {status ? <p className="text-sm font-semibold text-green-600">{status}</p> : null}
      <button type="button" className="btn-primary" disabled={busy || !values} onClick={save}>
        {busy ? 'Saving…' : 'Save team alerts'}
      </button>
    </section>
  );
}
