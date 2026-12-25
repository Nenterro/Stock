/**
 * The PocketBase session and what a sync does when it is not accepted, against
 * a fake server with made-up data. Runs the app's own sync code: localforage is
 * swapped for an in-memory store, and the app's extensionless imports resolved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { registerHooks } from 'node:module';

const memoryForage = `
class Store {
  constructor() { this.map = new Map(); }
  async getItem(k) { return this.map.has(k) ? structuredClone(this.map.get(k)) : null; }
  async setItem(k, v) { this.map.set(k, structuredClone(v)); return v; }
  async removeItem(k) { this.map.delete(k); }
  async clear() { this.map.clear(); }
  async keys() { return [...this.map.keys()]; }
  async iterate(fn) { for (const [k, v] of this.map) if (fn(structuredClone(v), k) !== undefined) return; }
}
export default { createInstance: () => new Store() };`;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'localforage') return { url: `data:text/javascript,${encodeURIComponent(memoryForage)}`, shortCircuit: true };
    if (/^\.\.?\//.test(specifier) && !/\.m?js$/.test(specifier)) return next(`${specifier}.js`, context);
    return next(specifier, context);
  }
});

const local = new Map();
globalThis.localStorage = {
  getItem: (k) => local.get(k) ?? null,
  setItem: (k, v) => local.set(k, String(v)),
  removeItem: (k) => local.delete(k)
};

const USER = { id: 'user00000000001', email: 'a@example.com' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (secondsLeft) => `${b64({ alg: 'none' })}.${b64({ id: USER.id, exp: Math.floor(Date.now() / 1000) + secondsLeft })}.x`;
const id = (n) => String(n).padStart(15, 'a');

// What the server does with a token: 'ok', 'refused' (PocketBase says no) or
// 'proxy' (something in front of it does). As in PocketBase, only the refresh
// says so: a list request from a refused token gets an empty list.
let accepts = 'ok';
let failReads = false;
let failDeletes = false;
let refreshes = 0;
const records = new Map();
const freshToken = token(9000);

const server = http.createServer(async (req, res) => {
  const send = (code, body) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const fail = (code) => send(code, { code, message: 'no', data: {} });
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const { pathname } = new URL(req.url, 'http://x');

  if (pathname.endsWith('/auth-refresh')) {
    refreshes += 1;
    if (accepts === 'refused') return fail(401);
    if (accepts === 'refused by v0.23') return send(401, { status: 401, message: 'no', data: {} });
    if (accepts === 'proxy') return send(403, { error: 'blocked' });
    return send(200, { token: freshToken, record: USER });
  }
  const signedIn = accepts !== 'refused';
  const [, collection, recordId] = pathname.match(/collections\/(\w+)\/records\/?(\w*)/);
  if (req.method === 'GET' && !recordId) {
    if (failReads) return fail(500);
    const items = signedIn && collection === 'stock_transactions' ? [...records.values()] : [];
    return send(200, { page: 1, perPage: 1000, totalItems: items.length, totalPages: 1, items });
  }
  if (req.method === 'DELETE' && failDeletes) return fail(500);
  if (req.method === 'POST' && signedIn) {
    const body = { ...JSON.parse(raw), updated: new Date().toISOString() };
    body.id ||= id(99);
    if (collection === 'stock_transactions') records.set(body.id, body);
    return send(200, body);
  }
  if (!signedIn || !records.has(recordId)) return fail(404);
  if (req.method === 'PATCH') records.set(recordId, { ...records.get(recordId), ...JSON.parse(raw) });
  if (req.method === 'DELETE') records.delete(recordId);
  return send(200, records.get(recordId) || {});
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
test.after(() => {
  server.closeAllConnections();
  server.close();
});
for (const level of ['warn', 'error']) console[level] = () => {};

const { pb, session, syncAll } = await import('../src/store/sync.js');
const { createSessionKeeper } = await import('../src/store/session.js');
const db = await import('../src/store/db.js');
pb.baseUrl = `http://127.0.0.1:${server.address().port}`;

/** Three records on the server and on this device, signed in. */
async function start() {
  accepts = 'ok';
  failReads = false;
  failDeletes = false;
  records.clear();
  await db.clearAll();
  for (const n of [1, 2, 3]) {
    const record = { id: id(n), ticker: `T${n}`, updated: '2026-01-01 00:00:00.000Z' };
    records.set(record.id, record);
    await db.transactionsStore.setItem(record.id, { ...record, pendingSync: false, updatedAt: record.updated });
  }
  pb.authStore.save(token(3600), USER);
}
const localIds = async () => (await db.transactionsStore.keys()).sort();

test('a renewal swaps the token for a fresh one, and calls that arrive together share it', async () => {
  await start();
  refreshes = 0;
  assert.deepEqual(await Promise.all([session.renew(), session.renew()]), ['valid', 'valid']);
  assert.equal(refreshes, 1);
  assert.equal(pb.authStore.token, freshToken);
});

test('only PocketBase itself can end a session, and the account is remembered', async () => {
  await start();
  accepts = 'proxy';
  assert.equal(await session.renew(), 'offline');
  assert.ok(pb.authStore.isValid);

  for (const answer of ['refused', 'refused by v0.23']) {
    pb.authStore.save(token(3600), USER);
    accepts = answer;
    assert.equal(await session.renew(), 'ended', answer);
    assert.equal(pb.authStore.isValid, false);
    assert.equal(pb.authStore.model.id, USER.id);
  }
});

test('an unreachable server never ends a session', async () => {
  await start();
  const keeper = createSessionKeeper({ baseUrl: 'http://127.0.0.1:1', authStore: pb.authStore });
  assert.equal(await keeper.renew(), 'offline');
  assert.ok(pb.authStore.isValid);
});

test('a failed read removes nothing from the device', async () => {
  await start();
  failReads = true;
  const result = await syncAll();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'error');
  assert.equal((await localIds()).length, 3);
});

test('an empty list for a session the server no longer accepts removes nothing', async () => {
  await start();
  assert.ok((await syncAll()).ok);
  accepts = 'refused';
  await db.deleteTransaction(id(1));
  await db.saveTransaction({ id: id(8), ticker: 'NEW' });
  const result = await syncAll();
  assert.equal(result.reason, 'signed-out');
  assert.deepEqual(await localIds(), [id(1), id(2), id(3), id(8)]);
  assert.equal(await db.countUnsynced(), 2);

  // Signed in again: the deletion and the new record both go up.
  accepts = 'ok';
  pb.authStore.save(token(3600), USER);
  assert.ok((await syncAll()).ok);
  assert.deepEqual([...records.keys()].sort(), [id(2), id(3), id(8)]);
  assert.deepEqual(await localIds(), [id(2), id(3), id(8)]);
});

test('a record deleted on another device is still removed here', async () => {
  await start();
  records.delete(id(2));
  assert.ok((await syncAll()).ok);
  assert.deepEqual(await localIds(), [id(1), id(3)]);
});

test('a deletion the server did not take stays pending', async () => {
  await start();
  failDeletes = true;
  await db.deleteTransaction(id(1));
  assert.equal((await syncAll()).ok, false);
  assert.equal(await db.countUnsynced(), 1);
  failDeletes = false;
  assert.ok((await syncAll()).ok);
  assert.equal(records.has(id(1)), false);
});
