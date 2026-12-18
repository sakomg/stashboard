import type { DatabaseSync } from 'node:sqlite';
import type { LotKind, LotRecord, LotSide } from '../domain/basis.ts';

export interface LotRow {
  id: number;
  accountId: number | null;
  source: string;
  externalId: string | null;
  kind: LotKind;
  symbol: string;
  side: LotSide;
  quantity: number;
  price: number | null;
  counter: string | null;
  time: string;
  note: string | null;
  skipped: boolean;
  setPrice: number | null;
}

interface NewLot {
  kind: 'manual' | 'opening';
  symbol: string;
  side: LotSide;
  quantity: number;
  price: number | null;
  time: string;
  note: string | null;
}

export interface LotPatch {
  skipped?: boolean;
  setPrice?: number | null;
  note?: string | null;
}

export interface LotSyncState {
  accountId: number;
  source: string;
  cursor: unknown;
  syncedAt: string | null;
  error: string | null;
  caughtUp: boolean;
  failed: boolean;
}

export const MANUAL_SOURCE = 'manual';

export function listLots(db: DatabaseSync, userId: number): LotRow[] {
  const rows = db
    .prepare(
      `SELECT id, account_id AS accountId, source, external_id AS externalId, kind, symbol, side, quantity, price, counter, time, note,
              skipped, set_price AS setPrice
         FROM basis_lots WHERE user_id = ? ORDER BY time, id`,
    )
    .all(userId) as unknown as (Omit<LotRow, 'skipped'> & { skipped: number })[];
  return rows.map((r) => ({ ...r, skipped: r.skipped === 1 }));
}

export function upsertLots(
  db: DatabaseSync,
  userId: number,
  accountId: number,
  source: string,
  lots: LotRecord[],
): number | null {
  if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(accountId)) return null;
  const upsert = db.prepare(
    `INSERT INTO basis_lots (user_id, account_id, source, external_id, kind, symbol, side, quantity, price, counter, time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, account_id, source, external_id) DO UPDATE SET
       kind = excluded.kind, symbol = excluded.symbol, side = excluded.side,
       quantity = excluded.quantity, price = excluded.price, counter = excluded.counter, time = excluded.time`,
  );
  db.exec('BEGIN');
  try {
    let written = 0;
    for (const l of lots) {
      if (!(l.quantity > 0)) continue;
      upsert.run(
        userId,
        accountId,
        source,
        l.externalId,
        l.kind,
        l.symbol,
        l.side,
        l.quantity,
        l.price,
        l.counter,
        l.time,
      );
      written++;
    }
    db.exec('COMMIT');
    return written;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function addLot(db: DatabaseSync, userId: number, lot: NewLot): number {
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO basis_lots (user_id, account_id, source, external_id, kind, symbol, side, quantity, price, time, note)
       VALUES (?, NULL, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(userId, MANUAL_SOURCE, lot.kind, lot.symbol, lot.side, lot.quantity, lot.price, lot.time, lot.note);
  return Number(lastInsertRowid);
}

export function setLot(db: DatabaseSync, userId: number, id: number, patch: LotPatch): boolean {
  const sets: string[] = [];
  const values: (number | string | null)[] = [];
  if (patch.skipped !== undefined) {
    sets.push('skipped = ?');
    values.push(patch.skipped ? 1 : 0);
  }
  if (patch.setPrice !== undefined) {
    sets.push('set_price = ?');
    values.push(patch.setPrice);
  }
  if (patch.note !== undefined) {
    sets.push('note = ?');
    values.push(patch.note);
  }
  if (sets.length === 0) return false;
  return (
    db.prepare(`UPDATE basis_lots SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...values, id, userId)
      .changes > 0
  );
}

export function removeLot(db: DatabaseSync, userId: number, id: number): 'removed' | 'synced' | 'missing' {
  const row = db.prepare('SELECT source FROM basis_lots WHERE id = ? AND user_id = ?').get(id, userId) as
    { source: string } | undefined;
  if (!row) return 'missing';
  if (row.source !== MANUAL_SOURCE) return 'synced';
  db.prepare('DELETE FROM basis_lots WHERE id = ? AND user_id = ?').run(id, userId);
  return 'removed';
}

export function lotSyncStates(db: DatabaseSync, accountIds: number[]): LotSyncState[] {
  if (accountIds.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT account_id AS accountId, source, cursor, synced_at AS syncedAt, error, caught_up AS caughtUp,
              failed FROM basis_sync
        WHERE account_id IN (${accountIds.map(() => '?').join(', ')}) ORDER BY account_id, source`,
    )
    .all(...accountIds) as {
    accountId: number;
    source: string;
    cursor: string | null;
    syncedAt: string | null;
    error: string | null;
    caughtUp: number;
    failed: number;
  }[];
  return rows.map((r) => ({
    ...r,
    cursor: r.cursor === null ? null : (JSON.parse(r.cursor) as unknown),
    caughtUp: r.caughtUp === 1,
    failed: r.failed === 1,
  }));
}

export function saveLotSync(
  db: DatabaseSync,
  accountId: number,
  source: string,
  state: { cursor: unknown; syncedAt: string | null; error: string | null; caughtUp: boolean | null; failed: boolean },
): boolean {
  if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(accountId)) return false;
  db.prepare(
    `INSERT INTO basis_sync (account_id, source, cursor, synced_at, error, caught_up, failed) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (account_id, source) DO UPDATE SET
       cursor = excluded.cursor, synced_at = COALESCE(excluded.synced_at, basis_sync.synced_at), error = excluded.error,
       caught_up = MAX(basis_sync.caught_up, excluded.caught_up), failed = excluded.failed`,
  ).run(
    accountId,
    source,
    state.cursor === null ? null : JSON.stringify(state.cursor),
    state.syncedAt,
    state.error,
    state.caughtUp ? 1 : 0,
    state.failed ? 1 : 0,
  );
  return true;
}
