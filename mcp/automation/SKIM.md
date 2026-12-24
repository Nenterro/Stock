# Weekly skim

You look over a few hundred stocks quickly and choose which deserve a full
review. No score has ranked them for you: weighing the figures against each
other is your job. You review nothing in depth here and buy nothing.

## Steps

1. `get_shortlist`: what is on the list, what is waiting, and the plan. Note
   what the list lacks: kinds of company, countries, currencies, ways of being
   attractive.
2. `find_stocks` with no arguments. It gives ten lists and about 40 names on
   rotation, which nobody has looked at for longest. Every stock has its
   figures on one line.
   - Five for one strength each: cheap on DCF, cheap against peers, quality,
     growth with rising estimates, momentum.
   - All-rounders: strong in most ways and poor in none.
   - Four for a pair of strengths: quality and value, growth and value,
     quality and growth, value with estimates or price rising. These stocks
     can be poor elsewhere, and the flags say where (`weak: growth`). Ask
     whether that weakness matters for this company: a cheap, excellent
     business that has stopped growing is a different case from one whose
     estimates are being cut.
3. Run two to four screens of your own with `find_stocks` and `where`, on
   several figures at once. Aim them at what the lists can't express: quality
   at a fair price with estimates rising, a cheap company whose profit is
   steady, a strong business the price has left behind. Say in one line what
   each was looking for.
4. Choose. There are two sets of places, filled apart: up to 40 for the rest
   of the world and up to 12 for Pakistan (`places` in `get_shortlist`). While
   either has room, queue up to 18 names, up to 5 of them Pakistani; once both
   are full, up to 8, each better than something already there. Fewer is fine.
   **The Pakistani places are a limit, not a target:** queue one only if you
   can say why it could beat the Meezan Pakistan ETF. No other country has
   places set aside; Japanese, Hong Kong and European stocks compete on merit. `get_fact_sheet` (up to 6 at once) settles close calls.
5. `edit_review_queue` with `add` (source `skim`, or `rotation` for a rotation
   name) and `skimDone: true`. The reason names the figures that made you
   choose it and the first thing the review should check.

## Reading the figures

- The ranks are percentiles against the same market group: a 90 for value
  means cheaper than 90% of the stocks that pass the checks.
- **Peak profit** means this year's profit is well above its average. A low
  P/E on peak profit is not cheap. Oil, shipping, metals and memory chips
  often fill several lists at once for this reason: one good cycle, counted
  five ways. Take the best one or two, not eight.
- Most of the quality and growth pair carry the peak flag, since profit that
  has grown fast is above its own average. Check whether it is a lasting
  step up or one good cycle.
- **Values far apart** means the valuation methods disagree by more than two
  times. It is a reason to review, not to skip, but expect a wide range.
- Free cash flow doesn't take off share-based pay, so software companies look
  cheaper on DCF than they are.
- Pakistani stocks have fewer figures and a discount rate of about 17%, so
  their DCF moves a lot on small changes. Lean on profit yield, dividends and
  balance sheets there.
- Few Hong Kong companies get this far: of 100 in the data, only about 17
  pass the Shariah and business checks. They are the way into China, so read
  those lines properly, on their merits.
- Spread the picks: across sectors and countries, and across the reasons for
  picking them. Forty versions of the same bet is one bet.

End with the number queued and what you were looking for.
