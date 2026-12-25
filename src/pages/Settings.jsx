import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence } from 'framer-motion';
import { Shield, Briefcase, ChevronRight, LogOut, LogIn, RefreshCw, Upload, Download, Server, Mail, Wallet, Bell } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useData } from '../context/DataContext';
import { countUnsynced } from '../store/db';
import { syncAll } from '../store/sync';
import ModalWrapper from '../components/ModalWrapper';

export default function Settings() {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const { syncStatus } = useData();
  const [signingOut, setSigningOut] = useState(false);
  // How many changes signing out would delete, while asking about it.
  const [atRisk, setAtRisk] = useState(0);

  const signedOut = !user || user.isGuest || syncStatus.mode === 'signed-out';
  const things = atRisk === 1 ? '1 change' : `${atRisk} changes`;

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      // Send what can still be sent before counting what would be lost.
      if (!signedOut && (await countUnsynced()) > 0) await syncAll();
      const left = await countUnsynced();
      if (left > 0) setAtRisk(left);
      else await logout();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="page-container">
      <div className="content-pad">
        <h1 className="page-title">Settings</h1>
        <p className="text-secondary mt-2">App configuration, integrations, and preferences.</p>

        {/* Section 1: Import & Integrations */}
        <div className="settings-section" style={{ marginTop: '32px' }}>
          <h3 style={{ fontSize: '14px', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '12px', marginLeft: '12px' }}>
            Import & Integrations
          </h3>
          
          <div className="settings-list glass-panel" style={{ borderRadius: '16px', overflow: 'hidden' }}>
            <div 
              className="settings-item" 
              onClick={() => navigate('/settings/import/ibkr')} 
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px', cursor: 'pointer' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '36px', height: '36px', borderRadius: '10px', backgroundColor: 'rgba(239, 68, 68, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ef4444' }}>
                  <RefreshCw size={20} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: '16px', fontWeight: '500' }}>Interactive Brokers (IBKR)</span>
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Flex Web Service API & CSV Statement Import</span>
                </div>
              </div>
              <ChevronRight size={20} style={{ color: 'var(--text-secondary)' }} />
            </div>

            <div 
              className="settings-item" 
              onClick={() => navigate('/settings/import/ktrade')} 
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px', borderTop: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '36px', height: '36px', borderRadius: '10px', backgroundColor: 'rgba(16, 185, 129, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#10b981' }}>
                  <Mail size={20} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: '16px', fontWeight: '500' }}>KTrade (KASB)</span>
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Trade confirmations from email or PDF</span>
                </div>
              </div>
              <ChevronRight size={20} style={{ color: 'var(--text-secondary)' }} />
            </div>

            <div
              className="settings-item"
              onClick={() => navigate('/settings/import/budget-dividends')}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px', borderTop: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '36px', height: '36px', borderRadius: '10px', backgroundColor: 'rgba(16, 185, 129, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#10b981' }}>
                  <Wallet size={20} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: '16px', fontWeight: '500' }}>Dividends from Budget</span>
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>PSX dividends logged in the budget app</span>
                </div>
              </div>
              <ChevronRight size={20} style={{ color: 'var(--text-secondary)' }} />
            </div>

            <div 
              className="settings-item" 
              onClick={() => navigate('/settings/import/csv')} 
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px', borderTop: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '36px', height: '36px', borderRadius: '10px', backgroundColor: 'rgba(59, 130, 246, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#3b82f6' }}>
                  <Download size={20} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: '16px', fontWeight: '500' }}>CSV Import</span>
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Import stock trades from a CSV file</span>
                </div>
              </div>
              <ChevronRight size={20} style={{ color: 'var(--text-secondary)' }} />
            </div>
          </div>
        </div>

        {/* Section 2: Account & Data */}
        <div className="settings-section" style={{ marginTop: '32px' }}>
          <h3 style={{ fontSize: '14px', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '12px', marginLeft: '12px' }}>
            Account & Data
          </h3>
          
          <div className="settings-list glass-panel" style={{ borderRadius: '16px', overflow: 'hidden' }}>
            <div 
              className="settings-item" 
              onClick={() => navigate('/settings/portfolios')} 
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px', borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '36px', height: '36px', borderRadius: '10px', backgroundColor: 'rgba(16, 185, 129, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#10b981' }}>
                  <Briefcase size={20} />
                </div>
                <span style={{ fontSize: '16px', fontWeight: '500' }}>Manage Portfolios</span>
              </div>
              <ChevronRight size={20} style={{ color: 'var(--text-secondary)' }} />
            </div>

            <div 
              className="settings-item" 
              onClick={() => navigate('/settings/security')} 
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px', cursor: 'pointer' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '36px', height: '36px', borderRadius: '10px', backgroundColor: 'rgba(16, 185, 129, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#10b981' }}>
                  <Shield size={20} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: '16px', fontWeight: '500' }}>Security & Encryption</span>
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>E2EE PIN Settings</span>
                </div>
              </div>
              <ChevronRight size={20} style={{ color: 'var(--text-secondary)' }} />
            </div>
          </div>
        </div>

        {/* Section 3: System & Network */}
        <div className="settings-section" style={{ marginTop: '32px' }}>
          <h3 style={{ fontSize: '14px', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '12px', marginLeft: '12px' }}>
            System & Network
          </h3>
          
          <div className="settings-list glass-panel" style={{ borderRadius: '16px', overflow: 'hidden' }}>
            <div
              className="settings-item"
              onClick={() => navigate('/settings/notifications')}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px', borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '36px', height: '36px', borderRadius: '10px', backgroundColor: 'rgba(16, 185, 129, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#10b981' }}>
                  <Bell size={20} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: '16px', fontWeight: '500' }}>Notifications</span>
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Alerts, price moves and new analyses</span>
                </div>
              </div>
              <ChevronRight size={20} style={{ color: 'var(--text-secondary)' }} />
            </div>

            <div 
              className="settings-item" 
              onClick={() => navigate('/settings/network')} 
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px', cursor: 'pointer' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '36px', height: '36px', borderRadius: '10px', backgroundColor: 'rgba(245, 158, 11, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#f59e0b' }}>
                  <Server size={20} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: '16px', fontWeight: '500' }}>Backend Connection</span>
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Troubleshoot Connectivity & APIs</span>
                </div>
              </div>
              <ChevronRight size={20} style={{ color: 'var(--text-secondary)' }} />
            </div>
          </div>
        </div>

        {/* Section 4: Session */}
        <div className="settings-section" style={{ marginTop: '32px' }}>
          <div className="settings-list glass-panel" style={{ borderRadius: '16px', overflow: 'hidden' }}>
            {signedOut && (
              <div 
                className="settings-item" 
                onClick={() => navigate('/login')} 
                style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '16px', cursor: 'pointer', color: 'var(--accent-color)', borderBottom: user ? '1px solid rgba(255,255,255,0.05)' : undefined }}
              >
                <LogIn size={20} />
                <span style={{ fontSize: '16px', fontWeight: '500' }}>{user && !user.isGuest ? 'Sign In Again' : 'Sign In'}</span>
              </div>
            )}
            {user && (
              <div 
                className="settings-item" 
                onClick={handleSignOut} 
                style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '16px', cursor: 'pointer', color: '#ef4444' }}
              >
                <LogOut size={20} />
                <span style={{ fontSize: '16px', fontWeight: '500' }}>{signingOut ? 'Checking for unsynced changes…' : `Sign Out (${user.email || 'Guest'})`}</span>
              </div>
            )}
          </div>
        </div>
      </div>

      <AnimatePresence>
        {atRisk > 0 && (
          <ModalWrapper onClose={() => setAtRisk(0)} zIndex={2000}>
            <div className="status-panel" role="alertdialog" aria-labelledby="sign-out-title" onClick={(e) => e.stopPropagation()}>
              <div className="status-panel-header">
                <h2 id="sign-out-title">{things} not synced</h2>
              </div>
              <p style={{ margin: 0, fontSize: '14px', lineHeight: 1.5, color: 'var(--text-secondary)' }}>
                {atRisk === 1 ? 'It exists' : 'They exist'} only on this device. Signing out deletes {atRisk === 1 ? 'it' : 'them'} for good.
              </p>
              {signedOut ? (
                <button type="button" className="status-action" onClick={() => navigate('/login')}>Sign in to save {atRisk === 1 ? 'it' : 'them'}</button>
              ) : (
                <button type="button" className="status-action" onClick={() => setAtRisk(0)}>Stay signed in</button>
              )}
              <button type="button" className="status-action danger" onClick={logout}>Delete and sign out</button>
              {signedOut && <button type="button" className="status-action quiet" onClick={() => setAtRisk(0)}>Cancel</button>}
            </div>
          </ModalWrapper>
        )}
      </AnimatePresence>
    </div>
  );
}

