import assert from 'node:assert/strict';
import { test } from 'node:test';
import { priceChange } from '../../src/domain/indicators.ts';
import {
  averageEntries,
  buildPortfolio,
  coveredSince,
  estimateChange,
  historyChange,
} from '../../src/domain/portfolio.ts';

const flat = (category: string) => category === 'Stablecoins';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const at = (hours: number, ...assets: [string, number, number | null][]) => ({
  time: hours * HOUR,
  assets: assets.map(([key, quantity, price]) => ({ key, quantity, price })),
});

test('purchases average at their own prices, and a sale leaves the average', () => {
  const entries = averageEntries([at(0, ['ETH', 1, 1000]), at(48, ['ETH', 2, 4000]), at(96, ['ETH', 1, 5000])], DAY);
  assert.deepEqual([...entries], [['ETH', 2500]]);
});

test('coins that leave and come back within a day keep their average', () => {
  const back = averageEntries([at(0, ['ETH', 1, 1000]), at(48), at(50, ['ETH', 1, 3000])], DAY);
  assert.equal(back.get('ETH'), 1000);
  const later = averageEntries([at(0, ['ETH', 1, 1000]), at(48), at(80, ['ETH', 1, 3000])], DAY);
  assert.equal(later.get('ETH'), 3000);
});

test('coins counted twice for a moment leave the average as it was', () => {
  const entries = averageEntries(
    [at(0, ['ETH', 2, 1000]), at(48, ['ETH', 4, 3000]), at(49, ['ETH', 2, 3100]), at(100, ['ETH', 2, 3200])],
    DAY,
  );
  assert.equal(entries.get('ETH'), 1000);
});

test('growth without a price waits for the next priced update', () => {
  const entries = averageEntries([at(0, ['ETH', 1, 1000]), at(48, ['ETH', 2, null]), at(49, ['ETH', 2, 3000])], DAY);
  assert.equal(entries.get('ETH'), 2000);
});

test('nothing held, or only borrowed, has no average', () => {
  const entries = averageEntries(
    [at(0, ['ETH', 1, 1000], ['BTC', -1, 50000]), at(48, ['BTC', -1, 60000]), at(96, ['BTC', -1, 60000])],
    DAY,
  );
  assert.deepEqual([...entries], []);
});

test('a price change compares the last close with the one so many days before', () => {
  const closes = [100, 90, 80, 70, 60, 50, 40, 30, 120];
  assert.equal(priceChange(closes, 7), 120 / 90 - 1);
  assert.equal(priceChange(closes, 8), 120 / 100 - 1);
  assert.equal(priceChange(closes, 30), null);
  assert.equal(priceChange([0, 5], 1), null);
});

test("an estimate prices today's holdings as they were, with stablecoins flat", () => {
  const estimate = estimateChange(
    [
      { key: 'ETH', category: 'ETH', value: 1100 },
      { key: 'USDC', category: 'Stablecoins', value: 900 },
    ],
    (asset) => ({ ETH: 0.1 })[asset],
    flat,
  );
  assert.ok(estimate);
  assert.equal(estimate.coverage, 1);
  assert.ok(Math.abs(estimate.change - (2000 / 1900 - 1)) < 1e-12);
  assert.ok(Math.abs(estimate.amount - 100) < 1e-9);
});

test('a debt grows when what was borrowed gets dearer', () => {
  const estimate = estimateChange(
    [
      { key: 'BTC', category: 'BTC', value: 3000 },
      { key: 'ETH', category: 'ETH', value: -1000 },
    ],
    (asset) => ({ BTC: 0, ETH: 0.25 })[asset],
    flat,
  );
  assert.ok(estimate);
  assert.ok(Math.abs(estimate.change - (2000 / 2200 - 1)) < 1e-12);
});

test('assets without a price history are left out, and too little coverage gives no estimate', () => {
  const assets = [
    { key: 'ETH', category: 'ETH', value: 600 },
    { key: 'NEW', category: 'Other', value: 400 },
  ];
  const partial = estimateChange(assets, (asset) => ({ ETH: 0.2 })[asset], flat);
  assert.ok(partial);
  assert.equal(partial.coverage, 0.6);
  assert.ok(Math.abs(partial.change - 0.2) < 1e-12);
  assert.equal(
    estimateChange(assets, (asset) => ({ NEW: 0.2 })[asset], flat),
    null,
  );
  assert.equal(
    estimateChange([], () => 0, flat),
    null,
  );
});

test('an account added in between is not growth: the change covers the accounts there at both times', () => {
  assert.deepEqual(
    historyChange([
      { now: 1500, then: 1000 },
      { now: 400, then: null },
    ]),
    { change: 0.5, amount: 500 },
  );
  assert.equal(historyChange([{ now: 1100, then: null }]), null);
  assert.deepEqual(historyChange([{ now: 0, then: 1000 }]), { change: -1, amount: -1000 });
});

test('a change over accounts holding under half of the portfolio today is not given', () => {
  assert.deepEqual(
    historyChange([
      { now: 100, then: 90 },
      { now: 5000, then: null },
    ]),
    null,
  );
  assert.deepEqual(
    historyChange([
      { now: 3000, then: 2000 },
      { now: -1000, then: null },
      { now: 1000, then: null },
    ]),
    { change: 0.5, amount: 1000 },
  );
});

test('history covers the portfolio from when accounts holding half of it today were first read', () => {
  const accounts = [
    { value: 100, since: '2026-11-01T00:00:00.000Z' },
    { value: 5000, since: '2026-11-10T00:00:00.000Z' },
    { value: 4000, since: '2026-11-05T00:00:00.000Z' },
    { value: 0, since: null },
  ];
  assert.equal(coveredSince(accounts), '2026-11-10T00:00:00.000Z');
  assert.equal(coveredSince(accounts.slice(0, 1)), '2026-11-01T00:00:00.000Z');
  assert.equal(coveredSince([{ value: 0, since: null }]), null);
});

test('shares of what is held add up to one next to a loan, shares of the net worth do not', () => {
  const holdings = [
    { symbol: 'ETH', quantity: 1, price: 900, value: 900 },
    { symbol: 'BTC', quantity: 1, price: 300, value: 300 },
    { symbol: 'USDC', quantity: -200, price: 1, value: -200 },
  ];
  const { assets } = buildPortfolio([{ holdings }], (key) => ({ key, category: 'Other', source: 'default' }) as never);
  assert.deepEqual(
    assets.map((a) => [a.key, a.share, a.heldShare]),
    [
      ['ETH', 0.9, 0.75],
      ['BTC', 0.3, 0.25],
      ['USDC', -0.2, 0],
    ],
  );
});
