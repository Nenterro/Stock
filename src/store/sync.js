import PocketBase from 'pocketbase';
import * as db from './db';
import { encryptPayload, decryptPayload, isUnlocked } from '../utils/crypto';
import { createSessionKeeper } from './session';

// Cloudflare Tunnel first: it works whichever internet line the home server is
// on. DuckDNS only answers while the primary line (with port forwarding) is up.
export const PB_URLS = [
  'https://budget-api.huzaifa.page',
  'https://huz-budget.duckdns.org',
  'https://huz-budget.duckdns.org'
];

export const pb = new PocketBase(PB_URLS[0]);
// By default the SDK aborts a request when a similar one starts, so two parts
// of the app reading the same collection cancelled each other.
pb.autoCancellation(false);
// Syncs wait for one another, so a request that never ends would stop them all.
pb.beforeSend = (url, options) => ({
  url,
  options: options.signal ? options : { ...options, signal: AbortSignal.timeout(60 * 1000) }
});

export const session = createSessionKeeper(pb);

export async function checkUrl(url) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${url}/api/health`, { method: 'GET', signal: controller.signal });
    clearTimeout(timeoutId);
    return res.ok;
  } catch (e) {
    return false;
  }
}

export async function connectPocketBase() {
  const savedUrl = localStorage.getItem('PB_URL');
  
  // Try saved URL first if it exists
  if (savedUrl && await checkUrl(savedUrl)) {
    pb.baseUrl = savedUrl;
    return savedUrl;
  }

  // Fallback to iterating through our list
  for (const url of PB_URLS) {
    if (url === savedUrl) continue;
    if (await checkUrl(url)) {
      localStorage.setItem('PB_URL', url);
      pb.baseUrl = url;
      return url;
    }
  }

  // Nothing answered. Leave a sane default on the client for later retries,
  // but report the failure rather than returning a URL that does not work -
  // callers were treating any return value as "connected".
  pb.baseUrl = PB_URLS[0];
  return null;
}

// ─── Settings ID Mapping ───
// Local settings use a fixed key 'stocksettings123' (16 chars).
// PocketBase auto-generates 15-char IDs. We store the mapping so
// we can update the correct remote record instead of creating duplicates.

// V2: ids saved under the old key point at records in the budget app's
// `settings` collection and must never be updated from here again.
const SETTINGS_PB_ID_KEY = 'STOCK_SETTINGS_PB_ID_V2';

function getSettingsPbId() {
  return localStorage.getItem(SETTINGS_PB_ID_KEY) || null;
}

function setSettingsPbId(pbId) {
  localStorage.setItem(SETTINGS_PB_ID_KEY, pbId);
}

// ─── Helper: get current user ID safely ───
function getCurrentUserId() {
  return (pb.authStore.isValid && pb.authStore.model) ? pb.authStore.model.id : null;
}

/**
 * The budget app's transactions, decrypted. Same server, account and PIN-derived
 * key as this app, so they read like our own records. Read-only: nothing here
 * ever writes to the budget app's collections.
 */
export async function fetchBudgetTransactions() {
  await connectPocketBase();
  const usersId = getCurrentUserId();
  if (!usersId) throw new Error('Sign in to read the budget app.');
  if (!isUnlocked()) throw new Error('Unlock the app with your PIN first.');

  const records = await pb.collection('transactions').getFullList({ filter: `users = "${usersId}"`, sort: '-created' });
  const out = [];
  for (const r of records) {
    if (!r.encrypted_payload) {
      out.push(r);
      continue;
    }
    try {
      out.push({ ...(await decryptPayload(r.encrypted_payload)), id: r.id });
    } catch (err) {
      console.warn('Could not decrypt budget transaction', r.id, err);
    }
  }
  return out;
}

// ─── Helper: check E2EE state from localforage ───
async function getE2eeState() {
  const record = await db.settingsStore.getItem('stocksettings123');
  return record?.config?.security?.e2eeEnabled || false;
}

// ─── Sync a single settings record (special handling for ID mismatch) ───
// Like syncDataStore, returns the error that kept it from finishing, or null.
async function syncSettingsStore() {
  const store = db.settingsStore;
  // `settings` is the budget app's collection on the same PocketBase. This
  // store used to read and write it, so stock settings and budget settings
  // overwrote each other's records. `stock_settings` is the collection the
  // realtime subscription already listened to.
  const collectionName = 'stock_settings';
  const e2eeEnabled = await getE2eeState();
  const usersId = getCurrentUserId();

  if (e2eeEnabled && !isUnlocked()) return null;

  try {
    // ── PHASE 1: Pull remote settings first ──
    const fetchOptions = { sort: '-created' };
    if (usersId) {
      fetchOptions.filter = `users = "${usersId}"`;
    }

    // A failed read must stop here: "no settings on the server" makes the code
    // below create a new record there.
    const remoteSettings = await pb.collection(collectionName).getFullList(fetchOptions);

    if (remoteSettings.length > 0) {
      const remote = remoteSettings[0];
      // Save the PocketBase ID mapping
      setSettingsPbId(remote.id);

      let finalRemote = null;

      if (remote.encrypted_payload && e2eeEnabled && isUnlocked()) {
        try {
          const decrypted = await decryptPayload(remote.encrypted_payload);
          decrypted.id = 'stocksettings123';
          finalRemote = decrypted;
        } catch (err) {
          console.error('Failed to decrypt remote settings:', err);
        }
      } else if (!remote.encrypted_payload) {
        finalRemote = { ...remote, id: 'stocksettings123' };
      } else if (remote.encrypted_payload && !e2eeEnabled) {
        // Remote is encrypted but local says E2EE is off — trust the remote: E2EE is on
        // We can't decrypt yet, but we mark it so the caller knows to prompt PIN
        finalRemote = { ...remote, id: 'stocksettings123' };
      }

      if (finalRemote) {
        const local = await store.getItem('stocksettings123');
        if (!local || new Date(remote.updated) > new Date(local.updatedAt || 0)) {
          const merged = { ...local, ...finalRemote, id: 'stocksettings123', pendingSync: false, updatedAt: remote.updated };
          await store.setItem('stocksettings123', merged);
        }
      }
    }

    // ── PHASE 2: Push local pending settings ──
    const localSettings = await store.getItem('stocksettings123');
    // Nothing in stock_settings yet (first run after moving off the budget
    // app's collection): seed it from this device.
    const seedRemote = remoteSettings.length === 0 && !getSettingsPbId();
    if (localSettings && (localSettings.pendingSync || seedRemote)) {
      const payload = { ...localSettings };
      delete payload.pendingSync;
      delete payload.updatedAt;

      let syncPayload;
      if (e2eeEnabled && isUnlocked()) {
        const encrypted = await encryptPayload(payload);
        syncPayload = { encrypted_payload: encrypted };
        // Clear plaintext fields
        for (const key of Object.keys(payload)) {
          if (!['id', 'collectionId', 'collectionName', 'created', 'updated', 'users', 'expand', 'encrypted_payload'].includes(key)) {
            const val = payload[key];
            if (typeof val === 'number') syncPayload[key] = 0;
            else if (typeof val === 'boolean') syncPayload[key] = false;
            else syncPayload[key] = "";
          }
        }
      } else {
        syncPayload = { ...payload, encrypted_payload: "" };
      }

      if (usersId) syncPayload.users = usersId;
      // Remove the local-only ID from the payload sent to PocketBase
      delete syncPayload.id;

      try {
        const pbId = getSettingsPbId();
        if (pbId) {
          // Update existing remote record
          await pb.collection(collectionName).update(pbId, syncPayload);
        } else {
          // Create new remote record
          const created = await pb.collection(collectionName).create(syncPayload);
          setSettingsPbId(created.id);
        }
        const latest = await store.getItem('stocksettings123');
        if (latest?.updatedAt === localSettings.updatedAt) {
          await store.setItem('stocksettings123', { ...latest, pendingSync: false });
        }
      } catch (err) {
        console.error('PB Settings Push Error:', err);
        return err;
      }
    }
    return null;
  } catch (error) {
    console.error('Settings Sync Error:', error);
    return error;
  }
}

// ─── Sync a regular data store (transactions, accounts, etc.) ───
async function syncDataStore(store, collectionName) {
  const e2eeEnabled = await getE2eeState();
  const usersId = getCurrentUserId();

  if (e2eeEnabled && !isUnlocked()) return null;

  try {
    // ── PHASE 1: Pull remote records first ──
    const fetchOptions = { sort: '-created' };
    if (usersId) {
      fetchOptions.filter = `users = "${usersId}"`;
    }

    // A failed read must stop here. It used to count as an empty server, and
    // PHASE 3 then removed every synced record from this device.
    const remoteItems = await pb.collection(collectionName).getFullList(fetchOptions);
    const readAt = Date.now();
    let failure = null;

    for (const remote of remoteItems) {
      let finalRemote = null;

      if (remote.encrypted_payload) {
        if (!e2eeEnabled || !isUnlocked()) continue;
        try {
          const decrypted = await decryptPayload(remote.encrypted_payload);
          decrypted.id = remote.id;
          finalRemote = decrypted;
        } catch (err) {
          console.error(`Failed to decrypt remote ${collectionName} item`, remote.id, err);
          continue;
        }
      } else {
        finalRemote = remote;
      }

      if (!finalRemote) continue;

      const local = await store.getItem(remote.id);
      if (!local || new Date(remote.updated) > new Date(local.updatedAt || 0)) {
        // Only overwrite if remote is newer or local doesn't exist
        if (local && local.pendingSync) {
          // Local has unsaved changes — skip overwriting, we'll push these next
          continue;
        }
        const merged = { ...finalRemote, pendingSync: false, updatedAt: remote.updated };
        await store.setItem(remote.id, merged);
      }
    }

    // ── PHASE 2: Push local pending items ──
    // Anything written here is newer than the PHASE 1 snapshot, so PHASE 3
    // must not judge it against that snapshot.
    const justSynced = new Set();
    const localItems = [];
    await store.iterate((value) => {
      if (value && value.pendingSync) localItems.push(value);
    });

    const notFound = [];
    for (const item of localItems) {
      if (item.deleted) {
        try {
          if (item.id && item.id.length === 15) {
            await pb.collection(collectionName).delete(item.id);
          }
        } catch (err) {
          // Still pending. Dropping it here would bring the record back with
          // the next sync.
          if (err?.status === 404) {
            notFound.push(item.id);
          } else {
            console.warn(`PB Delete Error [${collectionName}]:`, err);
            failure = err;
          }
          continue;
        }
        await store.removeItem(item.id);
        continue;
      }

      const payload = { ...item };
      delete payload.pendingSync;
      delete payload.updatedAt;

      let syncPayload;
      if (e2eeEnabled && isUnlocked()) {
        const encrypted = await encryptPayload(payload);
        syncPayload = { encrypted_payload: encrypted };
        // Clear plaintext fields
        for (const key of Object.keys(payload)) {
          if (!['id', 'collectionId', 'collectionName', 'created', 'updated', 'users', 'expand', 'encrypted_payload'].includes(key)) {
            const val = payload[key];
            if (typeof val === 'number') syncPayload[key] = 0;
            else if (typeof val === 'boolean') syncPayload[key] = false;
            else syncPayload[key] = "";
          }
        }
      } else {
        syncPayload = { ...payload, encrypted_payload: "" };
      }

      if (usersId) syncPayload.users = usersId;

      const pushedId = item.id;
      try {
        try {
          if (item.id && item.id.length === 15) {
            await pb.collection(collectionName).getOne(item.id);
            await pb.collection(collectionName).update(item.id, syncPayload);
          } else {
            throw new Error("Invalid PocketBase ID length");
          }
        } catch (e) {
          if (item.id && item.id.length === 15) {
            syncPayload.id = item.id;
          }
          const created = await pb.collection(collectionName).create(syncPayload);

          if (created.id !== item.id) {
            item.id = created.id;

            if (collectionName === 'stock_transactions') {
              await store.iterate((value, key) => {
                // Stock tracker doesn't need to recursively update parent/child IDs like the budget app
              });
            }
          }
        }
        // Edited or deleted here while it was being sent: that newer version is
        // still pending and goes up with the next sync.
        const latest = await store.getItem(pushedId);
        const changed = latest && latest.updatedAt !== item.updatedAt;
        if (item.id !== pushedId) await store.removeItem(pushedId);
        await store.setItem(item.id, changed ? { ...latest, id: item.id } : { ...item, pendingSync: false });
        justSynced.add(item.id);
      } catch (err) {
        console.error(`PB Push Error [${collectionName}]:`, err);
        failure = err;
      }
    }

    // ── PHASE 3: Clean up local records deleted remotely ──
    //
    // `remoteIds` is the PHASE 1 snapshot, taken before anything was pushed.
    // Records created during PHASE 2 carry a fresh PocketBase id and are no
    // longer pendingSync, so without excluding them this step deleted the very
    // transaction that had just been saved - which is why a new transaction
    // vanished until the next refresh pulled it back down.
    const remoteIds = new Set(remoteItems.map(r => r.id));
    const staleKeys = [];
    await store.iterate((value, key) => {
      if (!key || key.length !== 15) return;
      if (value && value.pendingSync) return;
      if (justSynced.has(key)) return;
      if (remoteIds.has(key)) return;
      staleKeys.push(key);
    });
    // To a device it no longer counts as signed in, the server answers with an
    // empty list and "not found". Nothing is removed on that evidence alone.
    if (staleKeys.length > 0 && !(await session.wasSignedInAt(readAt))) {
      throw new Error('The session could not be confirmed, so nothing was removed from this device.');
    }
    if (notFound.length > 0) {
      if (!(await session.wasSignedInAt(Date.now()))) throw new Error('The session could not be confirmed.');
      staleKeys.push(...notFound);
    }
    // Removals are awaited rather than fired off inside iterate, so the store
    // is settled before callers reload from it.
    for (const key of staleKeys) {
      await store.removeItem(key);
    }
    return failure;
  } catch (error) {
    console.error(`Sync Error [${collectionName}]:`, error);
    return error;
  }
}

// ─── Public API ───

// How long an accepted session is taken as still good before a sync asks again.
const SESSION_CHECK_MS = 5 * 60 * 1000;

// Every sync answers { ok, reason, error }. `reason` is 'signed-out', 'offline'
// or 'error' when it did not finish; whatever was not sent stays pending.
async function withSession(work) {
  const state = await session.ensure(SESSION_CHECK_MS);
  if (state === 'ended') return { ok: false, reason: 'signed-out', error: null };
  if (state === 'offline') return { ok: false, reason: 'offline', error: null };
  const error = await work();
  if (!error) return { ok: true, reason: null, error: null };
  // The session can also end halfway through.
  if (!pb.authStore.isValid) return { ok: false, reason: 'signed-out', error };
  return { ok: false, reason: error.status === 0 ? 'offline' : 'error', error };
}

async function syncEverything() {
  // Settings first, then data stores in parallel
  const settingsError = await syncSettingsStore();
  const errors = await Promise.all([
    syncDataStore(db.transactionsStore, 'stock_transactions'),
    syncDataStore(db.portfoliosStore, 'stock_portfolios'),
    syncDataStore(db.insightsStore, 'stock_insights'),
    syncDataStore(db.researchStore, 'stock_research')
  ]);
  return [settingsError, ...errors].find(Boolean) || null;
}

// Sync only settings (used during startup before full sync)
export function syncSettings() {
  return withSession(syncSettingsStore);
}

// Two syncs at once would each work from their own copy of the pending list.
// One runs at a time; callers that arrive meanwhile share a single next run, so
// what they just saved is included.
let currentRun = null;
let nextRun = null;

// Full sync of all stores
export function syncAll() {
  if (!currentRun) {
    currentRun = withSession(syncEverything).finally(() => { currentRun = null; });
    return currentRun;
  }
  if (!nextRun) {
    nextRun = currentRun.catch(() => {}).then(() => {
      nextRun = null;
      return syncAll();
    });
  }
  return nextRun;
}

/** Drop what ties this browser to the signed-out account's settings record. */
export function forgetSettingsRecord() {
  localStorage.removeItem(SETTINGS_PB_ID_KEY);
}

// Subscribe to real-time events
export function setupRealtimeSync(onUpdate) {
  const collections = ['stock_transactions', 'stock_portfolios', 'stock_settings', 'stock_insights', 'stock_research'];
  const stores = {
    stock_transactions: db.transactionsStore,
    stock_portfolios: db.portfoliosStore,
    stock_settings: db.settingsStore,
    stock_insights: db.insightsStore,
    stock_research: db.researchStore
  };

  collections.forEach(coll => {
    pb.collection(coll).subscribe('*', async function (e) {
      const store = stores[coll];
      
      const currentUserId = getCurrentUserId();
      if (currentUserId && e.record.users && e.record.users !== currentUserId) {
        return; // Ignore records that belong to another user
      }

      const e2eeEnabled = await getE2eeState();

      if (e.action === 'delete') {
        if (coll === 'stock_settings') {
          // Don't delete local settings on remote delete events
          return;
        }
        await store.removeItem(e.record.id);
      } else {
        let finalRecord = e.record;

        if (e.record.encrypted_payload) {
          if (!e2eeEnabled || !isUnlocked()) return;
          try {
            const decrypted = await decryptPayload(e.record.encrypted_payload);
            decrypted.id = e.record.id;
            finalRecord = decrypted;
          } catch (err) {
            console.error("Failed to decrypt realtime item", err);
            return;
          }
        }

        if (coll === 'stock_settings') {
          // Map remote settings to local fixed key
          setSettingsPbId(e.record.id);
          const localKey = 'stocksettings123';
          const localItem = await store.getItem(localKey);
          const merged = { ...localItem, ...finalRecord, id: localKey, pendingSync: false, updatedAt: e.record.updated };
          await store.setItem(localKey, merged);
        } else {
          const localItem = await store.getItem(e.record.id);
          // A change made here that has not been sent yet wins, as in PHASE 1.
          if (localItem?.pendingSync) return;
          const merged = { ...localItem, ...finalRecord, pendingSync: false, updatedAt: e.record.updated };
          await store.setItem(merged.id, merged);
        }
      }
      if (onUpdate) onUpdate(coll);
    }).catch(err => console.warn(`Subscribe error ${coll}:`, err));
  });

  return () => {
    collections.forEach(coll => pb.collection(coll).unsubscribe('*').catch(() => {}));
  };
}
