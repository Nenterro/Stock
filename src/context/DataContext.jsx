import { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Shield, AlertTriangle } from 'lucide-react';
import * as db from '../store/db';
import { pb, syncAll, syncSettings, setupRealtimeSync, connectPocketBase } from '../store/sync';
import { isUnlocked, tryRestoreSession, deriveKey, verifyPinWithData, hasCachedPin } from '../utils/crypto';
import PinPad from '../components/PinPad';
import { useSecuritySettings } from './SettingsContext';
import { fetchExchangeRates, fetchBatchPrices, checkBackendHealth, fetchHistoricalFxRate, fetchHistoricalPricesBatch, fetchFxSeries } from '../utils/api';

const DataContext = createContext(null);

const HISTORY_CACHE_KEY = 'stock_tracker_price_history';
const FX_SERIES_CACHE_KEY = 'stock_tracker_fx_series';

const MINUTE = 60 * 1000;
// How often an open app syncs without being asked. Each sync renews the
// sign-in too, which is what keeps it from running out.
const SYNC_EVERY = 30 * MINUTE;
const RETRY_AFTER_ERROR = 5 * MINUTE;
const HISTORY_TTL = 6 * 60 * 60 * 1000; // 6 hours - daily closes only move once a day

export function DataProvider({ children }) {
  const [transactions, setTransactions] = useState([]);
  const [portfolios, setPortfolios] = useState([]);
  const [insights, setInsights] = useState([]);
  const [research, setResearch] = useState([]);
  const [exchangeRates, setExchangeRates] = useState({});
  const [livePrices, setLivePrices] = useState({});
  const [historicalPrices, setHistoricalPrices] = useState({});
  const [fxSeries, setFxSeries] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [backendStatus, setBackendStatus] = useState({ connected: false, activeUrl: null });
  const [isLoading, setIsLoading] = useState(true);

  // Changes that only this device has.
  const [unsyncedCount, setUnsyncedCount] = useState(0);
  const refreshUnsynced = useCallback(() => {
    db.countUnsynced().then(setUnsyncedCount).catch(() => {});
  }, []);

  const loadData = useCallback(async () => {
    try {
      const txs = await db.getTransactions();
      setTransactions(txs);
      
      let ports = await db.getItems(db.portfoliosStore);
      setPortfolios(ports);

      const ins = await db.getItems(db.insightsStore);
      setInsights(ins.sort((a, b) => String(b.meta?.savedAt || b.updatedAt || '').localeCompare(String(a.meta?.savedAt || a.updatedAt || ''))));
      setResearch(await db.getItems(db.researchStore));
      refreshUnsynced();
    } catch (err) {
      console.error("Failed to load local database:", err);
    }
  }, [refreshUnsynced]);

  const [unlocked, setUnlocked] = useState(false);
  const [needsPin, setNeedsPin] = useState(false);
  // False until startSync() has finished working out whether this account already
  // has encrypted data. Until then we cannot tell "no PIN set up yet" from
  // "PIN exists, we just have not read the settings yet".
  const [securityResolved, setSecurityResolved] = useState(false);

  // What the app is actually doing about syncing. The backend status dot
  // reports the *price* backend, which is a different service entirely - a
  // green dot there says nothing about whether transactions reach PocketBase.
  //   synced     - authenticated and pushing/pulling
  //   guest      - local-only session, sync deliberately off
  //   signed-out - no PocketBase session: it ran out, or was never here (a PWA
  //                can have its own storage, so a browser login does not
  //                always carry over)
  //   offline    - no PocketBase server reachable, retried by itself
  //   error      - reachable, but the last sync did not finish; also retried
  //   locked     - encrypted account waiting on its PIN
  const [syncStatus, setSyncStatus] = useState({ mode: 'pending', lastSyncAt: null, error: null });
  const [pinInput, setPinInput] = useState('');

  const { isE2eeEnabled, hasPromptedE2ee, setE2EE, dismissE2EEPrompt, reloadSettings } = useSecuritySettings();
  const [onboardingStep, setOnboardingStep] = useState(0);
  const [onboardingPin, setOnboardingPin] = useState('');
  const [onboardingConfirmPin, setOnboardingConfirmPin] = useState('');
  const [isProcessingOnboarding, setIsProcessingOnboarding] = useState(false);

  // Offering "set up a PIN" before startSync() has resolved is what produced the
  // new-device double prompt: local settings still held defaults, so this fired
  // immediately, and moments later it found remote encrypted data and
  // raised the unlock prompt on top of it.
  useEffect(() => {
    if (!securityResolved) return;
    if (pb.authStore.isValid && !isE2eeEnabled && !hasPromptedE2ee && !needsPin && !unlocked && onboardingStep === 0) {
      setOnboardingStep(1);
    }
  }, [securityResolved, pb.authStore.isValid, isE2eeEnabled, hasPromptedE2ee, needsPin, unlocked, onboardingStep]);

  // If an unlock prompt appears, any setup flow already on screen is wrong.
  useEffect(() => {
    if (needsPin && onboardingStep > 0) setOnboardingStep(0);
  }, [needsPin, onboardingStep]);

  const handleSkipOnboarding = async () => {
    await dismissE2EEPrompt();
    setOnboardingStep(0);
  };

  const handleOnboardingPinComplete = async (enteredPin) => {
    if (onboardingStep === 2) {
      setOnboardingPin(enteredPin);
      setOnboardingStep(3);
    } else if (onboardingStep === 3) {
      if (enteredPin !== onboardingPin) {
        alert("PINs do not match. Please try again.");
        setOnboardingPin('');
        setOnboardingConfirmPin('');
        setOnboardingStep(2);
        return;
      }

      setIsProcessingOnboarding(true);
      try {
        await deriveKey(enteredPin);
        await setE2EE(true);
        setUnlocked(true);

        const stores = [db.transactionsStore, db.portfoliosStore, db.settingsStore, db.insightsStore, db.researchStore];
        for (const store of stores) {
          const keys = await store.keys();
          for (const key of keys) {
            const item = await store.getItem(key);
            if (item) {
              item.pendingSync = true;
              await store.setItem(key, item);
            }
          }
        }

        await syncAll();
        await loadData();
        setOnboardingStep(0);
      } catch (err) {
        console.error(err);
        alert("Failed to setup encryption.");
      } finally {
        setIsProcessingOnboarding(false);
      }
    }
  };

  // `mode` mirrors syncStatus.mode for code that runs outside a render. `run`
  // numbers each start, so one that was overtaken stops touching anything.
  const live = useRef({ mode: 'pending', run: 0, starting: false, syncAgain: false, stopRealtime: null, triedAt: 0 });

  const showSync = useCallback((mode, error = null) => {
    live.current.mode = mode;
    setSyncStatus((s) => ({ mode, lastSyncAt: mode === 'synced' ? Date.now() : s.lastSyncAt, error }));
  }, []);

  const showResult = useCallback((result) => {
    showSync(result.ok ? 'synced' : result.reason, result.error?.message || null);
  }, [showSync]);

  const showSignedOut = useCallback(() => {
    // Guest sessions are local by design; anything else means data will not
    // leave the device until the next sign-in.
    showSync(localStorage.getItem('STOCK_GUEST_SESSION') === '1' ? 'guest' : 'signed-out');
  }, [showSync]);

  const stopSync = useCallback(() => {
    live.current.run += 1;
    live.current.starting = false;
    live.current.stopRealtime?.();
    live.current.stopRealtime = null;
  }, []);

  // The last part of starting up, once the encryption key (if any) is ready.
  const finishStart = useCallback(async (run) => {
    const overtaken = () => run !== live.current.run;
    const result = await syncAll();
    await reloadSettings();
    await loadData();
    if (overtaken()) return;
    showResult(result);
    if (!result.ok) return;
    live.current.stopRealtime = setupRealtimeSync((collection) => {
      loadData();
      if (collection === 'stock_settings') reloadSettings();
    });
  }, [loadData, reloadSettings, showResult]);

  // Start syncing: on launch, after signing in, and again whenever the last
  // attempt did not get through.
  const startSync = useCallback(async () => {
    stopSync();
    const run = live.current.run;
    const overtaken = () => run !== live.current.run;
    live.current.starting = true;
    live.current.triedAt = Date.now();

    try {
      if (!pb.authStore.isValid) {
        showSignedOut();
        setSecurityResolved(true);
        return;
      }
      if (live.current.mode === 'signed-out' || live.current.mode === 'guest') showSync('pending');
      setSecurityResolved(false);

      const activeUrl = await connectPocketBase();
      if (overtaken()) return;
      if (!activeUrl) {
        showSync('offline', 'No PocketBase server reachable');
        return;
      }

      // Renews the session first, so this is also where one that the server no
      // longer accepts comes to light.
      const settingsResult = await syncSettings();
      if (overtaken()) return;
      if (!settingsResult.ok) {
        showResult(settingsResult);
        return;
      }
      await reloadSettings();

      const settingsRecord = await db.settingsStore.getItem('stocksettings123');
      const e2eeEnabled = settingsRecord?.config?.security?.e2eeEnabled || false;

      // A failure here ends the attempt: carrying on as if the account were not
      // encrypted would send unsynced records to the server in plain text.
      let remoteHasEncrypted = false;
      if (!e2eeEnabled) {
        const usersId = pb.authStore.model?.id;
        for (const coll of ['stock_transactions', 'stock_portfolios']) {
          const items = await pb.collection(coll).getList(1, 1, {
            filter: usersId ? `users = "${usersId}" && encrypted_payload != ""` : `encrypted_payload != ""`
          });
          if (items.totalItems > 0) {
            remoteHasEncrypted = true;
            break;
          }
        }

        if (remoteHasEncrypted) {
          const updatedRecord = {
            ...(settingsRecord || { id: 'stocksettings123' }),
            config: {
              ...(settingsRecord?.config || {}),
              security: { ...(settingsRecord?.config?.security || {}), e2eeEnabled: true, hasPromptedE2ee: true }
            },
            pendingSync: true
          };
          await db.settingsStore.setItem('stocksettings123', updatedRecord);
          await reloadSettings();
        }
      }
      if (overtaken()) return;

      if (e2eeEnabled || remoteHasEncrypted) {
        const restored = await tryRestoreSession();
        if (overtaken()) return;
        if (!restored) {
          setUnlocked(false);
          setNeedsPin(true);
          setSecurityResolved(true);
          showSync('locked');
          return;
        }
        setUnlocked(true);
      }
      setSecurityResolved(true);
      await finishStart(run);
    } catch (err) {
      console.warn('Sync could not start:', err);
      if (!overtaken()) showSync(err?.status === 0 ? 'offline' : 'error', err?.message || null);
    } finally {
      if (!overtaken()) live.current.starting = false;
    }
  }, [finishStart, reloadSettings, showResult, showSignedOut, showSync, stopSync]);

  // Local writes are already reflected in state optimistically, so a mutation
  // should not block the caller on a network round trip. Sync runs in the
  // background and reloads from the local store when it settles; realtime
  // updates from other devices arrive through setupRealtimeSync regardless.
  const syncInBackground = useCallback(() => {
    refreshUnsynced();
    const now = live.current;
    if (!pb.authStore.isValid) {
      // Nothing to push to. This is also how a session that ran out while the
      // app was open gets noticed.
      if (now.mode !== 'guest' && now.mode !== 'signed-out') {
        stopSync();
        showSignedOut();
      }
      return;
    }
    // Not before it is known whether this account is encrypted, and unlocked.
    if (now.mode === 'locked') return;
    if (now.starting) {
      now.syncAgain = true;
      return;
    }
    if (now.mode !== 'synced') {
      startSync();
      return;
    }
    now.triedAt = Date.now();
    const run = now.run;
    syncAll()
      .then(async (result) => {
        await loadData();
        if (run === live.current.run) showResult(result);
      })
      .catch((err) => {
        console.warn('Background sync failed:', err);
        if (run === live.current.run) showSync('error', err.message);
      });
  }, [loadData, refreshUnsynced, showResult, showSignedOut, showSync, startSync, stopSync]);

  // Something was saved while a start was under way.
  useEffect(() => {
    if (syncStatus.mode === 'synced' && live.current.syncAgain) {
      live.current.syncAgain = false;
      syncInBackground();
    }
  }, [syncStatus, syncInBackground]);

  useEffect(() => {
    loadData().then(() => setIsLoading(false));
    startSync();

    // Also fires for every renewal, and for a sign-in or sign-out in another tab.
    const stopListening = pb.authStore.onChange(() => {
      if (!pb.authStore.isValid) {
        stopSync();
        showSignedOut();
      } else if (live.current.mode === 'signed-out' || live.current.mode === 'guest') {
        startSync();
      }
    });

    return () => {
      stopListening();
      stopSync();
    };
  }, [loadData, showSignedOut, startSync, stopSync]);

  // Keep the session and the data fresh for as long as the app is open.
  useEffect(() => {
    const keepUp = (minGap) => {
      const { mode, starting, triedAt } = live.current;
      if (document.visibilityState === 'hidden' || starting) return;
      if (mode === 'guest' || mode === 'signed-out' || mode === 'locked') return;
      if (Date.now() - triedAt >= minGap(mode)) syncInBackground();
    };
    const onReturn = () => keepUp(() => MINUTE);
    const onOnline = () => keepUp(() => 0);
    const onTick = () => keepUp((mode) => (mode === 'synced' ? SYNC_EVERY : mode === 'error' ? RETRY_AFTER_ERROR : 0));

    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('online', onOnline);
    const timer = setInterval(onTick, MINUTE);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('online', onOnline);
      clearInterval(timer);
    };
  }, [syncInBackground]);

  const addTransaction = async (tx) => {
    if (Array.isArray(tx)) {
      const savedTxs = await Promise.all(tx.map(t => db.saveTransaction(t)));
      setTransactions(prev => {
        const copy = [...prev];
        savedTxs.forEach(st => {
          const idx = copy.findIndex(p => p.id === st.id);
          if (idx !== -1) copy[idx] = st;
          else copy.push(st);
        });
        return copy.sort((a, b) => new Date(b.date) - new Date(a.date));
      });
    } else {
      const savedTx = await db.saveTransaction(tx);
      setTransactions(prev => {
        const copy = [...prev];
        const idx = copy.findIndex(p => p.id === savedTx.id);
        if (idx !== -1) copy[idx] = savedTx;
        else copy.push(savedTx);
        return copy.sort((a, b) => new Date(b.date) - new Date(a.date));
      });
    }
    syncInBackground();
  };

  const updateTransaction = async (tx) => {
    const savedTx = await db.saveTransaction(tx);
    setTransactions(prev => {
      let copy = [...prev];
      const idx = copy.findIndex(p => p.id === savedTx.id);
      if (idx !== -1) {
        copy[idx] = savedTx;
      } else {
        copy.push(savedTx);
      }
      return copy.sort((a, b) => new Date(b.date) - new Date(a.date));
    });
    syncInBackground();
  };

  const deleteTransaction = async (id) => {
    await db.deleteTransaction(id);
    setTransactions(prev => {
      let updated = prev.filter(t => t.id !== id);
      return updated.sort((a, b) => new Date(b.date) - new Date(a.date));
    });
    syncInBackground();
  };

  const updateDataItem = async (store, item, setType) => {
    const saved = await db.saveItem(store, item);
    setType(prev => {
      const idx = prev.findIndex(p => p.id === saved.id);
      if (idx !== -1) {
        const copy = [...prev];
        copy[idx] = saved;
        return copy;
      }
      return [...prev, saved];
    });
    syncInBackground();
  };

  const deleteDataItem = async (store, id, setType) => {
    await db.deleteItem(store, id);
    setType(prev => prev.filter(p => p.id !== id));
    syncInBackground();
  };

  // Research records are { kind, symbol, data } - the shape the MCP server
  // writes - so either side can edit the other's entries.
  const saveResearch = useCallback(async (kind, symbol, dataPatch, { replace = false } = {}) => {
    const key = String(symbol || '*').toUpperCase();
    const existing = research.find((r) => r.kind === kind && String(r.symbol || '').toUpperCase() === key);
    const item = {
      ...(existing || {}),
      kind,
      symbol: key,
      data: { ...(replace ? {} : existing?.data || {}), ...dataPatch, updatedAt: new Date().toISOString() }
    };
    await updateDataItem(db.researchStore, item, setResearch);
  }, [research]);

  const handlePinSubmit = async (enteredPin) => {
    if (enteredPin.length === 4) {
      let isValid;
      try {
        isValid = await verifyPinWithData(enteredPin);
      } catch (err) {
        alert(err.message);
        setPinInput('');
        return;
      }
      if (!isValid) {
        alert("Incorrect PIN. Access Denied.");
        setPinInput('');
        return;
      }

      setUnlocked(true);
      setNeedsPin(false);
      setPinInput('');
      showSync('pending');
      live.current.starting = true;
      try {
        await finishStart(live.current.run);
      } finally {
        live.current.starting = false;
      }
    }
  };

  const saveTransactionsBatch = async (txsToSave = [], idsToDelete = []) => {
    if (idsToDelete.length > 0) {
      await Promise.all(idsToDelete.map(id => db.deleteTransaction(id)));
    }
    let savedList = [];
    if (txsToSave.length > 0) {
      savedList = await Promise.all(txsToSave.map(t => db.saveTransaction(t)));
    }
    setTransactions(prev => {
      let copy = prev.filter(t => !idsToDelete.includes(t.id));
      savedList.forEach(st => {
        const idx = copy.findIndex(p => p.id === st.id);
        if (idx !== -1) copy[idx] = st;
        else copy.push(st);
      });
      return copy.sort((a, b) => new Date(b.date) - new Date(a.date));
    });
    syncInBackground();
  };

  // Backend Health Check Loop
  useEffect(() => {
    let mounted = true;
    const verify = async () => {
      const status = await checkBackendHealth();
      if (mounted) setBackendStatus(status);
    };

    verify();
    const interval = setInterval(verify, 12000);
    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, []);

  // Fetch Exchange Rates & Live Prices
  useEffect(() => {
    fetchExchangeRates().then(rates => {
      if (rates) setExchangeRates(rates);
    });
  }, []);

  // The set of tickers we need market data for. Derived as a stable string so
  // that unrelated edits to a transaction don't re-trigger network fetches.
  const tickerKey = useMemo(() => {
    if (!transactions || transactions.length === 0) return '';
    return [...new Set(
      transactions
        .map(t => String(t.ticker || t.asset || '').trim().toUpperCase())
        .filter(t => t && t !== 'CASH')
    )].sort().join(',');
  }, [transactions]);

  useEffect(() => {
    if (!tickerKey) return;
    fetchBatchPrices(tickerKey.split(',')).then(prices => {
      if (prices && Object.keys(prices).length > 0) {
        setLivePrices(prev => ({ ...prev, ...prices }));
      }
    });
  }, [tickerKey]);

  // Historical daily closes for every held ticker. Without these the graph has
  // no real price history to value past holdings against.
  useEffect(() => {
    if (!tickerKey) return;
    let mounted = true;

    // Serve the cached copy immediately so the chart renders on load, then
    // refresh in the background.
    try {
      const cached = localStorage.getItem(HISTORY_CACHE_KEY);
      if (cached) {
        const { key, data, timestamp } = JSON.parse(cached);
        if (key === tickerKey && Date.now() - timestamp < HISTORY_TTL && data) {
          setHistoricalPrices(data);
        }
      }
    } catch (e) {
      // Corrupt cache entry - ignore and refetch.
    }

    setHistoryLoading(true);
    fetchHistoricalPricesBatch(tickerKey.split(','), '5y')
      .then(data => {
        if (!mounted || !data || Object.keys(data).length === 0) return;
        setHistoricalPrices(data);
        try {
          localStorage.setItem(
            HISTORY_CACHE_KEY,
            JSON.stringify({ key: tickerKey, data, timestamp: Date.now() })
          );
        } catch (e) {
          // Over quota - the in-memory copy still works for this session.
        }
      })
      .finally(() => {
        if (mounted) setHistoryLoading(false);
      });

    return () => { mounted = false; };
  }, [tickerKey]);

  // Historical USD->PKR series, so past values convert at the rate that was
  // actually in effect rather than today's rate.
  useEffect(() => {
    let mounted = true;
    try {
      const cached = localStorage.getItem(FX_SERIES_CACHE_KEY);
      if (cached) {
        const { data, timestamp } = JSON.parse(cached);
        if (Date.now() - timestamp < HISTORY_TTL && data) setFxSeries(data);
      }
    } catch (e) {
      // ignore
    }

    fetchFxSeries().then(series => {
      if (!mounted || !series) return;
      setFxSeries(series);
      try {
        localStorage.setItem(FX_SERIES_CACHE_KEY, JSON.stringify({ data: series, timestamp: Date.now() }));
      } catch (e) {
        // ignore
      }
    });

    return () => { mounted = false; };
  }, []);

  // Backfill missing historical FX rates for transactions
  useEffect(() => {
    if (!transactions || transactions.length === 0) return;
    const missingTx = transactions.filter(t => t.date && !t.fxRateOnDate);
    if (missingTx.length === 0) return;

    let mounted = true;
    (async () => {
      let updated = false;
      const updatedList = await Promise.all(transactions.map(async (t) => {
        if (t.date && !t.fxRateOnDate) {
          const rate = await fetchHistoricalFxRate(t.date);
          updated = true;
          return { ...t, fxRateOnDate: rate };
        }
        return t;
      }));

      if (mounted && updated) {
        setTransactions(updatedList);
      }
    })();

    return () => { mounted = false; };
  }, [transactions]);

  return (
    <DataContext.Provider value={{ 
      transactions, portfolios, exchangeRates, setExchangeRates, livePrices, historicalPrices, fxSeries, historyLoading, backendStatus, syncStatus, unsyncedCount, retrySync: startSync, isLoading, loadData,
      addTransaction, updateTransaction, deleteTransaction, saveTransactionsBatch,
      insights, research, saveResearch,
      removeResearch: (id) => deleteDataItem(db.researchStore, id, setResearch),
      deleteInsight: (id) => deleteDataItem(db.insightsStore, id, setInsights),
      savePortfolio: (item) => updateDataItem(db.portfoliosStore, item, setPortfolios),
      deletePortfolio: (id) => deleteDataItem(db.portfoliosStore, id, setPortfolios),
    }}>
      {children}
      {/* First Time Onboarding Modal */}
      {onboardingStep > 0 && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 99999, background: 'rgba(20,20,25,0.95)', backdropFilter: 'blur(10px)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="glass-panel" style={{ padding: '32px', borderRadius: '24px', display: 'flex', flexDirection: 'column', alignItems: 'center', maxWidth: '340px', width: '90%', textAlign: 'center', gap: '16px', position: 'relative' }}>
            {onboardingStep === 1 ? (
              <>
                <div style={{ padding: '16px', background: 'rgba(16,185,129,0.15)', borderRadius: '50%', color: 'var(--accent-color)' }}>
                  <Shield size={36} />
                </div>
                <h2 style={{ margin: 0, fontSize: '20px' }}>Protect Your Privacy</h2>
                <p style={{ margin: 0, fontSize: '14px', color: 'var(--text-secondary)', lineHeight: '1.5' }}>
                  End-to-End Encryption protects your financial data with a 4-digit PIN.
                </p>

                <div style={{ padding: '12px 14px', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.2)', borderRadius: '12px', display: 'flex', gap: '10px', alignItems: 'flex-start', textAlign: 'left' }}>
                  <AlertTriangle size={20} style={{ color: '#ef4444', flexShrink: 0, marginTop: '2px' }} />
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: '1.4' }}>
                    <strong>Warning:</strong> Skipping encryption stores your data in plain text, allowing the server owner to view your records.
                  </span>
                </div>

                <button 
                  onClick={() => setOnboardingStep(2)} 
                  className="submit-btn bg-primary" 
                  style={{ width: '100%', marginTop: '8px' }}
                >
                  Set Up 4-Digit PIN
                </button>

                <button 
                  onClick={handleSkipOnboarding} 
                  style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', fontSize: '13px', cursor: 'pointer', textDecoration: 'underline' }}
                >
                  Skip for Now
                </button>
              </>
            ) : (
              <>
                <PinPad 
                  value={onboardingStep === 2 ? onboardingPin : onboardingConfirmPin}
                  onChange={onboardingStep === 2 ? setOnboardingPin : setOnboardingConfirmPin}
                  onSubmit={handleOnboardingPinComplete}
                  title={onboardingStep === 2 ? 'Set Encryption PIN' : 'Confirm PIN'}
                  subtitle={onboardingStep === 2 ? 'Enter a 4-digit PIN to encrypt your data.' : 'Re-enter your 4-digit PIN to confirm.'}
                />
                {isProcessingOnboarding && (
                  <p style={{ marginTop: '12px', color: 'var(--accent-color)', fontSize: '14px' }}>
                    Encrypting & Syncing...
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {needsPin && !unlocked && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 99999, background: 'rgba(20,20,25,0.95)', backdropFilter: 'blur(10px)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="glass-panel" style={{ padding: '32px', borderRadius: '24px', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <PinPad 
              value={pinInput}
              onChange={setPinInput}
              onSubmit={handlePinSubmit}
              title="Enter E2EE PIN"
              subtitle="Your data is encrypted. Enter your 4-digit PIN to sync and unlock."
            />
          </div>
        </div>
      )}
    </DataContext.Provider>
  );
}

export function useData() {
  return useContext(DataContext);
}
