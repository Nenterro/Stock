# Stock Tracker

Portfolio tracking for PSX equities, mutual funds and international holdings.
React + Vite frontend; a Node service on the home server does quote fetching,
FX, the asset universe and KTrade contract-note imports.

## Where things live, and how they ship

Two halves, two completely separate deployment paths. Confusing them is how a
fix gets written, tested, committed — and never actually goes live.

### Frontend — this repo

Everything here is frontend: `src/`, `public/`, `index.html`, the Vite and
Vercel config.

- Worked on locally, on the dev machine.
- Committed and pushed to **`main`** on GitHub.
- **Vercel builds `main` and nothing else.** Pushing to `main` is the deploy.

Work on a branch if you like, but nothing is live until it reaches `main`. A
commit sitting on a feature branch is not deployed, however finished it looks,
and neither is one sitting unpushed on a local `main`.

### Backend — the home server only

The Node API does not live here and is not in version control. It lives at
`~/Docker/stock-api` on the home server, is a service in
`~/Docker/docker-compose.yml`, and is edited in place over SSH.

A backend change is not live until the container is rebuilt. Pushing to GitHub
does nothing for it — there is nothing here to push.

**Do not add backend code to this repo.** `/backend/` is in `.gitignore` for
that reason. It was tracked here until September 2026, which meant one service
with two copies and nothing keeping them in step.

## Working on the backend

The SSH address, paths and commands are in **`CLAUDE.local.md`**, gitignored
because this repo is public. It loads automatically alongside this file. If it
is missing — fresh clone, different machine — ask rather than guessing.

The Dockerfile `COPY`s the source in, so a change needs a rebuild, not a
restart:

```bash
cd ~/Docker && docker compose up -d --build stock-api
```

`~/Docker/stock-api/data` is a mounted volume holding the asset universe and
price caches. It survives rebuilds — and it is worth knowing it exists before
blaming the code for stale prices.

Gmail credentials for the KTrade importer are in `~/Docker/stock-api/.env`,
never in source control.

## Signing in and syncing

The account, transactions and settings are in PocketBase, a separate service
from the price backend. Its token expires (14 days unless changed in its admin
settings) and nothing extends it but the app: `src/store/session.js` renews it
on launch, on return to the tab and every 30 minutes while open.

- An expired or refused session keeps the account and all local data. Only
  Sign Out in Settings deletes local data, and it warns about unsent changes.
- PocketBase does not refuse a stale token on a list request. It answers as if
  nobody were signed in: 200 with an empty list. Never treat an empty or failed
  read as "deleted on the server" without `session.wasSignedInAt()`.
- `syncAll()` returns `{ ok, reason, error }` and does not throw.

## Research features and the MCP server

Claude is the analyst here, through Claude Code rather than an API key: the
`stock-tracker` MCP server in `mcp/` (registered in `.mcp.json`) gives any
Claude Code session in this repo tools to read the portfolio and market data
and to write analyses back into the app.

- `mcp/` runs on the dev machine, not the server. It is the one exception to
  "no backend code here": it is a local tool, and it imports the app's own
  `src/utils/portfolio_math.js` and `portfolio_analytics.js` so Claude and the
  app compute identical numbers. Keep those two files free of browser and
  React imports.
- Credentials live in `mcp/.env` (gitignored; template in `mcp/.env.example`):
  the E2EE PIN and the backend write token. The account signs in with
  Google, so there is no password: `node mcp/scripts/login.js` does the
  OAuth flow once and saves the session to `mcp/.auth.json` (gitignored),
  which the server refreshes on every start. If it has gone unused past the
  token lifetime, run the script again. The server
  decrypts and re-encrypts exactly like `src/utils/crypto.js` - change one,
  change both.
- What Claude writes lands in two PocketBase collections synced like the rest:
  `stock_insights` (analyses, shown on Insights and per-symbol pages) and
  `stock_research` (`{ kind, symbol, data }` records: `watch`, `note`,
  `targets` (symbol `*`), `settings` (symbol `*`)). Transaction writes are off
  unless `ALLOW_TRANSACTION_WRITES=true`, and always preview first.
- Smoke test: `node mcp/scripts/check.js [tool] ['{json args}']`.

The backend side of the research features (all in `~/Docker/stock-api/lib/`):
`fundamentals.js`, `holdings.js` (fund look-through: complete daily
holdings files from iShares for ISDE/ISDU/ISWD via `providers/ishares.js`,
top 10 from justETF/Yahoo for other funds), `technicals.js`,
`screener.js` (nightly snapshot in `data/screener.json`), `overrides.js`
(manual fund/fundamentals data, `data/overrides.json`), `taxonomy.js` (one
sector vocabulary across PSX, Yahoo and justETF). Write routes need
`Authorization: Bearer $STOCK_API_WRITE_TOKEN`.

### Models, and when they run

Backend jobs (`lib/jobs.js`, Pakistan time; status at `/api/jobs`):

- **daily 00:00** - today's quotes for the global universe members
  (`globalUniverse.refreshQuotes`; membership changes only monthly), then the
  screener build (PSX + global rows, technicals on adjusted
  closes), then the market-wide models in `lib/models/`: expected returns per
  market and fund (`expectedReturns.js`, written to `data/expected_returns.json`),
  per-stock valuation (`valuation.js`: two-stage earnings model solved for
  implied return / implied growth / fair value, plus peer multiples) and factor
  scores (`scores.js`: percentiles vs market and sector, composite with
  coverage), then statements discovery and the archive top-up (see below),
  then the data-quality report (`dataQuality.js`). Two steps added on
  25 November 2026: `estimate revisions` before the screener
  (`fundamentalsGlobal.refreshRevisions`, one earningsTrend call per global
  stock, skipped unless the last refresh is 6+ days old) and `signal quality`
  after it (below).

Prediction archive and signal quality (`lib/predictions.js`, since
25 November 2026): each screener build archives every stock's model outputs
with its price and market cap, weekly, to `data/predictions/<date>.json.gz`.
The daily `signal quality` step scores every pair of snapshots 1, 3, 6 and
12 months apart, within each market (rank IC per signal, top-minus-bottom
quintile return, the implied return's calibration slope, and its IC on
stable vs volatile and peak earnings) into `data/signal_quality.json`;
`/api/models/signal-quality`, MCP `get_signal_quality`. Price returns, with
the market-cap ratio taking over across splits. Recorded before the
outcome, across the whole universe: this, not a backtest, is how the stock
signals get validated.
- **monthly, 1st, 00:00** - global universe (`globalUniverse.js`, ~5,100 stocks
  on IBKR markets), global fundamentals (`fundamentalsGlobal.js`, one Yahoo
  call per stock), global risk statistics and the report archive index, then
  the daily steps.

Global units: Yahoo quotes London prices in pence but market caps in pounds,
so market caps are never rescaled (until October 2026 they were, which
understated 740 UK rows 100x and gave them FCF yields of 500%+). Debt, cash
and FCF reported in another currency than the listing (TSM: TWD vs USD) are
converted at today's rate instead of being dropped, so the AAOIFI ratios
(`debtToMarketCap`, `cashToMarketCap`, on today's market cap) exist for
foreign filers too; `statementsConvertedFrom` names the reporting currency.
The third AAOIFI test, `interestIncomeToRevenue` (with `interestIncomeAsOf`),
comes from Yahoo's fundamentals-timeseries endpoint (`yahoo.timeseries`):
reported interest income over revenue for the same period, trailing 12
months where Yahoo has the pair, else the latest annual, nothing older than
24 months. Fetched with the monthly global fundamentals; all three ratios
are `screen_stocks` filters.

The same timeseries call brings trailing and annual net income, EPS and
share counts for the earnings check (`lib/earningsCheck.js`). It runs in
`mergeFundamentals`, before the scores, valuation and expected returns see
the P/E:
- one-off gains and charges (trailing net income over 1.5x or under 1/1.5x
  the last annual, *and* far from the forward P/E in the same direction)
  are normalised. Gains go to the higher of annual and forecast, charges to
  the lower;
- an EPS that disagrees with net income / shares is rescaled only when the
  quote EPS is that statement EPS, the share count matches market cap /
  price, the last annual passes the same test and the currencies match;
  otherwise it is only flagged (`earningsFlags`), because bad Yahoo share
  counts, dual share classes and Up-C structures make most mismatches
  structural.

The raw P/E stays in `peTTMReported` and the reason in `earningsCheck`.
Counts are in the data-quality report (`earningsAdjusted`). After changing
the stored figures, backfill with `POST /api/fundamentals-global/backfill-interest`
(about 11 minutes) rather than waiting for the monthly run.
FCF yield is left out for Financial Services (insurers' and banks' cash flow
is customers' money) and above 50% (data errors); it feeds the value score.
UK listings with no Yahoo profile (no sector, no industry) and "<name> Ord"
asset managers are investment trusts: `kind: 'fund'`, not scored as stocks.

PSX preference shares (names with "(Pref)" or "(PRS)") have `kind:
'preference'`: in the screener, left out of the models and the data-quality
coverage.

Portfolio models run on demand, in `src/utils/models/` (shared by the Planner
page and the MCP tool `build_model_portfolio`): `risk.js` (monthly USD
returns, short histories filled from KSE-100 TR / S&P 500, Ledoit-Wolf),
`optimize.js` (Black-Litterman, constrained mean-variance, min-variance,
max-Sharpe, risk parity), `simulate.js` (block-bootstrap projection of the
contribution plan, stress tests), `construct.js` (policy sleeves, views, the
end-to-end run), `pipeline.js` (data in, everything out). Tests: `npm test`
here, and `node --test test/*.test.js` in `~/Docker/stock-api`.
`node mcp/scripts/bench-construct.mjs` caches one real input set and times
a full run offline.

Model choices made in the November 2026 review (change them knowingly):
- Defaults are unconstrained (since 2026-11-11): `DEFAULT_SLEEVES` has the
  policy mix as the Black-Litterman reference only, no bounds
  (`POLICY_SLEEVES` keeps the old ranges), and the sector/industry/market
  caps are off unless passed. The optimiser is an input to judgement; run it
  several ways.
- Mean-variance is solved by ADMM (OSQP-style, `admmQP`), finished with an
  exact projection; projected gradient with Dykstra is only the fallback. A
  full run with ~80 concentration limits went from 10+ minutes to ~2 s, with
  the same optimum.
- Stock views (`assetView`) = market expected return + 40% of the gap to the
  stock's valuation implied return + a tilt of up to +/-2.5 points from the
  non-value factor scores, less dividend yield x withholding at source
  (`dividendTaxRate`: US 30% for a Pakistan resident, UK/HK/SG 0%, Irish
  UCITS 0%, PSX 15%). The 40% (`VALUE_WEIGHT`) is a prior:
  `calibratedValueWeight` moves it toward each market's measured
  calibration slope once the prediction archive has 3+ independent periods.
- View confidence = data coverage x `reliability()` (since 25 November
  2026): cut for volatile earnings (`earningsCv`), trailing earnings above
  normal (`normalisation`), flagged EPS, falling analyst estimates
  (`epsRevision90d`), and research verdicts. The optimiser's biggest picks
  had been its biggest errors (peak-cycle tankers and refiners trusted as
  much as steady compounders).
- Older research verdicts reach the optimiser (a control since December 2026)
  through `mcp/lib/theses.js` (the
  Personal Investment theses' front matter; `build_model_portfolio`
  `applyResearch`, and the weekly run): `rejected` names are left out until
  their `review` date unless held; `needs-review` halves confidence;
  `cycle: peak` halves it for the whole industry; a thesis `impliedReturn`
  replaces the model's valuation.
- Analyst estimate revisions (`epsRevision90d`, `revisionBreadth`) are
  momentum metrics in `scores.js`, global stocks only.
- Views in the same market share an error (`MARKET_VIEW_SD`, 3 points,
  via a non-diagonal Omega), so many stocks from one market don't add up to
  certainty about that market.
- `riskAversion` comes from research settings (2 = half Kelly, set
  2026-11-11); without it, the value that makes the policy mix optimal.
- The projection draws an error in expected returns per path (1.5 points
  common, 1-3 per sleeve, Pakistan largest); `driftSd: false` turns it off.

Valuation design choices worth knowing before changing `valuation.js`:
required return per market is calibrated to the median implied return of
that market's stocks (so upside is relative to the market; the CMA stays the
absolute view); US listings of foreign companies are calibrated separately
against their home market's USD return; unknown ROE (all of PSX) defaults to
1.25x the market's CMA required return; PSX growth uses profit after tax, not
EPS, because published PSX EPS isn't restated for splits.
Earnings are normalised (`earningsYieldNormalised`: trailing and up to four
earlier years, grown to today at 4% global / 10% PSX, averaged; applied as a
multiple of trailing clamped to 0.25-2.5), and growth is not extrapolated
when trailing earnings are over 1.5x normal: peak earnings (refiners and
tankers in 2026) were the optimiser's largest error. PSX's expected real
return carries a 3-point haircut (`realReturnHaircut` in
`model_assumptions`): its realised dollar return has run well below its
earnings yield (10.3% a year over 2016-2026 against about 12% expected).

PSX corporate actions come from `lib/psxEvents.js`:
- Sarmaaya's payouts have dated rows only from about 2023; its older rows are
  empty placeholders (date 0000-00-00).
- Dividends and bonus issues before that come from Yahoo (`SYMBOL.KA`).
  Yahoo restates old dividends per today's share, so each one is multiplied
  back by the splits Yahoo records after it.
- Until October 2026 the adjusted series had no dividends before 2023 at
  all, which understated PSX total returns by the dividend yield (4–10% a
  year).

- Rights issues and face-value changes are in neither feed. They come from the
  company's PSX announcement titles (`announcementEvents`, cached a day).

PSX price history is adjusted on the way in (`lib/adjust.js`): weekend rows
dropped, splits/bonuses/dividends back-adjusted into `adjClose` (event feed
where it has the event, PSX's 10% circuit breaker to detect the rest). Raw
`price` is kept for valuing holdings; every return, risk and model figure uses
`adjClose`. KSE100TR / KMI30TR are total-return estimates of the price indices.
- An event explains a circuit-breaking move when what's left after taking it
  out is an ordinary trading move. Before October 2026 a dividend had to match
  the drop within 4 points; a dividend plus a 5–9% trading day was taken out
  as "unexplained" and then applied again, overstating past returns by the
  dividend.
- Rights issues with terms in the title ("98.76% at ... Rs.10") use the
  theoretical ex-rights price; without terms the observed move is taken out
  and labelled `rights`/`announcement`. Face-value changes try ratios 2, 2.5,
  4, 5 and 10.
- Only moves left unexplained (`source: 'detected'`) reach the data-quality
  report.

### PSX financial statements

PSX publishes balance sheets and cash flows only as results PDFs, nearly all
scanned, so they are captured with Claude reading the pages
(`lib/statements.js` in the backend):

- the daily job's `statements discovery` step queues results filings for tier 1
  (holdings, watchlist, planner targets, pushed hourly by the main MCP server:
  every filing PSX lists) and tier 2 (Shariah PSX stocks trading >= PKR 10m a
  day: latest annual + latest interim). The backend renders pages with poppler:
  for long reports, the statement pages found in the text layer (headings may
  break over two lines), else the ten pages from a balance sheet found on its
  own, else the first 40.
- `mcp/scripts/extract-statements.sh` (cron on the home server, 01:30 PKT)
  runs one headless `claude -p` session per filing with only
  `mcp/statements-server.js` and `Read`, following `mcp/statements/EXTRACT.md`.
- every submission is validated: the balance sheet must balance within 1%, and
  profit must match PSX's own annual or quarterly table (single or summed
  quarters) within 1.5%. Failures are held as needs-review, never stored.
- held filings are rechecked every night in the discovery step
  (`statements.recheckHeld`), no Claude needed: most are held only because
  PSX hasn't published that period yet, so the stored extraction is accepted
  once it matches. One that still misses after PSX adds figures is read
  again once (`MAX_REREADS`), then waits for review.
- accepted figures (PKR thousands) feed ROE, ROA, debt/equity, current ratio,
  receivables/revenue, cash and debt to market cap, and FCF yield into
  fundamentals and the screener. ROE uses the latest annual filing; with only
  an interim captured it is annualised and `roeBasis` says so.

Status: MCP `get_statements` (no symbol) or `/api/statements`; retry a held
filing with `retry_statement`.

The live metrics (`statements.allPeriods` → `metricsFor`) use both stores:
- the live filings;
- the annual reports read from the report archive (below). A live record
  wins for the same period end.

The daily `archive top-up` step (`archiveExtract.topUpLatest`) queues the
latest annual report of every trading PSX stock at priority 1000. Companies
whose latest annual the live capture already has
(`statements.coveredSymbols`) are skipped, so no report is read twice. This
is where ROE comes from for PSX stocks outside the live tiers.

`extract-archive.sh` reads only priority >= 1000 (`minPriority: 1000`) and
yields while the statements run is going. The statements cron runs with
`STATEMENTS_MAX=80`.

The archive serves an empty body for reports it lists but hasn't stored
(most FY2026 annuals in October 2026). Its numeric ids are PSX document ids,
so `downloadReport` falls back to `dps.psx.com.pk/download/document/<id>.pdf`
(slow: ~90 KB/s, 3-6 minutes a report). The headless MCP client
(`mcp/lib/backend.js`) gives `next` calls 14 minutes and never resends a
timed-out request to the fallback URL: that used to run `next` twice and
claim a second report.

`get_data_quality` reports coverage for `psxShariahLiquid` (Shariah, >= PKR
10m a day: what PSX picks are made from) separately from all of PSX.

Statements more than 21 months old are ignored
(`MAX_STATEMENT_AGE_MONTHS`): an old balance sheet is worse than none,
because it looks complete. Since October 2026 this covers most liquid PSX
stocks: grade-A Shariah names went from 0 to 33 when it was connected.

### Report archive

- `lib/archive.js` indexes the report archive at financials.psx.com.pk: 684
  companies with about 22k annual and interim reports from 2013. Archive
  "years" are sometimes off by one, so the extracted period end is the truth.
- `lib/archiveExtract.js` reads annual reports into `archive_statements`
  (about 3,000 periods, mostly read for a historical backtest that was
  removed on 1 November 2026: too much subscription usage for what it gave).
  - Text reports: the backend finds the statements as a cluster of
    headings (balance sheet, then P&L or "comprehensive income", then cash
    flow, unconsolidated first) and passes their text.
  - Scanned reports (about 25%): contact sheets, then chosen pages
    rendered in full.
  - Checks: both years' balance sheets must balance; the cross-year check
    compares each report's comparative column with the neighbouring
    report; EPS × shares vs profit only warns.
  - Per-share figures are never unit-scaled.
- Extraction runs through `mcp/archive-server.js` + `mcp/archive/EXTRACT.md`
  + `mcp/scripts/extract-archive.sh` (nightly cron on the home server, stops
  early on a usage limit). Status: `/api/archive/status`.
- When the archive site is down it can answer 404 for everything (24 Oct
  2026: 1,134 reports written off in 14 minutes). Three not-founds in a row
  now stop the run and go back in the queue. 404s that came in a burst (10+
  in an hour) are requeued by `retryTransientFailures`, which the daily top-up
  step runs.

### The shortlist (since 24 December 2026)

How stocks are chosen. The 0-100 score no longer decides what gets reviewed
or bought: on 23 December 2026 other sensible weightings kept only 61% of its
picks (median of 500), and its one blended fair value hid that DCF and peer
multiples were more than 1.5x apart for 59% of stocks. It stays as a control.

1. **Find** (`src/utils/models/finder.js`, pure). Pass/fail checks, then ten
   lists: DCF, peers, quality, growth with rising estimates, momentum,
   all-rounders (top third in most of five families, bottom fifth in none;
   related figures form one family, so P/E and P/B count once), and four
   `PAIRS` (top third in two particular families, weak elsewhere allowed and
   flagged; all-rounders left out, and peak profit left out where value
   counts). Plus 40 names on rotation, so all of the roughly 1,200 that pass
   are seen about twice a year. Sizes were set on that day's data: 164 names
   on the first six lists, 52 more from the pairs.
2. **Skim** (weekly, `SKIM.md`): Claude reads one line of figures per stock,
   runs its own screens on several figures, and queues names with a reason.
3. **Review** (nightly, `RESEARCH.md`): a full review with a value range. It
   carries **no buy, watch or avoid**. `save_review` checks the figures it
   quotes against the data and refuses a mismatch.
   Places (`src/utils/models/places.js`) come in three sets that never compete
   for a place: up to 40 for the rest of the world, up to 12 for Pakistan and
   up to 10 for funds. They are limits, not targets, and no other country has
   places set aside.
4. **Funds** (`FUNDS.md`, `mcp/lib/funds.js`, kind `fund`): after the stocks,
   up to two a night while any wait, then every six months. The review gives
   an expected return a year after cost and tax, against its rivals. The user
   wants funds as the core and single stocks around them (core and satellite),
   with no fixed split: a stock needs a reason to beat the best fund for its
   own market. Return comes first; spreading out wins only when it is material
   and the return given up is shown.
5. **Second read** (`CHALLENGE.md`): an independent session on every newly
   listed or revised review.
6. **Decide** (`DECIDE.md`, `get_decision_brief`, `price_moves`): only when
   the user has money, across the list, the holdings, the funds and the plan.

- `src/utils/models/valuations.js` works out each method apart (DCF in three
  cases, no growth, excess return, dividends, mid-cycle, five peer multiples,
  its own past P/E), marks those that suit the kind of company, and gives their
  range. Never average them. The base DCF is the backend's, so the app shows
  one DCF. Free cash flow does not take off share-based pay.
- `forwardPE()` drops forward P/Es that look like they predate a share split
  (28 stocks on that day, mostly Japanese: Keyence at 8 against 34 trailing).
- Global company figures refresh monthly, prices nightly. Reviews read
  `get_fundamentals` for newer results.
- `mcp/lib/shortlist.js` holds the records (research kinds `shortlist`,
  `review_queue`, `finder`, `plan`, `control`; its header describes them) and
  the nightly `refresh`, which queues a review on new results, a 15% move, a
  10-point cut in estimates, a failed check or after three months. App:
  `/shortlist` (`src/pages/Shortlist.jsx`), where the user can also ask for a
  review.
- Judging it: `control` records the shortlist and the old score's picks each
  week, before the outcome, Pakistan and the rest of the world apart. The
  monthly bookkeeping scores the first against MZNPETF and the second against
  ISWD, in equal parts, with running totals.
- Hong Kong board lots differ by company, so a review of a `.HK` stock has to
  give `lot`; without one the smallest purchase is shown as unknown.

### Investment automation (`mcp/automation/`)

Runs on the home server from cron (UTC; Pakistan is UTC+5), using the
server's clone of this repo (`~/stock-tracker`, pulled nightly at 21:50) and
its `mcp/.env`, which since November 2026 also holds the E2EE PIN and login
session, so it can read the portfolio unattended. Transaction writes are off
there. The Claude tasks run on the Max plan: Sonnet 5.6 since 24 December
2026 (Opus before), except `challenge`, on Opus 5.6, so that a stronger model
checks what Sonnet wrote. `mcp/scripts/` runs on Sonnet 5.6 too. The models
are named in the scripts, never by alias, so that a change is a commit.

- `cron.sh <task>` runs `run.mjs` (plain code, no Claude):
  - `alerts`: nightly 21:55. Then, in the same run, `shortlist` (refresh and
    queue) and `health`.
  - `health` (`health.mjs`): every run leaves its state in
    `~/stock-automation/status/<task>`; a failed or missing run raises an
    "Alert:" insight and a notice on the Shortlist page, at once when a Claude
    task fails. Added after an expired Claude login stopped every run from 18
    to 21 December 2026 with nothing said. A new cron entry needs a line in
    `MAX_GAP`.
  - `models`: Tuesday 09:00. Optimiser variants, a control only.
  - `bookkeeping`: the 1st at 06:00. Forward-test returns and ledger scoring,
    with the weights in force when the month began.
- `claude-task.sh <task>` runs one headless session per task, instructions in
  `<TASK>.md`. Only one runs at a time (a shared lock), with only that task's
  tools:
  - `watch`: nightly 22:05.
  - `skim`: Monday 22:15 (an old `pack` cron line runs it too).
  - `research`: Tuesday to Saturday 22:15, 3 reviews a run (`RESEARCH_NAMES`).
  - `challenge`: nightly 01:30, up to 4 second reads (`CHALLENGE_NAMES`).
    Exits without a session when there is nothing to read.
  - `audit`: Sunday 22:15, weekly.
  - `signals`: the 2nd at 03:00. Scores the policy's Pakistan sizing signals
    into `research/pakistan-signals.md` and a "Pakistan signals" insight.
  - `trader-news` (weeknights 21:30, after the US close) and
    `trader-fundamental` (Saturdays 06:00): the two Claude traders of the
    paper-trading forward test (`TRADER_NEWS.md`, `TRADER_FUNDAMENTAL.md`).
    Each runs on its own desk, `~/stock-automation/traders/<id>/`
    (`brief.json` from the nightly paper run, `journal.md`, `theses/`), with
    market and news tools only and deny rules on the records, the other desk
    and the logs, so its record stays independent. It writes `orders.json`;
    the next paper run checks it in code (`strategies.ordersFromClaude`:
    universe or core funds, $300+, 20% per name, position limit, reason and
    "wrong if" required), archives it with a decision ledger under
    `strategies/claude/<id>/`, and fills it at the next close. Own lock, so
    they don't wait behind the other tasks.
- `cron.sh paper`: weeknights 23:30, after every market's close. The
  strategy forward test (paper trading, `mcp/paper/`, since 25 November
  2026): about 18 strategies (System, optimiser at risk aversion 1/2/4,
  monthly rotation, frequent rules-based trading, trend, fund trend timing,
  chart patterns, mean reversion, equal weight, Pakistan timing, ways of
  adding new money, benchmarks) each trade $30K of paper money under frozen
  rules (`strategies.mjs`; a change means a new `version`). Decisions at a
  close fill at the next close; costs by market in `engine.tradeCost`;
  dividends net of withholding; splits handled. Universe fixed per month
  (250 global Shariah stocks by liquidity + 60 PSX). A monthly draw of 1,000
  random 20-stock portfolios is the luck test. Records in the Personal
  Investment repo under `strategies/` (rules, state, trades, scoreboard);
  weekly "Strategy scoreboard" insight. Pattern definitions are in
  `paper/indicators.mjs`, on closes plus volume (PSX has no highs and lows).
  History now carries open/high/low/volume for Yahoo symbols.
- Cron runs entries with `sh` (dash): no bash-only syntax in the crontab
  (a `10#` in the old fortnightly audit line silently stopped it from ever
  running until 25 November 2026).
- Outputs land in the app (Insights; research records `model_snapshot`,
  `automation_state`, `automation_health`, `forward_test` and the shortlist's) and in the private Personal Investment
  repository. That repository is a bare repo at `~/personal-investment.git` on
  the server, with a working clone at `~/personal-investment`, and the
  gitignored `Personal Investment/` folder here is another clone. Each run
  pulls it before working and commits and pushes after; interactive sessions
  pull at the start.
- Logs: `~/stock-automation/logs/`. Cron backups: `~/crontab.bak-20261112`, `~/crontab.bak-20261125`.
- `node mcp/automation/run.mjs <task> --dry --pi "<path>"` runs a task here
  without writing anything.

### News and geopolitics

`lib/news.js` in the backend collects 20 RSS feeds every hour and keeps 90
days of articles, de-duplicated across sources. Pakistani sources include
Business Recorder, Dawn, Tribune and The News. Global ones include Bloomberg
and FT (headlines and RSS summaries only, since they're paywalled; article
pages are never fetched), Nikkei, SCMP, CNBC, BBC, Arab News, Middle East
Eye, OilPrice and the Fed.

`mcp/scripts/news-digest.sh` runs nightly at 02:30 PKT from cron on the home
server. It starts one headless `claude -p` session with
`mcp/news-server.js`, following `mcp/news/DIGEST.md`. That session tags the
articles that matter (importance 1-3, themes, markets, sectors, symbols),
writes the daily brief and updates the risk register (severity 1-5,
direction, history, evidence). Untagged articles in the batch count as
importance 0.

Access:
- MCP tools: `get_news`, `get_geo_brief`, `get_risk_register`.
- App: Insights, under "News & risks", and "In the news" on each research
  page.

News never changes the models automatically. It informs stress-scenario
choice, explicit Black-Litterman views and reviews.

Conventions every layer relies on: ratios and returns are fractions (0.12 =
12%), money is in full currency units (PSX publishes thousands; scaled on the
way in), missing data is `null` never `0`, and every fundamentals or holdings
payload carries `sources` and an as-of date.

Data sources worth knowing before debugging: since October 2026
dps.psx.com.pk answers 403/404 on `/timeseries` and `/symbols`, so PSX price
history and index history come from Sarmaaya's REST API; PSX company and ETF
pages still scrape fine and supply fundamentals and index constituents.

## This repo

```bash
npm run dev
npx vite build
npm test          # analytics unit tests (node:test)
```

- The repo is **public**. No secrets, tokens, internal addresses or
  server-side config in committed files.
- The frontend reads the backend over HTTPS through the home server's reverse
  proxy — see `CLAUDE.local.md` for the hostname and routing.
- There is a fair amount of scratch still tracked at the repo root
  (`modal_*.txt`, `restored_*.jsx`, `scratch/`, loose `test_*.js` and `*.py`).
  Some of it is not even from this project. Worth clearing out; left alone so
  far only because none of it is a deployment hazard.
