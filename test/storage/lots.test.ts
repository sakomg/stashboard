import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { LotRecord } from '../../src/domain/basis.ts';
import {
  ADMIN_ID,
  addLot,
  addUser,
  addWallet,
  listLots,
  lotSyncStates,
  openDb,
  removeAccount,
  removeLot,
  removeUser,
  saveLotSync,
  setLot,
  upsertLots,
} from '../../src/storage/index.ts';

const fresh = () => openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
const record = (externalId: string, quantity: number, price: number | null): LotRecord => ({
  externalId,
  kind: 'trade',
  symbol: 'ETH',
  side: 'in',
  quantity,
  price,
  counter: 'USDC',
  time: '2026-01-01T00:00:00.000Z',
});
const manual = {
  kind: 'manual' as const,
  symbol: 'ETH',
  side: 'in' as const,
  quantity: 1,
  price: 900,
  time: '2025-06-01T00:00:00.000Z',
  note: null,
};

test('a second sync refreshes what the source says and keeps what the person changed', () => {
  const db = fresh();
  const wallet = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  upsertLots(db, ADMIN_ID, wallet.id, 'zerion', [record('tx:0', 1, 1000)]);
  const [first] = listLots(db, ADMIN_ID);
  assert.ok(setLot(db, ADMIN_ID, first!.id, { skipped: true, setPrice: 1200, note: 'from a friend' }));
  upsertLots(db, ADMIN_ID, wallet.id, 'zerion', [record('tx:0', 1.5, 1100), record('tx:1', 2, 2000)]);
  const lots = listLots(db, ADMIN_ID);
  assert.equal(lots.length, 2);
  assert.deepEqual(
    {
      quantity: lots[0]!.quantity,
      price: lots[0]!.price,
      skipped: lots[0]!.skipped,
      setPrice: lots[0]!.setPrice,
      note: lots[0]!.note,
    },
    { quantity: 1.5, price: 1100, skipped: true, setPrice: 1200, note: 'from a friend' },
  );
});

test('only records made by hand can be removed, and only by their owner', () => {
  const db = fresh();
  const wallet = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  const kate = addUser(db, { name: 'Kate', passwordHash: 'x', totpSecret: 'JBSWY3DPEHPK3PXP', totpStep: 0 }).id;
  upsertLots(db, ADMIN_ID, wallet.id, 'zerion', [record('tx:0', 1, 1000)]);
  const handmade = addLot(db, ADMIN_ID, manual);
  const synced = listLots(db, ADMIN_ID).find((l) => l.source === 'zerion')!.id;
  assert.equal(removeLot(db, kate, handmade), 'missing');
  assert.equal(setLot(db, kate, handmade, { skipped: true }), false);
  assert.equal(removeLot(db, ADMIN_ID, synced), 'synced');
  assert.equal(removeLot(db, ADMIN_ID, handmade), 'removed');
  assert.deepEqual(listLots(db, kate), []);
});

test('removing a wallet takes its synced records and keeps those made by hand; removing a person takes all', () => {
  const db = fresh();
  const kate = addUser(db, { name: 'Kate', passwordHash: 'x', totpSecret: 'JBSWY3DPEHPK3PXP', totpStep: 0 }).id;
  const wallet = addWallet(db, kate, '0x52908400098527886E0F7030069857D2E4169EE7');
  upsertLots(db, kate, wallet.id, 'zerion', [record('tx:0', 1, 1000)]);
  saveLotSync(db, wallet.id, 'zerion', {
    cursor: { next: null },
    syncedAt: '2026-01-01T00:00:00.000Z',
    error: null,
    caughtUp: true,
    failed: false,
  });
  addLot(db, kate, manual);
  assert.deepEqual(
    lotSyncStates(db, [wallet.id]).map((s) => s.cursor),
    [{ next: null }],
  );
  removeAccount(db, kate, wallet.id);
  assert.deepEqual(
    listLots(db, kate).map((l) => l.source),
    ['manual'],
  );
  assert.deepEqual(lotSyncStates(db, [wallet.id]), []);
  removeUser(db, kate);
  assert.deepEqual(listLots(db, kate), []);
});

test('a failed sync keeps the time of the last good one', () => {
  const db = fresh();
  const wallet = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  saveLotSync(db, wallet.id, 'zerion', {
    cursor: 1,
    syncedAt: '2026-01-01T00:00:00.000Z',
    error: null,
    caughtUp: true,
    failed: false,
  });
  saveLotSync(db, wallet.id, 'zerion', { cursor: 1, syncedAt: null, error: 'down', caughtUp: null, failed: true });
  const [state] = lotSyncStates(db, [wallet.id]);
  assert.equal(state!.syncedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(state!.error, 'down');
  assert.equal(state!.failed, true);
  assert.equal(state!.caughtUp, true, 'a failure says nothing about how far the history was read');
  saveLotSync(db, wallet.id, 'zerion', { cursor: 2, syncedAt: null, error: null, caughtUp: false, failed: false });
  const [later] = lotSyncStates(db, [wallet.id]);
  assert.equal(later!.caughtUp, true, 'a history read in full once stays read, whatever a later pass reaches');
  assert.equal(later!.failed, false);
});

test('a move between two of the same person’s wallets keeps the record of each side', () => {
  const db = fresh();
  const from = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  const to = addWallet(db, ADMIN_ID, '0x8617E340B3D01FA5F11F306F4090FD50E238070D');
  const move = (side: 'in' | 'out'): LotRecord => ({ ...record('ethereum:0xh:0', 1, 2000), kind: 'transfer', side });
  upsertLots(db, ADMIN_ID, from.id, 'zerion', [move('out')]);
  upsertLots(db, ADMIN_ID, to.id, 'zerion', [move('in')]);
  upsertLots(db, ADMIN_ID, from.id, 'zerion', [move('out')]);
  assert.deepEqual(
    listLots(db, ADMIN_ID).map((l) => [l.accountId, l.side]),
    [
      [from.id, 'out'],
      [to.id, 'in'],
    ],
  );
});

test('nothing is written for an account removed meanwhile', () => {
  const db = fresh();
  const wallet = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  removeAccount(db, ADMIN_ID, wallet.id);
  assert.equal(upsertLots(db, ADMIN_ID, wallet.id, 'zerion', [record('tx:0', 1, 1000)]), null);
  assert.equal(
    saveLotSync(db, wallet.id, 'zerion', { cursor: null, syncedAt: null, error: 'x', caughtUp: null, failed: true }),
    false,
  );
  assert.deepEqual(listLots(db, ADMIN_ID), []);
});
