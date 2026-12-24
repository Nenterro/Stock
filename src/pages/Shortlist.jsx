import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { useData } from '../context/DataContext';
import { displayTicker } from '../utils/format';
import { computePositions } from '../utils/portfolio_analytics';
import { LISTS } from '../utils/models/finder';
import { PLACES, FUND_GROUPS, poolOf } from '../utils/models/places';
import { Panel, Stat, Segmented, Empty, Tag, Notice, SymbolLink, BarList, Markdown, fmtMoney, fmtPct, fmtNum, fmtBig, toneOf } from '../components/research/ResearchUI';
import SymbolPicker from '../components/research/SymbolPicker';
import './Research.css';
import './Shortlist.css';

const FAMILY = { value: 'Value', quality: 'Quality', growth: 'Growth', estimates: 'Estimates rising', momentum: 'Price trend' };
const SOURCE = { user: 'You asked', holding: 'You own it', event: 'Something changed', due: 'Due again', skim: 'Weekly search', rotation: 'Not looked at for long', fund: 'Fund' };
const TYPE = { financial: 'Financial', property: 'Property', commodity: 'Commodity', cyclical: 'Uneven profits', operating: 'Regular', lossMaking: 'Loss-making' };
const SECOND_READ = { agrees: ['good', 'Second read agrees'], changed: ['info', 'Corrected by second read'] };
const RUN_TONE = { ok: 'good', none: 'info', missing: 'serious', login: 'critical', limit: 'warning', timeout: 'warning', failed: 'serious' };
const RUN_LABEL = { ok: 'Worked', none: 'Not run yet', missing: 'Missing', login: 'Signed out', limit: 'Usage limit', timeout: 'Ran out of time', failed: 'Failed' };
const METRICS = [
  ['P/E', 'peTTM', 'x'], ['Forward P/E', 'forwardPE', 'x'], ['P/B', 'priceToBook', 'x'], ['EV/EBITDA', 'evToEbitda', 'x'],
  ['Free cash flow yield', 'fcfYield', '%'], ['Dividend yield', 'dividendYield', '%'], ['Return on equity', 'roe', '%'], ['Operating margin', 'operatingMargin', '%'],
  ['Sales growth', 'revenueGrowth', '%'], ['Profit growth', 'earningsGrowth', '%'], ['Expected growth', 'analystGrowth', '%'], ['Estimates, 90 days', 'epsRevision90d', '%'],
  ['12-month return', 'return1y', '%'], ['From its high', 'fromHigh52', '%'], ['Volatility', 'volatility1y', '%'], ['Company size', 'marketCapUsd', '$'],
  ['Debt / market value', 'debtToMarketCap', '%'], ['Cash / market value', 'cashToMarketCap', '%'], ['Interest / revenue', 'interestIncomeToRevenue', '%']
];

const price = (v, ccy) => (v == null ? '—' : fmtMoney(v, ccy, { decimals: v >= 1000 ? 0 : 2 }));
const day = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

/** Fair value range as a bar, with the price as a line on the same scale. */
function RangeBar({ low, high, at, currency }) {
  if (!(low > 0 && high > 0 && at > 0)) return null;
  const min = Math.min(low, at) * 0.9;
  const span = Math.max(high, at) * 1.05 - min;
  const x = (v) => `${((v - min) / span) * 100}%`;
  return (
    <div className="sl-range" role="img" aria-label={`Worth ${price(low, currency)} to ${price(high, currency)}; price ${price(at, currency)}`}>
      <div className="sl-range-band" style={{ left: x(low), width: `${((high - low) / span) * 100}%` }} />
      <div className="sl-range-price" style={{ left: x(at) }} />
    </div>
  );
}

function StockCard({ entry, insight, portfolioUsd }) {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState(false);
  const e = entry;
  const f = e.facts || {};
  const middle = e.low > 0 && f.price > 0 ? Math.sqrt(e.low * e.high) / f.price - 1 : null;
  const second = SECOND_READ[e.secondRead?.result] || ['info', 'Second read to come'];
  const share = f.smallestBuyUsd && portfolioUsd > 0 ? f.smallestBuyUsd / (portfolioUsd + f.smallestBuyUsd) : null;
  const overdue = e.nextReview && e.nextReview < new Date().toISOString().slice(0, 10);
  return (
    <article className="sl-card">
      <button type="button" className="sl-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        <div className="sl-head-main">
          <div className="rs-row">
            <span className="rs-sym">{displayTicker(e.symbol)}</span>
            <span className="rs-secondary">{f.name}</span>
          </div>
          <p className="sl-summary">{e.summary}</p>
          <RangeBar low={e.low} high={e.high} at={f.price} currency={f.currency} />
          <div className="sl-line">
            <span>Price <b>{price(f.price, f.currency)}</b></span>
            <span>Worth <b>{price(e.low, f.currency)} to {price(e.high, f.currency)}</b></span>
            <span className={toneOf(middle)}>{fmtPct(middle, { digits: 0, signed: true })} to the middle</span>
          </div>
          <div className="rs-row">
            <Tag>{e.confidence} confidence</Tag>
            <Tag tone={second[0]}>{second[1]}</Tag>
            {(f.strong || []).map((k) => <Tag key={k}>{FAMILY[k]}</Tag>)}
            {f.weak?.length > 0 && <Tag tone="warning">Weak: {f.weak.map((k) => FAMILY[k].toLowerCase()).join(', ')}</Tag>}
            {f.peak && <Tag tone="warning">Peak profit</Tag>}
            {overdue && <Tag tone="warning">Review due</Tag>}
            {f.failed?.length > 0 && <Tag tone="critical">{f.failed.join(', ')}</Tag>}
          </div>
        </div>
      </button>
      {open && (
        <div className="sl-body">
          <div className="rs-stats">
            <Stat label="Smallest buy" value={fmtMoney(f.smallestBuyUsd, 'USD', { decimals: 0 })} sub={!f.lot ? 'Lot size not known yet' : `${f.lot > 1 ? `${f.lot} shares` : '1 share'}${share != null ? `, ${fmtPct(share)} of the portfolio` : ''}`} />
            <Stat label="Reviewed" value={day(e.reviewedAt)} sub={`Again by ${day(e.nextReview)}`} />
            <Stat label="Kind of company" value={TYPE[f.type] || '—'} sub={f.industry} />
          </div>

          <h3 className="sl-h">What could go wrong</h3>
          <ul className="sl-list">{(e.risks || []).map((r) => <li key={r}>{r}</li>)}</ul>
          <h3 className="sl-h">What makes it attractive</h3>
          <ul className="sl-list">{(e.strengths || []).map((r) => <li key={r}>{r}</li>)}</ul>
          <h3 className="sl-h">What would prove this wrong</h3>
          <ul className="sl-list">{(e.wrongIf || []).map((r) => <li key={r}>{r}</li>)}</ul>
          {e.secondRead?.note && (
            <>
              <h3 className="sl-h">Second read, {day(e.secondRead.at)}</h3>
              <p className="sl-text">{e.secondRead.note}</p>
            </>
          )}

          <h3 className="sl-h">Every valuation</h3>
          {(f.doubts || []).map((d) => <p key={d} className="sl-note">{d}</p>)}
          <div className="rs-table-wrap sl-methods">
            <table className="rs-table">
              <thead>
                <tr><th>Method</th><th className="num">Value, and against the price</th></tr>
              </thead>
              <tbody>
                {(f.methods || []).map((m) => (
                  <tr key={m.key}>
                    <td>
                      {m.label} {m.main && <Tag>suits it</Tag>}
                      <div className="sl-note">{m.note}{m.bear && m.bull ? `. Cautious ${price(m.bear, f.currency)}, optimistic ${price(m.bull, f.currency)}` : ''}</div>
                    </td>
                    <td className="num">
                      {price(m.value, f.currency)}
                      <div className={toneOf(m.gap)}>{fmtPct(m.gap, { digits: 0, signed: true })}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="sl-h">Rank among stocks that pass the checks</h3>
          <BarList rows={Object.entries(f.ranks || {}).filter(([, v]) => v != null).map(([k, v]) => ({ label: FAMILY[k], weight: v }))} max={1} format={(r) => `${Math.round(r.weight * 100)}`} />

          <h3 className="sl-h">Figures</h3>
          <dl className="rs-kv">
            {METRICS.filter(([, k]) => f.metrics?.[k] != null).map(([label, k, unit]) => (
              <div key={k}>
                <dt>{label}</dt>
                <dd>{unit === '%' ? fmtPct(f.metrics[k]) : unit === '$' ? `$${fmtBig(f.metrics[k])}` : fmtNum(f.metrics[k], 1)}</dd>
              </div>
            ))}
          </dl>
          <p className="rs-sources">Price of {day(f.asOf)}{f.companyDataAsOf ? `, company figures of ${day(f.companyDataAsOf)}` : ''}{f.latestResults ? `, latest results ${f.latestResults}` : ''}.</p>

          <div className="rs-row" style={{ marginTop: 12 }}>
            {insight && <button type="button" className="rs-btn" onClick={() => setReview(!review)}>{review ? 'Hide the full review' : 'Read the full review'}</button>}
            <SymbolLink symbol={e.symbol} name="Charts and news" />
          </div>
          {review && insight && <div className="sl-review"><Markdown>{insight.body}</Markdown></div>}
        </div>
      )}
    </article>
  );
}

const year = (v) => fmtPct(v, { digits: 1 });
const FUND_FIGURES = [
  ['Cost a year', 'expenseRatio', '%'], ['Dividend tax a year', 'dividendTax', '%'], ['P/E of its holdings', 'pe', 'x'], ['Model estimate a year', 'expectedReturn', '%'],
  ['Last year', 'return1y', '%'], ['3 years, a year', 'return3y', '%'], ['5 years, a year', 'return5y', '%'],
  ['Volatility', 'volatility', '%'], ['Worst fall, 5 years', 'worstFall', '%'], ['Fund size', 'totalAssets', '$'], ['Holdings', 'holdingsCount', 'n']
];
const figure = (v, unit) => (unit === '%' ? fmtPct(v, { digits: 2 }) : unit === '$' ? `$${fmtBig(v)}` : fmtNum(v, unit === 'n' ? 0 : 1));

function FundCard({ entry: e, insight }) {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState(false);
  const f = e.facts || {};
  const m = f.metrics || {};
  const second = SECOND_READ[e.secondRead?.result] || ['info', 'Second read to come'];
  const same = Object.entries(f.sameAs || {}).slice(0, 4);
  return (
    <article className="sl-card">
      <button type="button" className="sl-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        <div className="sl-head-main">
          <div className="rs-row">
            <span className="rs-sym">{displayTicker(e.symbol)}</span>
            <span className="rs-secondary">{f.name}</span>
          </div>
          <p className="sl-summary">{e.summary}</p>
          <div className="sl-line">
            <span>Expected <b>{year(e.low)} to {year(e.high)}</b> a year</span>
            <span>Costs <b>{fmtPct(m.expenseRatio, { digits: 2 })}</b> a year</span>
          </div>
          <div className="rs-row">
            <Tag>{FUND_GROUPS[e.group] || 'Fund'}</Tag>
            <Tag>{e.confidence} confidence</Tag>
            <Tag tone={second[0]}>{second[1]}</Tag>
          </div>
        </div>
      </button>
      {open && (
        <div className="sl-body">
          <h3 className="sl-h">Against the other funds</h3>
          <p className="sl-text">{e.versus}</p>
          <h3 className="sl-h">What could go wrong</h3>
          <ul className="sl-list">{(e.risks || []).map((r) => <li key={r}>{r}</li>)}</ul>
          <h3 className="sl-h">What makes it attractive</h3>
          <ul className="sl-list">{(e.strengths || []).map((r) => <li key={r}>{r}</li>)}</ul>
          {e.secondRead?.note && (
            <>
              <h3 className="sl-h">Second read, {day(e.secondRead.at)}</h3>
              <p className="sl-text">{e.secondRead.note}</p>
            </>
          )}
          {f.holdings?.length > 0 && (
            <>
              <h3 className="sl-h">Largest holdings</h3>
              <BarList rows={f.holdings.slice(0, 8).map((h) => ({ label: h.name || h.ticker, weight: h.weight }))} format={(r) => fmtPct(r.weight, { digits: 1 })} />
            </>
          )}
          {same.length > 0 && <p className="sl-note">At least this much is the same as: {same.map(([s, w]) => `${displayTicker(s)} ${fmtPct(w, { digits: 0 })}`).join(', ')}.</p>}
          <h3 className="sl-h">Figures</h3>
          <dl className="rs-kv">
            {FUND_FIGURES.filter(([, k]) => m[k] != null).map(([label, k, unit]) => (
              <div key={k}>
                <dt>{label}</dt>
                <dd>{figure(m[k], unit)}</dd>
              </div>
            ))}
          </dl>
          {f.expected?.basis && m.expectedReturn != null && <p className="sl-note" style={{ marginTop: 10 }}>Basis of the model estimate: {f.expected.basis}.</p>}
          <p className="rs-sources">In US dollars, dividends counted. Price of {day(f.asOf)}. Reviewed {day(e.reviewedAt)}, again by {day(e.nextReview)}. Shariah: {e.shariah}</p>
          <div className="rs-row" style={{ marginTop: 12 }}>
            {insight && <button type="button" className="rs-btn" onClick={() => setReview(!review)}>{review ? 'Hide the full review' : 'Read the full review'}</button>}
            <SymbolLink symbol={e.symbol} name="Charts and news" />
          </div>
          {review && insight && <div className="sl-review"><Markdown>{insight.body}</Markdown></div>}
        </div>
      )}
    </article>
  );
}

/** The two sets of stocks, each filled apart. */
const POOLS = [
  { key: 'world', title: 'Stocks from the rest of the world', empty: 'Up to 3 stocks are reviewed each night, Tuesday to Saturday.' },
  { key: 'pk', title: 'Pakistani stocks', subtitle: 'Only ones with a reason to beat the Meezan Pakistan ETF', empty: 'Nothing has earned a place yet.' }
];

export default function Shortlist() {
  const { research, saveResearch, insights, transactions, livePrices, exchangeRates, fxSeries } = useData();
  const [sort, setSort] = useState('gap');
  const [picking, setPicking] = useState(false);

  const data = useMemo(() => {
    const one = (kind) => research.find((r) => r.kind === kind)?.data || null;
    const all = research.filter((r) => r.kind === 'shortlist').map((r) => ({ ...r.data, symbol: r.symbol }));
    const funds = research
      .filter((r) => r.kind === 'fund' && r.data?.status === 'listed')
      .map((r) => ({ ...r.data, symbol: r.symbol }))
      .sort((a, b) => b.low + b.high - a.low - a.high);
    return { funds, listed: all.filter((e) => e.status === 'listed'), queue: one('review_queue')?.items || [], plan: one('plan')?.entries || [], health: one('automation_health'), finder: one('finder') };
  }, [research]);

  const listed = useMemo(() => {
    const gap = (e) => (e.facts?.price > 0 ? Math.sqrt(e.low * e.high) / e.facts.price : 0);
    const by = {
      gap: (a, b) => gap(b) - gap(a),
      quality: (a, b) => (b.facts?.ranks?.quality ?? 0) - (a.facts?.ranks?.quality ?? 0),
      smallest: (a, b) => (a.facts?.smallestBuyUsd ?? Infinity) - (b.facts?.smallestBuyUsd ?? Infinity),
      recent: (a, b) => String(b.reviewedAt).localeCompare(String(a.reviewedAt))
    };
    return [...data.listed].sort(by[sort]);
  }, [data.listed, sort]);

  const ask = async (asset) => {
    setPicking(false);
    const symbol = String(asset?.symbol || '').toUpperCase();
    if (!symbol) return;
    const items = [{ symbol, source: 'user', reason: 'You asked for a review', addedAt: new Date().toISOString().slice(0, 10) }, ...data.queue.filter((q) => q.symbol !== symbol)];
    await saveResearch('review_queue', '*', { items });
  };

  const portfolioUsd = useMemo(
    () => computePositions(transactions, livePrices, { displayCurrency: 'USD', fxRate: exchangeRates?.PKR || 278, fxSeries }).totals.marketValue,
    [transactions, livePrices, exchangeRates, fxSeries]
  );

  const problems = data.health?.problems || [];
  const count = (pool) => data.listed.filter((e) => poolOf(e.facts) === pool).length;
  const sorter = <Segmented label="Sort" value={sort} onChange={setSort} options={[{ value: 'gap', label: 'Below value' }, { value: 'quality', label: 'Quality' }, { value: 'smallest', label: 'Smallest buy' }, { value: 'recent', label: 'Newest' }]} />;
  return (
    <div className="rs-page">
      <div className="rs-header">
        <div>
          <h1 className="rs-title">Shortlist</h1>
          <p className="rs-subtitle">Reviewed stocks to choose from when you add money. Nothing here is a call to buy.</p>
        </div>
        <button type="button" className="rs-btn primary" onClick={() => setPicking(true)}><Plus size={15} /> Ask for a review</button>
      </div>
      {picking && <SymbolPicker onSelect={ask} onClose={() => setPicking(false)} />}

      {problems.length > 0 && <Notice>{problems.map((p) => <div key={p.key}>{p.text}</div>)}</Notice>}

      <Panel>
        <div className="rs-stats">
          <Stat label="Rest of the world" value={`${count('world')} of ${PLACES.world}`} />
          <Stat label="Pakistan" value={`${count('pk')} of ${PLACES.pk}`} />
          <Stat label="Funds" value={`${data.funds.length} of ${PLACES.funds}`} />
          <Stat label="Waiting for a review" value={data.queue.length} />
          <Stat label="Last search" value={day(data.finder?.lastSkim)} sub={data.finder ? `${fmtNum(data.finder.passed, 0)} of ${fmtNum(data.finder.checked, 0)} stocks pass the checks` : ''} />
        </div>
      </Panel>

      <Panel title="Plan" subtitle="What is being saved up for or waited for">
        {data.plan.length === 0 ? (
          <p className="rs-muted">Nothing planned yet.</p>
        ) : (
          <ul className="sl-list">
            {data.plan.map((p) => (
              <li key={p.id}>
                <b>{p.text}</b>
                <div className="sl-note">{p.reason} Look again {day(p.reviewOn)}.</div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Funds" subtitle="Compared with each other, best expected return first. Money goes here unless a stock has a clear reason to do better.">
        {data.funds.length === 0 ? (
          <Empty title="No fund reviews yet">Up to 2 funds are reviewed each night, Tuesday to Saturday.</Empty>
        ) : (
          data.funds.map((e) => <FundCard key={e.symbol} entry={e} insight={insights.find((i) => i.id === e.insightId)} />)
        )}
      </Panel>

      {POOLS.map(({ key, title, subtitle, empty }) => {
        const rows = listed.filter((e) => poolOf(e.facts) === key);
        return (
          <Panel key={key} className="sl-stocks" title={title} subtitle={subtitle} action={rows.length > 1 ? sorter : null}>
            {rows.length === 0 ? <Empty title="No reviews yet">{empty}</Empty> : rows.map((e) => <StockCard key={e.symbol} entry={e} insight={insights.find((i) => i.id === e.insightId)} portfolioUsd={portfolioUsd} />)}
          </Panel>
        );
      })}

      {data.queue.length > 0 && (
        <Panel title="Next to be reviewed" subtitle="Stocks in this order, and after them up to two funds a night">
          <ul className="sl-list">
            {data.queue.map((q) => (
              <li key={q.symbol}>
                <b>{displayTicker(q.symbol)}</b> <Tag>{SOURCE[q.source] || q.source}</Tag>
                <div className="sl-note">{q.reason}</div>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {data.finder?.lists && (
        <Panel title="What the last search found" subtitle="Each list is one way of looking at the market. Claude picks from all of them.">
          <ul className="sl-list">
            {Object.entries(LISTS).filter(([k]) => data.finder.lists[k]?.length).map(([k, label]) => (
              <li key={k}>
                <b>{label}</b>
                <div className="sl-note">{data.finder.lists[k].map(displayTicker).join(', ')}</div>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {data.health && (
        <Panel title="Scheduled runs" subtitle={`Checked ${new Date(data.health.checkedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`}>
          <div className="sl-runs">
            {Object.entries(data.health.tasks || {}).map(([k, t]) => (
              <div key={k}>
                <span>{t.name}</span>
                <span className="rs-muted">{t.at ? day(t.at) : ''}</span>
                <Tag tone={RUN_TONE[t.state] || 'info'}>{RUN_LABEL[t.state] || t.state}</Tag>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
