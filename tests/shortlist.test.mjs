import test from 'node:test';
import assert from 'node:assert/strict';
import { valueEachWay, buildPeers, companyType, excessReturn, twoStage, ownPastPE, forwardPE, METHOD_LABEL } from '../src/utils/models/valuations.js';
import { failedChecks, familyRanks, findStocks, skimLine, SKIM_HEADER, PAIRS, LISTS } from '../src/utils/models/finder.js';
import { createShortlist, wrongFigures, changedSince, latestPeriod } from '../mcp/lib/shortlist.js';
import { trackRecord, pastRisk, overlap, expectedFor, usdPoints } from '../mcp/lib/funds.js';
import { PLACES, FUNDS, groupsFor } from '../src/utils/models/places.js';
import { tradeCost } from '../mcp/paper/engine.mjs';
import { checkRuns, MAX_GAP } from '../mcp/automation/health.mjs';

const TODAY = '2026-12-24';
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} !== ${b}`);

/** A plausible US stock row; `i` spreads the figures. */
function row(i, over = {}) {
  const price = 100;
  return {
    symbol: `S${i}`, name: `Stock ${i}`, market: 'NMS', region: 'us', kind: 'stock', currency: 'USD', sector: ['Technology', 'Healthcare', 'Industrials', 'Energy'][i % 4], industry: `Industry ${i % 8}`,
    price, marketCap: 1e10 + i * 1e8, marketCapUsd: 1e10 + i * 1e8, peTTM: 10 + (i % 30), forwardPE: 9 + (i % 25), priceToBook: 1 + (i % 9), evToEbitda: 6 + (i % 15), fcfYield: 0.02 + (i % 7) / 100, dividendYield: 0.01, payoutRatio: 0.2,
    earningsYieldNormalised: 1 / (11 + (i % 30)), roe: 0.05 + (i % 40) / 100, roa: 0.02 + (i % 20) / 100, operatingMargin: 0.05 + (i % 35) / 100, earningsCv: 0.1 + (i % 5) / 10, debtToMarketCap: (i % 30) / 100, cashToMarketCap: 0.05, interestIncomeToRevenue: 0.01,
    revenueGrowth: (i % 23) / 100, earningsGrowth: (i % 31) / 100, analystGrowth: (i % 17) / 100, epsRevision30d: ((i % 11) - 5) / 100, epsRevision90d: ((i % 13) - 6) / 100, revisionBreadth: ((i % 9) - 4) / 4,
    return1y: ((i % 41) - 10) / 100, fromHigh52: -(i % 37) / 100, aboveSma200: i % 3 !== 0, avgValueTraded20d: 5e7, dataGrade: 'A', missing: [], priceAsOf: '2026-12-23', fundamentalsAsOf: '2026-11-30', score: (i % 100) / 100,
    valuation: { requiredReturn: 0.075, longRunGrowth: 0.035, dcfValue: 80 + (i % 60), impliedReturn: 0.07, impliedGrowth: 0.05 },
    ...over
  };
}
const universe = Array.from({ length: 300 }, (_, i) => row(i));

test('every valuation method is worked out apart, and never averaged', () => {
  const v = valueEachWay(universe[5], { peers: buildPeers(universe) });
  const keys = v.methods.map((m) => m.key);
  for (const k of ['dcf', 'noGrowth', 'midCycle', 'peerPE', 'peerForwardPE', 'peerEvEbitda', 'peerFcf', 'peerPB']) assert.ok(keys.includes(k), k);
  assert.equal(v.fairValue, undefined);
  for (const m of v.methods) {
    assert.ok(METHOD_LABEL[m.key]);
    close(m.gap, m.value / v.price - 1);
  }
  const dcf = v.methods.find((m) => m.key === 'dcf');
  assert.equal(dcf.value, universe[5].valuation.dcfValue, 'the app shows one DCF, the backend’s');
  assert.ok(dcf.bear <= dcf.value && dcf.value <= dcf.bull && dcf.perPoint < 0);
  const main = v.methods.filter((m) => m.main).map((m) => m.value);
  assert.ok(v.range.low >= Math.min(...main) && v.range.high <= Math.max(...main));
});

test('EV/EBITDA value takes net debt off the business value', () => {
  const peers = () => ({ evEbitda: { value: 10, n: 9, level: 'industry' } });
  // Cap 100, debt 30, cash 10: EV 120 at 12x, so EBITDA 10; at 10x EV 100, less net debt 20 = 80.
  const v = valueEachWay(row(1, { evToEbitda: 12, debtToMarketCap: 0.3, cashToMarketCap: 0.1 }), { peers });
  close(v.methods.find((m) => m.key === 'peerEvEbitda').value, 80);
});

test('the methods follow the kind of company', () => {
  assert.equal(companyType(row(1, { sector: 'Financial Services' })), 'financial');
  assert.equal(companyType(row(1, { sector: 'Energy' })), 'commodity');
  assert.equal(companyType(row(1, { peTTM: null, earningsYieldNormalised: null })), 'lossMaking');
  assert.equal(companyType(row(1, { sector: 'Technology', industry: 'Software', earningsCv: 0.8 })), 'cyclical');
  const bank = valueEachWay(row(1, { sector: 'Financial Services' }), { peers: buildPeers(universe) });
  assert.ok(bank.methods.some((m) => m.key === 'excessReturn' && m.main));
  assert.ok(!bank.methods.some((m) => ['dcf', 'peerEvEbitda', 'peerFcf'].includes(m.key)));
});

test('excess return: earning exactly the required return is worth book value', () => {
  close(excessReturn({ bvps: 50, roe: 0.1, r: 0.1, gT: 0.03, payout: 0.4 }), 50);
  assert.ok(excessReturn({ bvps: 50, roe: 0.2, r: 0.1, gT: 0.03, payout: 0.4 }) > 50);
  assert.ok(excessReturn({ bvps: 50, roe: 0.05, r: 0.1, gT: 0.03, payout: 0.4 }) < 50);
});

test('two-stage DCF with growth at the long-run rate equals the growing perpetuity', () => {
  // Payout 1 - 0.03/0.12 = 0.75; first dividend 10 x 1.03 x 0.75 at 10% - 3%.
  close(twoStage(10, 0.03, 0.03, 0.1, 0.12), (10 * 1.03 * 0.75) / 0.07, 1e-6);
});

test('a dividend paid from peak profit is cut to a normal year', () => {
  const base = { payoutRatio: 0.6, dividendYield: 0.06, peTTM: 10 };
  const normal = valueEachWay(row(1, { ...base, earningsYieldNormalised: 0.1 }), {});
  const peak = valueEachWay(row(1, { ...base, earningsYieldNormalised: 0.05 }), {});
  const d = (v) => v.methods.find((m) => m.key === 'dividends').value;
  close(d(peak), d(normal) / 2, 1e-6);
  assert.equal(peak.peak, true);
});

test('own past P/E uses the price at each year end', () => {
  const prices = ['2022', '2023', '2024', '2025', '2026'].map((y, i) => ({ date: `${y}-12-30`, price: 50 + 10 * i }));
  const annual = ['2022', '2023', '2024', '2025'].map((y) => ({ period: `${y}-12-31`, netIncome: 100 }));
  // Cap 900 at 90 today, so 500, 600, 700, 800 then: P/E 5 to 8.
  const pe = ownPastPE({ marketCap: 900 }, { annual, prices });
  assert.equal(pe.n, 4);
  close(pe.low, 5);
  close(pe.high, 8);
  close(pe.median, 6.5);
  assert.equal(ownPastPE({ marketCap: 900 }, { annual: annual.slice(0, 2), prices }), null);
});

test('a forward P/E from before a share split is left out, a recovery is kept', () => {
  const split = row(1, { peTTM: 34, forwardPE: 8.2, analystGrowth: null, earningsYieldNormalised: 0.025 });
  assert.equal(forwardPE(split), null);
  const v = valueEachWay(split, { peers: buildPeers(universe) });
  assert.ok(!v.methods.some((m) => m.key === 'peerForwardPE') && v.doubts.length === 1);
  assert.equal(forwardPE(row(1, { peTTM: 30, forwardPE: 6, earningsYieldNormalised: 0.08 })), 6);
  assert.equal(forwardPE(row(1, { peTTM: 380, forwardPE: 19 })), 19);
  assert.equal(forwardPE(row(1, { peTTM: 20, forwardPE: 15 })), 15);
});

test('checks are pass or fail and say why', () => {
  assert.deepEqual(failedChecks(row(1), { today: TODAY }), []);
  assert.deepEqual(failedChecks(row(1, { debtToMarketCap: 0.4 }), { today: TODAY }), ['too much debt for Shariah']);
  assert.deepEqual(failedChecks(row(1, { industry: 'Beverages - Wineries & Distilleries' }), { today: TODAY }), ['business not allowed']);
  assert.deepEqual(failedChecks(row(1, { dataGrade: 'C' }), { today: TODAY }), ['data incomplete']);
  assert.deepEqual(failedChecks(row(1, { priceAsOf: '2026-12-01' }), { today: TODAY }), ['price out of date']);
  assert.deepEqual(failedChecks(row(1, { region: 'pk', isShariah: false, avgValueTraded20d: 1e6 }), { today: TODAY }), ['not on the PSX Shariah list', 'too thinly traded']);
  // Holdings and funds: a missing interest figure isn't a failure, unknown ratios are.
  assert.deepEqual(failedChecks(row(1, { interestIncomeToRevenue: null }), { today: TODAY }), []);
  assert.deepEqual(failedChecks(row(1, { debtToMarketCap: null }), { today: TODAY }), ['Shariah ratios unknown']);
});

test('related figures count once: a family is one percentile', () => {
  const ranks = familyRanks(universe);
  const all = universe.map((r) => ranks.get(r.symbol));
  for (const k of ['value', 'quality', 'growth', 'estimates', 'momentum']) {
    const v = all.map((x) => x[k]).sort((a, b) => a - b);
    assert.ok(v[0] >= 0 && v.at(-1) <= 1);
    // Ranked again after averaging, so the top third is a third in each.
    const top = v.filter((x) => x >= 2 / 3).length / v.length;
    assert.ok(top > 0.28 && top < 0.4, `${k} ${top}`);
  }
});

test('all-rounders are good in most families and bad in none, without leading any', () => {
  const steady = row(900, { symbol: 'STEADY', sector: 'Utilities', industry: 'Water', peTTM: 13, forwardPE: 12, priceToBook: 2, evToEbitda: 8, fcfYield: 0.07, earningsYieldNormalised: 1 / 13, roe: 0.36, roa: 0.17, operatingMargin: 0.31, earningsCv: 0.1, debtToMarketCap: 0.04, revenueGrowth: 0.17, earningsGrowth: 0.24, analystGrowth: 0.13, epsRevision30d: 0.03, epsRevision90d: 0.04, revisionBreadth: 0.75, return1y: 0.22, fromHigh52: -0.05, aboveSma200: true });
  const r = findStocks([...universe, steady], { today: TODAY });
  assert.ok(r.lists.allRounder.includes('STEADY'));
  for (const s of r.lists.allRounder) {
    const f = r.facts.get(s);
    assert.ok(f.strong.length >= 3 && f.weak.length === 0);
  }
});

test('pair lists: strong in both, weak elsewhere allowed and shown', () => {
  // Cheap and excellent, but shrinking and out of favour.
  const odd = { sector: 'Utilities', industry: 'Water', peTTM: 10, forwardPE: 9, priceToBook: 1, evToEbitda: 6, fcfYield: 0.08, earningsYieldNormalised: 0.1, roe: 0.44, roa: 0.21, operatingMargin: 0.39, earningsCv: 0.1, debtToMarketCap: 0, revenueGrowth: -0.05, earningsGrowth: -0.05, analystGrowth: -0.02, epsRevision30d: 0, epsRevision90d: 0, revisionBreadth: 0, return1y: -0.2, fromHigh52: -0.4, aboveSma200: false };
  const r = findStocks([...universe, row(901, { ...odd, symbol: 'ODD' }), row(902, { ...odd, symbol: 'PEAK', earningsYieldNormalised: 0.07 })], { today: TODAY });
  assert.ok(r.lists.qualityValue.includes('ODD'));
  assert.ok(!r.lists.allRounder.includes('ODD'));
  assert.match(skimLine(r.facts.get('ODD')), /weak: growth, momentum/);
  assert.ok(r.facts.get('PEAK').values.peak && !r.lists.qualityValue.includes('PEAK'), 'peak profit only looks cheap');
  for (const [key, sides] of Object.entries(PAIRS)) {
    assert.ok(LISTS[key] && r.lists[key].length <= 15);
    for (const s of r.lists[key]) {
      const f = r.facts.get(s);
      for (const names of sides) assert.ok(names.some((k) => f.ranks[k] >= 2 / 3), `${key} ${s}`);
      assert.ok(!(f.strong.length >= 3 && f.strong.length * 2 > f.known && !f.weak.length), `${s} belongs on the all-rounder list`);
    }
  }
});

test('no sector fills a list, and the old score plays no part', () => {
  const energy = Array.from({ length: 60 }, (_, i) => row(1000 + i, { sector: 'Energy', valuation: { requiredReturn: 0.075, longRunGrowth: 0.035, dcfValue: 500 }, earningsCv: 0.1, earningsYieldNormalised: 0.2, peTTM: 5 }));
  const r = findStocks([...universe, ...energy], { today: TODAY });
  assert.ok(r.lists.dcf.filter((s) => r.facts.get(s).row.sector === 'Energy').length <= 6);
  const flipped = [...universe, ...energy].map((x) => ({ ...x, score: 1 - x.score }));
  assert.deepEqual(findStocks(flipped, { today: TODAY }).lists, r.lists);
});

test('rotation shows names not looked at for longest, and leaves out excluded ones', () => {
  const first = findStocks(universe, { today: TODAY });
  const seen = Object.fromEntries(first.rotation.map((s) => [s, TODAY]));
  const second = findStocks(universe, { today: TODAY, seen });
  assert.equal(second.rotation.filter((s) => seen[s]).length, 0);
  const ex = findStocks(universe, { today: TODAY, exclude: first.lists.quality });
  assert.equal(ex.lists.quality.filter((s) => first.lists.quality.includes(s)).length, 0);
  assert.equal(skimLine(first.facts.get('S1')).split(' | ').length, SKIM_HEADER.split(' | ').length);
});

/* ------------------------------------------------------- the records */

const est = (low, base, high) => ({ low: { usd: low }, base: { usd: base }, high: { usd: high } });
const MODEL = {
  assumptions: { inflation: { USD: 0.025 } },
  markets: [{ key: 'europe', name: 'Europe', expected: est(0.05, 0.085, 0.095) }],
  funds: [
    { symbol: 'ISWD', pe: 22, expenseRatio: 0.003, expected: est(0.03, 0.07, 0.09) },
    { symbol: 'MZNPETF', expenseRatio: 0.005, expected: est(0.03, 0.1, 0.12) },
    { symbol: 'SPTE', pe: 25, expenseRatio: 0.0055, expected: est(0.02, 0.05, 0.06) },
    { symbol: 'RMAU.L', assetClass: 'gold', expected: est(0, 0.03, 0.05) }
  ]
};
function setup({ holdings = [], rows = universe, research = [], quotes, fundamentals = {}, histories = {}, compositions = {} } = {}) {
  let today = TODAY;
  let id = 0;
  const db = { r: research.map((x) => ({ id: `r${++id}`, ...x })), i: [] };
  const store = {
    COLLECTIONS: { research: 'r', insights: 'i' },
    create: async (c, item) => (db[c].push({ id: `${c}${++id}`, ...structuredClone(item) }), db[c].at(-1)),
    update: async (c, rid, item) => {
      const k = db[c].findIndex((x) => x.id === rid);
      if (k < 0) throw new Error('missing');
      db[c][k] = { ...structuredClone(item), id: rid };
      return db[c][k];
    }
  };
  const pf = { research: async () => db.r, invalidate() {}, positions: async () => ({ holdings, fxRate: 280 }) };
  const calls = [];
  const api = {
    // Caps a page at 120 rows, as the backend may.
    screener: async (p) => {
      calls.push(p);
      const all = rows.filter((x) => (p.scope === 'psx') === (x.region === 'pk') && !(x.marketCapUsd > (p.max_marketCapUsd ?? Infinity))).sort((a, b) => b.marketCapUsd - a.marketCapUsd);
      return { total: all.length, rows: all.slice(0, 120) };
    },
    screenerRow: async (s) => rows.find((x) => x.symbol === s) || null,
    quotes: async (list) => Object.fromEntries(list.map((s) => [s, quotes?.[s] || { price: 100, currency: 'USD' }])),
    rates: async () => ({ rates: { PKR: 280 } }),
    fundamentalsBatch: async (list) => Object.fromEntries(list.map((s) => [s, fundamentals[s] || { quarterly: [{ period: '2026-09-30' }], annual: [] }])),
    historyBatch: async (list) => Object.fromEntries(list.filter((s) => histories[s]).map((s) => [s, histories[s]])),
    holdingsBatch: async (list) => Object.fromEntries(list.filter((s) => compositions[s]).map((s) => [s, compositions[s]])),
    fxSeries: async () => ({ '2020-01-01': 200, '2026-06-01': 280 }),
    expectedReturns: async () => MODEL
  };
  return { sl: createShortlist({ api, pf, store, today: () => today }), db, calls, setToday: (d) => (today = d), fundamentals };
}
const review = (symbol, over = {}) => {
  const r = universe.find((x) => x.symbol === symbol) || row(0);
  return { symbol, list: true, low: 90, high: 130, summary: 'A steady business.', strengths: ['a'], risks: ['b', 'c'], wrongIf: ['d'], confidence: 'medium', figures: { price: 100, peTTM: r.peTTM, roe: r.roe, forwardPE: r.forwardPE, fcfYield: r.fcfYield }, body: 'x', rangeNote: 'test', ...over };
};
const get = (db, kind, symbol = '*') => db.r.find((x) => x.kind === kind && x.symbol === symbol)?.data;

test('the whole screener is read even when the backend caps a page', async () => {
  const { sl, calls } = setup();
  assert.equal((await sl.universe()).length, 300);
  assert.ok(calls.length >= 3);
});

test('a review with an invented figure is refused, a correct one is saved without a verdict', async () => {
  const { sl, db } = setup();
  await assert.rejects(sl.saveReview(review('S7', { figures: { ...review('S7').figures, roe: 0.9 } })), /don't match the data/);
  await assert.rejects(sl.saveReview(review('S7', { figures: { price: 100 } })), /at least 5/);
  await assert.rejects(sl.saveReview(review('S7', { low: 5, high: 6, rangeNote: undefined })), /wholly outside/);
  assert.equal(db.i.length, 0);
  const r = await sl.saveReview(review('S7'));
  assert.equal(r.status, 'listed');
  const e = get(db, 'shortlist', 'S7');
  assert.equal(e.nextReview, '2027-03-25');
  assert.ok(e.facts.methods.length >= 6);
  assert.equal(db.i[0].meta.verdict, null);
  // Reviewing again revises the same insight and asks for a new second read.
  await sl.secondRead({ symbol: 'S7', result: 'agrees', note: 'The strongest case against is price.' });
  await sl.saveReview(review('S7', { high: 140, whatChanged: 'Results' }));
  assert.equal(db.i.length, 1);
  assert.equal(get(db, 'shortlist', 'S7').secondRead, null);
  assert.equal(get(db, 'shortlist', 'S7').history.length, 3);
});

test('a stock that fails the Shariah checks can be reviewed but not listed', async () => {
  const bad = row(500, { symbol: 'DEBT', debtToMarketCap: 0.5 });
  const { sl } = setup({ rows: [...universe, bad] });
  const a = review('DEBT', { figures: { price: 100, peTTM: bad.peTTM, roe: bad.roe, forwardPE: bad.forwardPE, fcfYield: bad.fcfYield } });
  await assert.rejects(sl.saveReview(a), /can't be on the shortlist/);
  assert.equal((await sl.saveReview({ ...a, list: false })).status, 'passed');
});

test('a full list makes room only by naming the weakest', async () => {
  const ok = universe.filter((r) => !failedChecks(r, { today: TODAY }).length);
  const research = ok.slice(0, PLACES.world).map((r) => ({ kind: 'shortlist', symbol: r.symbol, data: { status: 'listed', low: 90, high: 120, risks: [], facts: { region: 'us' } } }));
  const { sl, db } = setup({ research });
  const next = ok[PLACES.world].symbol;
  await assert.rejects(sl.saveReview(review(next)), /full/);
  await assert.rejects(sl.saveReview(review(next, { replaces: ok[0].symbol })), /replaceReason/);
  const r = await sl.saveReview(review(next, { replaces: ok[0].symbol, replaceReason: 'Better in every way' }));
  assert.equal(r.onList, PLACES.world);
  assert.equal(get(db, 'shortlist', ok[0].symbol).status, 'dropped');
});

test('the queue keeps what the user asked for first and never doubles a name', async () => {
  const { sl } = setup();
  await sl.editQueue({ add: [{ symbol: 'S1', source: 'skim', reason: 'r' }, { symbol: 'S2', source: 'event', reason: 'r' }] });
  await sl.editQueue({ add: [{ symbol: 's1', source: 'user', reason: 'asked' }, { symbol: 'S2', source: 'skim', reason: 'r' }] });
  assert.deepEqual((await sl.queueItems()).map((q) => [q.symbol, q.source]), [['S1', 'user'], ['S2', 'event']]);
});

test('finishing a skim moves the rotation on and leaves out queued names', async () => {
  const { sl, db } = setup();
  const before = await sl.find();
  const pick = before.lists.quality[0];
  await sl.editQueue({ add: [{ symbol: pick, source: 'skim', reason: 'quality' }], skimDone: true });
  const after = await sl.find();
  assert.ok(!after.names.has(pick));
  assert.equal(after.rotation.filter((s) => before.rotation.includes(s)).length, 0);
  assert.equal(get(db, 'finder').lastSkim, TODAY);
});

test('a screen on several figures at once', async () => {
  const { sl } = setup();
  const r = await sl.find({ where: [{ field: 'quality', min: 0.6 }, { field: 'peTTM', max: 20 }, { field: 'dcfGap', min: 0 }], sort: '-quality' });
  assert.ok(r.hits.length > 0);
  for (const f of r.hits) assert.ok(f.ranks.quality >= 0.6 && f.row.peTTM <= 20);
  assert.ok(r.hits.every((f, i) => !i || r.hits[i - 1].ranks.quality >= f.ranks.quality));
});

test('nightly: new results, large moves and due dates queue a review; holdings get one too', async () => {
  const fundamentals = {};
  const { sl, db, setToday } = setup({ holdings: [{ ticker: 'S9', marketValue: 500 }, { ticker: 'ISWD', marketValue: 900 }], fundamentals });
  await sl.saveReview(review('S7'));
  let r = await sl.refresh();
  assert.deepEqual(r.queued, ['S9', ...FUNDS.map((f) => f.symbol)], 'an unreviewed holding, and every fund candidate');
  assert.ok(get(db, 'review_queue').items.filter((q) => q.fund).every((q) => q.source === 'fund'));
  assert.equal(r.control, TODAY);
  assert.equal(get(db, 'control', TODAY).oldWorld.length, PLACES.world);
  assert.deepEqual(get(db, 'control', TODAY).world, ['S7']);
  fundamentals.S7 = { quarterly: [{ period: '2026-12-31' }] };
  setToday('2027-01-01');
  universe.forEach((x) => (x.priceAsOf = '2026-12-31'));
  r = await sl.refresh();
  universe.forEach((x) => (x.priceAsOf = '2026-12-23'));
  assert.deepEqual(r.queued, ['S7']);
  assert.match(get(db, 'review_queue').items.find((q) => q.symbol === 'S7').reason, /new results/);
});

test('changedSince', () => {
  const e = { atReview: { price: 100, latestResults: '2026-09-30', epsRevision30d: -0.12 }, reviewedAt: '2026-10-01', nextReview: '2026-12-31' };
  const f = { price: 100, latestResults: '2026-09-30', metrics: {}, failed: [] };
  assert.deepEqual(changedSince(e, f, TODAY), []);
  assert.equal(changedSince(e, { ...f, price: 80 }, TODAY).length, 1);
  assert.equal(changedSince(e, { ...f, price: 80 }, '2026-10-05').length, 0, 'not in the week after a review');
  assert.equal(changedSince(e, { ...f, metrics: { epsRevision30d: -0.13 } }, TODAY).length, 0, 'the same cut as at the review');
  assert.equal(changedSince(e, { ...f, metrics: { epsRevision30d: -0.3 } }, TODAY).length, 1);
  assert.equal(changedSince(e, f, '2027-01-01')[0].source, 'due');
});

test('the second read can correct or remove a review', async () => {
  const { sl, db } = setup();
  await sl.saveReview(review('S7'));
  assert.deepEqual(await sl.needSecondRead(), ['S7']);
  await sl.secondRead({ symbol: 'S7', result: 'changed', note: 'Growth is lower', high: 110, addRisks: ['one customer'] });
  assert.equal(get(db, 'shortlist', 'S7').high, 110);
  assert.ok(get(db, 'shortlist', 'S7').risks.includes('one customer'));
  assert.deepEqual(await sl.needSecondRead(), []);
  await sl.secondRead({ symbol: 'S7', result: 'unsound', note: 'Profit was a one-off' });
  assert.equal(get(db, 'shortlist', 'S7').status, 'passed');
  assert.equal((await sl.queueItems())[0].symbol, 'S7');
});

test('the decision brief shows the smallest buy, the share it would be, and what to check', async () => {
  const jp = row(700, { symbol: '7000.T', region: 'jp', currency: 'JPY', price: 2000, earningsYieldNormalised: 0.05 });
  const { sl } = setup({ rows: [...universe, jp], holdings: [{ ticker: 'ISWD', marketValue: 6000, shares: 100, unrealized: 100, nativeCurrency: 'USD' }], quotes: { '7000.T': { price: 13, currency: 'USD' } } });
  await sl.saveReview(review('7000.T', { low: 1500, high: 3000, figures: { price: 2000, peTTM: jp.peTTM, roe: jp.roe, forwardPE: jp.forwardPE, fcfYield: jp.fcfYield } }));
  await sl.setPlan([{ kind: 'save up', text: 'Save for 100 shares of 7000.T', reason: 'one lot', reviewOn: '2026-12-01', symbols: ['7000.T'] }]);
  const b = await sl.decisionBrief({ amount: 500 });
  const s = b.shortlist[0];
  assert.equal(s.smallestBuyUsd, 1300);
  close(s.smallestBuyShare, 1300 / 6500);
  assert.equal(s.withinThisMoney, false);
  assert.ok(s.notes.includes('no second read yet'));
  assert.ok(b.warnings.some((w) => w.includes('Save for 100 shares')));
  assert.ok(b.warnings.some((w) => w.includes('1 of 40') && w.includes('0 of 12')));
});

test('price_moves: lots, costs, realised gains, and rupees that stay rupees', async () => {
  const holdings = [
    { ticker: 'S1', marketValue: 2000, shares: 20, unrealized: 400, nativeCurrency: 'USD' },
    { ticker: 'PK', marketValue: 1000, shares: 1000, unrealized: 0, nativeCurrency: 'PKR' }
  ];
  const { sl } = setup({ holdings, quotes: { PK: { price: 280, currency: 'PKR' }, '7000.T': { price: 13, currency: 'USD' } } });
  let r = await sl.priceMoves({ sells: [{ symbol: 'S1', usd: 1000 }], buys: [{ symbol: '7000.T', usd: 1400 }], newMoney: 500 });
  assert.equal(r.trades[0].shares, 10);
  close(r.trades[0].gainRealisedUsd, 200);
  assert.equal(r.trades[1].shares, 100);
  assert.equal(r.problems.length, 0);
  close(r.leftUsd, 1000 + 500 - 1300 - r.costsUsd);
  assert.ok(r.switchCostShare > 0 && r.switchCostShare < 0.01);
  assert.ok(r.taxNote);
  close(Object.values(r.weightsAfter).reduce((a, b) => a + b, 0), (3000 + 500 - r.costsUsd - r.leftUsd) / (3500 - r.costsUsd), 1e-6);
  r = await sl.priceMoves({ sells: [{ symbol: 'PK', all: true }], buys: [{ symbol: 'S1', usd: 900 }] });
  assert.ok(r.problems.some((p) => p.includes('Short of') && p.includes('dollars')), 'a PSX sale cannot pay for a dollar purchase');
  r = await sl.priceMoves({ buys: [{ symbol: '7000.T', usd: 500 }], newMoney: 500 });
  assert.match(r.problems[0], /smallest trade/);
});

test('wrongFigures allows rounding, not invention', () => {
  const facts = { price: 100, metrics: { peTTM: 20.05, roe: 0.443, epsRevision90d: 0.002 } };
  assert.deepEqual(wrongFigures({ price: 100, peTTM: 20, roe: 0.44, epsRevision90d: 0 }, facts), []);
  assert.equal(wrongFigures({ peTTM: 24, evToEbitda: 5 }, facts).length, 2);
  assert.equal(latestPeriod({ quarterly: [{ period: '2026-06-30' }, { period: '2026-09-30' }], annual: [{ period: '2025' }] }), '2026-09-30');
});

/* ------------------------------------------- Pakistan's places and funds */

const pkRow = (i, over = {}) => row(i, { symbol: `P${i}`, region: 'pk', market: 'PSX', currency: 'PKR', isShariah: true, avgValueTraded20d: 5e7, marketCap: 1e10, marketCapUsd: 4e7 + i, ...over });

test('Pakistan and the rest of the world fill their places apart', async () => {
  const pk = Array.from({ length: 13 }, (_, i) => pkRow(i));
  const listed = (r) => ({ kind: 'shortlist', symbol: r.symbol, data: { status: 'listed', low: 90, high: 120, risks: [], facts: { region: r.region } } });
  const { sl, db } = setup({ rows: [...universe, ...pk], research: [...universe.slice(0, 3), ...pk.slice(0, PLACES.pk)].map(listed) });
  const a = review('P12', { figures: { price: 100, peTTM: pk[12].peTTM, roe: pk[12].roe, forwardPE: pk[12].forwardPE, fcfYield: pk[12].fcfYield } });
  await assert.rejects(sl.saveReview(a), /12 places for Pakistani stocks are full/);
  await assert.rejects(sl.saveReview({ ...a, replaces: 'S1', replaceReason: 'x' }), /not among the places for Pakistani stocks/);
  assert.equal((await sl.saveReview({ ...a, replaces: 'P0', replaceReason: 'Stronger' })).onList, PLACES.pk);
  const w = await sl.saveReview(review('S7'));
  assert.equal(w.onList, 4, 'a full Pakistani set leaves room for the rest of the world');
  assert.deepEqual((await sl.overview()).places, { world: '4 of 40', pakistan: '12 of 12', funds: '0 of 10' });
  await sl.refresh();
  const c = get(db, 'control', TODAY);
  assert.equal(c.pk.length, 12);
  assert.ok(c.oldPk.every((s) => s.startsWith('P')) && c.oldWorld.every((s) => s.startsWith('S')));
});

test('a Hong Kong review needs its lot size, and the smallest purchase follows it', async () => {
  const hk = row(3, { symbol: '0941.HK', region: 'hk', currency: 'HKD' });
  const { sl } = setup({ rows: [...universe, hk], quotes: { '0941.HK': { price: 10, currency: 'USD' } } });
  assert.equal((await sl.factsFor(['0941.HK'])).get('0941.HK').smallestBuyUsd, null);
  assert.match((await sl.priceMoves({ buys: [{ symbol: '0941.HK', usd: 6000 }], newMoney: 6000 })).problems[0], /lot size/);
  const a = review('0941.HK', { figures: { price: 100, peTTM: hk.peTTM, roe: hk.roe, forwardPE: hk.forwardPE, fcfYield: hk.fcfYield } });
  await assert.rejects(sl.saveReview(a), /lot/);
  await sl.saveReview({ ...a, lot: 500 });
  await sl.refresh();
  assert.equal((await sl.overview()).listed[0].facts.smallestBuyUsd, 5000, 'the lot survives the nightly refresh');
  assert.equal((await sl.priceMoves({ buys: [{ symbol: '0941.HK', usd: 6000 }], newMoney: 6000 })).trades[0].shares, 500);
});

/** Monthly closes: `f(i)` for month i of 60. */
const monthly = (f, currency = 'USD') => ({ currency, history: Array.from({ length: 61 }, (_, i) => ({ date: new Date(Date.UTC(2021, 11 + i, 23)).toISOString().slice(0, 10), price: f(i) })) });
const fundData = {
  ISWD: { valuation: { peTTM: 22, dividendYield: 0.01 }, fund: { expenseRatio: 0.003 }, profile: { isShariah: true } },
  SPUS: { valuation: { peTTM: 25, dividendYield: 0.006 }, fund: { expenseRatio: 0.0045 }, profile: { isShariah: true } },
  'RMAU.L': { fund: { expenseRatio: 0.0022 }, profile: { isShariah: true } }
};
const fundReview = (symbol, over = {}) => ({ symbol, list: true, low: 0.03, high: 0.08, summary: 'Broad', versus: 'Cheaper than IGDA', shariah: 'MSCI Islamic index', strengths: ['a'], risks: ['b', 'c'], wrongIf: ['d'], confidence: 'medium', figures: { price: 100, expenseRatio: 0.003, pe: 22, expectedReturn: 0.07 }, body: 'x', ...over });

test('a fund review is checked against the data and compared with the others', async () => {
  const { sl, db } = setup({ fundamentals: fundData });
  await assert.rejects(sl.funds.saveReview(fundReview('ISWD', { figures: { price: 100, expenseRatio: 0.03, pe: 22, expectedReturn: 0.07 } })), /don't match/);
  await assert.rejects(sl.funds.saveReview(fundReview('ISWD', { low: 3, high: 8 })), /fractions/);
  await assert.rejects(sl.funds.saveReview(fundReview('XYZ')), /which market/);
  await assert.rejects(sl.funds.saveReview(fundReview('RMAU.L', { group: 'other', figures: { price: 100, expenseRatio: 0.0022, expectedReturn: 0.03, dividendTax: 0 } })), /don't match|gold/);
  const r = await sl.funds.saveReview(fundReview('ISWD'));
  assert.deepEqual([r.status, r.fundsListed], ['listed', 1]);
  assert.equal(get(db, 'fund', 'ISWD').nextReview, '2027-06-24');
  assert.deepEqual(await sl.needSecondRead(), ['ISWD']);
  await sl.secondRead({ symbol: 'ISWD', result: 'changed', note: 'Profits are at a peak', low: -0.01, high: 0.07 });
  assert.equal(get(db, 'fund', 'ISWD').low, -0.01);
  const funds = await sl.funds.compare();
  assert.equal(funds.length, FUNDS.length, 'unreviewed candidates are shown, marked as such');
  assert.equal(funds.find((x) => x.symbol === 'ISWD').reviewed, TODAY);
  await sl.saveReview(review('S7'));
  const b = await sl.decisionBrief({ amount: 500 });
  assert.deepEqual(b.shortlist[0].fundsToBeat.map((x) => x.market), ['United States', 'World']);
  assert.ok(b.warnings.some((w) => w.includes('Funds without a review') && !w.includes('ISWD')));
  await sl.drop('ISWD', 'A better one took its place');
  assert.equal(get(db, 'fund', 'ISWD').status, 'dropped');
});

test('a full set of funds makes room by naming one, and gold has no place', async () => {
  const research = FUNDS.filter((f) => f.symbol !== 'ISWD').map((f) => ({ kind: 'fund', symbol: f.symbol, data: { status: 'listed', group: f.group, low: 0.02, high: 0.06, risks: [], reviewedAt: TODAY, nextReview: '2027-06-01' } }));
  const { sl, db } = setup({ research, fundamentals: fundData });
  assert.equal(research.length, PLACES.funds);
  await assert.rejects(sl.funds.saveReview(fundReview('ISWD')), /10 fund places are full/);
  await sl.funds.saveReview(fundReview('ISWD', { replaces: 'HLAL', replaceReason: 'Nearly the same as SPUS and dearer' }));
  assert.equal(get(db, 'fund', 'HLAL').status, 'dropped');
  const gold = { group: 'other', figures: { price: 100, expenseRatio: 0.0022, expectedReturn: 0.03, volatility: 0.1 } };
  const g = setup({ fundamentals: fundData, histories: { 'RMAU.L': monthly((i) => 100 * Math.exp(0.1 / Math.sqrt(12) * (i % 2 ? 0.5 : -0.5))) } });
  await assert.rejects(g.sl.funds.saveReview(fundReview('RMAU.L', gold)), /gold/);
});

test('funds are reviewed twice a year, when dear, and when held', async () => {
  const { sl, db, setToday } = setup({ fundamentals: structuredClone(fundData), holdings: [{ ticker: 'SPTE', marketValue: 100 }, { ticker: 'RMAU.L', marketValue: 100 }] });
  await sl.funds.saveReview(fundReview('ISWD'));
  let add = await sl.funds.refresh();
  assert.ok(add.some((x) => x.symbol === 'SPTE') && !add.some((x) => x.symbol === 'RMAU.L') && !add.some((x) => x.symbol === 'ISWD'));
  setToday('2027-06-24');
  add = await sl.funds.refresh();
  assert.match(add.find((x) => x.symbol === 'ISWD').reason, /Six months/);
  assert.ok(get(db, 'fund', 'ISWD').facts.metrics.expenseRatio);
});

test('a missing estimate falls back to the P/E, then to the market, less the fund’s cost', () => {
  close(expectedFor({ symbol: 'HIJP.L', group: 'japan', pe: 20, ter: 0.003 }, MODEL).base, 1.05 * 1.025 - 1 - 0.003);
  const eu = expectedFor({ symbol: 'HIEU.L', group: 'europe', pe: null, ter: 0.003 }, MODEL);
  close(eu.base, 0.082);
  assert.match(eu.basis, /not only the Shariah part/);
  assert.equal(expectedFor({ symbol: 'X', group: 'other' }, MODEL).base, null);
  // The backend's own estimate already has the cost off, unless it knew none.
  close(expectedFor({ symbol: 'ISWD', group: 'world', ter: 0.003 }, MODEL).high, 0.09);
  const noCost = { funds: [{ symbol: 'IGDA', pe: 22, expenseRatio: null, expected: est(0.025, 0.071, 0.078) }] };
  const igda = expectedFor({ symbol: 'IGDA', group: 'world', ter: 0.004 }, noCost);
  close(igda.low, 0.021);
  close(igda.base, 0.067);
  close(igda.high, 0.074);
});

test('track record, overlap, and rupee prices turned into dollars', () => {
  const t = trackRecord(usdPoints(monthly((i) => 100 * 1.01 ** i), {}));
  close(t.return1y, 1.01 ** 12 - 1, 2e-3);
  close(t.return5y, 1.01 ** 12 - 1, 2e-3);
  assert.equal(t.worstFall, 0);
  const pkr = usdPoints({ currency: 'PKR', history: [{ date: '2026-01-05', price: 200 }, { date: '2026-06-05', price: 280 }] }, { '2020-01-01': 200, '2026-06-01': 280 });
  assert.deepEqual(pkr.map((p) => p.usd), [1, 1]);
  close(overlap([{ ticker: 'A', weight: 0.1 }, { ticker: 'B', weight: 0.2 }], [{ ticker: 'b', weight: 0.05 }]), 0.05);
});

test('price_moves shows how much bumpier or steadier the change would have been', async () => {
  // Two funds that move against each other: owning both is steadier.
  const histories = { ISWD: monthly((i) => 100 * 1.005 ** i * (i % 2 ? 1.05 : 1)), 'HIJP.L': monthly((i) => 100 * 1.005 ** i * (i % 2 ? 1 : 1.05)) };
  const { sl } = setup({ histories, holdings: [{ ticker: 'ISWD', marketValue: 5000, shares: 50, unrealized: 0, nativeCurrency: 'USD' }] });
  const r = await sl.priceMoves({ buys: [{ symbol: 'HIJP.L', usd: 5000 }], newMoney: 5100 });
  assert.ok(r.pastRisk.after.volatility < r.pastRisk.before.volatility / 3);
  assert.ok(r.pastRisk.after.worstFall > r.pastRisk.before.worstFall);
  assert.equal(r.pastRisk.months, 60);
  // The London funds are called HIJP, HIEU and HIEM everywhere else.
  assert.equal((await sl.priceMoves({ buys: [{ symbol: 'hijp', usd: 5000 }], newMoney: 5100 })).trades[0].symbol, 'HIJP.L');
  assert.equal(pastRisk({ X: 1 }, {}), null);
});

test('each market’s stocks have their own fund to beat', () => {
  assert.deepEqual(groupsFor('pk'), ['pk']);
  assert.deepEqual(groupsFor('jp'), ['japan', 'world']);
  assert.deepEqual(groupsFor('hk'), ['em', 'world']);
  assert.deepEqual(groupsFor('de'), ['europe', 'world']);
  assert.deepEqual(groupsFor('au'), ['intl', 'world']);
  // London-listed funds: London commission, no stamp duty, no conversion.
  const c = (symbol) => tradeCost({ symbol, currency: 'USD', value: 1000, shares: 10, side: 'buy', liquidity: 1e6 });
  assert.deepEqual(c('ISWD'), c('HIJP.L'));
  assert.equal(c('HIJP.L').stamp + c('HIJP.L').fx, 0);
});

/* ------------------------------------------------------------- health */

test('an expired login is said once, and a missing run is noticed', () => {
  const now = new Date('2026-12-20T21:55:00Z');
  const ok = Object.fromEntries(Object.keys(MAX_GAP).map((k) => [k, { state: 'ok', at: '2026-12-20T10:00:00Z', message: '' }]));
  assert.equal(checkRuns(ok, { now, since: '2026-12-01' }).problems.length, 0);
  const out = checkRuns({ ...ok, research: { state: 'login', at: '2026-12-19T22:16:00Z' }, watch: { state: 'login', at: '2026-12-19T22:06:00Z' }, paper: { state: 'ok', at: '2026-12-15T23:30:00Z' } }, { now, since: '2026-12-01' });
  assert.deepEqual(out.problems.map((p) => p.key), ['login', 'paper:missing']);
  assert.match(out.problems[0].text, /setup-token/);
  // The first day after going live nothing has run yet, and that isn't a fault.
  assert.equal(checkRuns({}, { now, since: '2026-12-20' }).problems.length, 0);
});
