import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { loadConfig } from '../../src/lib/config.ts';
import { syncLots, zerionPagesPerWallet, type LotSyncEvent } from '../../src/services/lot-sync.ts';
import { resetZerionQuota, zerionTiming } from '../../src/sources/zerion.ts';
import { ADMIN_ID, addUser, addWallet, listLots, lotSyncStates, openDb } from '../../src/storage/index.ts';

const original = globalThis.fetch;
beforeEach(() => {
  resetZerionQuota();
  Object.assign(zerionTiming, { minIntervalMs: 0, slowIntervalMs: 0, retryPausesMs: [0, 0, 0] });
});
afterEach(() => {
  globalThis.fetch = original;
});

const GOOD = '0x52908400098527886E0F7030069857D2E4169EE7';
const BROKEN = '0x8617E340B3D01FA5F11F306F4090FD50E238070D';
const config = { ...loadConfig('config.example.json') };
config.zerion = { apiKey: 'key' };

test('the Zerion share of a sync is a twentieth of the day, never less than two pages a wallet', () => {
  assert.equal(zerionPagesPerWallet(0, 2000), 0);
  assert.equal(zerionPagesPerWallet(1, 2000), 100);
  assert.equal(zerionPagesPerWallet(4, 500), 6);
  assert.equal(zerionPagesPerWallet(40, null), 2);
});

test('each person’s wallets are read in turn, and one failing wallet leaves the others synced', async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const kate = addUser(db, { name: 'Kate', passwordHash: 'h', totpSecret: 'S', totpStep: 0 }).id;
  const mine = addWallet(db, ADMIN_ID, GOOD);
  const hers = addWallet(db, kate, BROKEN);
  addWallet(db, kate, `0:${'ab'.repeat(32)}`);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.host === 'tonapi.io') return new Response(JSON.stringify({ events: [] }));
    if (url.pathname.includes(BROKEN)) return new Response('boom', { status: 500 });
    return new Response(
      JSON.stringify({
        data: [
          {
            id: '0x1',
            attributes: {
              operation_type: 'trade',
              hash: '0x1',
              mined_at: '2026-01-01T00:00:00Z',
              transfers: [{ fungible_info: { symbol: 'ETH' }, direction: 'in', quantity: { float: 1 }, price: 2000 }],
            },
          },
        ],
      }),
    );
  }) as typeof fetch;

  const events: LotSyncEvent[] = [];
  await syncLots(db, config, (e) => events.push(e), { now: () => '2026-02-01T00:00:00.000Z' });

  assert.deepEqual(
    listLots(db, ADMIN_ID).map((l) => [l.symbol, l.price]),
    [['ETH', 2000]],
  );
  assert.deepEqual(listLots(db, kate), []);
  const [good] = lotSyncStates(db, [mine.id]);
  assert.equal(good!.syncedAt, '2026-02-01T00:00:00.000Z');
  assert.deepEqual(good!.cursor, { next: null, newest: '2026-01-01T00:00:00Z', backfilled: true });
  const [bad] = lotSyncStates(db, [hers.id]);
  assert.equal(bad!.syncedAt, null);
  assert.match(bad!.error!, /HTTP 500/);
  const done = events.filter((e) => e.type === 'done');
  assert.deepEqual(
    done.map((e) => e.type === 'done' && e.ok),
    [true, false, true],
  );

  await syncLots(db, config, () => {}, { userId: ADMIN_ID });
  assert.equal(listLots(db, ADMIN_ID).length, 1, 'a second sync writes no duplicates');
});
