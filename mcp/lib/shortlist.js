/**
 * The shortlist: up to 40 stocks from the rest of the world, up to 12 from
 * Pakistan and up to 10 funds (places.js), each with full data and a written
 * review, ready for when money comes in. The funds are in funds.js.
 *
 * No review ends in buy, hold or avoid. What to do is decided once, when the
 * user has money to invest, across the whole list, the holdings and the funds
 * (`decisionBrief`, `priceMoves`).
 *
 * Research records (encrypted like the rest, synced to the app):
 *   shortlist/<SYMBOL>  { status: listed | passed | dropped, low, high, summary,
 *                         strengths, risks, wrongIf, confidence, insightId,
 *                         reviewedAt, nextReview, atReview, secondRead,
 *                         facts (refreshed nightly), history }
 *   review_queue/*      { items: [{ symbol, source, reason, addedAt, fund? }] }
 *   finder/*            { seen: { SYMBOL: date }, lastSkim, passed, checked, failed }
 *   plan/*              { entries: [{ id, kind, text, reason, reviewOn, symbols }] }
 *   fund/<SYMBOL>       see funds.js
 *   control/<date>      { world, pk, oldWorld, oldPk, funds }: what the
 *                         shortlist and the old score each held that week,
 *                         recorded before the outcome
 *
 * `createShortlist` takes its data sources, so tests run it on fixed rows.
 */
import { findStocks, failedChecks, familyRanks, strengths, skimLine, SKIM_HEADER, LISTS } from '../../src/utils/models/finder.js';
import { buildPeers, valueEachWay } from '../../src/utils/models/valuations.js';
import { PLACES, FUNDS, poolOf, fundSymbol } from '../../src/utils/models/places.js';
import { tradeCost, lotSize } from '../paper/engine.mjs';
import { createFunds, usdPoints, pastRisk } from './funds.js';

const POOL = { world: 'places for stocks outside Pakistan', pk: 'places for Pakistani stocks' };
/** Queue order: what the user asked for first, rotation names last. */
export const SOURCES = ['user', 'holding', 'event', 'due', 'skim', 'rotation', 'fund'];
export const PLAN_KINDS = ['save up', 'wait for', 'bigger shift', 'other'];
const REVIEW_DAYS = 91;
const PASSED_DAYS = 180;
const DAY = 86400000;

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const up = (s) => String(s || '').trim().toUpperCase();
const addDays = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;

/** Row fields kept with each shortlisted stock, and checked when a review quotes them. */
export const METRICS = [
  'marketCapUsd', 'peTTM', 'forwardPE', 'priceToBook', 'evToEbitda', 'pegRatio', 'fcfYield', 'earningsYieldNormalised', 'dividendYield', 'payoutRatio',
  'roe', 'roa', 'grossMargin', 'operatingMargin', 'netMargin', 'earningsCv', 'debtToEquity', 'currentRatio',
  'revenueGrowth', 'earningsGrowth', 'epsGrowth', 'epsCagr', 'analystGrowth', 'growthLongTerm', 'epsRevision30d', 'epsRevision90d', 'revisionBreadth', 'analystCount',
  'return1y', 'fromHigh52', 'volatility1y', 'maxDrawdown1y', 'beta', 'avgValueTraded20d',
  'debtToMarketCap', 'cashToMarketCap', 'interestIncomeToRevenue'
];

/** Newest period with results, from a fundamentals answer. */
export function latestPeriod(f) {
  const all = [...(f?.quarterly || []), ...(f?.annual || [])].map((x) => String(x?.period || '')).filter((p) => /^\d{4}/.test(p));
  return all.sort().at(-1) || null;
}

/** Shares in the smallest purchase. Hong Kong companies each set their own, so without one on file it is unknown. */
const lotOf = (symbol, onFile) => onFile || (/\.HK$/i.test(symbol) ? null : lotSize(symbol));

/** Everything known about one stock in one record. */
export function factSheet(row, { peers, ranks, history, quote, period, today, lot: onFile }) {
  const v = valueEachWay(row, { peers, history });
  const lot = lotOf(row.symbol, onFile);
  const usd = num(quote?.usd);
  const s = strengths(ranks || {});
  return {
    asOf: row.priceAsOf || today,
    companyDataAsOf: row.fundamentalsAsOf || null,
    latestResults: period || null,
    name: row.name,
    market: row.market,
    region: row.region,
    sector: row.sector,
    industry: row.industry,
    currency: row.currency,
    price: row.price,
    priceUsd: usd,
    lot,
    smallestBuyUsd: usd && lot ? usd * lot : null,
    type: v?.type || null,
    methods: v?.methods || [],
    range: v?.range || null,
    agreement: v?.agreement || null,
    peak: Boolean(v?.peak),
    doubts: v?.doubts || [],
    requiredReturn: v?.requiredReturn ?? null,
    impliedReturn: v?.impliedReturn ?? null,
    impliedGrowth: v?.impliedGrowth ?? null,
    ranks: ranks || {},
    strong: s.strong,
    weak: s.weak,
    metrics: Object.fromEntries(METRICS.filter((k) => num(row[k]) != null).map((k) => [k, row[k]])),
    dataGrade: row.dataGrade || null,
    missing: row.missing || [],
    earningsCheck: row.earningsCheck || null,
    failed: failedChecks(row, { today })
  };
}

/** Fields a custom screen can use: every row metric, the ranks, and the gaps. */
export function screenValue(f, field) {
  if (field in f.ranks) return f.ranks[field];
  if (field === 'strongIn') return f.strong.length;
  const m = f.values?.methods.find((x) => `${x.key}Gap` === field);
  if (m) return m.gap;
  if (field === 'lowGap') return f.values?.range ? f.values.range.low / f.values.price - 1 : null;
  if (field === 'highGap') return f.values?.range ? f.values.range.high / f.values.price - 1 : null;
  return num(f.row[field]);
}

/**
 * Figures a review quotes against the data they should come from. A mismatch
 * of more than 5% (or 1 point on a fraction near zero) is a misreading or an
 * invention, and the review isn't saved until it is fixed.
 */
export function wrongFigures(figures, facts) {
  const out = [];
  for (const [k, said] of Object.entries(figures || {})) {
    const real = k === 'price' ? facts.price : facts.metrics[k];
    if (real == null) out.push({ figure: k, said, data: null, problem: 'not in the data' });
    else if (Math.abs(said - real) > Math.max(Math.abs(real) * 0.05, Math.abs(real) < 1 ? 0.01 : 0)) out.push({ figure: k, said, data: real, problem: 'differs from the data' });
  }
  return out;
}

export function createShortlist({ api, pf, store, today = () => new Date().toISOString().slice(0, 10) }) {
  const R = store.COLLECTIONS.research;
  const I = store.COLLECTIONS.insights;

  const records = async (kind) => (await pf.research()).filter((r) => r.kind === kind);
  const record = async (kind, symbol = '*') => (await records(kind)).find((r) => up(r.symbol) === up(symbol)) || null;
  async function save(kind, symbol, data) {
    // Read again first: the app or another session may have written meanwhile.
    pf.invalidate('research');
    const old = await record(kind, symbol);
    const item = { kind, symbol: up(symbol), data: { ...data, updatedAt: new Date().toISOString() } };
    const saved = old ? await store.update(R, old.id, item) : await store.create(R, item);
    pf.invalidate('research');
    return saved;
  }

  /* ------------------------------------------------------------ universe */

  /** Every stock row of the nightly screener. */
  async function universe() {
    const all = new Map();
    for (const scope of ['global', 'psx']) {
      let below;
      for (let page = 0; page < 20; page++) {
        const r = await api.screener({ scope, kind: 'stock', sort: '-marketCapUsd', limit: 5000, max_marketCapUsd: below });
        const rows = r?.rows || [];
        const before = all.size;
        for (const x of rows) all.set(up(x.symbol), x);
        // The backend may cap a page: go on from the smallest company seen.
        if (!rows.length || rows.length >= (r.total || 0) || all.size === before) break;
        below = rows.at(-1).marketCapUsd;
        if (!(below > 0)) break;
      }
    }
    if (!all.size) throw new Error('The screener has no rows; check get_jobs.');
    return [...all.values()];
  }

  async function entries() {
    return (await records('shortlist')).map((r) => ({ id: r.id, symbol: up(r.symbol), ...r.data }));
  }
  const queueItems = async () => (await record('review_queue'))?.data?.items || [];

  /* -------------------------------------------------------------- finding */

  async function find({ where = [], sort, limit = 60, everything = false } = {}) {
    const rows = await universe();
    const mine = await entries();
    const queued = (await queueItems()).map((q) => q.symbol);
    const recent = mine.filter((e) => e.status === 'listed' || (e.reviewedAt && daysBetween(e.reviewedAt, today()) < PASSED_DAYS)).map((e) => e.symbol);
    const state = (await record('finder'))?.data || {};
    const res = findStocks(rows, { today: today(), seen: state.seen || {}, exclude: everything ? [] : [...recent, ...queued] });
    if (!where.length) return res;
    const hits = [...res.facts.values()]
      .filter((f) =>
        where.every((w) => {
          const v = screenValue(f, w.field);
          return v != null && (w.min == null || v >= w.min) && (w.max == null || v <= w.max);
        })
      )
      .sort((a, b) => {
        if (!sort) return b.strong.length - a.strong.length;
        const d = sort.startsWith('-') ? -1 : 1;
        const k = sort.replace(/^-/, '');
        return d * ((screenValue(a, k) ?? -Infinity * d) - (screenValue(b, k) ?? -Infinity * d));
      });
    return { ...res, matched: hits.length, hits: hits.slice(0, limit) };
  }

  /** The weekly skim as text: list membership, then one line of figures each. */
  function skimText(res) {
    const line = (s) => skimLine(res.facts.get(s));
    return [
      `${res.passed} of ${res.checked} stocks pass the checks. ${res.names.size} are named by a list, ${res.rotation.length} are here on rotation (not looked at for longest).`,
      '',
      ...Object.entries(res.lists).map(([k, l]) => `${LISTS[k]}: ${l.join(', ')}`),
      '',
      SKIM_HEADER,
      ...[...res.names.keys()].map(line),
      '',
      'On rotation:',
      ...res.rotation.map(line)
    ].join('\n');
  }

  /* ---------------------------------------------------------------- queue */

  /** Add names (skipping ones already queued) and remove others. */
  async function editQueue({ add = [], remove = [], skimDone = false } = {}) {
    pf.invalidate('research');
    const drop = new Set(remove.map(up));
    let items = (await queueItems()).filter((q) => !drop.has(q.symbol));
    const added = [];
    for (const a of add) {
      const symbol = up(a.symbol);
      const source = SOURCES.includes(a.source) ? a.source : 'skim';
      const had = items.find((q) => q.symbol === symbol);
      if (had && SOURCES.indexOf(had.source) <= SOURCES.indexOf(source)) continue;
      items = items.filter((q) => q.symbol !== symbol);
      const fund = a.fund || had?.fund || FUNDS.some((f) => f.symbol === symbol);
      items.push({ symbol, source, reason: a.reason || '', addedAt: today(), ...(fund && { fund: true }) });
      added.push(symbol);
    }
    let seen;
    if (skimDone) {
      const res = await find();
      const old = (await record('finder'))?.data || {};
      seen = { ...(old.seen || {}) };
      for (const s of [...res.names.keys(), ...res.rotation, ...added]) seen[s] = today();
      await save('finder', '*', { seen, lastSkim: today(), passed: res.passed, checked: res.checked, failed: res.failed, lists: res.lists });
    }
    items.sort((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) || a.addedAt.localeCompare(b.addedAt));
    await save('review_queue', '*', { items });
    return { added, waiting: items.length, items };
  }

  /* -------------------------------------------------------------- one stock */

  async function quotesUsd(symbols, rows) {
    const q = await api.quotes(symbols).catch(() => ({}));
    const rate = (await api.rates().catch(() => null))?.rates?.PKR || null;
    return Object.fromEntries(
      symbols.map((s) => {
        const x = q[s];
        const ccy = up(x?.currency || 'USD');
        // Quotes come in USD except PSX, which stays in rupees.
        let usd = x?.price > 0 ? (ccy === 'PKR' ? (rate ? x.price / rate : null) : ccy === 'USD' ? x.price : null) : null;
        const row = rows.get(s);
        if (usd == null && row?.currency === 'USD') usd = row.price;
        return [s, { usd, currency: ccy }];
      })
    );
  }

  /** Fact sheets for several stocks. `deep` adds each one's own past P/E. */
  async function factsFor(symbols, { deep = true, rows, lots } = {}) {
    const all = rows || (await universe());
    const by = new Map(all.map((r) => [up(r.symbol), r]));
    const want = [...new Set(symbols.map(up))].filter((s) => by.has(s));
    if (!want.length) return new Map();
    const peers = buildPeers(all);
    const onFile = lots || Object.fromEntries((await entries()).map((e) => [e.symbol, e.lot]));
    const pass = all.filter((r) => !failedChecks(r, { today: today() }).length);
    const pool = [...new Set([...pass, ...want.map((s) => by.get(s))])];
    const ranks = familyRanks(pool);
    const [fund, hist, quotes] = await Promise.all([
      api.fundamentalsBatch(want).catch(() => ({})),
      deep ? api.historyBatch(want, '5y').catch(() => ({})) : {},
      quotesUsd(want, by)
    ]);
    return new Map(
      want.map((s) => {
        const f = fund?.[s];
        const history = hist?.[s]?.history?.length && f?.annual?.length ? { annual: f.annual, prices: hist[s].history } : null;
        return [s, factSheet(by.get(s), { peers, ranks: ranks.get(by.get(s).symbol), history, quote: quotes[s], period: latestPeriod(f), today: today(), lot: onFile[s] })];
      })
    );
  }

  /* --------------------------------------------------------------- reviews */

  /**
   * Save a review. `list: true` puts the stock on the shortlist; when its
   * pool (Pakistan or the rest of the world) is full, `replaces` names the one
   * in that pool that makes room.
   */
  async function saveReview(a) {
    const symbol = up(a.symbol);
    const before = (await entries()).find((e) => e.symbol === symbol);
    const lot = a.lot || before?.lot || null;
    if (/\.HK$/.test(symbol) && !lot) throw new Error('Hong Kong companies set their own lot size: give the shares per board lot in `lot`.');
    const facts = (await factsFor([symbol], { lots: { [symbol]: lot } })).get(symbol);
    if (!facts) throw new Error(`${symbol} is not in the screener, so its figures can't be checked.`);
    if (!(a.low > 0 && a.high > a.low)) throw new Error('Give a value range: low above zero and high above low, per share in the listing currency.');
    if (Object.keys(a.figures || {}).length < 5) throw new Error(`Quote at least 5 figures in \`figures\` so they can be checked. Names: price, ${METRICS.join(', ')}.`);
    const wrong = wrongFigures(a.figures, facts);
    if (wrong.length) throw new Error(`Not saved. These figures don't match the data; reread them and correct the review: ${JSON.stringify(wrong)}`);
    if (a.list && facts.failed.length) throw new Error(`${symbol} can't be on the shortlist: ${facts.failed.join('; ')}. Save it with list: false.`);
    if (facts.range && (a.high < facts.range.low || a.low > facts.range.high) && !a.rangeNote) {
      throw new Error(`Your range (${a.low} to ${a.high}) is wholly outside what the methods give (${facts.range.low.toPrecision(4)} to ${facts.range.high.toPrecision(4)}). Say why in rangeNote.`);
    }

    const all = await entries();
    const old = all.find((e) => e.symbol === symbol);
    const pool = poolOf(facts);
    const listed = all.filter((e) => e.status === 'listed' && e.symbol !== symbol && poolOf(e.facts) === pool);
    const out = a.replaces ? listed.find((e) => e.symbol === up(a.replaces)) : null;
    if (a.replaces && !out) throw new Error(`${up(a.replaces)} is not among the ${POOL[pool]}.`);
    if (a.list && listed.length >= PLACES[pool] && !out) throw new Error(`The ${PLACES[pool]} ${POOL[pool]} are full. Name the weakest one in \`replaces\`, or save with list: false.`);
    if (out && !a.replaceReason) throw new Error('Say in replaceReason why the new stock is better than the one it replaces.');

    const insight = {
      kind: 'stock-analysis',
      title: `${symbol}: review`,
      body: a.body,
      symbols: [symbol],
      author: 'Claude',
      meta: { summary: a.summary, verdict: null, confidence: a.confidence, dataAsOf: facts.asOf, savedAt: new Date().toISOString(), review: true }
    };
    let saved = null;
    if (old?.insightId) saved = await store.update(I, old.insightId, insight).catch(() => null);
    if (!saved) saved = await store.create(I, insight);

    const status = a.list ? 'listed' : 'passed';
    const note = `${old ? 'Reviewed again' : 'Reviewed'}: value ${a.low} to ${a.high} ${facts.currency}${a.whatChanged ? `. ${a.whatChanged}` : ''}`;
    await save('shortlist', symbol, {
      status,
      ...(lot && { lot }),
      low: a.low,
      high: a.high,
      rangeNote: a.rangeNote || null,
      summary: a.summary,
      strengths: a.strengths,
      risks: a.risks,
      wrongIf: a.wrongIf,
      confidence: a.confidence,
      insightId: saved.id,
      reviewedAt: today(),
      nextReview: a.nextReview || addDays(today(), REVIEW_DAYS),
      atReview: { price: facts.price, latestResults: facts.latestResults, epsRevision30d: facts.metrics.epsRevision30d ?? null },
      // A changed review needs a fresh second read.
      secondRead: null,
      facts,
      history: [...(old?.history || []), { at: today(), note }].slice(-20)
    });
    if (out) await drop(out.symbol, `Replaced by ${symbol}: ${a.replaceReason}`);
    await editQueue({ remove: [symbol] });
    return { symbol, status, insightId: saved.id, pool, onList: listed.length - (out ? 1 : 0) + (a.list ? 1 : 0), replaced: out?.symbol || null };
  }

  /** The record of a reviewed stock or fund, and which kind it is. */
  async function reviewed(symbol) {
    for (const [kind, list] of [['shortlist', entries], ['fund', funds.entries]]) {
      const e = (await list()).find((x) => x.symbol === up(symbol));
      if (e) return { kind, e };
    }
    throw new Error(`${up(symbol)} has no review.`);
  }

  async function drop(symbol, reason) {
    const { kind, e } = await reviewed(symbol);
    const { id, symbol: s, updatedAt, ...data } = e;
    await save(kind, s, { ...data, status: 'dropped', history: [...(data.history || []), { at: today(), note: reason }].slice(-20) });
    return { dropped: s };
  }

  /** The independent second read: agrees, or corrects the range or the risks. */
  async function secondRead({ symbol, result, note, low, high, addRisks = [] }) {
    const { kind, e } = await reviewed(symbol);
    const { id, symbol: s, updatedAt, ...data } = e;
    const next = { ...data, secondRead: { at: today(), result, note } };
    if (result === 'changed') {
      if (low != null || high != null) {
        next.low = low ?? data.low;
        next.high = high ?? data.high;
        if (!(next.high > next.low && (kind === 'fund' || next.low > 0))) throw new Error('The corrected range needs high above low, and for a stock low above zero.');
        if (kind === 'fund' && !(next.low > -0.2 && next.high < 0.5)) throw new Error('A fund’s range is its expected return a year as fractions, e.g. 0.03 to 0.09.');
      }
      next.risks = [...(data.risks || []), ...addRisks];
    }
    if (result === 'unsound') next.status = 'passed';
    next.history = [...(data.history || []), { at: today(), note: `Second read: ${result}. ${note}` }].slice(-20);
    await save(kind, s, next);
    if (result === 'unsound') await editQueue({ add: [{ symbol: s, source: 'event', fund: kind === 'fund', reason: `Second read found the review unsound: ${note}` }] });
    return { symbol: s, result, status: next.status };
  }

  /** Stocks first: there are more of them, and funds rest on fewer judgements. */
  const needSecondRead = async () => [...(await entries()), ...(await funds.entries())].filter((e) => e.status === 'listed' && !e.secondRead).map((e) => e.symbol);

  const funds = createFunds({ api, pf, store, today, records, save, editQueue, quotesUsd, wrongFigures });

  /* ------------------------------------------------------------------ plan */

  async function setPlan(list) {
    const data = {
      entries: list.map((p, i) => ({
        id: p.id || `${today()}-${i + 1}`,
        kind: PLAN_KINDS.includes(p.kind) ? p.kind : 'other',
        text: p.text,
        reason: p.reason,
        reviewOn: p.reviewOn,
        symbols: (p.symbols || []).map(up)
      }))
    };
    await save('plan', '*', data);
    return data;
  }

  /* --------------------------------------------------------------- nightly */

  /**
   * Refresh every listed stock's figures and queue what changed enough to
   * need another look. Plain code, every night after the screener.
   */
  async function refresh() {
    const rows = await universe();
    const all = await entries();
    const pos = await pf.positions({ currency: 'USD' });
    const by = new Map(rows.map((r) => [up(r.symbol), r]));
    const heldStocks = pos.holdings.map((h) => up(h.ticker)).filter((s) => by.has(s));
    const live = all.filter((e) => e.status === 'listed' || heldStocks.includes(e.symbol));
    const facts = await factsFor(live.map((e) => e.symbol), { rows });
    const add = [];
    const problems = [];
    for (const e of live) {
      const f = facts.get(e.symbol);
      if (!f) {
        problems.push(`${e.symbol} is no longer in the screener`);
        continue;
      }
      const why = changedSince(e, f, today());
      if (why.length) add.push({ symbol: e.symbol, source: why[0].source, reason: why.map((w) => w.text).join('; ') });
      if (e.status === 'listed' && f.failed.length) problems.push(`${e.symbol}: ${f.failed.join('; ')}`);
      const { id, symbol, updatedAt, ...data } = e;
      await save('shortlist', symbol, { ...data, facts: f });
    }
    for (const s of heldStocks) if (!all.some((e) => e.symbol === s)) add.push({ symbol: s, source: 'holding', reason: 'You own it and it has no review yet' });
    // A fund source that fails must not cost the stocks their refresh.
    try {
      add.push(...(await funds.refresh()));
    } catch (e) {
      problems.push(`funds not refreshed: ${e.message}`);
    }
    const queue = await editQueue({ add });
    const control = await recordControl(rows, all.filter((e) => e.status === 'listed'));
    return { refreshed: facts.size, queued: queue.added, waiting: queue.waiting, problems, control };
  }

  /** Once a week: what the shortlist and the old score would each hold. */
  async function recordControl(rows, listed) {
    const last = (await records('control')).map((r) => r.symbol).sort().at(-1);
    if (last && daysBetween(last, today()) < 7) return null;
    const scored = rows.filter((r) => num(r.score) != null && !failedChecks(r, { today: today() }).length).sort((a, b) => b.score - a.score);
    const top = (pool) => scored.filter((r) => poolOf(r) === pool).slice(0, PLACES[pool]).map((r) => up(r.symbol));
    const ours = (pool) => listed.filter((e) => poolOf(e.facts) === pool).map((e) => e.symbol);
    await save('control', today(), {
      world: ours('world'),
      pk: ours('pk'),
      oldWorld: top('world'),
      oldPk: top('pk'),
      funds: (await funds.entries()).filter((e) => e.status === 'listed').map((e) => e.symbol)
    });
    return today();
  }

  /* --------------------------------------------------------- when money comes */

  async function overview() {
    const all = await entries();
    const listed = all.filter((e) => e.status === 'listed').sort((a, b) => gapToMiddle(b) - gapToMiddle(a));
    const count = (pool) => listed.filter((e) => poolOf(e.facts) === pool).length;
    const fundList = (await funds.entries()).filter((e) => e.status === 'listed');
    return {
      places: { world: `${count('world')} of ${PLACES.world}`, pakistan: `${count('pk')} of ${PLACES.pk}`, funds: `${fundList.length} of ${PLACES.funds}` },
      funds: fundList,
      listed,
      passed: all.filter((e) => e.status === 'passed'),
      queue: await queueItems(),
      plan: (await record('plan'))?.data?.entries || [],
      finder: (await record('finder'))?.data || null
    };
  }

  /** Everything needed to decide what to do with new money, on one page. */
  async function decisionBrief({ amount = 0 } = {}) {
    const o = await overview();
    const pos = await pf.positions({ currency: 'USD' });
    const fundRows = await funds.compare().catch(() => null);
    const value = pos.holdings.reduce((s, h) => s + (h.marketValue || 0), 0);
    const after = value + amount;
    const warnings = [];
    const list = o.listed.map((e) => {
      const f = e.facts || {};
      const held = pos.holdings.find((h) => up(h.ticker) === e.symbol);
      const min = f.smallestBuyUsd;
      const notes = [];
      if (daysBetween(f.asOf || '2000-01-01', today()) > 5) notes.push(`price is from ${f.asOf || 'an unknown date'}`);
      if (e.nextReview < today()) notes.push(`review was due ${e.nextReview}`);
      if (e.atReview?.latestResults && f.latestResults > e.atReview.latestResults) notes.push('new results since the review');
      if (!e.secondRead) notes.push('no second read yet');
      if (f.failed?.length) notes.push(...f.failed);
      if (!f.lot) notes.push('lot size unknown, so the smallest purchase is too');
      const cost = min ? tradeCost({ symbol: e.symbol, currency: f.currency, value: Math.max(min, Math.min(after * 0.05, Math.max(amount, min))), shares: 1, side: 'buy', liquidity: liquidityUsd(f, pos.fxRate) }) : null;
      return {
        symbol: e.symbol,
        name: f.name,
        market: f.market,
        pool: poolOf(f),
        fundsToBeat: fundRows ? funds.toBeat(f.region, fundRows) : null,
        industry: f.industry,
        type: f.type,
        price: f.price,
        currency: f.currency,
        low: e.low,
        high: e.high,
        lowVsPrice: f.price ? e.low / f.price - 1 : null,
        highVsPrice: f.price ? e.high / f.price - 1 : null,
        confidence: e.confidence,
        strong: f.strong,
        impliedReturn: f.impliedReturn,
        requiredReturn: f.requiredReturn,
        methods: Object.fromEntries((f.methods || []).map((m) => [m.key, m.gap])),
        smallestBuyUsd: min,
        smallestBuyShare: min && after > 0 ? min / after : null,
        withinThisMoney: min != null && amount > 0 ? min <= amount : null,
        buyCostUsd: cost?.total ?? null,
        heldWeight: held && value > 0 ? held.marketValue / value : 0,
        summary: e.summary,
        risks: e.risks,
        reviewedAt: e.reviewedAt,
        insightId: e.insightId,
        notes
      };
    });
    const stale = list.filter((x) => x.notes.length).length;
    if (list.length < PLACES.world + PLACES.pk) warnings.push(`Places filled: ${o.places.world} for the rest of the world, ${o.places.pakistan} for Pakistan. While they fill, the best choice may not have been reviewed yet.`);
    if (!fundRows) warnings.push('The funds could not be compared; read get_fund_facts before deciding.');
    else if (fundRows.some((x) => !x.reviewed)) warnings.push(`Funds without a review yet: ${fundRows.filter((x) => !x.reviewed).map((x) => x.symbol).join(', ')}. Their figures are the model’s alone.`);
    if (stale) warnings.push(`${stale} shortlisted stocks have something to check first (see notes).`);
    const due = o.plan.filter((p) => p.reviewOn && p.reviewOn <= today());
    if (due.length) warnings.push(`Plan entries due for another look: ${due.map((p) => p.text).join('; ')}`);
    return {
      asOf: today(),
      amount,
      portfolioUsd: value,
      afterUsd: after,
      holdings: pos.holdings.map((h) => ({
        symbol: h.ticker,
        marketValueUsd: h.marketValue,
        weight: value > 0 ? h.marketValue / value : null,
        gainUsd: h.unrealized,
        currency: h.nativeCurrency,
        onShortlist: [...o.listed, ...o.funds].some((e) => e.symbol === up(h.ticker))
      })),
      funds: fundRows,
      shortlist: list,
      plan: o.plan,
      waitingForReview: o.queue.length,
      warnings
    };
  }

  /**
   * What a set of sales and purchases costs, and where it leaves the
   * portfolio. Amounts in USD; buys are cut to whole shares and lots.
   */
  async function priceMoves({ newMoney = 0, newMoneyPkr = 0, ...asked }) {
    const [sells, buys] = [asked.sells, asked.buys].map((l) => (l || []).map((x) => ({ ...x, symbol: fundSymbol(x.symbol) })));
    const pos = await pf.positions({ currency: 'USD' });
    const held = new Map(pos.holdings.map((h) => [up(h.ticker), h]));
    const symbols = [...new Set([...sells, ...buys].map((x) => up(x.symbol)))];
    const rows = new Map();
    await Promise.all(symbols.map(async (s) => rows.set(s, await api.screenerRow(s).catch(() => null))));
    const quotes = await quotesUsd(symbols, rows);
    const lots = Object.fromEntries((await entries()).map((e) => [e.symbol, e.lot]));
    const trades = [];
    const problems = [];
    const cash = { USD: newMoney, PKR: newMoneyPkr };
    const value = new Map([...held].map(([s, h]) => [s, h.marketValue || 0]));
    const one = (x, side) => {
      const symbol = up(x.symbol);
      const h = held.get(symbol);
      const px = quotes[symbol]?.usd ?? (h?.shares > 0 ? h.marketValue / h.shares : null);
      if (!(px > 0)) return problems.push(`${symbol}: no price`);
      const pkr = up(h?.nativeCurrency || quotes[symbol]?.currency) === 'PKR';
      const lot = lotOf(symbol, lots[symbol]);
      if (!lot) return problems.push(`${symbol}: its lot size isn't on file; look it up on the exchange's page and save it with the review`);
      let shares = side === 'sell' && x.all ? h?.shares || 0 : Math.floor((x.usd || 0) / px / lot + 1e-9) * lot;
      if (side === 'sell') {
        if (!h) return problems.push(`${symbol}: not held`);
        shares = Math.min(shares, h.shares);
      }
      if (!(shares > 0)) return problems.push(`${symbol}: $${Math.round(x.usd || 0)} is less than the smallest trade ($${Math.round(px * lot)})`);
      const v = shares * px;
      const row = rows.get(symbol);
      const cost = tradeCost({ symbol, currency: pkr ? 'PKR' : 'USD', value: v, shares, side, liquidity: liquidityUsd({ currency: row?.currency, metrics: { avgValueTraded20d: row?.avgValueTraded20d } }, pos.fxRate) });
      const pot = pkr ? 'PKR' : 'USD';
      cash[pot] += side === 'sell' ? v - cost.total : -(v + cost.total);
      value.set(symbol, (value.get(symbol) || 0) + (side === 'sell' ? -v : v));
      trades.push({
        side,
        symbol,
        shares,
        priceUsd: px,
        valueUsd: v,
        costUsd: cost.total,
        costShare: cost.total / v,
        // Tax isn't worked out: the rate on foreign gains is unconfirmed.
        gainRealisedUsd: side === 'sell' && h.shares > 0 ? (h.unrealized || 0) * (shares / h.shares) : undefined,
        paidIn: pot
      });
    };
    for (const s of sells) one(s, 'sell');
    for (const b of buys) one(b, 'buy');
    if (cash.USD < -1) problems.push(`Short of $${Math.round(-cash.USD)} in dollars`);
    if (cash.PKR < -1) problems.push(`Short of $${Math.round(-cash.PKR)} worth of rupees; convert dollars, which can't be turned back`);
    const total = [...value.values()].reduce((a, b) => a + b, 0) + Math.max(0, cash.USD) + Math.max(0, cash.PKR);
    const costs = trades.reduce((a, t) => a + t.costUsd, 0);
    const moved = trades.filter((t) => t.side === 'sell').reduce((a, t) => a + t.valueUsd, 0);
    // The cost of a switch is every sale plus buying the same amount back elsewhere.
    const bought = trades.filter((t) => t.side === 'buy').reduce((a, t) => a + t.valueUsd, 0);
    const now = Object.fromEntries([...held].map(([s, h]) => [s, h.marketValue || 0]).filter(([, v]) => v > 0));
    const then = Object.fromEntries([...value].filter(([, v]) => v > 1));
    const names = [...new Set([...Object.keys(now), ...Object.keys(then)])];
    const [hist, fx] = await Promise.all([api.historyBatch(names, '5y').catch(() => ({})), Promise.resolve(api.fxSeries?.()).catch(() => null)]);
    const points = Object.fromEntries(names.map((s) => [s, usdPoints(hist?.[s], fx)]));
    const switchCost = moved > 0 ? trades.reduce((a, t) => a + (t.side === 'sell' ? t.costUsd : t.costUsd * Math.min(1, moved / (bought || 1))), 0) : null;
    return {
      trades,
      costsUsd: costs,
      switchCostUsd: switchCost,
      switchCostShare: moved > 0 ? switchCost / moved : null,
      gainRealisedUsd: trades.reduce((a, t) => a + (t.gainRealisedUsd || 0), 0),
      leftUsd: cash.USD,
      leftPkrInUsd: cash.PKR,
      // Both over the same past months, so the difference is what spreading out would have done.
      pastRisk: riskOf(now, then, points),
      weightsAfter: Object.fromEntries([...value].filter(([, v]) => v > 1).sort((a, b) => b[1] - a[1]).map(([s, v]) => [s, v / total])),
      problems,
      taxNote: moved > 0 ? 'Tax on the gain is not included. PSX gains are taxed in Pakistan, and the treatment of foreign gains is unconfirmed: count it before calling a sale worthwhile.' : null
    };
  }

  return { funds, universe, entries, find, skimText, editQueue, queueItems, factsFor, saveReview, drop, secondRead, needSecondRead, setPlan, refresh, overview, decisionBrief, priceMoves };
}

/** Past ups and downs before and after a set of trades, on months both have. */
function riskOf(now, then, points) {
  const both = [...new Set([...Object.keys(now), ...Object.keys(then)])].filter((s) => new Set((points[s] || []).map((p) => p.date.slice(0, 7))).size >= 25);
  if (!both.length) return null;
  const start = both.map((s) => points[s][0].date).sort().at(-1);
  const cut = Object.fromEntries(both.map((s) => [s, points[s].filter((p) => p.date >= start)]));
  const before = pastRisk(now, cut);
  const after = pastRisk(then, cut);
  return before && after ? { months: after.months, before: { volatility: before.volatility, worstFall: before.worstFall }, after: { volatility: after.volatility, worstFall: after.worstFall }, leftOut: [...new Set([...before.left, ...after.left])] } : null;
}

/** Average daily trading in USD (PSX rows are in rupees). */
function liquidityUsd(f, pkrRate) {
  const v = num(f?.metrics?.avgValueTraded20d);
  return v == null ? null : f.currency === 'PKR' ? v / (pkrRate || 278) : v;
}

/** Middle of the range against the price: the default order of the list. */
export function gapToMiddle(e) {
  return e.facts?.price > 0 && e.low > 0 && e.high > 0 ? Math.sqrt(e.low * e.high) / e.facts.price - 1 : -Infinity;
}

/** Why a reviewed stock needs another look, or []. */
export function changedSince(e, f, today) {
  const out = [];
  const at = e.atReview || {};
  if (at.latestResults && f.latestResults && f.latestResults > at.latestResults) out.push({ source: 'event', text: `new results (${f.latestResults})` });
  if (at.price > 0 && f.price > 0 && Math.abs(f.price / at.price - 1) >= 0.15) out.push({ source: 'event', text: `price ${f.price > at.price ? 'up' : 'down'} ${Math.abs((f.price / at.price - 1) * 100).toFixed(0)}% since the review` });
  // Against the figure at the review, so one cut doesn't call for a review a week.
  const cut = f.metrics?.epsRevision30d;
  if (cut <= -0.1 && cut <= (at.epsRevision30d ?? 0) - 0.1) out.push({ source: 'event', text: `profit estimates cut ${Math.abs(cut * 100).toFixed(0)}% in 30 days` });
  if (f.failed?.length) out.push({ source: 'event', text: `no longer passes the checks: ${f.failed.join(', ')}` });
  // A stock looked at this week isn't sent back for the same thing.
  if (e.reviewedAt && daysBetween(e.reviewedAt, today) < 7) return [];
  if (e.nextReview && e.nextReview <= today) out.push({ source: 'due', text: 'three months since its last review' });
  return out;
}
