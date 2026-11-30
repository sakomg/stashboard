import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY_SHARE, DEFI_SHARE, planUpdates, signalsDue } from '../../src/domain/updates.ts';

const DAY = 24 * 60;

function spent(dayLimit: number, evm: number, solana: number) {
  const plan = planUpdates(dayLimit, evm, solana);
  const defi = (evm * DAY) / plan.defiEveryMinutes;
  const balances = (evm + solana) * (DAY / plan.gapMinutes);
  return { plan, defi, total: defi + balances };
}

test("updates are spaced so a whole day of them fits in Zerion's allowance, DeFi reads in their quarter", () => {
  for (const [limit, evm, solana] of [
    [300, 6, 2],
    [500, 6, 2],
    [2000, 6, 2],
    [2000, 20, 5],
    [300, 40, 10],
  ] as const) {
    const { plan, defi, total } = spent(limit, evm, solana);
    assert.ok(total <= limit * DAY_SHARE, `${limit}/${evm}/${solana}: ${total} requests a day`);
    assert.ok(defi <= limit * DAY_SHARE * DEFI_SHARE, `${limit}/${evm}/${solana}: ${defi} DeFi reads a day`);
    assert.equal(plan.gapMinutes % 5, 0);
  }
});

test('a small key spaces updates out, a large one is held to the floor of ten minutes', () => {
  assert.deepEqual(planUpdates(300, 6, 2), { gapMinutes: 60, defiEveryMinutes: 130 });
  assert.equal(planUpdates(2000, 6, 2).gapMinutes, 10);
  assert.equal(planUpdates(2000, 6, 2).defiEveryMinutes, 55);
});

test('without wallets read by Zerion only the one-minute pause remains, and an unknown key is assumed small', () => {
  assert.equal(planUpdates(2000, 0, 0).gapMinutes, 1);
  assert.deepEqual(planUpdates(null, 6, 2), planUpdates(500, 6, 2));
});

test('even far too many wallets for the key get one update a day', () => {
  assert.equal(planUpdates(100, 200, 0).gapMinutes, DAY);
});

function signalRuns(gapMinutes: number, signalsMinutes: number): number[] {
  const gapMs = gapMinutes * 60_000;
  const drift = [0, -3000, 2000, -1500, 2500, -2000];
  let signalsAt = 0;
  const runs = [0];
  for (let i = 1; i * gapMinutes <= DAY; i++) {
    const startedAt = i * gapMs + drift[i % drift.length]!;
    if (!signalsDue(startedAt - signalsAt, signalsMinutes * 60_000, gapMs)) continue;
    signalsAt = startedAt;
    runs.push(Math.round(startedAt / 60_000));
  }
  return runs;
}

test('signals are recomputed in the update nearest their interval, even when updates start a few seconds early', () => {
  assert.deepEqual(signalRuns(60, 240), [0, 240, 480, 720, 960, 1200, 1440]);
  assert.deepEqual(signalRuns(25, 240).slice(0, 4), [0, 250, 500, 750]);
  assert.deepEqual(signalRuns(10, 240).slice(0, 4), [0, 240, 480, 720]);
});

test('updates further apart than the signals interval recompute signals every time', () => {
  assert.deepEqual(signalRuns(360, 240), [0, 360, 720, 1080, 1440]);
});
