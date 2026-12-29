import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createResolver, loadAssetRules } from '../../src/domain/assets.ts';
import { HttpError } from '../../src/lib/http.ts';
import { sendDigests } from '../../src/services/digest.ts';
import { ADMIN_ID, addWallet, linkTelegram, openDb, saveOutcome, setDigest } from '../../src/storage/index.ts';

const resolve = createResolver(loadAssetRules());
const at = (day: number, hour = 10): Date => new Date(Date.UTC(2026, 11, day, hour));

function setup(days: number[]) {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const wallet = addWallet(db, ADMIN_ID, '0x52908400098527886E0F7030069857D2E4169EE7');
  const read = (day: number, eth: number): void => {
    const time = at(day, 9).toISOString();
    const id = Number(
      db.prepare('INSERT INTO snapshots (started_at, finished_at) VALUES (?, ?)').run(time, time).lastInsertRowid,
    );
    const holding = (symbol: string, quantity: number, price: number) => ({
      chain: 'ethereum',
      protocol: null,
      symbol,
      quantity,
      price,
      value: quantity * price,
      type: 'wallet' as const,
    });
    saveOutcome(db, id, wallet.id, {
      status: 'ok',
      holdings: [holding('ETH', 1, eth), holding('USDC', 1000, 1)],
      warnings: [],
    });
  };
  for (const day of days) read(day, 1000 + day * 100);
  linkTelegram(db, ADMIN_ID, 77, at(1).getTime());
  const sent: [number, string][] = [];
  const warned: unknown[] = [];
  const run = (now: Date, failure: Error | null = null) =>
    sendDigests(db, {
      resolveFor: () => resolve,
      send: async (to, text) => {
        if (failure) throw failure;
        sent.push([to, text]);
      },
      warn: (err) => warned.push(err),
      now,
    });
  return { db, read, run, sent, warned };
}

test('a linked person gets one update every three days, without amounts', async () => {
  const { run, read, sent } = setup([1, 2, 3, 4]);
  await run(at(3));
  assert.deepEqual(sent, []);
  await run(at(4));
  await run(at(4, 12));
  assert.deepEqual(sent, [[77, 'Portfolio +14.3% in 3 days\nETH +27.3%']]);
  for (const day of [5, 6, 7]) read(day, 1400);
  await run(at(6));
  assert.equal(sent.length, 1);
  await run(at(7));
  assert.deepEqual(sent[1], [77, 'Portfolio unchanged in 3 days']);
});

test('nothing is sent to someone who turned it off, or without fresh balances to compare', async () => {
  const off = setup([1, 2, 3, 4]);
  setDigest(off.db, ADMIN_ID, false);
  await off.run(at(4));
  const short = setup([3, 4]);
  await short.run(at(4));
  const old = setup([1, 2]);
  await old.run(at(6));
  assert.deepEqual([off.sent, short.sent, old.sent], [[], [], []]);
});

test('a hiccup is tried again, and someone the bot cannot write to only three days later', async () => {
  const { run, sent, warned } = setup([1, 2, 3, 4]);
  await run(at(4), new Error('no response'));
  await run(at(4, 11), new HttpError('api.telegram.org', 403, 'Forbidden'));
  await run(at(4, 12));
  assert.deepEqual([sent.length, warned.length], [0, 2]);
});
