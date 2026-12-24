/**
 * Signing in to PocketBase when several calls arrive at once, against a fake
 * server with made-up data. A call used to be able to run between the login
 * and the PIN key being ready, and fail as if no PIN were set.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const PIN = '0000';

async function encrypt(payload) {
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', enc.encode(PIN), { name: 'PBKDF2' }, false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('BUDGET_APP_E2EE_SALT_V1'), iterations: 100000, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt']
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(payload))));
  return Buffer.concat([iv, cipher]).toString('base64');
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = `${b64({ alg: 'none' })}.${b64({ id: 'user00000000001', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;

test('calls that arrive during sign-in wait for the key, and a failed sign-in is retried', async (t) => {
  const encrypted_payload = await encrypt({ symbol: 'TEST' });
  let logins = 0;
  let failLogin = true;
  const server = http.createServer((req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    req.resume();
    if (req.url.startsWith('/api/health')) return send(200, {});
    if (req.url.includes('auth-with-password')) {
      logins += 1;
      return failLogin ? send(500, { message: 'down' }) : send(200, { token, record: { id: 'user00000000001', email: 'a@example.com' } });
    }
    return send(200, { page: 1, perPage: 1000, totalItems: 1, totalPages: 1, items: [{ id: 'record000000001', encrypted_payload }] });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  Object.assign(process.env, {
    PB_URL: `http://127.0.0.1:${server.address().port}`,
    PB_EMAIL: 'a@example.com',
    PB_PASSWORD: 'fake',
    E2EE_PIN: PIN
  });
  const store = await import('../mcp/lib/store.js');

  await assert.rejects(store.list('stock_transactions'));
  failLogin = false;
  logins = 0;

  // Keep calling until the first answer is back, so some calls land in every
  // step of the sign-in, the short wait for the key included.
  let answered = false;
  const calls = [store.list('stock_transactions').finally(() => { answered = true; })];
  while (!answered && calls.length < 2000) {
    if (logins) calls.push(store.list('stock_transactions'));
    await new Promise((r) => setTimeout(r, 1));
  }
  assert.ok(calls.length > 1);
  const results = await Promise.allSettled(calls);
  assert.deepEqual(results.filter((r) => r.status === 'rejected').map((r) => r.reason.message), []);
  assert.ok(results.every((r) => r.value[0].symbol === 'TEST'));
  assert.equal(logins, 1, 'one shared sign-in');
});
