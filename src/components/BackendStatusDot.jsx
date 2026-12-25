import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence } from 'framer-motion';
import { X } from 'lucide-react';
import ModalWrapper from './ModalWrapper';
import { useData } from '../context/DataContext';
import { useAuth } from '../context/AuthContext';

/**
 * Reports two independent things that were previously conflated.
 *
 * `backendStatus` is the price backend - quotes, history, FX. `syncStatus` is
 * PocketBase, which is what actually carries transactions between devices.
 * The dot used to show only the former, so it read "Connected" while nothing
 * was syncing at all; that is exactly the state a guest or signed-out session
 * sits in.
 *
 * Tapping it explains both, with the button that puts sync right.
 */
const SYNC_LABELS = {
  synced: { text: 'Synced', tone: 'online', detail: 'Transactions are syncing to your account.' },
  pending: { text: 'Sync…', tone: 'pending', detail: 'Working out sync state…' },
  guest: { text: 'Local only', tone: 'warn', detail: 'Guest session. Nothing is synced or backed up until you sign in.', action: 'sign-in' },
  'signed-out': { text: 'Not syncing', tone: 'warn', detail: 'Your sign-in has ended. Your data is still on this device, and syncs again once you sign in.', action: 'sign-in' },
  offline: { text: 'Sync offline', tone: 'offline', detail: 'Sync server unreachable. Changes are saved on this device and sync by themselves later.', action: 'retry' },
  error: { text: 'Sync failed', tone: 'warn', detail: 'The last sync did not finish. It is tried again by itself.', action: 'retry' },
  locked: { text: 'Locked', tone: 'warn', detail: 'Enter your PIN to unlock and sync encrypted data.' }
};

export default function BackendStatusDot() {
  const { backendStatus, syncStatus, unsyncedCount, retrySync } = useData();
  // Read the session here rather than in DataContext: AuthProvider renders a
  // stable `children` element, so React skips re-rendering the provider tree
  // when auth changes and a value derived there would never update. This
  // component subscribes to AuthContext directly, so it does.
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  const pricesOnline = Boolean(backendStatus?.connected);
  const mode =
    user?.isGuest && (syncStatus?.mode === 'signed-out' || syncStatus?.mode === 'pending')
      ? 'guest'
      : syncStatus?.mode;
  const sync = SYNC_LABELS[mode] || SYNC_LABELS.pending;
  // Phones show the dots alone, except when there is something to do about it.
  const syncTextClass = sync.action === 'sign-in' ? 'status-text' : 'status-text desktop-only';

  const retry = async () => {
    setRetrying(true);
    try {
      await retrySync();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="backend-status-badge"
        aria-haspopup="dialog"
        aria-label={`Connection status. Prices: ${pricesOnline ? 'connected' : 'offline'}. Sync: ${sync.text}.`}
        onClick={() => setOpen(true)}
      >
        <span className={`status-dot ${pricesOnline ? 'online' : 'offline'}`} />
        <span className="status-text desktop-only" style={{ fontSize: '11px', fontWeight: 600 }}>
          {pricesOnline ? 'Prices' : 'Offline'}
        </span>

        <span className={`status-dot sync-${sync.tone}`} style={{ marginLeft: '6px' }} />
        <span className={syncTextClass} style={{ fontSize: '11px', fontWeight: 600, whiteSpace: 'nowrap' }}>
          {sync.text}
        </span>
      </button>

      <AnimatePresence>
        {open && (
          <ModalWrapper onClose={() => setOpen(false)} zIndex={2000}>
            <div className="status-panel" role="dialog" aria-labelledby="status-panel-title" onClick={(e) => e.stopPropagation()}>
              <div className="status-panel-header">
                <h2 id="status-panel-title">Connection</h2>
                <button type="button" className="status-panel-close" aria-label="Close" onClick={() => setOpen(false)}>
                  <X size={20} />
                </button>
              </div>

              <div className="status-row">
                <span className={`status-dot sync-${sync.tone}`} />
                <span className="status-row-title">{sync.text}</span>
                <p>{sync.detail}</p>
                {unsyncedCount > 0 && mode !== 'guest' && (
                  <p>{unsyncedCount === 1 ? '1 change is' : `${unsyncedCount} changes are`} waiting to sync.</p>
                )}
                {syncStatus?.lastSyncAt && <p>Last sync: {new Date(syncStatus.lastSyncAt).toLocaleTimeString()}</p>}
                {mode === 'error' && syncStatus.error && <p>{syncStatus.error}</p>}
              </div>

              <div className="status-row">
                <span className={`status-dot ${pricesOnline ? 'online' : 'offline'}`} />
                <span className="status-row-title">{pricesOnline ? 'Prices connected' : 'Prices offline'}</span>
                <p>{pricesOnline ? 'Quotes, history and exchange rates. This is separate from sync.' : 'Quotes, history and exchange rates cannot be reached. The last known prices are shown.'}</p>
              </div>

              {sync.action === 'sign-in' && (
                <button type="button" className="status-action" onClick={() => navigate('/login', { state: { from: location } })}>
                  Sign in
                </button>
              )}
              {sync.action === 'retry' && (
                <button type="button" className="status-action" disabled={retrying} onClick={retry}>
                  {retrying ? 'Trying…' : 'Try again'}
                </button>
              )}
            </div>
          </ModalWrapper>
        )}
      </AnimatePresence>
    </>
  );
}
