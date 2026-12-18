import type { DatabaseSync } from 'node:sqlite';
import { STABLECOINS_CATEGORY, type Asset } from '../domain/assets.ts';
import { costBases, pairTransfers, untracked, type Basis, type Lot } from '../domain/basis.ts';
import { explorerLink } from '../domain/explorers.ts';
import { buildPortfolio } from '../domain/portfolio.ts';
import {
  currentState,
  listAccounts,
  listLots,
  lotSyncStates,
  MANUAL_SOURCE,
  type Account,
  type LotRow,
  type LotSyncState,
} from '../storage/index.ts';
import { SYNCED_KINDS } from './lot-sync.ts';

interface BasisSummary {
  price: number | null;
  covered: number;
  untracked: number;
  lots: number;
}

const SWAPS: LotRow['kind'][] = ['trade', 'convert'];

const toLot = (row: LotRow, resolve: (symbol: string) => Asset): Lot => {
  const asset = resolve(row.symbol).key;
  return {
    id: row.id,
    asset,
    time: Date.parse(row.time),
    side: row.side,
    quantity: row.quantity,
    price: row.setPrice ?? row.price,
    kind: row.kind,
    skipped: row.skipped,
    sameAsset: !row.skipped && SWAPS.includes(row.kind) && row.counter !== null && resolve(row.counter).key === asset,
  };
};

const emptyBasis = (held: number): Basis => ({ price: null, priced: 0, tracked: 0, held, covered: 0 });

export function withBasis<A extends { key: string; quantity: number; category: string }, V extends { assets: A[] }>(
  db: DatabaseSync,
  userId: number,
  view: V,
  resolve: (symbol: string) => Asset,
): Omit<V, 'assets'> & { assets: (A & { basis: BasisSummary | null })[] } {
  const lots = listLots(db, userId).map((row) => toLot(row, resolve));
  const held = new Map(view.assets.map((a) => [a.key, a.quantity]));
  const bases = costBases(lots, held);
  const counts = new Map<string, number>();
  for (const lot of lots) if (!lot.skipped && !lot.sameAsset) counts.set(lot.asset, (counts.get(lot.asset) ?? 0) + 1);
  return {
    ...view,
    assets: view.assets.map((a) => {
      const basis = bases.get(a.key);
      const summary =
        a.category === STABLECOINS_CATEGORY || !basis || a.quantity <= 0
          ? null
          : { price: basis.price, covered: basis.covered, untracked: untracked(basis), lots: counts.get(a.key) ?? 0 };
      return { ...a, basis: summary };
    }),
  };
}

interface LotView {
  id: number;
  time: string;
  symbol: string;
  side: Lot['side'];
  kind: Lot['kind'];
  quantity: number;
  price: number | null;
  sourcePrice: number | null;
  setPrice: number | null;
  counter: string | null;
  source: string;
  account: string | null;
  note: string | null;
  link: string | null;
  skipped: boolean;
  paired: boolean;
  sameAsset: boolean;
  manual: boolean;
}

function historyOf(accounts: Account[], states: LotSyncState[]): { backfilling: boolean; unread: string[] } {
  const status = (a: Account): 'reading' | 'failed' | 'read' => {
    const mine = states.filter((s) => s.accountId === a.id);
    const open = mine.filter((s) => !s.caughtUp);
    if (mine.length === 0 || open.some((s) => !s.failed)) return 'reading';
    return open.length > 0 ? 'failed' : 'read';
  };
  const synced = accounts.filter((a) => SYNCED_KINDS.includes(a.kind));
  return {
    backfilling: synced.some((a) => status(a) === 'reading'),
    unread: synced.filter((a) => status(a) === 'failed').map((a) => a.label),
  };
}

export function lotsOf(db: DatabaseSync, userId: number, resolve: (symbol: string) => Asset, key: string) {
  const asset = buildPortfolio(currentState(db, userId), resolve).assets.find((a) => a.key === key);
  const held = Math.max(asset?.quantity ?? 0, 0);
  const rows = listLots(db, userId).filter((row) => resolve(row.symbol).key === key);
  const lots = rows.map((row) => toLot(row, resolve));
  const paired = pairTransfers(lots);
  const basis = costBases(lots, new Map([[key, held]]), paired).get(key) ?? emptyBasis(held);
  const accounts = listAccounts(db, userId);
  const labels = new Map(accounts.map((a) => [a.id, a.label]));
  const missing = untracked(basis);
  return {
    key,
    held,
    stable: asset?.category === STABLECOINS_CATEGORY,
    basis,
    untracked: missing > 0 ? missing : null,
    ...historyOf(
      accounts,
      lotSyncStates(
        db,
        accounts.map((a) => a.id),
      ),
    ),
    lots: rows
      .map((row, i): LotView => ({
        id: row.id,
        time: row.time,
        symbol: row.symbol,
        side: row.side,
        kind: row.kind,
        quantity: row.quantity,
        price: row.setPrice ?? row.price,
        sourcePrice: row.price,
        setPrice: row.setPrice,
        counter: row.counter,
        source: row.source,
        account: row.accountId === null ? null : (labels.get(row.accountId) ?? null),
        note: row.note,
        link: explorerLink(row.source, row.externalId),
        skipped: row.skipped,
        paired: paired.has(row.id),
        sameAsset: lots[i]!.sameAsset === true,
        manual: row.source === MANUAL_SOURCE,
      }))
      .reverse(),
  };
}
