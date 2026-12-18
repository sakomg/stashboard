import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetHederaState, type Vetted } from '../../src/sources/hedera.ts';
import {
  dayPrice,
  hederaTransactions,
  transactionLegs,
  type MirrorTransaction,
} from '../../src/sources/hedera-history.ts';

const ME = '0.0.111';
const SAUCE = '0.0.731861';
const USDC = '0.0.456858';
const SPAM = '0.0.9999999';
const DAY = 1_765_929_600;

const original = globalThis.fetch;
beforeEach(() => resetHederaState());
afterEach(() => {
  globalThis.fetch = original;
});

const TOKENS = new Map<string, Vetted>([
  [SAUCE, { symbol: 'SAUCE', decimals: 6, price: 0.01, contract: SAUCE }],
  [USDC, { symbol: 'USDC', decimals: 6, price: 1, contract: USDC }],
]);

const tx = (id: string, stamp: string, extra: Partial<MirrorTransaction>): MirrorTransaction => ({
  transaction_id: id,
  consensus_timestamp: stamp,
  result: 'SUCCESS',
  charged_tx_fee: 0,
  transfers: [],
  token_transfers: [],
  staking_reward_transfers: [],
  ...extra,
});

test('a Hedera transaction gives a record per asset the account gained or lost, net of the fee it paid, and HBAR dust is left out', () => {
  const legs = transactionLegs(
    [
      tx('0.0.111-1-1', `${DAY}.000000001`, {
        charged_tx_fee: 100_000,
        transfers: [
          { account: ME, amount: -10_000_100_000 },
          { account: '0.0.222', amount: 10_000_000_000 },
          { account: '0.0.98', amount: 100_000 },
        ],
      }),
      tx('0.0.333-2-2', `${DAY + 60}.000000002`, {
        charged_tx_fee: 80_000,
        token_transfers: [
          { token_id: SAUCE, account: ME, amount: 5_000_000 },
          { token_id: SAUCE, account: '0.0.333', amount: -5_000_000 },
        ],
      }),
      tx('0.0.111-3-3', `${DAY + 120}.000000003`, {
        charged_tx_fee: 50_000,
        transfers: [{ account: ME, amount: -50_000 }],
        token_transfers: [
          { token_id: USDC, account: ME, amount: -1_000_000 },
          { token_id: USDC, account: '0.0.444', amount: 1_000_000 },
        ],
      }),
      tx('0.0.555-4-4', `${DAY + 180}.000000004`, {
        token_transfers: [{ token_id: SPAM, account: ME, amount: 1_000 }],
      }),
      tx('0.0.666-6-6', `${DAY + 300}.000000006`, {
        transfers: [
          { account: ME, amount: 1 },
          { account: '0.0.666', amount: -1 },
        ],
      }),
      tx('0.0.111-5-5', `${DAY + 240}.000000005`, {
        result: 'INSUFFICIENT_PAYER_BALANCE',
        transfers: [{ account: ME, amount: -7_000_000_000 }],
      }),
    ],
    ME,
    TOKENS,
  );
  assert.deepEqual(
    legs.map((l) => [l.lot.symbol, l.lot.side, l.lot.quantity, l.lot.kind, l.lot.counter]),
    [
      ['HBAR', 'out', 100, 'transfer', null],
      ['SAUCE', 'in', 5, 'transfer', null],
      ['USDC', 'out', 1, 'transfer', null],
    ],
  );
  assert.equal(legs[0]!.lot.externalId, `${DAY}.000000001:0.0.0:move`);
  assert.equal(legs[0]!.lot.time, new Date(DAY * 1000).toISOString());
});

test('a swap spread over a transaction and its child records is one trade, and a staking reward paid with it is its own record', () => {
  const legs = transactionLegs(
    [
      tx('0.0.7-9-9', `${DAY}.000000010`, {
        charged_tx_fee: 300_000,
        transfers: [
          { account: ME, amount: -2_000_300_000 + 50_000_000 },
          { account: '0.0.3949434', amount: 2_000_000_000 },
          { account: '0.0.800', amount: -50_000_000 },
          { account: '0.0.98', amount: 300_000 },
        ],
        staking_reward_transfers: [{ account: ME, amount: 50_000_000 }],
      }),
      tx('0.0.7-9-9', `${DAY}.000000011`, {
        token_transfers: [
          { token_id: SAUCE, account: ME, amount: 40_000_000 },
          { token_id: SAUCE, account: '0.0.3949434', amount: -40_000_000 },
        ],
      }),
    ],
    ME,
    TOKENS,
  );
  assert.deepEqual(
    legs.map((l) => [l.lot.externalId, l.lot.symbol, l.lot.side, l.lot.quantity, l.lot.kind, l.lot.counter]),
    [
      [`${DAY}.000000010:0.0.0:move`, 'HBAR', 'out', 20, 'trade', 'SAUCE'],
      [`${DAY}.000000010:${SAUCE}:move`, 'SAUCE', 'in', 40, 'trade', 'HBAR'],
      [`${DAY}.000000010:0.0.0:reward`, 'HBAR', 'in', 0.5, 'reward', null],
    ],
  );
});

test('a record takes the day price nearest to it, and none when the nearest is more than two days away', () => {
  const points: [number, number][] = [
    [DAY, 0.1],
    [DAY + 86_400, 0.2],
  ];
  assert.equal(dayPrice(points, (DAY + 3_600) * 1000), 0.1);
  assert.equal(dayPrice(points, (DAY + 80_000) * 1000), 0.2);
  assert.equal(dayPrice(points, (DAY - 3 * 86_400) * 1000), null);
});

type Answer = { status?: number; body: unknown };

function serve(route: (url: URL) => Answer): URL[] {
  const calls: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url);
    const { status = 200, body } = route(url);
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return calls;
}

const LISTED = [
  { id: '0.0.0', symbol: 'HBAR', decimals: 8, priceUsd: 0.05, dueDiligenceComplete: false },
  { id: '0.0.1456986', symbol: 'HBAR', decimals: 8, priceUsd: 0.05, dueDiligenceComplete: true },
  { id: SAUCE, symbol: 'SAUCE', decimals: 6, priceUsd: 0.01, dueDiligenceComplete: true },
  { id: USDC, symbol: 'USDC', decimals: 6, priceUsd: 1, dueDiligenceComplete: true },
];

const receive = (stamp: string, tinybars: number) =>
  tx(`0.0.9-${stamp}`, stamp, {
    transfers: [
      { account: ME, amount: tinybars },
      { account: '0.0.9', amount: -tinybars },
    ],
  });

function mirror(url: URL): Answer {
  if (url.host === 'api.saucerswap.finance') {
    if (url.pathname === '/tokens') return { body: LISTED };
    if (url.pathname === '/tokens/prices/0.0.1456986') return { body: [{ timestampSeconds: DAY, avgUsd: 0.07 }] };
    return { status: 404, body: { error: 'none' } };
  }
  if (url.searchParams.get('order') === 'asc') return { body: { transactions: [], links: { next: null } } };
  if (url.searchParams.get('timestamp') === `lt:${DAY}.000000002`) {
    return { body: { transactions: [receive(`${DAY}.000000001`, 100_000_000)], links: { next: null } } };
  }
  return {
    body: {
      transactions: [receive(`${DAY}.000000002`, 300_000_000)],
      links: {
        next: `/api/v1/transactions?account.id=${ME}&limit=100&result=success&order=desc&timestamp=lt:${DAY}.000000002`,
      },
    },
  };
}

test('the history is read newest first page by page, priced by the day, and later syncs read only what came after', async () => {
  const calls = serve(mirror);
  const stream = hederaTransactions(ME);
  const first = await stream.fetch(null, { pages: 1 });
  assert.deepEqual(
    first.lots.map((l) => [l.symbol, l.side, l.quantity, l.price]),
    [['HBAR', 'in', 3, 0.07]],
  );
  assert.equal(first.backfilled, false);
  assert.match(first.warnings[0]!, /Older transactions are still being read/);

  const second = await stream.fetch(first.cursor, { pages: 5 });
  assert.deepEqual(
    second.lots.map((l) => [l.symbol, l.quantity]),
    [['HBAR', 1]],
  );
  assert.equal(second.backfilled, true);
  assert.deepEqual(second.cursor, { next: null, newest: `${DAY}.000000002`, backfilled: true });

  const third = await stream.fetch(second.cursor, { pages: 5 });
  assert.deepEqual(third.lots, []);
  const last = calls.filter((u) => u.host === 'mainnet.mirrornode.hedera.com').at(-1)!;
  assert.equal(last.searchParams.get('order'), 'asc');
  assert.equal(last.searchParams.get('timestamp'), `gt:${DAY}.000000002`);
  assert.equal(last.searchParams.get('account.id'), ME);
});

test('a page the mirror node fails on is read again on the next sync, and a token without a price chart stays unpriced', async () => {
  let broken = true;
  serve((url) => {
    if (url.host === 'mainnet.mirrornode.hedera.com' && broken) return { status: 500, body: { error: 'down' } };
    if (url.host === 'mainnet.mirrornode.hedera.com') {
      return {
        body: {
          transactions: [
            tx('0.0.9-1', `${DAY}.000000001`, {
              token_transfers: [
                { token_id: SAUCE, account: ME, amount: 2_000_000 },
                { token_id: SAUCE, account: '0.0.9', amount: -2_000_000 },
              ],
            }),
          ],
          links: { next: null },
        },
      };
    }
    return mirror(url);
  });
  const stream = hederaTransactions(ME);
  const failed = await stream.fetch(null, { pages: 5 });
  assert.ok(failed.error);
  assert.equal(failed.backfilled, false);
  assert.match(String((failed.cursor as { next: string }).next), /order=desc/);

  broken = false;
  const read = await stream.fetch(failed.cursor, { pages: 5 });
  assert.deepEqual(
    read.lots.map((l) => [l.symbol, l.quantity, l.price]),
    [['SAUCE', 2, null]],
  );
  assert.match(read.warnings.join(' '), /No price history for SAUCE/);
});
