import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetZerionQuota, zerionTiming } from '../../src/sources/zerion.ts';
import { transactionLots, zerionTransactions } from '../../src/sources/zerion-history.ts';

const original = globalThis.fetch;
beforeEach(() => {
  resetZerionQuota();
  Object.assign(zerionTiming, { minIntervalMs: 0, slowIntervalMs: 0, retryPausesMs: [0, 0, 0] });
});
afterEach(() => {
  globalThis.fetch = original;
});

const transfer = (symbol: string, direction: string, quantity: number, price: number | null) => ({
  fungible_info: { symbol },
  direction,
  quantity: { float: quantity },
  price,
  value: price === null ? null : price * quantity,
});
const tx = (
  hash: string,
  operation_type: string,
  mined_at: string,
  transfers: ReturnType<typeof transfer>[],
  chain = 'ethereum',
) => ({
  id: hash,
  attributes: { operation_type, hash, mined_at, status: 'confirmed', transfers },
  relationships: { chain: { data: { id: chain } } },
});

test('a swap gives a leg for each side with its price and the other side as counter', () => {
  const { lots, newest } = transactionLots({
    data: [
      tx('0xa', 'trade', '2026-03-01T10:00:00Z', [transfer('USDC', 'out', 2000, 1), transfer('ETH', 'in', 1, 1995)]),
      tx('0xb', 'receive', '2026-02-01T10:00:00Z', [transfer('ARB', 'in', 100, 0.5)], 'arbitrum'),
      tx('0xc', 'send', '2026-01-01T10:00:00Z', [transfer('ETH', 'self', 1, 2000), transfer('ETH', 'out', 0, 2000)]),
    ],
  });
  assert.equal(newest, '2026-03-01T10:00:00Z');
  assert.deepEqual(lots, [
    {
      externalId: 'ethereum:0xa:0',
      kind: 'trade',
      symbol: 'USDC',
      side: 'out',
      quantity: 2000,
      price: 1,
      counter: 'ETH',
      time: '2026-03-01T10:00:00Z',
    },
    {
      externalId: 'ethereum:0xa:1',
      kind: 'trade',
      symbol: 'ETH',
      side: 'in',
      quantity: 1,
      price: 1995,
      counter: 'USDC',
      time: '2026-03-01T10:00:00Z',
    },
    {
      externalId: 'arbitrum:0xb:0',
      kind: 'transfer',
      symbol: 'ARB',
      side: 'in',
      quantity: 100,
      price: 0.5,
      counter: null,
      time: '2026-02-01T10:00:00Z',
    },
  ]);
});

test('a backfill stops at the page budget and carries on, then later passes ask only for newer transactions', async () => {
  const asked: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    asked.push(url);
    const page = url.searchParams.get('page[after]');
    const body =
      page === null && !url.searchParams.has('filter[min_mined_at]')
        ? {
            links: { next: `${url.origin}${url.pathname}?page[after]=2` },
            data: [tx('0x2', 'trade', '2026-03-01T00:00:00Z', [transfer('ETH', 'in', 1, 2000)])],
          }
        : page === '2'
          ? { data: [tx('0x1', 'trade', '2026-01-01T00:00:00Z', [transfer('ETH', 'in', 1, 1000)])] }
          : { data: [tx('0x3', 'trade', '2026-04-01T00:00:00Z', [transfer('ETH', 'in', 1, 3000)])] };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;

  const stream = zerionTransactions('key', '0xabc');
  const first = await stream.fetch(null, { pages: 1 });
  assert.deepEqual(
    first.lots.map((l) => l.price),
    [2000],
  );
  assert.equal(first.warnings.length, 1);
  const second = await stream.fetch(first.cursor, { pages: 5 });
  assert.deepEqual(
    second.lots.map((l) => l.price),
    [1000],
  );
  assert.deepEqual(second.cursor, { next: null, newest: '2026-03-01T00:00:00Z', backfilled: true });
  const third = await stream.fetch(second.cursor, { pages: 5 });
  assert.deepEqual(
    third.lots.map((l) => l.price),
    [3000],
  );
  assert.equal(
    asked.at(-1)!.searchParams.get('filter[min_mined_at]'),
    String(Date.parse('2026-03-01T00:00:00Z') - 3_600_000),
  );
  assert.deepEqual(third.cursor, { next: null, newest: '2026-04-01T00:00:00Z', backfilled: true });
});

test('a page that fails keeps what the pages before it found, and the next sync starts at the failed page', async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.searchParams.get('page[after]') === '2') return new Response('boom', { status: 500 });
    return new Response(
      JSON.stringify({
        links: { next: `${url.origin}${url.pathname}?page[after]=2` },
        data: [tx('0x2', 'trade', '2026-03-01T00:00:00Z', [transfer('ETH', 'in', 1, 2000)])],
      }),
    );
  }) as typeof fetch;
  const stream = zerionTransactions('key', '0xabc');
  const result = await stream.fetch(null, { pages: 5 });
  assert.deepEqual(
    result.lots.map((l) => l.price),
    [2000],
  );
  assert.match(result.error!, /HTTP 500/);
  assert.equal(result.backfilled, false);
  assert.deepEqual(result.warnings, []);
  assert.match((result.cursor as { next: string }).next, /page\[after\]=2/);
});
