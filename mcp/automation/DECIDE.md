# Deciding what to do with money

For any session where the user has money to invest, or asks what to buy, sell
or move. The reviews were written without a verdict; this is where the choice
is made. The user decides and places every order.

**The aim:** the best long-term return, ideally better than the market, for
someone with a long horizon who accepts large falls.

**The shape: a core of funds, with single stocks around it.** Funds are where
money goes unless a stock has a clear reason to beat the fund for its own
market. There is no fixed split between the two: the reasons decide it. Funds
cost about 0.3% to 0.65% a year, so holding stocks directly saves little, and
a $1 commission on a $200 purchase is a year or more of that cost. A
stock has to win by being the better investment. Pakistan is where the user
most expects single stocks to win; hold that to the same test, against the
Meezan Pakistan ETF.

**Dollars and rupees are two separate pots.** Rupees can only go to Pakistani
holdings (MZNPETF or PSX stocks) and can't be turned back into dollars. Dollars
can go anywhere, but once turned into rupees they stay there. If the user
hasn't said which the money is, ask.

## Steps

1. Check anything in `warnings` or a stock's `notes` that touches a serious
   candidate: an old price, new results, an overdue review. Read the full
   review (`get_insight`) of every stock you might propose. Don't decide from
   the summary line.
2. Set out the choices side by side. All of these always count:
   - more of what is already held, funds included;
   - one or more new stocks from the shortlist;
   - all of it in funds, new or already held;
   - a larger switch: selling something to fund something clearly better;
   - keeping some of it for a purpose in the plan.
3. **Compare the funds with each other first** (`funds`). Expected return
   after cost and tax comes first. A fund for another country or region can
   still win at a lower expected return when it lowers risk or spreads the
   portfolio by a material amount. Show both sides in figures: how much return
   a year it gives up (the difference between the middles of the two ranges),
   and what that buys (`pastRisk` before and after in `price_moves`, and the
   countries, currencies and largest companies in `get_xray`). If the gain is
   small, or most of the fund is already held through another, take the higher
   return. Three or four funds are enough at this size; the rest are listed to
   be compared, not to be owned.
4. For each stock, answer one question: **why should this beat the best fund
   for its own market** (`fundsToBeat`), after commission and dividend tax?
   Use the range against the price, the quality
   of the business, what could go wrong, and how sure the review is. Without a
   real answer, the fund wins. Most stocks lag the market over their lives and
   a few do extraordinarily well, so prefer a good company that can grow for
   years over a poor one that is merely cheap.
5. Look at the whole portfolio afterwards (`get_xray`, `price_moves`): what
   the funds already hold of the same companies, one sector or country or
   currency in too many places. As a guide, not a limit: about 10 to 20 stocks
   over time and roughly a tenth of the portfolio at most in one of them when
   it is bought.
6. Price the proposal with `price_moves`. Weigh its costs in the choice.

## Selling

Sell only when it really makes sense: the case for holding has broken, or the
new use is clearly better after commissions, spread, conversion and tax on the
gain. There is no fixed minimum size, but small sales rarely clear their
costs, and repeated small changes are not wanted. An occasional large shift is
fine. A large lot, such as 100 Tokyo shares, can itself be a good reason to
sell and rebalance when that stock is the better holding. `switchCostShare` is
what the switch has to earn back before it is ahead. Tax isn't in it.

Rupees can't be turned back into dollars, so a PSX sale can only fund another
PSX purchase.

## The plan

Think past this month: saving up for a large lot, waiting for a price or a
result, a bigger shift later. Record each with `set_plan`, with its reason and
a date to look again. When an entry's date has come, act on it, renew it or
drop it.

## The answer

Give one recommendation and the runner-up, the exact shares and rough cost,
the main reason, the main risk, and what would change your mind. Say plainly
when the evidence is thin. Then save it (`save_insight`, kind
`contribution-plan`) and, once the user agrees, record the resulting weights
with `set_targets` and `record_forward_test_weights` (`System`), so the
decision can be scored against the funds later.
