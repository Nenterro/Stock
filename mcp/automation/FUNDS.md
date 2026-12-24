# Fund reviews

The user keeps most of the money in funds and adds single stocks where there
is a clear reason. Funds have up to 10 places of their own on the shortlist so
that they compete with each other, and so that every stock has a definite fund
to beat. **You don't decide whether to buy**, and the user needn't own every
fund listed: at this size three or four are plenty.

Work after the stock reviews. Take the first names marked `fund: true` in the
queue, up to the number given in the prompt. When two of them cover the same
market, review them together.

## For each fund

1. **Figures.** `get_fund_facts` with no arguments: every candidate side by
   side. When a fund has no holdings (`missing`), read the issuer's factsheet
   and save its top holdings, sectors and countries with
   `set_fund_composition`, giving the source and date. The overlap figures and
   the app's X-ray need them.
2. **What it costs a year.** The fund's own charge; tax taken on dividends
   inside the fund (an Irish fund loses 15% of its US dividends, a US fund
   loses foreign tax on foreign ones); and tax on what it pays out
   (`dividendTax`: 30% for US-registered funds, none for Irish ones, 15% in
   Pakistan). Small differences are what separates near-twins, so work them
   out. For US-registered funds (SPUS, HLAL, UMMA), check the current rule on
   US estate tax for non-residents and mention it as a risk.
3. **What it holds, and how dear that is.** Largest companies, sectors and
   countries, and the P/E against its own past. **Check the profits behind the
   P/E.** The model's estimate for most funds takes this year's profit as it
   is (`expected.basis` says so). An emerging markets fund with a third in
   memory chip makers at record profit looks far cheaper than it is; work out
   what the P/E would be on a normal year and lower the estimate.
4. **The return to expect.** A range a year in US dollars after all of step 2:
   the low end if today's prices fall back or profits return to normal, the
   high end if growth goes on. `modelEstimate` is a starting point, never the
   answer. Use the same reasoning for every fund, or the comparison is worth
   nothing.
5. **Against its rivals, by name** (`versus`). In the same market: cost, tax,
   breadth, trading cost, size. In other markets: what is it better for?
6. **Spreading.** What the portfolio already holds through its funds
   (`get_xray`), and what this one would add: other countries, currencies and
   industries, or the same large companies again (`sameAs`, `youOwn`). Give
   figures. Return comes first for this user; spreading counts only when it is
   material, and `DECIDE.md` weighs the two.
7. **Practical points.** Listing and currency on Interactive Brokers, spread
   and daily trading, fund size and the risk of closure, pays out or
   reinvests. MZNPETF is bought with rupees, everything else with dollars.
8. **Shariah.** The index or board that screens it and how often, with the
   source.

## Does it earn a place?

`list: true` when it could be the best choice for its market or adds something
no listed fund has. There are more candidates than places: of two that hold
nearly the same thing, the cheaper after tax stays and the other is saved with
`list: false`. You may bring in a better fund that isn't a candidate if it is
Shariah-screened, large enough to last, and Interactive Brokers or a Pakistani
broker offers it. Gold and sukuk funds have no place here: they steady a
portfolio and don't compete on return. A fund for one sector (SPTE) is a bet
on that sector, so it has to beat the broad fund it is mostly made of.

## Write

`save_fund_review`. `body` has these headings: What it holds, What it costs a
year, How dear it is, The return to expect, Against the other funds, What it
adds to the portfolio, What could go wrong, Shariah, Buying it, What I could
not check. Date the figures and name the sources. `figures` are compared with
the data; if the data is wrong, leave the figure out and say so.
