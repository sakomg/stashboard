import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costBases, pairTransfers, untracked, type Lot } from '../../src/domain/basis.ts';

const H = 3_600_000;
let next = 0;
const lot = (
  hours: number,
  side: 'in' | 'out',
  quantity: number,
  price: number | null,
  extra: Partial<Lot> = {},
): Lot => ({
  id: ++next,
  asset: 'ETH',
  time: hours * H,
  side,
  quantity,
  price,
  kind: 'trade',
  skipped: false,
  ...extra,
});
const held = (quantity: number) => new Map([['ETH', quantity]]);

test('buys average by quantity, and a sale leaves the average as it is', () => {
  const lots = [lot(1, 'in', 1, 1000), lot(2, 'in', 3, 2000), lot(3, 'out', 2, 2500)];
  const basis = costBases(lots, held(2)).get('ETH')!;
  assert.equal(basis.price, 1750);
  assert.equal(basis.tracked, 2);
  assert.equal(basis.covered, 1);
});

test('a lot without a price lowers the coverage, never the average', () => {
  const basis = costBases([lot(1, 'in', 1, 1000), lot(2, 'in', 1, null)], held(2)).get('ETH')!;
  assert.equal(basis.price, 1000);
  assert.equal(basis.covered, 0.5);
  const after = costBases([lot(1, 'in', 1, 1000), lot(2, 'in', 1, null), lot(3, 'out', 1, null)], held(1)).get('ETH')!;
  assert.equal(after.price, 1000);
  assert.equal(after.covered, 0.5, 'a sale takes from priced and unpriced coins alike');
});

test('a price of zero counts as known, as for an airdrop', () => {
  const basis = costBases([lot(1, 'in', 1, 0), lot(2, 'in', 1, 100)], held(2)).get('ETH')!;
  assert.equal(basis.price, 50);
  assert.equal(basis.covered, 1);
});

test('a skipped lot counts as if it were not there', () => {
  const basis = costBases([lot(1, 'in', 1, 1000), lot(2, 'in', 1, 9000, { skipped: true })], held(1)).get('ETH')!;
  assert.equal(basis.price, 1000);
});

test('selling everything starts the average over, and selling more than recorded is clamped', () => {
  const basis = costBases([lot(1, 'in', 1, 1000), lot(2, 'out', 5, null), lot(3, 'in', 1, 3000)], held(1)).get('ETH')!;
  assert.equal(basis.price, 3000);
  assert.equal(basis.tracked, 1);
});

test('coins held beyond the records are reported, and coverage counts against what is held', () => {
  const basis = costBases([lot(1, 'in', 1, 1000)], held(4)).get('ETH')!;
  assert.equal(basis.covered, 0.25);
  assert.equal(untracked(basis), 3);
  assert.equal(untracked(costBases([lot(1, 'in', 4, 1000)], held(4)).get('ETH')!), 0);
});

test('one asset never moves another', () => {
  const bases = costBases(
    [lot(1, 'in', 1, 1000), lot(1, 'in', 10, 5, { asset: 'ARB' })],
    new Map([
      ['ETH', 1],
      ['ARB', 10],
    ]),
  );
  assert.equal(bases.get('ETH')!.price, 1000);
  assert.equal(bases.get('ARB')!.price, 5);
});

test('a move out and in between own accounts pairs and stays neutral', () => {
  const out = lot(10, 'out', 1, null, { kind: 'transfer' });
  const into = lot(12, 'in', 0.995, 2400, { kind: 'transfer' });
  const lots = [lot(1, 'in', 1, 1000), out, into];
  assert.deepEqual([...pairTransfers(lots)].sort(), [out.id, into.id].sort());
  const basis = costBases(lots, held(1)).get('ETH')!;
  assert.equal(basis.price, 1000);
  assert.equal(basis.tracked, 1);
});

test('transfers pair only within a day, within two percent, for the same asset and never with trades', () => {
  const out = lot(10, 'out', 1, null, { kind: 'transfer' });
  assert.equal(pairTransfers([out, lot(40, 'in', 1, null, { kind: 'transfer' })]).size, 0, 'too late');
  assert.equal(pairTransfers([out, lot(11, 'in', 0.9, null, { kind: 'transfer' })]).size, 0, 'too different');
  assert.equal(pairTransfers([out, lot(11, 'in', 1, null, { kind: 'transfer', asset: 'BTC' })]).size, 0);
  assert.equal(pairTransfers([out, lot(11, 'in', 1, null)]).size, 0, 'a trade is not a move');
  const first = lot(11, 'in', 1, null, { kind: 'transfer' });
  const second = lot(12, 'in', 1, null, { kind: 'transfer' });
  assert.deepEqual([...pairTransfers([out, second, first])].sort(), [out.id, first.id].sort(), 'earliest first');
});

test('an unpaired transfer in is an acquisition, an unpaired transfer out is a disposal', () => {
  const basis = costBases(
    [lot(1, 'in', 2, null, { kind: 'transfer' }), lot(2, 'out', 1, null, { kind: 'transfer' })],
    held(1),
  ).get('ETH')!;
  assert.equal(basis.price, null);
  assert.equal(basis.tracked, 1);
  assert.equal(basis.covered, 0);
});

test('a swap into the same asset, such as a deposit to Aave, leaves the average as it is', () => {
  const lots = [
    lot(1, 'in', 1, 1000),
    lot(2, 'out', 1, 3000, { sameAsset: true }),
    lot(2, 'in', 1, 3000, { sameAsset: true }),
  ];
  const basis = costBases(lots, held(1)).get('ETH')!;
  assert.equal(basis.price, 1000);
  assert.equal(basis.tracked, 1);
});
