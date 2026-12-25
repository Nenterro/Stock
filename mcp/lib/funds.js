/**
 * Funds on the shortlist: up to 10 Shariah share funds, reviewed against each
 * other, so new money has a best fund for each market and a stock has
 * something definite to beat.
 *
 * Research records:
 *   fund/<SYMBOL>  { status, group, low, high (expected return a year in USD,
 *                    after the fund's costs and dividend tax), summary,
 *                    strengths, risks, wrongIf, versus, shariah, confidence,
 *                    insightId, reviewedAt, nextReview, secondRead, facts,
 *                    history }
 *
 * `createShortlist` builds this and shares its record and queue functions.
 */
import { PLACES, FUNDS, FUND_GROUPS, groupsFor, fundSymbol } from '../../src/utils/models/places.js';
import { dividendTaxRate } from '../../src/utils/models/construct.js';
import { tradeCost } from '../paper/engine.mjs';

/** Funds change slowly: twice a year, where a stock gets four looks. */
const REVIEW_DAYS = 182;
const DAY = 86400000;
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const up = (s) => String(s || '').trim().toUpperCase();
const addDays = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
const known = (s) => FUNDS.find((f) => f.symbol === up(s));
const MARKET_KEY = { us: 'us', europe: 'europe', japan: 'jp', pk: 'psx-shariah' };

/** Figures a fund review can quote, all checked against the data. */
export const FUND_METRICS = ['expenseRatio', 'dividendYield', 'dividendTax', 'pe', 'totalAssets', 'holdingsCount', 'expectedReturn', 'return1y', 'return3y', 'return5y', 'volatility', 'worstFall'];

/** Return a year, volatility and worst fall from USD closes [{ date, usd }]. */
export function trackRecord(points) {
  const out = {};
  if (points.length < 2) return out;
  const last = points.at(-1);
  for (const [key, years] of [['return1y', 1], ['return3y', 3], ['return5y', 5]]) {
    const from = `${+last.date.slice(0, 4) - years}${last.date.slice(4)}`;
    const first = points.filter((p) => p.date <= from).at(-1);
    // A history that starts a few days late still counts; a shorter one doesn't.
    const a = first || (Date.parse(points[0].date) - Date.parse(from.slice(0, 7)) < 40 * DAY ? points[0] : null);
    if (a) out[key] = (last.usd / a.usd) ** (1 / years) - 1;
  }
  const months = new Map(points.map((p) => [p.date.slice(0, 7), p.usd]));
  const m = [...months.values()];
  const r = m.slice(1).map((x, i) => Math.log(x / m[i]));
  if (r.length >= 12) {
    const mean = r.reduce((a, b) => a + b, 0) / r.length;
    out.volatility = Math.sqrt((r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1)) * 12);
  }
  let top = 0;
  let worst = 0;
  for (const p of points) {
    top = Math.max(top, p.usd);
    worst = Math.min(worst, p.usd / top - 1);
  }
  out.worstFall = worst;
  return out;
}

/** Closes in USD, dividends counted: [{ date, usd }]. */
export function usdPoints(hist, fx) {
  const dates = Object.keys(fx || {}).sort();
  const inRupees = up(hist?.currency) === 'PKR';
  let k = 0;
  return (hist?.history || [])
    .map((p) => {
      const date = String(p.date).slice(0, 10);
      while (k < dates.length && dates[k] <= date) k++;
      const rate = inRupees ? fx?.[dates[Math.max(0, k - 1)]] : 1;
      return { date, usd: (p.adjClose > 0 ? p.adjClose : p.price) / rate };
    })
    .filter((p) => p.usd > 0);
}

/**
 * How bumpy a set of holdings would have been over the last five years, in
 * USD: { months, volatility, worstFall }. Weights are kept level each month.
 * Names without two years of prices are left out and the rest scaled up;
 * `left` lists them.
 */
export function pastRisk(weights, points) {
  const by = {};
  const left = [];
  for (const s of Object.keys(weights)) {
    const m = new Map((points[s] || []).map((p) => [p.date.slice(0, 7), p.usd]));
    if (m.size >= 25) by[s] = m;
    else left.push(s);
  }
  const names = Object.keys(by);
  const total = names.reduce((a, s) => a + weights[s], 0);
  if (!names.length || !(total > 0)) return null;
  const months = [...by[names[0]].keys()].filter((m) => names.every((s) => by[s].has(m))).sort();
  if (months.length < 25) return null;
  const r = months.slice(1).map((m, i) => names.reduce((a, s) => a + (weights[s] / total) * (by[s].get(m) / by[s].get(months[i]) - 1), 0));
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  let value = 1;
  let top = 1;
  let worst = 0;
  for (const x of r) {
    value *= 1 + x;
    top = Math.max(top, value);
    worst = Math.min(worst, value / top - 1);
  }
  return { months: r.length, volatility: Math.sqrt((r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1)) * 12), worstFall: worst, left };
}

/** Least share of two funds that is the same companies, from the holdings published. */
export function overlap(a = [], b = []) {
  const by = new Map(b.map((h) => [up(h.ticker), h.weight]));
  return a.reduce((s, h) => s + Math.min(h.weight, by.get(up(h.ticker)) ?? 0), 0);
}

/**
 * Expected return a year. The backend estimates its own core funds; for the
 * rest the same method on the fund's P/E, or its market's figure.
 */
export function expectedFor({ symbol, group, pe, ter }, model) {
  const own = model?.funds?.find((f) => up(f.symbol) === up(symbol));
  // The backend takes the fund's cost off only when its own source gives one.
  const cost = own && num(own.expenseRatio) == null ? ter || 0 : 0;
  if (own) return { low: own.expected.low.usd - cost, base: own.expected.base.usd - cost, high: own.expected.high.usd - cost, basis: own.basis || (own.normalisation ? 'its P/E, corrected for unusually high profits' : 'its P/E as it is, not corrected for unusually high profits'), assetClass: own.assetClass || null };
  const infl = model?.assumptions?.inflation?.USD ?? 0.025;
  if (pe > 0) return { low: null, base: (1 + 1 / pe) * (1 + infl) - 1 - (ter || 0), high: null, basis: 'its P/E as it is, not corrected for unusually high profits', assetClass: null };
  const m = model?.markets?.find((x) => x.key === MARKET_KEY[group]);
  if (!m) return { low: null, base: null, high: null, basis: 'no estimate', assetClass: null };
  return { low: m.expected.low.usd - (ter || 0), base: m.expected.base.usd - (ter || 0), high: m.expected.high.usd - (ter || 0), basis: `all of ${m.name}, not only the Shariah part`, assetClass: null };
}

export function createFunds({ api, pf, store, today, records, save, editQueue, quotesUsd, wrongFigures }) {
  const I = store.COLLECTIONS.insights;

  const entries = async () => (await records('fund')).map((r) => ({ id: r.id, symbol: up(r.symbol), ...r.data }));

  /** Every figure for several funds, and how much each has in common with the others. */
  async function factsFor(symbols, { groups = {} } = {}) {
    const want = [...new Set(symbols.map(up))];
    if (!want.length) return new Map();
    const [model, fund, hold, hist, fx, pos, rows] = await Promise.all([
      api.expectedReturns().catch(() => null),
      api.fundamentalsBatch(want).catch(() => ({})),
      api.holdingsBatch(want).catch(() => ({})),
      api.historyBatch(want, '5y').catch(() => ({})),
      api.fxSeries().catch(() => null),
      pf.positions({ currency: 'USD' }),
      Promise.all(want.map((s) => api.screenerRow(s).catch(() => null)))
    ]);
    const quotes = await quotesUsd(want, new Map(want.map((s, i) => [s, rows[i]])));
    const out = new Map();
    want.forEach((s, i) => {
      const f = fund?.[s];
      const h = hold?.[s];
      if (!f && !hist?.[s] && !quotes[s]?.usd) return;
      const group = groups[s] || known(s)?.group || 'other';
      const pe = num(f?.valuation?.peTTM) ?? num(model?.funds?.find((x) => up(x.symbol) === s)?.pe);
      const ter = num(f?.fund?.expenseRatio) ?? num(h?.expenseRatio) ?? num(known(s)?.ter) ?? null;
      const dividendYield = num(f?.valuation?.dividendYield) || num(f?.fund?.yield) || num(rows[i]?.dividendYield) || num(model?.funds?.find((x) => up(x.symbol) === s)?.dividendYield) || null;
      const local = up(quotes[s]?.currency);
      const taxRate = dividendTaxRate({ symbol: s, kind: 'etf', currency: local === 'PKR' ? 'PKR' : 'USD' });
      const points = usdPoints(hist?.[s], fx);
      const { assetClass, ...expected } = expectedFor({ symbol: s, group, pe, ter }, model);
      const usd = quotes[s]?.usd ?? null;
      const traded = num(rows[i]?.avgValueTraded20d);
      const cost = usd ? tradeCost({ symbol: s, currency: local, value: 1000, shares: 1000 / usd, side: 'buy', liquidity: local === 'PKR' && traded ? traded / (pos.fxRate || 278) : traded }) : null;
      const metrics = {
        expenseRatio: ter,
        dividendYield,
        dividendTax: dividendYield != null ? dividendYield * taxRate : null,
        pe,
        totalAssets: num(f?.fund?.totalAssets),
        holdingsCount: num(f?.fund?.holdingsCount) ?? num(h?.holdingsCount),
        expectedReturn: expected.base,
        ...trackRecord(points)
      };
      out.set(s, {
        asOf: points.at(-1)?.date || today(),
        name: f?.name || h?.name || s,
        group,
        isShariah: f?.profile?.isShariah ?? rows[i]?.isShariah ?? null,
        assetClass,
        price: usd,
        currency: 'USD',
        paidIn: local === 'PKR' ? 'PKR' : 'USD',
        costOf1000: cost ? cost.total / 1000 : null,
        dividendTaxRate: taxRate,
        expected,
        metrics: Object.fromEntries(Object.entries(metrics).filter(([, v]) => num(v) != null)),
        holdings: (h?.holdings || []).slice(0, 10).map((x) => ({ ticker: x.ticker, name: x.name, weight: x.weight })),
        holdingsCover: num(h?.coverage),
        sectors: (h?.sectors || []).slice(0, 5).map((x) => ({ sector: x.sector, weight: x.weight })),
        countries: (h?.countries || []).filter((x) => x.country !== 'Unknown').slice(0, 6).map((x) => ({ country: x.country, weight: x.weight })),
        missing: FUND_METRICS.filter((m) => num(metrics[m]) == null).concat(h?.holdings?.length ? [] : ['holdings'])
      });
    });
    const mine = pos.holdings.map((h) => up(h.ticker));
    for (const [s, f] of out) {
      const full = hold?.[s]?.holdings || [];
      f.sameAs = Object.fromEntries([...out.keys()].filter((o) => o !== s).map((o) => [o, overlap(full, hold?.[o]?.holdings)]).filter(([, v]) => v >= 0.05).sort((a, b) => b[1] - a[1]));
      f.youOwn = full.filter((x) => mine.includes(up(x.ticker))).map((x) => ({ ticker: up(x.ticker), weight: x.weight }));
    }
    return out;
  }

  /** The candidates, everything reviewed, and share funds the user holds. */
  async function candidates() {
    const [all, pos, model] = await Promise.all([entries(), pf.positions({ currency: 'USD' }), api.expectedReturns().catch(() => null)]);
    const shares = new Set((model?.funds || []).filter((f) => !f.assetClass).map((f) => up(f.symbol)));
    const held = pos.holdings.map((h) => up(h.ticker)).filter((s) => shares.has(s));
    return [...new Set([...FUNDS.map((f) => f.symbol), ...all.map((e) => e.symbol), ...held])];
  }

  async function facts(symbols) {
    const all = await entries();
    const groups = Object.fromEntries(all.map((e) => [e.symbol, e.group]));
    return factsFor(symbols?.length ? symbols.map(fundSymbol) : await candidates(), { groups });
  }

  async function saveReview(a) {
    const symbol = up(a.symbol);
    const all = await entries();
    const old = all.find((e) => e.symbol === symbol);
    const group = a.group || old?.group || known(symbol)?.group;
    if (!group) throw new Error(`Say which market ${symbol} covers in \`group\`: ${Object.keys(FUND_GROUPS).join(', ')}.`);
    const f = (await factsFor([symbol], { groups: { [symbol]: group } })).get(symbol);
    if (!f?.price) throw new Error(`${symbol} has no price in the app, so it can't be compared or followed.`);
    if (!(a.high > a.low && a.low > -0.2 && a.high < 0.5)) throw new Error('Give the expected return a year as a range of fractions, e.g. low 0.03 and high 0.09, in USD after costs and dividend tax.');
    if (Object.keys(a.figures || {}).length < 4) throw new Error(`Quote at least 4 figures so they can be checked. Names: price, ${FUND_METRICS.join(', ')}.`);
    const wrong = wrongFigures(a.figures, f);
    if (wrong.length) throw new Error(`Not saved. These figures don't match the data; reread them and correct the review: ${JSON.stringify(wrong)}`);
    if (a.list && f.assetClass) throw new Error(`${symbol} holds ${f.assetClass}. The places are for share funds; save it with list: false.`);
    if (a.list && f.isShariah === false) throw new Error(`${symbol} is not marked Shariah-compliant. Save it with list: false.`);
    const listed = all.filter((e) => e.status === 'listed' && e.symbol !== symbol);
    const out = a.replaces ? listed.find((e) => e.symbol === up(a.replaces)) : null;
    if (a.replaces && !out) throw new Error(`${up(a.replaces)} is not one of the listed funds.`);
    if (a.list && listed.length >= PLACES.funds && !out) throw new Error(`The ${PLACES.funds} fund places are full. Name the weakest one, or the weaker of two near-twins, in \`replaces\`, or save with list: false.`);
    if (out && !a.replaceReason) throw new Error('Say in replaceReason why the new fund is better than the one it replaces.');

    const insight = {
      kind: 'stock-analysis',
      title: `${symbol}: fund review`,
      body: a.body,
      symbols: [symbol],
      author: 'Claude',
      meta: { summary: a.summary, verdict: null, confidence: a.confidence, dataAsOf: f.asOf, savedAt: new Date().toISOString(), review: true }
    };
    let saved = null;
    if (old?.insightId) saved = await store.update(I, old.insightId, insight).catch(() => null);
    if (!saved) saved = await store.create(I, insight);
    const status = a.list ? 'listed' : 'passed';
    const p = (x) => `${(x * 100).toFixed(1)}%`;
    await save('fund', symbol, {
      status,
      group,
      low: a.low,
      high: a.high,
      summary: a.summary,
      versus: a.versus,
      shariah: a.shariah,
      strengths: a.strengths,
      risks: a.risks,
      wrongIf: a.wrongIf,
      confidence: a.confidence,
      insightId: saved.id,
      reviewedAt: today(),
      nextReview: a.nextReview || addDays(today(), REVIEW_DAYS),
      atReview: { expenseRatio: f.metrics.expenseRatio ?? null },
      secondRead: null,
      facts: f,
      history: [...(old?.history || []), { at: today(), note: `${old ? 'Reviewed again' : 'Reviewed'}: ${p(a.low)} to ${p(a.high)} a year${a.whatChanged ? `. ${a.whatChanged}` : ''}` }].slice(-20)
    });
    if (out) {
      const { id, symbol: s, updatedAt, ...data } = out;
      await save('fund', s, { ...data, status: 'dropped', history: [...(data.history || []), { at: today(), note: `Replaced by ${symbol}: ${a.replaceReason}` }].slice(-20) });
    }
    await editQueue({ remove: [symbol] });
    return { symbol, status, insightId: saved.id, fundsListed: listed.length - (out ? 1 : 0) + (a.list ? 1 : 0), replaced: out?.symbol || null };
  }

  /** Nightly: fresh figures, and a review for whatever has none or is due. */
  async function refresh() {
    const all = await entries();
    const list = await candidates();
    const seen = new Map(all.map((e) => [e.symbol, e]));
    const live = all.filter((e) => e.status === 'listed');
    const now = await factsFor(live.map((e) => e.symbol), { groups: Object.fromEntries(all.map((e) => [e.symbol, e.group])) });
    const add = [];
    for (const s of list) {
      const e = seen.get(s);
      if (!e) add.push({ symbol: s, source: 'fund', fund: true, reason: `No review yet (${FUND_GROUPS[known(s)?.group || 'other']})` });
      else if (e.nextReview <= today() && e.status !== 'dropped') add.push({ symbol: s, source: 'fund', fund: true, reason: 'Six months since its last review' });
    }
    for (const e of live) {
      const f = now.get(e.symbol);
      if (!f) continue;
      const was = e.atReview?.expenseRatio;
      if (was && f.metrics.expenseRatio && Math.abs(f.metrics.expenseRatio - was) >= 0.0005) add.push({ symbol: e.symbol, source: 'fund', fund: true, reason: `Its yearly cost changed from ${(was * 100).toFixed(2)}% to ${(f.metrics.expenseRatio * 100).toFixed(2)}%` });
      const { id, symbol, updatedAt, ...data } = e;
      await save('fund', symbol, { ...data, facts: f });
    }
    return add;
  }

  /** Funds side by side, best expected return first in each market. */
  async function compare() {
    const all = (await entries()).filter((e) => e.status === 'listed');
    const waiting = (await candidates()).filter((s) => !(all.some((e) => e.symbol === s)));
    const reviewed = new Set((await entries()).map((e) => e.symbol));
    const f = await factsFor(waiting.filter((s) => !reviewed.has(s)));
    const rows = [
      ...all.map((e) => ({ symbol: e.symbol, name: e.facts?.name, group: e.group, low: e.low, high: e.high, reviewed: e.reviewedAt, confidence: e.confidence, summary: e.summary, versus: e.versus, risks: e.risks, insightId: e.insightId, facts: e.facts, secondRead: e.secondRead?.result || null })),
      ...[...f].filter(([, x]) => !x.assetClass).map(([s, x]) => ({ symbol: s, name: x.name, group: x.group, low: null, high: null, reviewed: null, facts: x, summary: 'No review yet: the figures are the model’s and nobody has checked them.' }))
    ];
    const mid = (r) => (r.low != null ? (r.low + r.high) / 2 : (r.facts?.expected?.base ?? -1) - (r.facts?.metrics?.dividendTax || 0));
    return rows
      .map(({ facts: x, ...r }) => ({
        ...r,
        market: FUND_GROUPS[r.group],
        middle: mid({ ...r, facts: x }),
        modelEstimate: x?.expected,
        costAYear: x?.metrics?.expenseRatio ?? null,
        dividendTaxAYear: x?.metrics?.dividendTax ?? null,
        pe: x?.metrics?.pe ?? null,
        paidIn: x?.paidIn,
        price: x?.price,
        costOf1000: x?.costOf1000,
        sameAs: x?.sameAs,
        youOwn: x?.youOwn
      }))
      .sort((a, b) => b.middle - a.middle);
  }

  /** The funds a stock of this region has to beat, best in its own market first. */
  const toBeat = (region, funds) =>
    groupsFor(region)
      .map((g) => funds.filter((x) => x.group === g).sort((a, b) => Boolean(b.reviewed) - Boolean(a.reviewed) || b.middle - a.middle)[0])
      .filter(Boolean)
      .map((x) => ({ symbol: x.symbol, market: x.market, low: x.low, high: x.high, reviewed: Boolean(x.reviewed) }));

  return { entries, facts, saveReview, refresh, compare, toBeat };
}
