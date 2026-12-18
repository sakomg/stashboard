import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetTonState, tonTiming } from '../../src/sources/ton.ts';
import { eventLegs, nearestPrice, tonEvents } from '../../src/sources/ton-history.ts';

const ME = '0:aaaa';
const original = globalThis.fetch;
beforeEach(() => {
  resetTonState();
  Object.assign(tonTiming, { minIntervalMs: 0, retryPausesMs: [0, 0, 0] });
});
afterEach(() => {
  globalThis.fetch = original;
});

const jetton = (symbol: string, verification = 'whitelist') => ({
  address: `0:${symbol}`,
  symbol,
  decimals: 9,
  verification,
});
const event = (
  id: string,
  lt: number,
  timestamp: number,
  actions: Parameters<typeof eventLegs>[0]['events'][number]['actions'],
) => ({
  event_id: id,
  account: { address: ME },
  timestamp,
  actions,
  lt,
});

test('transfers take their side from the wallet’s place in them, swaps give both legs, and spam, transfers to itself and others’ transfers are left out', () => {
  const legs = eventLegs({
    events: [
      event('e0', 4, 1_767_225_600, [
        {
          type: 'TonTransfer',
          status: 'ok',
          TonTransfer: { sender: { address: '0:contract' }, recipient: { address: '0:other' }, amount: 7e9 },
        },
        {
          type: 'TonTransfer',
          status: 'ok',
          TonTransfer: { sender: { address: ME }, recipient: { address: ME }, amount: 3e9 },
        },
      ]),
      event('e1', 3, 1_767_225_600, [
        {
          type: 'TonTransfer',
          status: 'ok',
          TonTransfer: { sender: { address: ME }, recipient: { address: '0:bb' }, amount: 2e9 },
        },
      ]),
      event('e2', 2, 1_767_225_600, [
        {
          type: 'JettonSwap',
          status: 'ok',
          JettonSwap: { ton_in: 5e9, amount_out: '1000000000000', jetton_master_out: jetton('NOT') },
        },
      ]),
      event('e3', 1, 1_767_225_600, [
        {
          type: 'JettonTransfer',
          status: 'ok',
          JettonTransfer: {
            sender: { address: '0:cc' },
            recipient: { address: ME },
            amount: '1',
            jetton: jetton('SCAM', 'blacklist'),
          },
        },
      ]),
    ],
  });
  assert.deepEqual(
    legs.map(({ lot }) => [lot.externalId, lot.kind, lot.symbol, lot.side, lot.quantity, lot.counter]),
    [
      ['e1:0:0', 'transfer', 'GRAM', 'out', 2, null],
      ['e2:0:0', 'trade', 'GRAM', 'out', 5, 'NOT'],
      ['e2:0:1', 'trade', 'NOT', 'in', 1000, 'GRAM'],
    ],
  );
});

test('the price of a moment is the nearest point of the chart', () => {
  assert.equal(
    nearestPrice(
      [
        [100, 1],
        [200, 2],
        [300, 3],
      ],
      210_000,
    ),
    2,
  );
  assert.equal(nearestPrice([], 1), null);
});

test('events are priced from the chart, and the next pass reads only newer events', async () => {
  const asked: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    asked.push(url);
    if (url.pathname.endsWith('/rates/chart')) return new Response(JSON.stringify({ points: [[1_767_225_600, 5.5]] }));
    const body = url.searchParams.has('before_lt')
      ? { events: [], next_from: 0 }
      : {
          events: [
            event('new', 20, 1_767_225_600, [
              {
                type: 'TonTransfer',
                status: 'ok',
                TonTransfer: { sender: { address: '0:bb' }, recipient: { address: ME }, amount: 1e9 },
              },
            ]),
          ],
          next_from: 19,
        };
    return new Response(JSON.stringify(body));
  }) as typeof fetch;

  const stream = tonEvents('', ME);
  const first = await stream.fetch(null, { pages: 5 });
  assert.deepEqual(
    first.lots.map((l) => [l.symbol, l.side, l.price]),
    [['GRAM', 'in', 5.5]],
  );
  assert.deepEqual(first.cursor, { before: null, newest: 20, backfilled: true });
  const second = await stream.fetch(first.cursor, { pages: 5 });
  assert.deepEqual(second.lots, []);
  assert.equal(asked.at(-1)!.searchParams.has('before_lt'), false);
});

test('an event still in progress is read again next time, and the wallet asks only for its own events', async () => {
  const asked: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    asked.push(url);
    if (url.pathname.endsWith('/rates/chart')) return new Response(JSON.stringify({ points: [] }));
    const body = url.searchParams.has('before_lt')
      ? { events: [], next_from: 0 }
      : {
          events: [
            {
              ...event('pending', 30, 1_767_225_600, [
                {
                  type: 'TonTransfer',
                  status: 'ok',
                  TonTransfer: { sender: { address: '0:bb' }, recipient: { address: ME }, amount: 1e9 },
                },
              ]),
              in_progress: true,
            },
            event('done', 20, 1_767_225_600, [
              {
                type: 'TonTransfer',
                status: 'ok',
                TonTransfer: { sender: { address: '0:bb' }, recipient: { address: ME }, amount: 1e9 },
              },
            ]),
          ],
          next_from: 19,
        };
    return new Response(JSON.stringify(body));
  }) as typeof fetch;

  const stream = tonEvents('', ME);
  const result = await stream.fetch(null, { pages: 5 });
  assert.deepEqual(
    result.lots.map((l) => l.externalId),
    ['done:0:0'],
  );
  assert.deepEqual(result.cursor, { before: null, newest: 29, backfilled: true });
  assert.equal(result.backfilled, true);
  assert.equal(asked[0]!.searchParams.get('subject_only'), 'true');
});

test('a page that fails keeps the events read before it', async () => {
  let calls = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/rates/chart')) return new Response(JSON.stringify({ points: [] }));
    if (++calls > 1) return new Response('down', { status: 500 });
    return new Response(
      JSON.stringify({
        events: [
          event('e1', 20, 1_767_225_600, [
            {
              type: 'TonTransfer',
              status: 'ok',
              TonTransfer: { sender: { address: '0:bb' }, recipient: { address: ME }, amount: 1e9 },
            },
          ]),
        ],
        next_from: 19,
      }),
    );
  }) as typeof fetch;
  const result = await tonEvents('', ME).fetch(null, { pages: 5 });
  assert.equal(result.lots.length, 1);
  assert.match(result.error!, /HTTP 500/);
  assert.deepEqual(result.cursor, { before: 19, newest: 20, backfilled: false });
  assert.equal(result.backfilled, false);
});
