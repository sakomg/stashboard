export const PALETTE = ['#4f8fd0', '#cc6a3e', '#2f9f83', '#b88a2c', '#c0628f', '#6a9f35', '#8c7fd6', '#d4706c'];
export const OTHER_COLOR = '#71817c';
export const CATEGORY_ORDER = ['L1', 'BTC', 'Stablecoins', 'Memes', 'DeFi', 'Stocks', 'ETH', 'L2'];
const assigned = { category: new Map(CATEGORY_ORDER.map((name, i) => [name, PALETTE[i]])) };

export function colorOf(dimension, name) {
  if (name === 'Other') return OTHER_COLOR;
  const map = (assigned[dimension] ??= new Map());
  if (!map.has(name)) map.set(name, map.size < PALETTE.length ? PALETTE[map.size] : OTHER_COLOR);
  return map.get(name);
}
