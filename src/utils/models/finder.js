/**
 * Finds stocks worth a review, without a single score deciding.
 *
 *   1. checks       pass or fail, nothing ranked: Shariah ratios and business,
 *                   can it be bought, is the data usable
 *   2. families     value, quality, growth, estimates, momentum. Each is one
 *                   percentile per stock, from several figures, so P/E and
 *                   P/B together count once
 *   3. lists        the leaders of each way of looking at a stock, plus the
 *                   all-rounders (good in most families, leader of none needed)
 *                   and four pairs (good in two particular families, whatever
 *                   the rest look like)
 *   4. rotation     names nobody has looked at for longest, so the lists'
 *                   blind spots get seen as well
 *
 * Claude picks from the result with every figure side by side; the lists only
 * decide what gets skimmed, never what is bought. The old 0-100 score is not
 * used here: it stays as the control the shortlist is measured against
 * (mcp/automation/run.mjs, `control`).
 *
 * Pure functions, shared by the MCP server, the automation and the tests.
 */
import { buildPeers, valueEachWay, marketGroup, median, forwardPE } from './valuations.js';

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** Businesses left out before anything is ranked (MSCI Islamic style). */
export const EXCLUDED_INDUSTRY =
  /tobacco|winer|distill|brewer|gambling|casino|lodging|aerospace & defense|entertainment|banks|insurance|asset management|capital markets|credit services|mortgage|financial conglomerates|shell companies/i;

export const LIMITS = {
  debt: 0.33,
  cash: 0.33,
  interest: 0.05,
  /** least traded a day, 20-day average, in the listing currency (PSX) */
  psxTraded: 10_000_000,
  /** oldest price, in days: long holidays pass, dead listings don't */
  priceAge: 10
};

/**
 * Why a stock can't be considered, or [] when it can.
 * @returns {string[]}
 */
export function failedChecks(row, { today = new Date().toISOString().slice(0, 10), limits = LIMITS } = {}) {
  const out = [];
  if (row.kind && row.kind !== 'stock') return ['not a stock'];
  if (row.region === 'pk') {
    if (row.isShariah !== true) out.push('not on the PSX Shariah list');
    if (!(row.avgValueTraded20d >= limits.psxTraded)) out.push('too thinly traded');
  } else {
    if (row.sector === 'Financial Services' || EXCLUDED_INDUSTRY.test(row.industry || '')) out.push('business not allowed');
    if (row.debtToMarketCap == null || row.cashToMarketCap == null) out.push('Shariah ratios unknown');
    if (row.debtToMarketCap > limits.debt) out.push('too much debt for Shariah');
    if (row.cashToMarketCap > limits.cash) out.push('too much cash for Shariah');
    if (row.interestIncomeToRevenue > limits.interest) out.push('too much interest income');
  }
  if (!['A', 'B'].includes(row.dataGrade)) out.push('data incomplete');
  if (row.earningsFlags) out.push('earnings figures disagree');
  if (!(row.price > 0)) out.push('no price');
  else if (row.priceAsOf && (Date.parse(today) - Date.parse(row.priceAsOf)) / 86400000 > limits.priceAge) out.push('price out of date');
  return out;
}

/* -------------------------------------------------------------- families */

const inv = (x) => (x > 0 ? 1 / x : null);
const cap = (x, lo, hi) => (num(x) == null ? null : Math.min(hi, Math.max(lo, x)));
/** Figures in each family: [name, higher-is-better value]. */
export const FAMILIES = {
  value: [
    ['earnings yield, normal year', (r) => num(r.earningsYieldNormalised)],
    ['forward earnings yield', (r) => inv(forwardPE(r))],
    ['free cash flow yield', (r) => (r.sector === 'Financial Services' ? null : num(r.fcfYield))],
    ['EBITDA / EV', (r) => inv(r.evToEbitda)],
    ['book / price', (r) => inv(r.priceToBook)]
  ],
  quality: [
    ['return on equity', (r) => cap(r.roe, -0.5, 0.6)],
    ['return on assets', (r) => num(r.roa)],
    ['operating margin', (r) => num(r.operatingMargin)],
    ['steady earnings', (r) => (r.earningsCv == null ? null : -r.earningsCv)],
    ['little debt', (r) => (r.debtToMarketCap == null ? null : -r.debtToMarketCap)]
  ],
  growth: [
    ['sales growth', (r) => cap(r.revenueGrowth, -0.5, 1)],
    ['profit growth', (r) => cap(r.epsCagr ?? r.earningsGrowth ?? r.epsGrowth, -0.5, 1)],
    ['expected growth', (r) => cap(r.growthLongTerm ?? r.analystGrowth, -0.5, 0.6)]
  ],
  estimates: [
    ['estimate change, 30 days', (r) => cap(r.epsRevision30d, -0.3, 0.3)],
    ['estimate change, 90 days', (r) => cap(r.epsRevision90d, -0.5, 0.5)],
    ['analysts raising', (r) => num(r.revisionBreadth)]
  ],
  momentum: [
    ['12-month return', (r) => cap(r.return1y, -0.9, 3)],
    ['distance from the high', (r) => num(r.fromHigh52)],
    ['trend', (r) => (r.aboveSma200 == null ? null : r.aboveSma200 ? 1 : 0)]
  ]
};

/** Percentile ranks (0-1, higher is better) of `value(row)`; ties share a rank. */
function percentiles(rows, value) {
  const v = rows.map((r) => [r.symbol, value(r)]).filter(([, x]) => num(x) != null).sort((a, b) => a[1] - b[1]);
  const out = new Map();
  if (v.length < 5) return out;
  for (let i = 0; i < v.length; ) {
    let j = i;
    while (j + 1 < v.length && v[j + 1][1] === v[i][1]) j++;
    const p = (i + j) / 2 / (v.length - 1);
    for (let k = i; k <= j; k++) out.set(v[k][0], p);
    i = j + 1;
  }
  return out;
}

/**
 * Family percentiles for every row: Map symbol -> { value, quality, ... }.
 * PSX is ranked against PSX and the rest of the world against itself. A
 * family is the average rank of its figures, ranked again so that "top third"
 * means the same in each; under half its figures (or fewer than two) = null.
 */
export function familyRanks(rows) {
  const out = new Map(rows.map((r) => [r.symbol, {}]));
  for (const pool of [rows.filter((r) => r.region === 'pk'), rows.filter((r) => r.region !== 'pk')]) {
    if (!pool.length) continue;
    for (const [family, figures] of Object.entries(FAMILIES)) {
      const ranks = figures.map(([, fn]) => percentiles(pool, fn)).filter((m) => m.size);
      const mean = new Map();
      for (const r of pool) {
        const got = ranks.map((m) => m.get(r.symbol)).filter((x) => x != null);
        if (got.length >= Math.max(2, Math.ceil(ranks.length / 2))) mean.set(r.symbol, got.reduce((a, b) => a + b, 0) / got.length);
      }
      const again = percentiles(pool, (r) => mean.get(r.symbol) ?? null);
      for (const r of pool) out.get(r.symbol)[family] = again.get(r.symbol) ?? null;
    }
  }
  return out;
}

export const TOP_THIRD = 2 / 3;
/** How many families a stock is in the top third of, out of how many known. */
export function strengths(ranks) {
  const known = Object.entries(ranks).filter(([, p]) => p != null);
  return { strong: known.filter(([, p]) => p >= TOP_THIRD).map(([k]) => k), weak: known.filter(([, p]) => p < 0.2).map(([k]) => k), known: known.length };
}

/* ----------------------------------------------------------------- lists */

export const LISTS = {
  dcf: 'Cheap on its cash flows (DCF)',
  peers: 'Cheap against similar companies',
  quality: 'High quality',
  growth: 'Growing, with estimates rising',
  momentum: 'Strong price trend',
  allRounder: 'Good in most ways at once',
  qualityValue: 'Good business at a fair price (quality and value)',
  growthValue: 'Growing and still cheap (growth and value)',
  qualityGrowth: 'Good business that is growing (quality and growth)',
  valueImproving: 'Cheap and improving (value, with estimates or price rising)'
};
/**
 * The pair lists: top third in both, ranked by the weaker of the two. Being
 * poor elsewhere doesn't keep a stock off; it is shown beside it. All-rounders
 * are on their own list already, so they don't take places here. Lists that
 * use value leave out stocks on peak profit, which only look cheap.
 */
export const PAIRS = {
  qualityValue: [['quality'], ['value']],
  growthValue: [['growth'], ['value']],
  qualityGrowth: [['quality'], ['growth']],
  // Either sign of improvement will do.
  valueImproving: [['value'], ['estimates', 'momentum']]
};
export const DEFAULT_SIZES = { global: 25, psx: 6, perSector: 6, allRounderGlobal: 40, allRounderPsx: 8, pairGlobal: 15, pairPsx: 4, rotation: 40 };

const PEER_METHODS = ['peerPE', 'peerForwardPE', 'peerEvEbitda', 'peerFcf', 'peerPB', 'midCycle'];

/**
 * @param {Object[]} rows   every screener stock row (failing ones too: peers need them)
 * @param {Object} [opts]   { today, sizes, seen: { SYMBOL: 'YYYY-MM-DD' }, exclude: string[] }
 * @returns {{ passed, failed, facts: Map, lists: { [key]: string[] }, rotation: string[], names: Map }}
 *   facts: symbol -> { row, ranks, strong, weak, values }, for every stock that passed
 *   names: symbol -> list keys that name it
 */
export function findStocks(rows, opts = {}) {
  const sizes = { ...DEFAULT_SIZES, ...(opts.sizes || {}) };
  const stocks = rows.filter((r) => !r.kind || r.kind === 'stock');
  const failed = {};
  const ok = [];
  for (const r of stocks) {
    const why = failedChecks(r, opts);
    if (why.length) for (const w of why) failed[w] = (failed[w] || 0) + 1;
    else ok.push(r);
  }
  const peers = buildPeers(stocks);
  const ranks = familyRanks(ok);
  const facts = new Map(
    ok.map((row) => {
      const rk = ranks.get(row.symbol);
      return [row.symbol, { row, ranks: rk, ...strengths(rk), values: valueEachWay(row, { peers }) }];
    })
  );
  const skip = new Set((opts.exclude || []).map((s) => String(s).toUpperCase()));
  const all = [...facts.values()].filter((f) => !skip.has(f.row.symbol));
  const method = (f, key) => f.values?.methods.find((m) => m.key === key);

  const score = {
    // The bear case has to hold up too: at least 60% of the price. A company
    // whose profits swing is ranked on that bear case, since growth forecast
    // in an upswing is the cycle: without this, oil and tankers filled the list.
    dcf: (f) => {
      const m = method(f, 'dcf') || method(f, 'excessReturn');
      if (!m || (m.bear != null && m.bear < 0.6 * f.values.price)) return null;
      const swings = ['commodity', 'cyclical'].includes(f.values.type);
      const gap = swings && m.bear != null ? m.bear / f.values.price - 1 : m.gap;
      return gap > 0 ? gap : null;
    },
    // The median of at least two peer comparisons, so one odd multiple can't.
    peers: (f) => {
      const g = (f.values?.methods || []).filter((m) => PEER_METHODS.includes(m.key) && !(f.values.peak && m.key === 'peerPE')).map((m) => m.gap);
      const mid = g.length >= 2 ? median(g) : null;
      return mid > 0 ? mid : null;
    },
    quality: (f) => f.ranks.quality,
    growth: (f) => {
      if (f.ranks.growth == null) return null;
      // PSX has no analyst estimates: growth alone.
      if (f.row.region === 'pk') return f.ranks.growth;
      return f.ranks.estimates != null && f.row.epsRevision90d > 0 ? Math.min(f.ranks.growth, f.ranks.estimates) : null;
    },
    momentum: (f) => (f.row.return1y > 0 ? f.ranks.momentum : null),
    // Top third in at least three families and in most of those known, and in
    // the bottom fifth of none. More families first, then the higher average.
    allRounder: (f) => {
      const n = f.strong.length;
      if (n < 3 || n * 2 <= f.known || f.weak.length) return null;
      const known = Object.values(f.ranks).filter((x) => x != null);
      return n / f.known + known.reduce((a, b) => a + b, 0) / known.length / 100;
    }
  };
  for (const [key, sides] of Object.entries(PAIRS)) {
    score[key] = (f) => {
      if (score.allRounder(f) != null) return null;
      if (f.values?.peak && sides.flat().includes('value')) return null;
      const both = sides.map((names) => Math.max(...names.map((k) => f.ranks[k] ?? 0)));
      return both.every((x) => x >= TOP_THIRD) ? Math.min(...both) : null;
    };
  }
  const size = (key, psx) => (key === 'allRounder' ? (psx ? sizes.allRounderPsx : sizes.allRounderGlobal) : key in PAIRS ? (psx ? sizes.pairPsx : sizes.pairGlobal) : psx ? sizes.psx : sizes.global);

  const lists = {};
  const names = new Map();
  for (const key of Object.keys(LISTS)) {
    const pick = (pool, places) => {
      const perSector = new Map();
      const out = [];
      for (const [f] of pool
        .map((f) => [f, score[key](f)])
        .filter(([, s]) => s != null)
        .sort((a, b) => b[1] - a[1] || (a[0].row.symbol < b[0].row.symbol ? -1 : 1))) {
        const n = perSector.get(f.row.sector) || 0;
        // One sector's cycle must not fill a list.
        if (n >= Math.max(2, Math.round((sizes.perSector * places) / sizes.global))) continue;
        perSector.set(f.row.sector, n + 1);
        out.push(f.row.symbol);
        if (out.length >= places) break;
      }
      return out;
    };
    const psx = all.filter((f) => f.row.region === 'pk');
    const global = all.filter((f) => f.row.region !== 'pk');
    lists[key] = [...pick(global, size(key, false)), ...pick(psx, size(key, true))];
    for (const s of lists[key]) names.set(s, [...(names.get(s) || []), key]);
  }

  // Rotation: never seen first, then longest ago. The order inside a tie is
  // fixed but arbitrary (a hash of the symbol), so it follows nothing.
  const seen = opts.seen || {};
  const rotation = all
    .filter((f) => !names.has(f.row.symbol))
    .sort((a, b) => (seen[a.row.symbol] || '').localeCompare(seen[b.row.symbol] || '') || hash(a.row.symbol) - hash(b.row.symbol))
    .slice(0, sizes.rotation)
    .map((f) => f.row.symbol);
  return { passed: ok.length, checked: stocks.length, failed, facts, lists, rotation, names };
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** One line of figures per stock: what the weekly skim reads. */
export function skimLine(f) {
  const { row: r, values: v } = f;
  const p = (x, d = 0) => (num(x) == null ? '-' : `${(x * 100).toFixed(d)}%`);
  const n = (x, d = 1) => (num(x) == null ? '-' : x.toFixed(d));
  const gap = (k) => p(v?.methods.find((m) => m.key === k)?.gap);
  const rk = (x) => (x == null ? '-' : Math.round(x * 100));
  return [
    r.symbol,
    r.name,
    `${marketGroup(r)}, ${r.industry || r.sector || '-'}`,
    n(r.marketCapUsd / 1e9),
    ['value', 'quality', 'growth', 'estimates', 'momentum'].map((k) => rk(f.ranks[k])).join('/'),
    gap('dcf') === '-' ? gap('excessReturn') : gap('dcf'),
    v?.range ? `${p(v.range.low / v.price - 1)} to ${p(v.range.high / v.price - 1)}` : '-',
    n(r.peTTM),
    n(forwardPE(r)),
    r.priceToBook > 0 ? n(r.priceToBook) : '-',
    n(r.evToEbitda),
    p(r.fcfYield, 1),
    p(r.roe),
    p(r.operatingMargin),
    p(r.revenueGrowth),
    p(r.epsRevision90d),
    p(r.return1y),
    p(r.dividendYield, 1),
    [f.weak.length ? `weak: ${f.weak.join(', ')}` : '', v?.peak ? 'peak profit' : '', r.earningsCv >= 0.6 ? 'uneven profit' : '', v?.agreement === 'far apart' ? 'values far apart' : '', v?.doubts.length ? 'estimates doubtful' : '', r.dataGrade === 'B' ? 'some data missing' : ''].filter(Boolean).join('; ') || '-'
  ].join(' | ');
}
export const SKIM_HEADER =
  'symbol | name | market, industry | size $bn | ranks value/quality/growth/estimates/momentum (100 best) | DCF vs price | range of suited methods vs price | P/E | fwd P/E | P/B | EV/EBITDA | FCF yield | ROE | op margin | sales growth | estimates 90d | 12m return | dividend | flags';
