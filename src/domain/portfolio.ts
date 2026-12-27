import type { Asset } from './assets.ts';
import type { Holding } from './types.ts';

interface AssetRow extends Asset {
  quantity: number;
  price: number | null;
  value: number;
  share: number;
  heldShare: number;
}

interface Portfolio {
  netWorth: number;
  assets: AssetRow[];
}

type PricedHolding = Pick<Holding, 'symbol' | 'quantity' | 'price' | 'value'>;

export function buildPortfolio(states: { holdings: PricedHolding[] }[], resolve: (symbol: string) => Asset): Portfolio {
  const rows = new Map<string, AssetRow>();
  let netWorth = 0;
  for (const { holdings } of states) {
    for (const h of holdings) {
      const asset = resolve(h.symbol);
      let row = rows.get(asset.key);
      if (!row) rows.set(asset.key, (row = { ...asset, quantity: 0, price: null, value: 0, share: 0, heldShare: 0 }));
      row.quantity += h.quantity;
      row.value += h.value;
      if (h.symbol === asset.key && h.price !== null) row.price = h.price;
      netWorth += h.value;
    }
  }
  const assets = [...rows.values()].sort((a, b) => b.value - a.value);
  const held = assets.reduce((sum, row) => sum + Math.max(0, row.value), 0);
  for (const row of assets) {
    row.price ??= row.quantity !== 0 ? row.value / row.quantity : null;
    row.share = netWorth !== 0 ? row.value / netWorth : 0;
    row.heldShare = held > 0 ? Math.max(0, row.value) / held : 0;
  }
  return { netWorth, assets };
}

interface Change {
  change: number;
  amount: number;
}

interface Estimate extends Change {
  coverage: number;
}

const MIN_COVERAGE = 0.5;

interface AccountChange {
  now: number;
  then: number | null;
}

export function historyChange(accounts: AccountChange[]): Change | null {
  let now = 0;
  let then = 0;
  let covered = 0;
  let total = 0;
  for (const a of accounts) {
    total += Math.abs(a.now);
    if (a.then === null) continue;
    covered += Math.abs(a.now);
    now += a.now;
    then += a.then;
  }
  if (then === 0 || (total > 0 && covered / total < MIN_COVERAGE)) return null;
  return { change: now / then - 1, amount: now - then };
}

interface AccountHistory {
  value: number;
  since: string | null;
}

export function coveredSince(accounts: AccountHistory[]): string | null {
  const total = accounts.reduce((sum, a) => sum + Math.abs(a.value), 0);
  const read = accounts
    .filter((a): a is AccountHistory & { since: string } => a.since !== null)
    .sort((a, b) => a.since.localeCompare(b.since));
  let covered = 0;
  for (const a of read) {
    covered += Math.abs(a.value);
    if (covered >= total * MIN_COVERAGE) return a.since;
  }
  return null;
}

export function estimateChange(
  assets: Pick<AssetRow, 'key' | 'category' | 'value'>[],
  changeOf: (asset: string) => number | null | undefined,
  flat: (category: string) => boolean,
): Estimate | null {
  let now = 0;
  let then = 0;
  let covered = 0;
  let total = 0;
  for (const a of assets) {
    total += Math.abs(a.value);
    const change = flat(a.category) ? 0 : changeOf(a.key);
    if (change == null || change <= -1) continue;
    covered += Math.abs(a.value);
    now += a.value;
    then += a.value / (1 + change);
  }
  if (total === 0 || covered / total < MIN_COVERAGE || then <= 0) return null;
  return { change: now / then - 1, amount: now - then, coverage: covered / total };
}

interface EntryPoint {
  time: number;
  assets: Pick<AssetRow, 'key' | 'quantity' | 'price'>[];
}

interface Lot {
  units: number;
  price: number;
  until: number;
}

interface Basis {
  quantity: number;
  cost: number;
  came: Lot[];
  gone: Lot[];
}

export function averageEntries(points: EntryPoint[], settleMs: number): Map<string, number> {
  const books = new Map<string, Basis>();
  for (const { time, assets } of points) {
    const now = new Map(assets.map((a) => [a.key, a]));
    for (const key of now.keys()) {
      if (!books.has(key)) books.set(key, { quantity: 0, cost: 0, came: [], gone: [] });
    }
    for (const [key, book] of books) {
      book.came = book.came.filter((lot) => lot.until >= time);
      book.gone = book.gone.filter((lot) => lot.until >= time);
      const asset = now.get(key);
      const target = Math.max(asset?.quantity ?? 0, 0);
      if (target < book.quantity) sell(book, target, time + settleMs);
      else if (target > book.quantity) buy(book, target, asset?.price ?? null, time + settleMs);
      if (book.quantity === 0 && book.gone.length === 0) books.delete(key);
    }
  }
  const entries = new Map<string, number>();
  for (const [key, { quantity, cost }] of books) {
    if (quantity > 0 && cost > 0) entries.set(key, cost / quantity);
  }
  return entries;
}

function sell(book: Basis, target: number, until: number): void {
  while (book.quantity > target && book.came.length > 0) {
    const lot = book.came.at(-1)!;
    const taken = Math.min(book.quantity - target, lot.units);
    book.cost -= taken * lot.price;
    book.quantity -= taken;
    lot.units -= taken;
    if (lot.units <= 0) book.came.pop();
  }
  if (book.quantity > target) {
    const average = book.cost / book.quantity;
    book.gone.push({ units: book.quantity - target, price: average, until });
    book.cost = average * target;
  }
  book.quantity = target;
  if (target === 0) {
    book.cost = 0;
    book.came = [];
  }
}

function buy(book: Basis, target: number, price: number | null, until: number): void {
  while (book.quantity < target && book.gone.length > 0) {
    const lot = book.gone.at(-1)!;
    const taken = Math.min(target - book.quantity, lot.units);
    book.cost += taken * lot.price;
    book.quantity += taken;
    lot.units -= taken;
    if (lot.units <= 0) book.gone.pop();
  }
  if (book.quantity < target && price !== null && price > 0) {
    book.came.push({ units: target - book.quantity, price, until });
    book.cost += (target - book.quantity) * price;
    book.quantity = target;
  }
}
