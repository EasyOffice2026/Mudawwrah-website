import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { api, apiError, refreshKey, tokenKey } from '../../lib/api';

/** Opened from the Restaurant Management System with a one-minute ticket in the address (#ticket=…). */
export default function ErpSignIn() {
  const { t } = useTranslation();
  const { slug } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState(null);

  useEffect(() => {
    const ticket = new URLSearchParams(window.location.hash.slice(1)).get('ticket');
    // The ticket is single-use; it should not stay in the address bar or the history.
    window.history.replaceState(null, '', window.location.pathname);
    if (!ticket) {
      navigate(`/r/${slug}/admin/login`, { replace: true });
      return;
    }
    api
      .post('/auth/erp-sso', { ticket })
      .then(({ data }) => {
        localStorage.setItem(tokenKey(slug), data.token);
        localStorage.setItem(refreshKey(slug), data.refreshToken);
        window.location.replace(`/r/${slug}/admin`);
      })
      .catch((err) => setError(apiError(err)));
  }, [slug, navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50 p-4">
      <div className="card w-full max-w-sm space-y-3 text-center">
        <p className="text-sm font-semibold">{error || t('admin.erpSignIn.busy')}</p>
        {error ? (
          <a className="btn-primary inline-block" href={`/r/${slug}/admin/login`}>
            {t('admin.erpSignIn.login')}
          </a>
        ) : null}
      </div>
    </div>
  );
}
