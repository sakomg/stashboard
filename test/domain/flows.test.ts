import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  covers,
  marksOf,
  moneySteps,
  periodSince,
  type Position,
  type Records,
  type Snapshot,
} from '../../src/domain/flows.ts';

const HOUR = 60 * 60 * 1000;
const own = (symbol: string, quantity: number, price: number, earning = false): Position => ({
  symbol,
  quantity: Math.abs(quantity),
  price,
  value: quantity * price,
  earning,
});
const at = (hours: number, accounts: Record<number, Position[]>): Snapshot => ({
  time: hours * HOUR,
  accounts: new Map(Object.entries(accounts).map(([id, positions]) => [Number(id), positions])),
});
const steps = (snapshots: Snapshot[], records: Partial<Records> = {}) =>
  moneySteps(snapshots, { transfers: [], readUntil: new Map(), decisive: new Set(), ...records });
const transfer = (hours: number, quantity: number, account = 1) => ({
  account,
  time: hours * HOUR,
  symbol: 'USDT',
  quantity,
  price: 1,
});
const moved = (list: ReturnType<typeof steps>) => list.map((s) => Math.round(s.moved));
const marks = (list: ReturnType<typeof steps>) => list.map((s) => Math.round(s.mark));

test('a price move is the market, and coins that came or left are a deposit or a withdrawal', () => {
  const list = steps([
    at(0, { 1: [own('ETH', 1, 2000), own('USDC', 1000, 1)] }),
    at(1, { 1: [own('ETH', 1, 1800), own('USDC', 1000, 1)] }),
    at(2, { 1: [own('ETH', 1, 1800), own('USDC', 500, 1)] }),
    at(3, { 1: [own('ETH', 1.5, 1800), own('USDC', 500, 1)] }),
  ]);
  assert.deepEqual(moved(list), [0, 0, -500, 900]);
  const period = periodSince(list, 0)!;
  assert.equal(Math.round(period.market), -200);
  assert.equal(Math.round(period.moved), 400);
});

test('trades, loans and moves between own accounts are not deposits', () => {
  const list = steps([
    at(0, { 1: [own('ETH', 1, 2000), own('USDC', 2000, 1)], 2: [own('USDC', 10, 1)] }),
    at(1, { 1: [own('ETH', 1.5, 2000), own('USDC', 1000, 1)], 2: [own('USDC', 10, 1)] }),
    at(2, { 1: [own('ETH', 1.5, 2000), own('USDC', 300, 1)], 2: [own('USDC', 709, 1)] }),
    at(3, { 1: [own('ETH', 1.5, 2000), own('USDC', 1300, 1), own('DAI', -1000, 1)], 2: [own('USDC', 709, 1)] }),
  ]);
  assert.deepEqual(moved(list), [0, 0, 0, 0]);
});

test('futures results are the market, money moved into futures is neither, and a deposit beside them still counts', () => {
  const list = steps([
    at(0, { 1: [own('USDT', 1000, 1), own('USDT', 1000, 1, true)] }),
    at(1, { 1: [own('USDT', 1000, 1), own('USDT', 1400, 1, true)] }),
    at(2, { 1: [own('USDT', 500, 1), own('USDT', 1900, 1, true)] }),
    at(3, { 1: [own('USDT', 900, 1), own('USDT', 1950, 1, true)] }),
  ]);
  assert.deepEqual(moved(list), [0, 0, 0, 400]);
  assert.equal(Math.round(periodSince(list, 0)!.market), 450);
});

test('a transfer record decides for an account whose balance also earns, at the update that shows it', () => {
  const list = steps(
    [
      at(0, { 1: [own('USDT', 2000, 1, true)] }),
      at(1, { 1: [own('USDT', 1490, 1, true)] }),
      at(2, { 1: [own('USDT', 1600, 1, true)] }),
    ],
    { transfers: [transfer(1.5, -500)], decisive: new Set([1]) },
  );
  assert.deepEqual(moved(list), [0, -500, 0]);
  assert.equal(list[1]!.recorded, true);
  assert.equal(Math.round(periodSince(list, 0)!.market), 100);
});

test('money back within a day has no mark, and a longer absence has none when the records show no transfer', () => {
  const gone = (hours: number) => [
    at(0, { 1: [own('USDT', 2000, 1)] }),
    at(1, { 1: [own('USDT', 1000, 1)] }),
    at(1 + hours, { 1: [own('USDT', 2000, 1)] }),
  ];
  assert.deepEqual(marks(steps(gone(20))), [0, 0, 0]);
  assert.deepEqual(marks(steps(gone(48))), [0, -1000, 1000]);
  assert.deepEqual(marks(steps(gone(48), { readUntil: new Map([[1, 100 * HOUR]]) })), [0, 0, 0]);
  assert.deepEqual(
    marks(steps(gone(48), { readUntil: new Map([[1, 100 * HOUR]]), transfers: [transfer(1, -1000)] })),
    [0, -1000, 1000],
  );
  assert.equal(periodSince(steps(gone(20)), 1)!.market, 0, 'a period that starts while it is away has no growth');
});

test('small changes without a record belong to the market', () => {
  const snapshots = [at(0, { 1: [own('USDT', 2000, 1)] }), at(1, { 1: [own('USDT', 2005, 1)] })];
  assert.deepEqual(moved(steps(snapshots)), [0, 0]);
  assert.deepEqual(moved(steps(snapshots, { transfers: [transfer(0.5, 5)] })), [0, 5]);
});

test('an account added in the period is neither growth nor a deposit', () => {
  const [before, after] = [
    at(0, { 1: [own('USDT', 1000, 1)] }),
    at(10, { 1: [own('USDT', 1000, 1)], 2: [own('ETH', 1, 2000)] }),
  ];
  const period = periodSince(steps([before!, after!]), 0)!;
  assert.deepEqual(period, { market: 0, moved: 0, added: 2000, approximate: false, change: 0 });
  assert.equal(covers(before!, after!), false);
  assert.equal(covers(after!, before!), true);
});

test('marks of one direction close together become one', () => {
  const step = (time: number, mark: number) => ({ time, total: 100, moved: mark, added: 0, recorded: true, mark });
  assert.deepEqual(
    marksOf([step(0, -10), step(1, -20), step(2, 5), step(9, 5)], 3).map((m) => [m.time, m.amount]),
    [
      [1, -30],
      [2, 5],
      [9, 5],
    ],
  );
});
