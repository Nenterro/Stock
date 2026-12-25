/**
 * Places on the shortlist, and which fund each stock has to beat.
 *
 * Three pools that never compete for a place: Pakistani stocks would lose
 * theirs to the rest of the world by sheer number, and funds are what every
 * stock is measured against. A pool is an upper limit, not a target: a place
 * is filled only by something that earns it.
 *
 * Shared by the MCP server, the automation and the Shortlist page.
 */
export const PLACES = { world: 40, pk: 12, funds: 10 };

export const poolOf = (x) => (x?.region === 'pk' ? 'pk' : 'world');

/** The plain fund each pool of stocks is scored against, month by month. */
export const YARDSTICK = { world: 'ISWD', pk: 'MZNPETF' };

export const FUND_GROUPS = {
  world: 'World',
  us: 'United States',
  intl: 'World outside the US',
  europe: 'Europe',
  japan: 'Japan',
  em: 'Emerging markets',
  pk: 'Pakistan',
  other: 'One sector or theme'
};

/**
 * Shariah share funds the reviews start from; a review can swap in a better
 * one. More candidates than places, so near-twins have to compete. `ter` is
 * the yearly cost where the app's sources have none (justETF, December 2026).
 *
 * Gold and sukuk funds are left out: they are there to steady a portfolio, not
 * to compete on long-term return. SPTE is one sector, so it isn't a starting
 * candidate, but it can be reviewed like any other fund. China has no Shariah
 * fund that is large and cheap enough; it comes through ISDE, HIEM and stocks
 * listed in Hong Kong.
 */
export const FUNDS = [
  { symbol: 'ISWD', group: 'world' },
  { symbol: 'IGDA', group: 'world', ter: 0.004 },
  { symbol: 'ISDE', group: 'em' },
  { symbol: 'HIEM.L', group: 'em', ter: 0.0035 },
  { symbol: 'ISDU', group: 'us' },
  { symbol: 'SPUS', group: 'us' },
  { symbol: 'HLAL', group: 'us' },
  { symbol: 'UMMA', group: 'intl' },
  { symbol: 'HIEU.L', group: 'europe', ter: 0.003 },
  { symbol: 'HIJP.L', group: 'japan', ter: 0.003 },
  { symbol: 'MZNPETF', group: 'pk' }
];

/** London funds are saved as HIJP.L but called HIJP; both names find them. */
export function fundSymbol(s) {
  const x = String(s || '').trim().toUpperCase();
  return FUNDS.some((f) => f.symbol === `${x}.L`) ? `${x}.L` : x;
}

const EUROPE = new Set(['gb', 'de', 'fr', 'nl', 'ch', 'it', 'es', 'se', 'dk', 'no', 'fi', 'be', 'ie', 'at', 'pt']);

/** Fund groups a stock of this region is measured against, its own market first. */
export function groupsFor(region) {
  if (region === 'pk') return ['pk'];
  const own = region === 'us' ? 'us' : region === 'jp' ? 'japan' : region === 'hk' ? 'em' : EUROPE.has(region) ? 'europe' : 'intl';
  return [own, 'world'];
}
