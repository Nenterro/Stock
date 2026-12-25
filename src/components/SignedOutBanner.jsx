import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useData } from '../context/DataContext';

/** Shown on every page once an account's session has ended. */
export default function SignedOutBanner() {
  const { user } = useAuth();
  const { syncStatus, unsyncedCount } = useData();
  const navigate = useNavigate();
  const location = useLocation();

  if (!user || user.isGuest || syncStatus.mode !== 'signed-out') return null;

  return (
    <div className="signed-out-banner" role="status">
      <p>
        Your sign-in has ended, so nothing is syncing.{' '}
        {unsyncedCount > 0
          ? `${unsyncedCount === 1 ? '1 change is' : `${unsyncedCount} changes are`} waiting on this device.`
          : 'Everything here is kept.'}
      </p>
      <button type="button" className="status-action" onClick={() => navigate('/login', { state: { from: location } })}>
        Sign in
      </button>
    </div>
  );
}
