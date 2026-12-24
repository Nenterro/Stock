/**
 * Every valuation method on its own, for one stock at a time.
 *
 * The backend's `valuation` block blends one DCF with P/E and P/B multiples
 * into a single fair value. On 23 December 2026 those two halves were more
 * than 1.5x apart for 59% of the stocks that passed the Shariah ratios, and
 * disagreed on cheap or expensive for 34%, so the blend hid the thing worth
 * judging. This module works each method out separately from the same screener
 * row, says which ones suit the kind of company it is, and never averages
 * them: the output is a list and a range.
 *
 * Pure functions, no browser or Node imports: the app, the MCP server and the
 * automation all use it. Money is per share in the listing currency; rates
 * and gaps are fractions; a method that can't be worked out is left out.
 *
 *   dcf            two-stage DCF, in a bear, base and bull case
 *   noGrowth       normal earnings / required return: worth with no growth
 *   excessReturn   book value + returns above the required return (banks)
 *   dividends      H-model dividend discount (companies paying 40%+ out)
 *   midCycle       normal earnings x the peers' normal P/E
 *   peerPE, peerForwardPE, peerEvEbitda, peerFcf, peerPB
 *   ownHistory     its own past P/Es (needs annual results and prices)
 *
 * "Required return" is the median implied return of the stock's own market
 * (set by the backend), so a value equal to the price means "earns what its
 * market earns", not "earns nothing".
 */

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

export function median(list) {
  const s = list.filter((x) => num(x) != null).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/* ---------------------------------------------------------- company type */

const COMMODITY = /oil|gas|coal|gold|silver|copper|steel|alumin|metal|mining|uranium|chemical|agricultural inputs|fertili|lumber|wood|paper|marine shipping|refin|semiconductor memory|cement|building materials/i;
const PROPERTY = /reit|real estate/i;

/**
 * The kind of company, which decides the methods that suit it.
 * `cyclical` also covers any company whose past earnings swing a lot.
 */
export function companyType(row) {
  if (row.sector === 'Financial Services') return 'financial';
  if (row.sector === 'Real Estate' || PROPERTY.test(row.industry || '')) return 'property';
  if (!(row.peTTM > 0) && !(row.earningsYieldNormalised > 0)) return 'lossMaking';
  if (row.sector === 'Energy' || row.sector === 'Basic Materials' || COMMODITY.test(row.industry || '')) return 'commodity';
  if (row.earningsCv >= 0.6) return 'cyclical';
  return 'operating';
}

/** Which methods carry the range for each type; the rest are cross-checks. */
const MAIN = {
  financial: ['excessReturn', 'peerPB', 'peerPE', 'dividends'],
  property: ['peerPB', 'dividends', 'peerFcf', 'peerPE'],
  commodity: ['midCycle', 'dcf', 'peerEvEbitda', 'noGrowth'],
  cyclical: ['midCycle', 'dcf', 'peerEvEbitda', 'peerForwardPE'],
  operating: ['dcf', 'peerForwardPE', 'peerEvEbitda', 'peerPE', 'peerFcf'],
  lossMaking: ['peerForwardPE', 'peerEvEbitda', 'peerPB', 'peerFcf']
};
/** Methods that mislead for a type, so they aren't shown at all. */
const UNSUITED = {
  financial: ['peerEvEbitda', 'peerFcf', 'dcf'],
  property: ['noGrowth'],
  commodity: [],
  cyclical: [],
  operating: [],
  lossMaking: ['noGrowth', 'dcf']
};

export const METHOD_LABEL = {
  dcf: 'DCF',
  noGrowth: 'No growth',
  excessReturn: 'Excess return on book',
  dividends: 'Dividends',
  midCycle: 'Mid-cycle earnings',
  peerPE: 'Peers, P/E',
  peerForwardPE: 'Peers, forward P/E',
  peerEvEbitda: 'Peers, EV/EBITDA',
  peerFcf: 'Peers, free cash flow',
  peerPB: 'Peers, P/B',
  ownHistory: 'Its own past P/E'
};

/* --------------------------------------------------------------- the DCF */

/** Same two-stage model as the backend's valuation.js. */
export function twoStage(e0, g1, gT, r, roe, years = 10, high = 5) {
  if (!(r > gT + 0.005)) return null;
  let pv = 0;
  let e = e0;
  for (let t = 1; t <= years; t++) {
    const g = t <= high ? g1 : g1 + ((gT - g1) * (t - high)) / (years - high);
    e *= 1 + g;
    pv += (e * (1 - clamp(g / roe, 0, 0.9))) / (1 + r) ** t;
  }
  return pv + (e * (1 + gT) * (1 - clamp(gT / roe, 0, 0.9))) / (r - gT) / (1 + r) ** years;
}

/**
 * Book value plus the present value of returns above the required return,
 * fading to nothing over `fade` years. `keep` is the share of the excess that
 * never fades (0 in the base case: competition gets there in the end).
 */
export function excessReturn({ bvps, roe, r, gT, payout, fade = 10, keep = 0 }) {
  if (!(bvps > 0) || roe == null || !(r > 0)) return null;
  let v = bvps;
  let bv = bvps;
  const floor = r + (roe - r) * keep;
  for (let t = 1; t <= fade; t++) {
    const k = roe + ((floor - roe) * (t - 1)) / Math.max(1, fade - 1);
    v += ((k - r) * bv) / (1 + r) ** t;
    bv *= 1 + clamp(k * (1 - payout), -0.1, 0.35);
  }
  if (keep > 0 && r > gT + 0.02) v += ((floor - r) * bv) / (r - gT) / (1 + r) ** fade;
  return v > 0 ? v : null;
}

/**
 * Forward P/E, or null when it can't be right. In December 2026 about 25
 * stocks, most of them Japanese, had profit estimates per share from before a
 * share split: Keyence showed a forward P/E of 8 against 34 trailing. Profit
 * more than doubling in a year from an ordinary level, with no such growth
 * forecast, is taken as that and not as a bargain. Companies coming back from
 * a poor year (high P/E, or trailing profit well under normal) keep theirs.
 */
export function forwardPE(row) {
  const f = num(row.forwardPE);
  if (!(f > 0)) return null;
  const poorYear = !(row.peTTM > 0) || row.peTTM > 60 || row.earningsYieldNormalised * row.peTTM > 1.5;
  return !poorYear && row.peTTM / f > 2.5 * (1 + 2 * Math.max(row.analystGrowth ?? 0, 0)) ? null : f;
}

/* ----------------------------------------------------------------- peers */

const PEER_FIELDS = {
  pe: (r) => (r.peTTM > 0 && r.peTTM < 200 ? r.peTTM : null),
  forwardPE: (r) => (forwardPE(r) < 200 ? forwardPE(r) : null),
  normalPE: (r) => (r.earningsYieldNormalised > 0.005 ? 1 / r.earningsYieldNormalised : null),
  evEbitda: (r) => (r.sector !== 'Financial Services' && r.evToEbitda > 0 && r.evToEbitda < 100 ? r.evToEbitda : null),
  fcfYield: (r) => (r.sector !== 'Financial Services' && r.fcfYield > 0.002 && r.fcfYield < 0.5 ? r.fcfYield : null),
  pb: (r) => (r.priceToBook > 0 && r.priceToBook < 50 ? r.priceToBook : null)
};
const EUROPE = new Set(['gb', 'de', 'fr', 'nl', 'ch', 'it', 'es', 'se', 'dk', 'fi', 'no', 'ie', 'be', 'at', 'pt']);
/** The market a stock is compared within: US, Europe, Japan, PSX, or the rest of developed Asia, Canada and Australia. */
export const marketGroup = (r) => (r.region === 'pk' ? 'psx' : r.region === 'us' ? 'us' : r.region === 'jp' ? 'jp' : EUROPE.has(r.region) ? 'europe' : r.region || 'other');

/**
 * Peer medians: the same industry in the same market when at least eight
 * peers have the figure, else the same sector, else the whole market.
 * Built once from every screener row; returns row => { field: { value, n, level } }.
 */
export function buildPeers(rows) {
  const groups = new Map();
  const keys = (r) => [
    ['industry', `${marketGroup(r)}|i|${r.industry || '-'}`, 8],
    ['sector', `${marketGroup(r)}|s|${r.sector || '-'}`, 8],
    ['market', `${marketGroup(r)}|*`, 8]
  ];
  for (const r of rows) {
    if ((r.kind && r.kind !== 'stock') || r.inactive) continue;
    for (const [, k] of keys(r)) {
      if (!groups.has(k)) groups.set(k, Object.fromEntries(Object.keys(PEER_FIELDS).map((f) => [f, []])));
      const g = groups.get(k);
      for (const [f, fn] of Object.entries(PEER_FIELDS)) {
        const v = fn(r);
        if (v != null) g[f].push(v);
      }
    }
  }
  const cache = new Map();
  const med = (k, f) => {
    const id = `${k}#${f}`;
    if (!cache.has(id)) cache.set(id, median(groups.get(k)?.[f] || []));
    return cache.get(id);
  };
  return (r) =>
    Object.fromEntries(
      Object.keys(PEER_FIELDS).map((f) => {
        for (const [level, k, min] of keys(r)) {
          const n = groups.get(k)?.[f]?.length || 0;
          if (n >= min) return [f, { value: med(k, f), n, level }];
        }
        return [f, null];
      })
    );
}

/* ----------------------------------------------------------- per-share base */

/** Per-share figures, in the listing currency, that the methods start from. */
export function perShare(row) {
  const price = num(row.price);
  if (!(price > 0)) return null;
  const eps = row.peTTM > 0 ? price / row.peTTM : null;
  const normalEps = row.earningsYieldNormalised > 0 ? row.earningsYieldNormalised * price : null;
  const fwd = forwardPE(row);
  const forwardEps = fwd ? price / fwd : null;
  // PSX rows carry no P/B: earnings per share / ROE gives book value.
  const bvps = row.priceToBook > 0 ? price / row.priceToBook : eps > 0 && row.roe > 0.02 ? eps / row.roe : null;
  const fcf = row.fcfYield != null && row.sector !== 'Financial Services' ? row.fcfYield * price : null;
  const dps = row.dividendYield > 0 ? row.dividendYield * price : 0;
  const payout = num(row.payoutRatio) ?? (eps > 0 ? dps / eps : null);
  return {
    price,
    eps,
    normalEps,
    forwardEps,
    bvps,
    bvpsDerived: !(row.priceToBook > 0) && bvps != null,
    fcf,
    dps,
    forwardDoubtful: row.forwardPE > 0 && fwd == null,
    payout: payout != null ? clamp(payout, 0, 1) : null,
    /** normal / trailing earnings: well under 1 = trailing earnings are at a peak */
    normalisation: eps > 0 && normalEps > 0 ? normalEps / eps : null
  };
}

/** Growth for the first five years: { base (halved toward long-run), raw }. */
function growth(row, gT) {
  const raw = num(row.growthLongTerm) ?? num(row.analystGrowth) ?? num(row.epsCagr) ?? num(row.earningsGrowth) ?? num(row.epsGrowth);
  if (raw == null) return { base: gT, raw: null, source: 'no estimate, long-run growth used' };
  const g = clamp(raw, -0.1, 0.25);
  return {
    base: gT + 0.5 * (g - gT),
    raw: g,
    source: row.growthLongTerm != null ? 'analysts, long term' : row.analystGrowth != null ? 'analysts, this and next year' : row.epsCagr != null ? 'its own past profit growth' : 'last year only'
  };
}

/* ------------------------------------------------------------- all methods */

/**
 * Each valuation method for one stock.
 *
 * @param {Object} row      screener row (its `valuation` block gives the market's rates)
 * @param {Object} [opts]
 *   peers    buildPeers(allRows)
 *   history  { annual: [{ period, netIncome }], prices: [{ date, price, adjClose }] } for ownHistory
 * @returns {null | { type, price, requiredReturn, longRunGrowth, peak, methods, range, spread, agreement, inputs }}
 */
export function valueEachWay(row, opts = {}) {
  const ps = perShare(row);
  if (!ps) return null;
  const type = companyType(row);
  const r = num(row.valuation?.requiredReturn);
  const gT = num(row.valuation?.longRunGrowth);
  const peers = opts.peers ? opts.peers(row) : {};
  const { price } = ps;
  const peak = ps.normalisation != null && ps.normalisation < 0.8;
  const methods = [];
  const main = new Set(MAIN[type]);
  const skip = new Set(UNSUITED[type]);
  const add = (key, value, note, extra = {}) => {
    if (skip.has(key) || !(value > 0) || !Number.isFinite(value) || value > price * 50) return;
    methods.push({ key, label: METHOD_LABEL[key], value, gap: value / price - 1, main: main.has(key), note, ...extra });
  };

  const normal = ps.normalEps ?? ps.eps;
  const g = gT != null ? growth(row, gT) : null;
  const roe = r != null ? Math.max(row.roe > 0.05 ? Math.min(row.roe, 0.6) : r * 1.25, (gT ?? 0) + 0.02) : null;

  if (r != null && gT != null && ps.eps > 0 && normal > 0) {
    // The backend's base: free cash flow when it is plausible, else earnings;
    // both scaled to a normal year.
    const k = clamp(normal / ps.eps, 0.25, 2.5);
    const useFcf = row.fcfCurrencyMatch !== false && ps.fcf > 0 && ps.fcf / ps.eps > 0.3 && ps.fcf / ps.eps < 2;
    const cash = (useFcf ? ps.fcf : ps.eps) * k;
    const gBase = k < 1 / 1.5 ? Math.min(g.base, gT) : g.base;
    const base = twoStage(cash, gBase, gT, r, roe);
    // Bear: growth stays at or below long-run, and earnings 15% under normal.
    // Bull: the growth estimate comes true in full, on the higher of trailing
    // and normal earnings.
    const bear = twoStage(cash * 0.85, Math.min(gBase, gT) - 0.02, gT, r, roe);
    const bull = twoStage((useFcf ? ps.fcf : ps.eps) * Math.max(k, Math.min(1, 1.5 * k)), Math.max(g.raw ?? gT, gBase), gT, r, roe);
    // How much hangs on the discount rate: one point more.
    const dearer = twoStage(cash, gBase, gT, r + 0.01, roe);
    // The base case is the backend's own figure where there is one, so the app
    // never shows two DCFs; the cases move around it in proportion.
    const shown = num(row.valuation?.dcfValue) ?? base;
    const at = (v) => (base > 0 && v > 0 ? (shown * v) / base : null);
    add('dcf', shown, `${useFcf ? 'free cash flow' : 'earnings'} in a normal year, growing ${(gBase * 100).toFixed(1)}% (${g.source})`, {
      bear: at(Math.min(bear ?? base, base)),
      bull: at(Math.max(bull ?? base, base)),
      perPoint: base && dearer ? dearer / base - 1 : null
    });
  }
  if (r != null && normal > 0) add('noGrowth', normal / r, 'normal earnings, no growth at all');
  if (type === 'financial' && r != null && ps.bvps > 0 && row.roe != null) {
    const p = { bvps: ps.bvps, roe: clamp(row.roe, -0.2, 0.5), r, gT: gT ?? 0, payout: ps.payout ?? 0.4 };
    add('excessReturn', excessReturn(p), `return on equity ${(row.roe * 100).toFixed(0)}% fading to the required return over 10 years${ps.bvpsDerived ? '; book value worked out from earnings and return on equity' : ''}`, {
      bear: excessReturn({ ...p, fade: 5 }),
      bull: excessReturn({ ...p, keep: 0.5 })
    });
  }
  if (r != null && gT != null && ps.dps > 0 && ps.payout >= 0.4) {
    const own = roe * (1 - ps.payout);
    const g1 = gT + 0.5 * (clamp(own, -0.05, 0.25) - gT);
    // A dividend paid out of peak profit isn't one to value for ever.
    const cut = Math.min(1, ps.normalisation ?? 1);
    add('dividends', (ps.dps * cut * (1 + gT + 5 * (g1 - gT))) / (r - gT), `pays out ${(ps.payout * 100).toFixed(0)}% of profit${cut < 0.8 ? ', cut to a normal year' : ''}`);
  }
  const against = (p) => `median of ${p.n} in its ${p.level}`;
  if (peers.normalPE && ps.normalEps > 0) add('midCycle', peers.normalPE.value * ps.normalEps, `normal P/E ${peers.normalPE.value.toFixed(1)}, ${against(peers.normalPE)}`);
  if (peers.pe && ps.eps > 0) add('peerPE', peers.pe.value * ps.eps, `P/E ${peers.pe.value.toFixed(1)}, ${against(peers.pe)}${peak ? '; on peak earnings' : ''}`);
  if (peers.forwardPE && ps.forwardEps > 0) add('peerForwardPE', peers.forwardPE.value * ps.forwardEps, `forward P/E ${peers.forwardPE.value.toFixed(1)}, ${against(peers.forwardPE)}`);
  if (peers.evEbitda && row.evToEbitda > 0 && row.debtToMarketCap != null && row.cashToMarketCap != null) {
    // EV = market cap x (1 + debt - cash): value the business, then take net debt off.
    const net = row.debtToMarketCap - row.cashToMarketCap;
    add('peerEvEbitda', price * ((peers.evEbitda.value / row.evToEbitda) * (1 + net) - net), `EV/EBITDA ${peers.evEbitda.value.toFixed(1)}, ${against(peers.evEbitda)}`);
  }
  // Free cash flow far below or above profit says more about this year's
  // investment and working capital than about value.
  if (peers.fcfYield && ps.fcf > 0 && !(ps.eps > 0 && (ps.fcf / ps.eps < 0.3 || ps.fcf / ps.eps > 3))) add('peerFcf', ps.fcf / peers.fcfYield.value, `free cash flow yield ${(peers.fcfYield.value * 100).toFixed(1)}%, ${against(peers.fcfYield)}`);
  if (peers.pb && ps.bvps > 0 && !ps.bvpsDerived) add('peerPB', peers.pb.value * ps.bvps, `P/B ${peers.pb.value.toFixed(1)}, ${against(peers.pb)}`);
  const own = opts.history ? ownPastPE(row, opts.history) : null;
  if (own && ps.eps > 0) add('ownHistory', own.median * normal, `its median P/E at the last ${own.n} year ends was ${own.median.toFixed(1)}`, { bear: own.low * normal, bull: own.high * normal });

  const range = rangeOf(methods);
  return {
    type,
    price,
    requiredReturn: r,
    longRunGrowth: gT,
    peak,
    doubts: ps.forwardDoubtful ? ['Forward P/E left out: the estimate looks like it is from before a share split.'] : [],
    methods,
    range: range && { low: range.low, high: range.high, from: range.from },
    spread: range ? range.high / range.low : null,
    agreement: !range ? null : range.from.length < 2 ? 'one method only' : range.high / range.low < 1.4 ? 'close' : range.high / range.low < 2 ? 'mixed' : 'far apart',
    impliedReturn: num(row.valuation?.impliedReturn),
    impliedGrowth: num(row.valuation?.impliedGrowth),
    inputs: { ...ps, growthEstimate: g?.raw ?? null, growthUsed: g?.base ?? null, growthSource: g?.source ?? null }
  };
}

/**
 * Lowest to highest of the methods that suit the company. With five or more,
 * the one furthest from the middle is dropped, so one odd multiple can't set
 * the range by itself.
 */
function rangeOf(methods) {
  const main = methods.filter((m) => m.main);
  let use = main.length ? main : methods;
  if (!use.length) return null;
  if (use.length >= 5) {
    const mid = median(use.map((m) => m.value));
    const far = (m) => Math.abs(Math.log(m.value / mid));
    const odd = use.reduce((a, m) => (far(m) > far(a) ? m : a));
    use = use.filter((m) => m !== odd);
  }
  const v = use.map((m) => m.value);
  return { low: Math.min(...v), high: Math.max(...v), from: use.map((m) => m.key) };
}

/**
 * P/E at each past year end, from annual net income and the price then.
 * Market cap then is taken as today's scaled by the split-adjusted price, so
 * buybacks and share issues make it approximate.
 */
export function ownPastPE(row, { annual = [], prices = [] }) {
  if (!(row.marketCap > 0) || !prices.length) return null;
  const pts = prices.map((p) => ({ d: String(p.date).slice(0, 10), px: p.splitAdjusted ?? p.price ?? p.close })).filter((p) => p.px > 0);
  const last = pts[pts.length - 1];
  if (!last) return null;
  const pes = [];
  for (const a of annual) {
    const y = String(a.period || '');
    const end = /^\d{4}-\d{2}-\d{2}/.test(y) ? y.slice(0, 10) : /^\d{4}$/.test(y) ? `${y}-12-31` : null;
    if (!end || !(a.netIncome > 0)) continue;
    let at = null;
    for (const p of pts) {
      if (p.d <= end) at = p;
      else break;
    }
    if (!at || Date.parse(end) - Date.parse(at.d) > 15 * 86400000) continue;
    const pe = (row.marketCap * (at.px / last.px)) / a.netIncome;
    if (pe > 0 && pe < 200) pes.push(pe);
  }
  if (pes.length < 3) return null;
  return { median: median(pes), low: Math.min(...pes), high: Math.max(...pes), n: pes.length };
}
