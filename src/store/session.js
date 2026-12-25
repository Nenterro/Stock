import PocketBase, { BaseAuthStore } from 'pocketbase';

/**
 * Keeps the PocketBase sign-in alive.
 *
 * A PocketBase token only lasts so long (14 days unless the server says
 * otherwise) and nothing extends it by itself: the app has to swap it for a
 * fresh one while it is still valid. Until December 2026 it never did, so every
 * device quietly stopped syncing once its token ran out.
 *
 * `renew()` answers with one of:
 *   valid   - the server accepted the session, and it now has a fresh token
 *   ended   - it has run out or the server refused it; only a sign-in helps
 *   offline - no usable answer. Never a reason to sign anyone out.
 */
export function createSessionKeeper(pb) {
  let running = null;
  // When the last accepted renewal was sent, i.e. a moment at which the server
  // is known to have been treating this device as signed in.
  let acceptedAt = 0;

  // Forget the token but keep whose it was, so the app can go on showing that
  // account's data and ask for the same account again.
  function markEnded(token) {
    if (pb.authStore.token === token) pb.authStore.save('', pb.authStore.model);
  }

  async function run() {
    const { token, model } = pb.authStore;
    if (!pb.authStore.isValid) return 'ended';

    // On a separate client, so that an answer arriving after a sign-out or
    // another sign-in cannot overwrite the newer session.
    const client = new PocketBase(pb.baseUrl, new BaseAuthStore());
    client.authStore.save(token, model);
    const sentAt = Date.now();
    try {
      await client.collection('users').authRefresh({ signal: AbortSignal.timeout(15000) });
    } catch (err) {
      // Only PocketBase itself can end a session. A tunnel or proxy in front of
      // it can answer 401 or 403 too, but not with PocketBase's own error body,
      // which repeats the status (as `code` until v0.22, as `status` since).
      const said = err?.response?.code ?? err?.response?.status;
      const refused = [401, 403].includes(err?.status) && said === err.status;
      if (!refused) return 'offline';
      markEnded(token);
      return 'ended';
    }
    if (pb.authStore.token !== token) return pb.authStore.isValid ? 'valid' : 'ended';
    acceptedAt = sentAt;
    pb.authStore.save(client.authStore.token, client.authStore.model);
    return 'valid';
  }

  function renew() {
    if (!running) running = run().finally(() => { running = null; });
    return running;
  }

  return {
    renew,

    /** Renew unless that already worked within the last `maxAge` ms. */
    async ensure(maxAge) {
      if (!pb.authStore.isValid) return 'ended';
      return Date.now() - acceptedAt < maxAge ? 'valid' : renew();
    },

    /**
     * Whether the server was treating this device as signed in at `time`. It
     * does not refuse a stale token on a list request, it answers as if nobody
     * were signed in: an empty list. So "the server has no such record" only
     * means something once this has said yes.
     */
    async wasSignedInAt(time) {
      if (acceptedAt >= time) return true;
      // One already on its way may have been sent too early to prove it.
      if (running) await running;
      if (acceptedAt >= time) return true;
      return (await renew()) === 'valid' && acceptedAt >= time;
    }
  };
}
