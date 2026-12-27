import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createResolver, loadAssetRules } from '../../src/domain/assets.ts';
import {
  ADMIN_ID,
  addUser,
  addWallet,
  finishSnapshot,
  markHeatSeen,
  openDb,
  saveOutcome,
  savePriceChanges,
  saveSignals,
  startSnapshot,
  upsertLots,
} from '../../src/storage/index.ts';
import type { Zone } from '../../src/domain/heat.ts';
import type { Holding } from '../../src/domain/types.ts';
import { historyView, portfolioView } from '../../src/services/view.ts';

const resolve = createResolver(loadAssetRules());
const holding = (symbol: string, quantity: number, price: number): Holding => ({
  chain: 'ethereum',
  protocol: null,
  symbol,
  quantity,
  price,
  value: quantity * price,
  type: 'wallet',
});

function seeded() {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const a = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  const b = addWallet(db, ADMIN_ID, '0x8617E340B3D01FA5F11F306F4090FD50E238070D');

  const first = startSnapshot(db);
  saveOutcome(db, first, a.id, { status: 'ok', holdings: [holding('ETH', 1, 2000)], warnings: [] });
  saveOutcome(db, first, b.id, { status: 'ok', holdings: [holding('USDC', 500, 1)], warnings: [] });
  finishSnapshot(db, first);

  const second = startSnapshot(db);
  saveOutcome(db, second, a.id, { status: 'ok', holdings: [holding('WETH', 1, 2200)], warnings: [] });
  saveOutcome(db, second, b.id, { status: 'error', error: 'down' });
  finishSnapshot(db, second);
  return db;
}

test('history carries a failed account forward instead of dropping it', () => {
  const { points } = historyView(seeded(), ADMIN_ID, resolve, null);
  assert.deepEqual(
    points.map((p) => [p.total, p.categories]),
    [
      [2500, { ETH: 2000, Stablecoins: 500 }],
      [2700, { ETH: 2200, Stablecoins: 500 }],
    ],
  );
});

test('accounts come largest first, whatever order they were added in', () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const small = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  const large = addWallet(db, ADMIN_ID, '0x8617E340B3D01FA5F11F306F4090FD50E238070D');
  const unread = addWallet(db, ADMIN_ID, '0x2F62F2B4c5fcd7570a709DeC05D68EA19c82A9ec');
  const snapshot = startSnapshot(db);
  saveOutcome(db, snapshot, small.id, { status: 'ok', holdings: [holding('USDC', 50, 1)], warnings: [] });
  saveOutcome(db, snapshot, large.id, { status: 'ok', holdings: [holding('ETH', 1, 2000)], warnings: [] });
  finishSnapshot(db, snapshot);
  assert.deepEqual(
    portfolioView(db, ADMIN_ID, resolve).sources.map((s) => [s.id, s.value]),
    [
      [large.id, 2000],
      [small.id, 50],
      [unread.id, 0],
    ],
  );
});

test('portfolio view merges accounts, flags the stale one and hides full addresses', () => {
  const view = portfolioView(seeded(), ADMIN_ID, resolve);
  assert.equal(view.netWorth, 2700);
  assert.deepEqual(
    view.sources.map((s) => [s.stale, s.value]),
    [
      [false, 2200],
      [true, 500],
    ],
  );
  assert.equal(view.sources[0]!.address, '0x5290…9EE7');
  assert.equal(view.assets[0]!.key, 'ETH');
  assert.deepEqual(view.changes, { d1: null, d7: null, d30: null, d90: null });
});

test('the average entry follows purchases across accounts, not moves between them', () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const a = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  const b = addWallet(db, ADMIN_ID, '0x8617E340B3D01FA5F11F306F4090FD50E238070D');
  const read = (outcomes: [number, Holding[] | null][]) => {
    const snapshot = startSnapshot(db);
    for (const [id, holdings] of outcomes) {
      saveOutcome(
        db,
        snapshot,
        id,
        holdings ? { status: 'ok', holdings, warnings: [] } : { status: 'error', error: 'down' },
      );
    }
    finishSnapshot(db, snapshot);
  };
  read([
    [a.id, [holding('ETH', 1, 2000)]],
    [b.id, [holding('USDC', 500, 1)]],
  ]);
  read([
    [a.id, null],
    [b.id, [holding('ETH', 1, 3000), holding('USDC', 500, 1)]],
  ]);
  read([
    [a.id, []],
    [b.id, [holding('ETH', 2, 3200), holding('USDC', 500, 1)]],
  ]);
  const entries = new Map(portfolioView(db, ADMIN_ID, resolve).assets.map((x) => [x.key, x.entry]));
  assert.equal(entries.get('ETH'), 2500);
  assert.equal(entries.get('USDC'), null);
});

test('24 hours, 7, 30 and 90 days are estimated from prices only until history reaches that far', () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const wallet = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  const snapshot = startSnapshot(db);
  saveOutcome(db, snapshot, wallet.id, {
    status: 'ok',
    holdings: [holding('ETH', 1, 1100), holding('USDC', 900, 1)],
    warnings: [],
  });
  finishSnapshot(db, snapshot);
  const now = new Date();
  savePriceChanges(db, [{ asset: 'ETH', time: now.toISOString(), d1: 0.1, d7: 0.1, d30: null, d90: 0.375 }]);

  const view = portfolioView(db, ADMIN_ID, resolve, now);
  assert.equal(view.changes.d1, null);
  assert.ok(Math.abs(view.estimates.d1!.change - (2000 / 1900 - 1)) < 1e-12);
  assert.equal(view.changes.d7, null);
  assert.ok(view.estimates.d7);
  assert.ok(Math.abs(view.estimates.d7.change - (2000 / 1900 - 1)) < 1e-12);
  assert.equal(view.estimates.d30, null);
  assert.equal(view.changes.d90, null);
  assert.ok(view.estimates.d90);
  assert.ok(Math.abs(view.estimates.d90.change - (2000 / 1700 - 1)) < 1e-12);

  const halfDay = portfolioView(db, ADMIN_ID, resolve, new Date(now.getTime() + 13 * 60 * 60 * 1000));
  assert.equal(halfDay.estimates.d1, null, 'a 24-hour change goes stale within half a day');
  assert.ok(halfDay.estimates.d7);

  const later = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
  assert.equal(portfolioView(db, ADMIN_ID, resolve, later).estimates.d7, null);
});

test('a wallet added since does not count as growth, and history covers the portfolio once it holds half', () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const now = new Date('2026-11-18T12:00:00.000Z');
  const at = (hours: number) => new Date(now.getTime() - hours * 60 * 60 * 1000).toISOString();
  const read = (hours: number, outcomes: [number, Holding[]][]) => {
    const snapshot = startSnapshot(db);
    for (const [id, holdings] of outcomes) saveOutcome(db, snapshot, id, { status: 'ok', holdings, warnings: [] });
    finishSnapshot(db, snapshot);
    db.prepare('UPDATE snapshots SET started_at = ? WHERE id = ?').run(at(hours), snapshot);
  };
  const old = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  read(48, [[old.id, [holding('ETH', 1, 2000)]]]);
  const added = addWallet(db, ADMIN_ID, '0x8617E340B3D01FA5F11F306F4090FD50E238070D');
  read(2, [[added.id, [holding('USDC', 1000, 1)]]]);
  read(1, [
    [old.id, [holding('ETH', 1, 2200)]],
    [added.id, [holding('USDC', 1000, 1)]],
  ]);

  const view = portfolioView(db, ADMIN_ID, resolve, now);
  assert.equal(view.netWorth, 3200);
  assert.ok(Math.abs(view.changes.d1!.amount - 200) < 1e-9);
  assert.ok(Math.abs(view.changes.d1!.change - 200 / (2000 + 1000 / 47)) < 1e-12);
  assert.equal(view.historySince, at(48));

  const bigger = addWallet(db, ADMIN_ID, '0x2F62F2B4c5fcd7570a709DeC05D68EA19c82A9ec');
  read(0.5, [[bigger.id, [holding('USDC', 5000, 1)]]]);
  const later = portfolioView(db, ADMIN_ID, resolve, now);
  assert.equal(later.changes.d1, null);
  assert.equal(later.historySince, at(0.5));
});

test('an overheated asset is new to each person until they dismiss it, and again once it has cooled', () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const kate = addUser(db, { name: 'Kate', passwordHash: 'h', totpSecret: 'S', totpStep: 0 });
  const mine = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  const theirs = addWallet(db, kate.id, '0x8617E340B3D01FA5F11F306F4090FD50E238070D');
  const snapshot = startSnapshot(db);
  saveOutcome(db, snapshot, mine.id, { status: 'ok', holdings: [holding('ETH', 1, 2000)], warnings: [] });
  saveOutcome(db, snapshot, theirs.id, { status: 'ok', holdings: [holding('ETH', 2, 2000)], warnings: [] });
  finishSnapshot(db, snapshot);

  const read = (hour: number, zone: Zone, score: number) =>
    saveSignals(db, [
      {
        asset: 'ETH',
        time: `2026-11-01T${String(hour).padStart(2, '0')}:00:00.000Z`,
        pair: 'ETHUSDT',
        score,
        zone,
        components: [],
      },
    ]);
  const signal = (userId: number) => portfolioView(db, userId, resolve).assets.find((a) => a.key === 'ETH')!.signal!;

  read(0, 'neutral', 50);
  assert.equal(signal(ADMIN_ID).since, null);
  assert.deepEqual(markHeatSeen(db, ADMIN_ID, ['ETH']), [], 'nothing to dismiss while it is not overheated');

  read(4, 'overheated', 82);
  read(8, 'warm', 78);
  read(12, 'overheated', 81);
  assert.equal(signal(ADMIN_ID).since, '2026-11-01T04:00:00.000Z', 'a dip into warm is the same episode');
  assert.equal(signal(ADMIN_ID).dismissed, false);

  assert.deepEqual(markHeatSeen(db, ADMIN_ID, ['ETH', 'SOL']), ['ETH']);
  assert.equal(signal(ADMIN_ID).dismissed, true);
  assert.equal(signal(kate.id).dismissed, false, 'dismissing is one person’s');

  read(16, 'warm', 70);
  read(20, 'overheated', 84);
  assert.equal(signal(ADMIN_ID).dismissed, true);

  read(22, 'neutral', 55);
  read(23, 'overheated', 85);
  assert.equal(signal(ADMIN_ID).since, '2026-11-01T23:00:00.000Z');
  assert.equal(signal(ADMIN_ID).dismissed, false, 'overheating again after cooling is news again');
});

test('a cold asset is news the same way, until it warms up, and neither episode hides the other', () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const mine = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  const snapshot = startSnapshot(db);
  saveOutcome(db, snapshot, mine.id, { status: 'ok', holdings: [holding('ETH', 1, 2000)], warnings: [] });
  finishSnapshot(db, snapshot);

  const read = (hour: number, zone: Zone, score: number) =>
    saveSignals(db, [
      {
        asset: 'ETH',
        time: `2026-11-01T${String(hour).padStart(2, '0')}:00:00.000Z`,
        pair: 'ETHUSDT',
        score,
        zone,
        components: [],
      },
    ]);
  const signal = () => portfolioView(db, ADMIN_ID, resolve).assets.find((a) => a.key === 'ETH')!.signal!;

  read(0, 'neutral', 45);
  read(2, 'cold', 22);
  read(4, 'neutral', 33);
  read(6, 'cold', 18);
  assert.equal(signal().since, '2026-11-01T02:00:00.000Z', 'a rise into neutral is the same episode');
  assert.equal(signal().dismissed, false);
  assert.deepEqual(markHeatSeen(db, ADMIN_ID, ['ETH']), ['ETH']);
  assert.equal(signal().dismissed, true);

  read(8, 'warm', 62);
  read(10, 'cold', 20);
  assert.equal(signal().since, '2026-11-01T10:00:00.000Z');
  assert.equal(signal().dismissed, false, 'cold again after warming up is news again');

  assert.deepEqual(markHeatSeen(db, ADMIN_ID, ['ETH']), ['ETH']);
  read(12, 'overheated', 85);
  assert.equal(signal().since, '2026-11-01T12:00:00.000Z');
  assert.equal(signal().dismissed, false, 'a dismissed cold spell does not hide overheating');
  read(14, 'neutral', 50);
  assert.equal(signal().since, null);
  assert.deepEqual(markHeatSeen(db, ADMIN_ID, ['ETH']), [], 'nothing to dismiss in between');
});

test('a withdrawal is marked on the history and does not count as a fall, at the top or under the chart', () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const now = new Date('2026-11-18T12:00:00.000Z');
  const at = (hours: number) => new Date(now.getTime() - hours * 60 * 60 * 1000).toISOString();
  const wallet = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  const read = (hours: number, ...holdings: Holding[]) => {
    const snapshot = startSnapshot(db);
    saveOutcome(db, snapshot, wallet.id, { status: 'ok', holdings, warnings: [] });
    finishSnapshot(db, snapshot);
    db.prepare('UPDATE snapshots SET started_at = ? WHERE id = ?').run(at(hours), snapshot);
  };
  read(200, holding('ETH', 1, 2000), holding('USDC', 1000, 1));
  read(100, holding('ETH', 1, 2000), holding('USDC', 400, 1));
  read(0, holding('ETH', 1, 2100), holding('USDC', 400, 1));

  const { marks, period } = historyView(db, ADMIN_ID, resolve, 7, now);
  assert.deepEqual(marks, [{ time: at(100), total: 2400, amount: -600, approximate: true }]);
  assert.deepEqual(period, { market: 100, moved: -600, added: 0, approximate: true });
  const { d7 } = portfolioView(db, ADMIN_ID, resolve, now).changes;
  assert.equal(d7!.amount, 100);
  assert.ok(Math.abs(d7!.change - 100 / 2700) < 1e-12);

  upsertLots(db, ADMIN_ID, wallet.id, 'zerion', [
    {
      externalId: 'out',
      kind: 'transfer',
      symbol: 'USDC',
      side: 'out',
      quantity: 600,
      price: 1,
      counter: null,
      time: at(101),
    },
  ]);
  const confirmed = historyView(db, ADMIN_ID, resolve, 7, now);
  assert.equal(confirmed.marks[0]!.approximate, false);
  assert.equal(confirmed.period!.approximate, false);
});
