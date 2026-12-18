export type LotKind = 'trade' | 'convert' | 'transfer' | 'reward' | 'opening' | 'manual';
export type LotSide = 'in' | 'out';

export interface LotRecord {
  externalId: string;
  kind: LotKind;
  symbol: string;
  side: LotSide;
  quantity: number;
  price: number | null;
  counter: string | null;
  time: string;
}

export interface PageBudget {
  pages: number;
}

export interface LotFetch {
  lots: LotRecord[];
  cursor: unknown;
  warnings: string[];
  backfilled: boolean;
  error?: string;
}

export interface LotStream {
  source: string;
  fetch: (cursor: unknown, budget: PageBudget, onWait?: (note: string) => void) => Promise<LotFetch>;
}

export interface Lot {
  id: number;
  asset: string;
  time: number;
  side: LotSide;
  quantity: number;
  price: number | null;
  kind: LotKind;
  skipped: boolean;
  sameAsset?: boolean;
}

export interface Basis {
  price: number | null;
  priced: number;
  tracked: number;
  held: number;
  covered: number;
}

const HOUR_MS = 60 * 60 * 1000;
const PAIR_WINDOW_MS = 24 * HOUR_MS;
const PAIR_EARLY_MS = HOUR_MS;
const PAIR_TOLERANCE = 0.02;
const EPSILON = 1e-12;

const byTime = (a: Lot, b: Lot): number =>
  a.time - b.time || (a.side === b.side ? a.id - b.id : a.side === 'out' ? -1 : 1);

export function pairTransfers(lots: Lot[], windowMs = PAIR_WINDOW_MS, tolerance = PAIR_TOLERANCE): Set<number> {
  const moves = lots.filter((l) => l.kind === 'transfer' && !l.skipped).sort(byTime);
  const ins = moves.filter((l) => l.side === 'in');
  const paired = new Set<number>();
  for (const out of moves.filter((l) => l.side === 'out')) {
    const match = ins.find(
      (l) =>
        !paired.has(l.id) &&
        l.asset === out.asset &&
        l.time >= out.time - PAIR_EARLY_MS &&
        l.time <= out.time + windowMs &&
        Math.abs(l.quantity - out.quantity) <= tolerance * out.quantity,
    );
    if (!match) continue;
    paired.add(out.id);
    paired.add(match.id);
  }
  return paired;
}

interface Book {
  priced: number;
  unpriced: number;
  cost: number;
}

function take(book: Book, quantity: number): void {
  const total = book.priced + book.unpriced;
  if (total <= EPSILON) return;
  const taken = Math.min(quantity, total);
  const fromPriced = taken * (book.priced / total);
  if (book.priced > EPSILON) book.cost -= fromPriced * (book.cost / book.priced);
  book.priced -= fromPriced;
  book.unpriced -= taken - fromPriced;
  if (book.priced <= EPSILON) book.priced = book.cost = 0;
  if (book.unpriced <= EPSILON) book.unpriced = 0;
}

export function costBases(
  lots: Lot[],
  held: Map<string, number>,
  paired: Set<number> = pairTransfers(lots),
): Map<string, Basis> {
  const books = new Map<string, Book>();
  for (const lot of [...lots].sort(byTime)) {
    if (lot.skipped || lot.sameAsset || paired.has(lot.id)) continue;
    let book = books.get(lot.asset);
    if (!book) books.set(lot.asset, (book = { priced: 0, unpriced: 0, cost: 0 }));
    if (lot.side === 'out') take(book, lot.quantity);
    else if (lot.price !== null && lot.price >= 0) {
      book.priced += lot.quantity;
      book.cost += lot.quantity * lot.price;
    } else book.unpriced += lot.quantity;
  }
  const bases = new Map<string, Basis>();
  for (const [asset, { priced, unpriced, cost }] of books) {
    const quantity = Math.max(held.get(asset) ?? 0, 0);
    const tracked = priced + unpriced;
    const whole = Math.max(tracked, quantity);
    bases.set(asset, {
      price: priced > EPSILON ? cost / priced : null,
      priced,
      tracked,
      held: quantity,
      covered: whole > EPSILON ? Math.min(1, priced / whole) : 0,
    });
  }
  return bases;
}

export function untracked(basis: Basis): number {
  const missing = basis.held - basis.tracked;
  return missing > basis.held * 1e-6 ? missing : 0;
}
