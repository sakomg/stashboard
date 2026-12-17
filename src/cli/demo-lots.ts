import type { DatabaseSync } from 'node:sqlite';
import type { LotRecord } from '../domain/basis.ts';
import { addLot, listLots, setLot, upsertLots } from '../storage/index.ts';

const DAY_MS = 24 * 60 * 60_000;

export function seedDemoLots(
  db: DatabaseSync,
  userId: number,
  { exchange, wallet }: { exchange: number; wallet: number },
  now: number,
): void {
  const at = (days: number, hours = 0): string => new Date(now - days * DAY_MS + hours * 3_600_000).toISOString();
  const lot = (
    id: string,
    symbol: string,
    side: 'in' | 'out',
    quantity: number,
    price: number | null,
    time: string,
    kind: LotRecord['kind'] = 'trade',
    counter: string | null = 'USDT',
  ): LotRecord => ({
    externalId: id,
    kind,
    symbol,
    side,
    quantity,
    price,
    counter: kind === 'trade' ? counter : null,
    time,
  });
  upsertLots(db, userId, exchange, 'demo', [
    lot('eth-1', 'ETH', 'in', 2, 2450, at(210)),
    lot('eth-2', 'ETH', 'in', 1.1, 3120, at(160)),
    lot('eth-out', 'ETH', 'out', 3.1, null, at(120), 'transfer'),
    lot('sol-1', 'SOL', 'in', 38, 191, at(140)),
    lot('sol-2', 'SOL', 'in', 38, 142, at(70)),
  ]);
  upsertLots(db, userId, wallet, 'demo', [
    lot('eth-in', 'ETH', 'in', 3.098, 2380, at(120, 2), 'transfer'),
    lot('eth-3', 'USDC', 'out', 2211, 1, at(30), 'trade', 'ETH'),
    lot('eth-3b', 'ETH', 'in', 1.1, 2010, at(30), 'trade', 'USDC'),
    lot('arb-drop', 'ARB', 'in', 3200, null, at(400), 'transfer'),
  ]);
  const skipped = listLots(db, userId).find((l) => l.symbol === 'SOL' && l.price === 191);
  if (skipped) setLot(db, userId, skipped.id, { skipped: true, note: 'Bought for a friend' });
  addLot(db, userId, {
    kind: 'manual',
    symbol: 'LDO',
    side: 'in',
    quantity: 1150,
    price: 1.85,
    time: at(300),
    note: 'Bought on an exchange that is closed now',
  });
}
