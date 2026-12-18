import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../../src/lib/config.ts';
import { createApp } from '../../src/server/app.ts';
import { createContext } from '../../src/server/context.ts';
import {
  ADMIN_ID,
  addUser,
  addWallet,
  claimAdmin,
  createSession,
  finishSnapshot,
  openDb,
  saveLotSync,
  saveOutcome,
  setOnBoard,
  startSnapshot,
  upsertLots,
} from '../../src/storage/index.ts';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'stashboard-test-'));
globalThis.fetch = (async () => {
  throw new Error('No network in these tests');
}) as typeof fetch;

function server(env: NodeJS.ProcessEnv = {}) {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  claimAdmin(db, { name: 'admin', passwordHash: 'x', totpSecret: 'JBSWY3DPEHPK3PXP', totpStep: 0 });
  const ctx = createContext({ config: loadConfig('config.example.json'), db, env: { HOST: '0.0.0.0', ...env } });
  const kate = addUser(db, { name: 'Kate', passwordHash: 'h', totpSecret: 'S', totpStep: 0 }).id;
  const bob = addUser(db, { name: 'Bob', passwordHash: 'h', totpSecret: 'S', totpStep: 0 }).id;
  const snapshot = startSnapshot(db);
  const wallets = [ADMIN_ID, kate, bob].map((id, i) => {
    const wallet = addWallet(
      db,
      id,
      [
        '0x52908400098527886E0F7030069857D2E4169EE7',
        '0x8617E340B3D01FA5F11F306F4090FD50E238070D',
        '0xde709f2102306220921060314715629080e2fb77',
      ][i]!,
    );
    saveOutcome(db, snapshot, wallet.id, {
      status: 'ok',
      holdings: [
        { chain: 'ethereum', protocol: null, symbol: 'ETH', quantity: 2, price: 3000, value: 6000, type: 'wallet' },
        { chain: 'ethereum', protocol: null, symbol: 'USDC', quantity: 100, price: 1, value: 100, type: 'wallet' },
      ],
      warnings: [],
    });
    return wallet;
  });
  finishSnapshot(db, snapshot);
  const cookie = (userId: number) => `stashboard_session=${createSession(db, userId, 60_000)}`;
  const { app, lots } = createApp(ctx);
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, who: number, payload?: object) =>
    app.inject({ method, url, headers: { cookie: cookie(who) }, ...(payload ? { payload } : {}) });
  for (const id of [ADMIN_ID, kate, bob]) setOnBoard(db, id, true);
  return { app, db, call, kate, bob, wallets, lots };
}

const ethOf = (body: { assets: { key: string; basis: { price: number | null } | null; entry: unknown }[] }) =>
  body.assets.find((a) => a.key === 'ETH')!;

test('records made by hand set the average, and coins without a record are reported', async () => {
  const { call } = server();
  assert.equal(ethOf((await call('GET', '/api/portfolio', ADMIN_ID)).json()).basis, null);

  const added = await call('POST', '/api/assets/ETH/lots', ADMIN_ID, {
    time: '2025-05-01T00:00:00Z',
    side: 'in',
    quantity: 1,
    price: 1500,
    note: 'OTC',
  });
  assert.equal(added.statusCode, 200);
  assert.deepEqual(ethOf((await call('GET', '/api/portfolio', ADMIN_ID)).json()).basis, {
    price: 1500,
    covered: 0.5,
    untracked: 1,
    lots: 1,
  });
  const detail = (await call('GET', '/api/assets/ETH/lots', ADMIN_ID)).json();
  assert.equal(detail.held, 2);
  assert.equal(detail.untracked, 1);
  assert.equal(detail.lots[0].note, 'OTC');
  assert.equal(detail.lots[0].manual, true);

  await call('POST', '/api/assets/ETH/lots', ADMIN_ID, {
    time: new Date().toISOString(),
    side: 'in',
    quantity: 1,
    price: 2500,
    kind: 'opening',
  });
  const usdc = (await call('GET', '/api/portfolio', ADMIN_ID))
    .json()
    .assets.find((a: { key: string }) => a.key === 'USDC');
  assert.equal(usdc.basis, null, 'stablecoins have no average');
  assert.deepEqual(ethOf((await call('GET', '/api/portfolio', ADMIN_ID)).json()).basis, {
    price: 2000,
    covered: 1,
    untracked: 0,
    lots: 2,
  });
});

test('a synced record can be left out or repriced, but not removed', async () => {
  const { call, db, wallets } = server();
  upsertLots(db, ADMIN_ID, wallets[0]!.id, 'zerion', [
    {
      externalId: 'a',
      kind: 'trade',
      symbol: 'WETH',
      side: 'in',
      quantity: 1,
      price: 1000,
      counter: 'USDC',
      time: '2025-01-01T00:00:00Z',
    },
    {
      externalId: `ethereum:0x${'ab'.repeat(32)}:0`,
      kind: 'trade',
      symbol: 'ETH',
      side: 'in',
      quantity: 1,
      price: 3000,
      counter: 'USDC',
      time: '2025-02-01T00:00:00Z',
    },
  ]);
  assert.equal(ethOf((await call('GET', '/api/portfolio', ADMIN_ID)).json()).basis!.price, 2000, 'WETH counts as ETH');
  const [newest, oldest] = (await call('GET', '/api/assets/ETH/lots', ADMIN_ID)).json().lots;
  assert.equal(newest.link, `https://etherscan.io/tx/0x${'ab'.repeat(32)}`);
  assert.equal(oldest.link, null);

  assert.equal((await call('PATCH', `/api/lots/${newest.id}`, ADMIN_ID, { skipped: true })).statusCode, 200);
  assert.equal(ethOf((await call('GET', '/api/portfolio', ADMIN_ID)).json()).basis!.price, 1000);
  assert.equal((await call('PATCH', `/api/lots/${oldest.id}`, ADMIN_ID, { price: 1200 })).statusCode, 200);
  assert.equal(ethOf((await call('GET', '/api/portfolio', ADMIN_ID)).json()).basis!.price, 1200);
  await call('PATCH', `/api/lots/${oldest.id}`, ADMIN_ID, { price: null });
  assert.equal(ethOf((await call('GET', '/api/portfolio', ADMIN_ID)).json()).basis!.price, 1000);

  assert.equal((await call('DELETE', `/api/lots/${oldest.id}`, ADMIN_ID)).statusCode, 400);
});

test('nobody else sees, changes or removes your records, and the board never shows them', async () => {
  const { call, kate } = server();
  const { id } = (
    await call('POST', '/api/assets/ETH/lots', ADMIN_ID, {
      time: '2025-05-01T00:00:00Z',
      side: 'in',
      quantity: 2,
      price: 1234,
      note: null,
    })
  ).json();
  assert.equal((await call('PATCH', `/api/lots/${id}`, kate, { skipped: true })).statusCode, 404);
  assert.equal((await call('DELETE', `/api/lots/${id}`, kate)).statusCode, 404);
  assert.deepEqual((await call('GET', '/api/assets/ETH/lots', kate)).json().lots, []);

  const board = (await call('GET', '/api/board', kate)).json();
  const admin = board.rows.find((r: { you: boolean; name: string }) => !r.you);
  const shown = (await call('GET', `/api/board/${admin.key}/portfolio`, kate)).json();
  assert.ok(shown.assets.length > 0);
  assert.ok(shown.assets.every((a: object) => !('basis' in a)));
  assert.equal((await call('DELETE', `/api/lots/${id}`, ADMIN_ID)).statusCode, 200);
});

test('records are checked before they are kept', async () => {
  const { call } = server();
  const bad = [
    { time: 'soon', side: 'in', quantity: 1, price: 1 },
    { time: '2099-01-01T00:00:00Z', side: 'in', quantity: 1, price: 1 },
    { time: '2025-01-01T00:00:00Z', side: 'up', quantity: 1, price: 1 },
    { time: '2025-01-01T00:00:00Z', side: 'in', quantity: 0, price: 1 },
    { time: '2025-01-01T00:00:00Z', side: 'in', quantity: 1, price: -1 },
    { time: '2025-01-01T00:00:00Z', side: 'in', quantity: 1, price: 1, note: 'x'.repeat(121) },
    { time: '2025-01-01T00:00:00Z', side: 'in', quantity: 1, price: 1, kind: 'trade' },
  ];
  for (const body of bad) assert.equal((await call('POST', '/api/assets/ETH/lots', ADMIN_ID, body)).statusCode, 400);
  assert.equal((await call('PATCH', '/api/lots/1', ADMIN_ID, {})).statusCode, 400);
  assert.equal((await call('PATCH', '/api/lots/999', ADMIN_ID, { skipped: true })).statusCode, 404);
});

test('a sync cannot be started on demo data, and the sync state lists only your own accounts', async () => {
  const { call, kate } = server({ DEMO: '1' });
  const res = await call('POST', '/api/lots/sync', ADMIN_ID, {});
  assert.equal(res.statusCode, 429);
  assert.equal(res.json().error, 'Demo data. Sync is off');
  const state = (await call('GET', '/api/lots/sync', kate)).json();
  assert.equal(state.accounts.length, 1);
  assert.equal(state.running, false);
});

test('a deposit to Aave and back is a swap into the same asset and moves nothing', async () => {
  const { call, db, wallets } = server();
  const leg = (
    externalId: string,
    symbol: string,
    side: 'in' | 'out',
    price: number,
    counter: string,
    time: string,
  ) => ({
    externalId,
    kind: 'trade' as const,
    symbol,
    side,
    quantity: 2,
    price,
    counter,
    time,
  });
  upsertLots(db, ADMIN_ID, wallets[0]!.id, 'zerion', [
    leg('buy', 'ETH', 'in', 1000, 'USDC', '2025-01-01T00:00:00Z'),
    leg('supply-out', 'ETH', 'out', 3000, 'aEthWETH', '2025-02-01T00:00:00Z'),
    leg('supply-in', 'aEthWETH', 'in', 3000, 'ETH', '2025-02-01T00:00:00Z'),
    leg('withdraw-out', 'aEthWETH', 'out', 2000, 'ETH', '2025-03-01T00:00:00Z'),
    leg('withdraw-in', 'ETH', 'in', 2000, 'aEthWETH', '2025-03-01T00:00:00Z'),
  ]);
  const eth = ethOf((await call('GET', '/api/portfolio', ADMIN_ID)).json());
  assert.deepEqual(eth.basis, { price: 1000, covered: 1, untracked: 0, lots: 1 });
  const { lots } = (await call('GET', '/api/assets/ETH/lots', ADMIN_ID)).json();
  assert.equal(lots.filter((l: { sameAsset: boolean }) => l.sameAsset).length, 4);
});

test('coins without a record cannot be priced while any account is still being read', async () => {
  const { call, db, wallets } = server();
  const before = (await call('GET', '/api/assets/ETH/lots', ADMIN_ID)).json();
  assert.equal(before.untracked, 2);
  assert.equal(before.backfilling, true, 'a wallet never read may still hold the records');
  saveLotSync(db, wallets[0]!.id, 'zerion', {
    cursor: null,
    syncedAt: '2026-01-01T00:00:00.000Z',
    error: null,
    caughtUp: false,
    failed: false,
  });
  assert.equal((await call('GET', '/api/assets/ETH/lots', ADMIN_ID)).json().backfilling, true);
  saveLotSync(db, wallets[0]!.id, 'zerion', {
    cursor: null,
    syncedAt: '2026-01-02T00:00:00.000Z',
    error: null,
    caughtUp: true,
    failed: false,
  });
  assert.equal((await call('GET', '/api/assets/ETH/lots', ADMIN_ID)).json().backfilling, false);
});

test('an account whose history keeps failing does not hold back pricing, and is named instead', async () => {
  const { call, db, wallets } = server();
  saveLotSync(db, wallets[0]!.id, 'zerion', {
    cursor: null,
    syncedAt: null,
    error: 'Permission denied',
    caughtUp: false,
    failed: true,
  });
  const detail = (await call('GET', '/api/assets/ETH/lots', ADMIN_ID)).json();
  assert.equal(detail.backfilling, false);
  assert.deepEqual(detail.unread, ['evm-1']);
  saveLotSync(db, wallets[0]!.id, 'zerion', {
    cursor: null,
    syncedAt: '2026-01-02T00:00:00.000Z',
    error: null,
    caughtUp: true,
    failed: false,
  });
  assert.deepEqual((await call('GET', '/api/assets/ETH/lots', ADMIN_ID)).json().unread, []);
});

test('reading trades answers once the accounts are read, then waits out the gap', async () => {
  const { call, kate } = server();
  assert.equal((await call('POST', '/api/lots/sync', kate, {})).statusCode, 200);
  const state = (await call('GET', '/api/lots/sync', kate)).json();
  assert.equal(state.running, false);
  assert.equal(state.gate.allowed, false);
  assert.ok(state.gate.availableAt > Date.now() + 59 * 60_000, 'a press holds the next one for an hour');
  const again = await call('POST', '/api/lots/sync', kate, {});
  assert.equal(again.statusCode, 429);
  assert.equal(again.json().error, 'Trades were read less than an hour ago');
});

test('reading trades during a sync that covers the person follows it instead of starting another', async () => {
  const { lots, kate, wallets } = server();
  const daily = lots.sync();
  await lots.read(kate, new Set([wallets[1]!.id]));
  await daily;
  assert.equal(lots.gate(kate).allowed, true, 'following a sync is not a sync of one’s own');
});

test('reading trades during someone else’s sync waits for it, then reads the person’s own accounts', async () => {
  const { lots, kate, bob, wallets } = server();
  const theirs = lots.sync(bob);
  assert.equal(lots.gate(kate).allowed, true);
  await lots.read(kate, new Set([wallets[1]!.id]));
  await theirs;
  assert.equal(lots.gate(kate).allowed, false);
  assert.equal(lots.running, false);
});

test('an asset whose records all lack a price keeps the average entry from balance history', async () => {
  const { call, db, wallets } = server();
  upsertLots(db, ADMIN_ID, wallets[0]!.id, 'bybit:transfers', [
    {
      externalId: 'deposit:1',
      kind: 'transfer',
      symbol: 'ETH',
      side: 'in',
      quantity: 2,
      price: null,
      counter: null,
      time: '2025-01-01T00:00:00Z',
    },
  ]);
  const eth = ethOf((await call('GET', '/api/portfolio', ADMIN_ID)).json());
  assert.equal(eth.basis!.price, null);
  assert.equal(eth.entry, 3000);
});
