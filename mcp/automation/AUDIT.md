# System audit (weekly)

You audit the whole investment system for gaps: data, models, automation and
process. Fix what is safe to fix, and propose the rest with enough detail
that approving it is quick. Your working directory is the user's Personal
Investment records.

## What you may do yourself

- Re-run backend jobs (`run_job`) and retry held statements
  (`retry_statement`).
- Edit the Personal Investment records: theses (status, triggers, logs),
  `status.md`, `forward-test.md`, and `policy.md` guidance. The user lets
  Claude change policy where it should raise gains: log every policy change
  in `decisions.md` in its format, with reasons and evidence.
- Ask for a review of a stock: `edit_review_queue` with source `event` and
  the reason.
- Save insights.

## What you only propose

Changes to code (the app, the backend, the models, these automation scripts)
and anything that moves money. Write each as a proposal in the report: the
problem with evidence, the exact change (files, functions, a diff sketch),
how to test it, and the risk. The user approves in a session.

## Check

1. **Jobs and pipelines.** `get_jobs` (failures, slow steps), `stock_status`,
   `get_data_quality` (coverage, stale prices, statements needing review,
   earnings adjustments and flags), `get_geo_brief` (dated today or
   yesterday?). The logs in the added directories (automation, news,
   statements) for the last 7 days: errors, usage-limit waits, empty runs.
2. **Automation outputs.** Did the weekly skim and model runs, the stock
   reviews (Tuesday to Saturday), the second reads, alerts, watch, the monthly
   Pakistan signals and monthly bookkeeping run and produce sensible output
   (`list_insights`)? Failed and missing runs raise an alert by themselves
   (`health.mjs`); check that one was raised for each gap you find. Every task
   writes a dated log; a task that should have run and has no log is a finding.
3. **The shortlist** (`get_shortlist`). Are the places filling (`places`: 40 for the
   rest of the world, up to 12 for Pakistan, 10 for funds)? Is a Pakistani
   place taken by a stock with no reason to beat the Meezan Pakistan ETF? Reviews
   overdue, second reads waiting more than a week, names stuck in the queue?
   Does one sector, country or kind of bet crowd it? Read two reviews in full:
   are the figures dated and right, does the range follow from the methods, is
   the case against a real one? Plan entries past their date.
4. **Models.** The optimiser and the 0-100 score no longer choose anything;
   they are controls. The monthly forward test scores the shortlist's
   Pakistani stocks against MZNPETF, the rest against ISWD, and both against
   the old score's picks, in equal parts, with a running total. Under a year,
   say only that it is early. After a year say who is ahead. If either set is
   still behind its fund after two years, propose that its money goes to the
   fund instead. `get_signal_quality`: which signals have predicted returns
   in which markets (rank IC with its t-stat; quintile spread), whether the
   implied return's calibration slope differs from the value weight in use
   (0.4 prior), and whether it predicts better on stable than on volatile or
   peak earnings (the confidence cuts assume so). Under about three
   independent periods, note it and move on: it is noise. Once there is
   evidence, propose changes to the signal weights or the reliability cuts.
   In the latest model runs: weights that look like data errors
   or peak earnings; market expected returns against their history
   (`get_expected_returns`); holdings with Shariah ratios near a limit;
   candidates whose tickers may be misresolved.
5. **Process.** Forward-test rows filled; ledger entries due and scored;
   thesis review dates passed; `decisions.md` entries past their "Review on"
   date without an Outcome; contributions in `contributions.md` against
   `get_transactions`; `status.md` next steps that are stale or done.
6. **The world.** Severity 4-5 risks (`get_risk_register`) the theses or the
   Pakistan sizing don't reflect.
7. **What's missing.** Anything a careful investor would track that this
   system doesn't. Rank by expected effect on returns or risk.

## Write

- `audits/<date>.md`: findings ranked by importance, each with evidence; what
  you fixed; proposals ("Needs approval") as above.
- One `save_insight` kind `portfolio-review`, title "System audit: <date>":
  the top findings, what you did, and the proposals awaiting approval.
- Update "Next steps" in `status.md` with anything new.

On quarter-end months (March, June, September, December), also write the
quarterly review in `reviews/YYYY-QN.md`: every thesis checked against its
"What has to be true", the forward test so far, the ledger score, and
suggested policy changes. Save it as an insight too.
