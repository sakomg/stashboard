import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { loadConfig } from '../../src/lib/config.ts';
import { allotPages, syncLots, zerionSharePages, type LotSyncEvent } from '../../src/services/lot-sync.ts';
import { resetHederaState } from '../../src/sources/hedera.ts';
import { resetZerionQuota, zerionTiming } from '../../src/sources/zerion.ts';
import {
  ADMIN_ID,
  addUser,
  addWallet,
  getSetting,
  listLots,
  lotSyncStates,
  openDb,
  removeAccount,
  setSetting,
} from '../../src/storage/index.ts';

const original = globalThis.fetch;
beforeEach(() => {
  resetZerionQuota();
  resetHederaState();
  Object.assign(zerionTiming, { minIntervalMs: 0, slowIntervalMs: 0, retryPausesMs: [0, 0, 0] });
});
afterEach(() => {
  globalThis.fetch = original;
});

const GOOD = '0x52908400098527886E0F7030069857D2E4169EE7';
const BROKEN = '0x8617E340B3D01FA5F11F306F4090FD50E238070D';
const config = { ...loadConfig('config.example.json') };
config.zerion = { apiKey: 'key' };

test('the daily sync gets a twentieth of the Zerion day, manual syncs a hundredth, and wallets take turns when it is short', () => {
  assert.equal(zerionSharePages(2000, false), 100);
  assert.equal(zerionSharePages(2000, true), 20);
  assert.equal(zerionSharePages(null, false), 25);
  assert.deepEqual(allotPages(100, 1), [100]);
  assert.deepEqual(allotPages(25, 4), [6, 6, 6, 6]);
  assert.deepEqual(allotPages(25, 40), [...Array<number>(12).fill(2), ...Array<number>(28).fill(0)]);
  assert.deepEqual(allotPages(0, 3), [0, 0, 0]);
  assert.deepEqual(allotPages(10, 0), []);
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

const zerionPage = (hash: string, symbol = 'ETH', price = 2000) =>
  new Response(
    JSON.stringify({
      data: [
        {
          id: hash,
          attributes: {
            operation_type: 'trade',
            hash,
            mined_at: '2026-01-01T00:00:00Z',
            transfers: [{ fungible_info: { symbol }, direction: 'in', quantity: { float: 1 }, price }],
          },
        },
      ],
    }),
  );

const SOLANA = 'So11111111111111111111111111111111111111112';

test('Solana wallets are read through Zerion within its share, and Hedera accounts from the mirror node', async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const evm = addWallet(db, ADMIN_ID, GOOD);
  const sol = addWallet(db, ADMIN_ID, SOLANA);
  const hedera = addWallet(db, ADMIN_ID, '0.0.111');
  const zerion: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.host === 'api.zerion.io') {
      zerion.push(url.pathname);
      return url.pathname.includes(SOLANA) ? zerionPage('sig', 'SOL', 150) : zerionPage('0x1');
    }
    if (url.pathname === '/tokens') {
      return new Response(
        JSON.stringify([{ id: '0.0.1456986', symbol: 'HBAR', decimals: 8, priceUsd: 0.2, dueDiligenceComplete: true }]),
      );
    }
    if (url.pathname.startsWith('/tokens/prices/')) {
      return new Response(JSON.stringify([{ timestampSeconds: 1_767_225_600, avgUsd: 0.25 }]));
    }
    return new Response(
      JSON.stringify({
        transactions: [
          {
            transaction_id: '0.0.9-1767225600-1',
            consensus_timestamp: '1767225600.000000001',
            result: 'SUCCESS',
            charged_tx_fee: 0,
            transfers: [
              { account: '0.0.111', amount: 400_000_000 },
              { account: '0.0.9', amount: -400_000_000 },
            ],
            token_transfers: [],
            staking_reward_transfers: [],
          },
        ],
        links: { next: null },
      }),
    );
  }) as typeof fetch;

  await syncLots(db, config, () => {}, { now: () => '2026-02-01T00:00:00.000Z' });

  assert.deepEqual(
    listLots(db, ADMIN_ID)
      .map((l) => [l.accountId, l.source, l.symbol, l.quantity, l.price])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
    [
      [evm.id, 'zerion', 'ETH', 1, 2000],
      [sol.id, 'zerion', 'SOL', 1, 150],
      [hedera.id, 'hedera', 'HBAR', 4, 0.25],
    ],
  );
  assert.deepEqual(zerion, [`/v1/wallets/${GOOD}/transactions/`, `/v1/wallets/${SOLANA}/transactions/`]);
  assert.deepEqual(
    lotSyncStates(db, [hedera.id]).map((s) => [s.source, s.caughtUp]),
    [['hedera', true]],
  );
});

test('manual syncs share a hundredth of the Zerion day, and once it is spent EVM wallets wait for the daily sync', async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  addWallet(db, ADMIN_ID, GOOD);
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return zerionPage(`0x${calls}`);
  }) as typeof fetch;
  const now = () => '2026-02-01T10:00:00.000Z';

  await syncLots(db, config, () => {}, { userId: ADMIN_ID, now });
  assert.equal(calls, 1);
  assert.deepEqual(JSON.parse(getSetting(db, 'basis_zerion_manual')!), { day: '2026-02-01', pages: 1 });

  setSetting(db, 'basis_zerion_manual', JSON.stringify({ day: '2026-02-01', pages: 5 }));
  const events: LotSyncEvent[] = [];
  await syncLots(db, config, (e) => events.push(e), { userId: ADMIN_ID, now });
  assert.equal(calls, 1, 'nothing is asked of Zerion');
  const done = events.find((e) => e.type === 'done');
  assert.ok(done && done.type === 'done' && done.ok && /share for today is spent/.test(done.note ?? ''));

  await syncLots(db, config, () => {}, { now });
  assert.equal(calls, 2, 'the daily sync has its own share');
  await syncLots(db, config, () => {}, { userId: ADMIN_ID, now: () => '2026-02-02T10:00:00.000Z' });
  assert.equal(calls, 3, 'a new day starts the manual share over');
});

test('an account removed while it is read is skipped, and the accounts after it are still read', async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const first = addWallet(db, ADMIN_ID, GOOD);
  const second = addWallet(db, ADMIN_ID, BROKEN);
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input).includes(GOOD)) removeAccount(db, ADMIN_ID, first.id);
    return zerionPage('0x1');
  }) as typeof fetch;
  const events: LotSyncEvent[] = [];
  await syncLots(db, config, (e) => events.push(e));
  const done = events.filter((e) => e.type === 'done');
  assert.deepEqual(
    done.map((e) => e.type === 'done' && [e.accountId, e.ok]),
    [
      [first.id, false],
      [second.id, true],
    ],
  );
  assert.deepEqual(
    listLots(db, ADMIN_ID).map((l) => l.accountId),
    [second.id],
  );
  assert.deepEqual(lotSyncStates(db, [first.id]), []);
});
