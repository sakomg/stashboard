import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import {
  bybitHistoryTiming,
  bybitStreams,
  convertLots,
  executionLots,
  pendingSince,
  splitSymbol,
  transferLots,
} from '../../src/sources/bybit-history.ts';

const keys = { apiKey: 'AbCdEfGhIjKlMnOpQr', apiSecret: 'S'.repeat(36) };
const original = globalThis.fetch;
beforeEach(() => {
  bybitHistoryTiming.pauseMs = 0;
});
afterEach(() => {
  globalThis.fetch = original;
});
const ok = (result: unknown) => ({ retCode: 0, retMsg: 'OK', result });
const usd = async (coin: string) => (coin === 'BTC' ? 60_000 : coin === 'USDT' ? 1 : null);

test('symbols split by the instrument list, and by known quotes when a pair is gone', () => {
  const pairs = new Map([['PEPEUSDT', { symbol: 'PEPEUSDT', baseCoin: 'PEPE', quoteCoin: 'USDT' }]]);
  assert.deepEqual(splitSymbol('PEPEUSDT', pairs), ['PEPE', 'USDT']);
  assert.deepEqual(splitSymbol('ETHBTC', pairs), ['ETH', 'BTC']);
  assert.equal(splitSymbol('WHAT', pairs), null);
});

test('a buy costs what was paid over what arrived, fee included, and a BTC quote is priced in dollars', async () => {
  const [base, quote] = await executionLots(
    {
      symbol: 'ETHBTC',
      side: 'Buy',
      execPrice: '0.05',
      execQty: '1',
      execValue: '0.05',
      execFee: '0.01',
      feeCurrency: 'ETH',
      execTime: String(Date.parse('2026-01-01T00:00:00Z')),
      execId: 'e1',
    },
    ['ETH', 'BTC'],
    usd,
  );
  assert.equal(base!.side, 'in');
  assert.equal(base!.quantity, 0.99);
  assert.equal(base!.price, (0.05 * 60_000) / 0.99);
  assert.deepEqual(
    { side: quote!.side, symbol: quote!.symbol, quantity: quote!.quantity, price: quote!.price },
    { side: 'out', symbol: 'BTC', quantity: 0.05, price: 60_000 },
  );
});

test('a sale sends the base out and brings the quote in less its fee', async () => {
  const [base, quote] = await executionLots(
    {
      symbol: 'BTCUSDT',
      side: 'Sell',
      execPrice: '60000',
      execQty: '0.1',
      execValue: '6000',
      execFee: '6',
      feeCurrency: 'USDT',
      execTime: '1767225600000',
      execId: 'e2',
    },
    ['BTC', 'USDT'],
    usd,
  );
  assert.deepEqual([base!.side, base!.quantity, quote!.side, quote!.quantity], ['out', 0.1, 'in', 5994]);
});

test('only finished deposits and withdrawals become moves, without a price', () => {
  assert.deepEqual(
    transferLots({ coin: 'ETH', amount: '1.5', status: 3, successAt: '1767225600000', id: '77' }, true),
    [
      {
        externalId: 'deposit:77',
        kind: 'transfer',
        symbol: 'ETH',
        side: 'in',
        quantity: 1.5,
        price: null,
        counter: null,
        time: '2026-01-01T00:00:00.000Z',
      },
    ],
  );
  assert.deepEqual(transferLots({ coin: 'ETH', amount: '1', status: 1, successAt: '1767225600000' }, true), []);
  for (const status of [10012, 70012])
    assert.equal(transferLots({ coin: 'ETH', amount: '1', status, successAt: '1767225600000' }, true).length, 1);
  assert.deepEqual(transferLots({ coin: 'ETH', amount: '1', status: 70011, successAt: '1767225600000' }, true), []);
  assert.equal(
    transferLots(
      { coin: 'BTC', amount: '0.1', status: 'success', updateTime: '1767225600000', withdrawId: '9' },
      false,
    )[0]!.side,
    'out',
  );
});

test('a conversion is priced by the side that has a dollar price', async () => {
  const lots = await convertLots(
    {
      exchangeTxId: 'c1',
      fromCoin: 'USDT',
      toCoin: 'XYZ',
      fromAmount: '100',
      toAmount: '50',
      createdAt: '1767225600000',
      exchangeStatus: 'success',
    },
    usd,
  );
  assert.deepEqual(
    lots.map((l) => [l.symbol, l.side, l.price]),
    [
      ['USDT', 'out', 1],
      ['XYZ', 'in', 2],
    ],
  );
});

test('trades are read in seven-day windows from two years back, and the next sync starts where this one ended', async () => {
  const windows: [number, number][] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === '/v5/market/instruments-info')
      return new Response(JSON.stringify(ok({ list: [{ symbol: 'ETHUSDT', baseCoin: 'ETH', quoteCoin: 'USDT' }] })));
    const start = Number(url.searchParams.get('startTime'));
    const end = Number(url.searchParams.get('endTime'));
    windows.push([start, end]);
    const list =
      windows.length === 1
        ? [
            {
              symbol: 'ETHUSDT',
              side: 'Buy',
              execPrice: '2000',
              execQty: '1',
              execValue: '2000',
              execTime: String(start + 1),
              execId: 'x',
              execType: 'Trade',
            },
          ]
        : [];
    return new Response(JSON.stringify(ok({ list, nextPageCursor: '' })));
  }) as typeof fetch;

  const [trades] = bybitStreams(keys);
  const first = await trades!.fetch(null, { pages: 3 });
  assert.equal(windows.length, 3);
  assert.ok(Date.now() - windows[0]![0] > 728 * 86_400_000);
  assert.equal(windows[0]![1] - windows[0]![0], 7 * 86_400_000);
  assert.deepEqual(
    first.lots.map((l) => [l.symbol, l.side, l.price]),
    [
      ['ETH', 'in', 2000],
      ['USDT', 'out', 1],
    ],
  );
  assert.deepEqual(first.cursor, { from: windows[2]![1] });
  await trades!.fetch(first.cursor, { pages: 1 });
  assert.equal(windows[3]![0], windows[2]![1]);
});

test('a deposit or withdrawal still pending holds the cursor at the time it was made', () => {
  assert.equal(
    pendingSince({ coin: 'BTC', status: 'Pending', createTime: '1767225600000' }, false, 1_800_000_000_000),
    1767225600000,
  );
  assert.equal(
    pendingSince({ coin: 'BTC', status: 'success', createTime: '1767225600000' }, false, 1_800_000_000_000),
    null,
  );
  assert.equal(pendingSince({ coin: 'BTC', status: 'CancelByUser', createTime: '1' }, false, 1_800_000_000_000), null);
  assert.equal(pendingSince({ coin: 'ETH', status: 3, successAt: '1767225600000' }, true, 1_800_000_000_000), null);
  assert.equal(pendingSince({ coin: 'ETH', status: 2 }, true, 1_800_000_000_000), 1_800_000_000_000);
  for (const status of [4, 10012, 70011, 70012])
    assert.equal(pendingSince({ coin: 'ETH', status }, true, 1_800_000_000_000), null, String(status));
  for (const status of [7, 10011, 70013])
    assert.equal(pendingSince({ coin: 'ETH', status }, true, 1_800_000_000_000), 1_800_000_000_000, String(status));
});

test('a row pending for over a month stops holding the transfer cursor', async () => {
  const now = Date.now();
  const created = now - 40 * 86_400_000;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const rows =
      url.pathname.includes('withdraw') && Number(url.searchParams.get('startTime')) <= created
        ? [{ coin: 'BTC', amount: '0.1', status: 'Unknown', createTime: String(created), withdrawId: '9' }]
        : [];
    return new Response(JSON.stringify(ok({ rows, nextPageCursor: '' })));
  }) as typeof fetch;
  const [, transfers] = bybitStreams(keys);
  const result = await transfers!.fetch({ from: now - 50 * 86_400_000 }, { pages: 50 });
  const { from } = result.cursor as { from: number };
  assert.ok(Math.abs(from - (now - 3 * 86_400_000)) < 60_000);
});

test('transfers are read again from a pending withdrawal, and from three days back once caught up', async () => {
  const now = Date.now();
  const created = now - 10 * 86_400_000;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const rows =
      url.pathname.includes('withdraw') && Number(url.searchParams.get('startTime')) <= created
        ? [{ coin: 'BTC', amount: '0.1', status: 'Pending', createTime: String(created), withdrawId: '9' }]
        : [];
    return new Response(JSON.stringify(ok({ rows, nextPageCursor: '' })));
  }) as typeof fetch;
  const [, transfers] = bybitStreams(keys);
  const held = await transfers!.fetch({ from: now - 40 * 86_400_000 }, { pages: 50 });
  assert.deepEqual(held.lots, []);
  assert.deepEqual(held.cursor, { from: created });
  assert.equal(held.backfilled, true);
  const clear = await transfers!.fetch({ from: now - 86_400_000 }, { pages: 50 });
  const { from } = clear.cursor as { from: number };
  assert.ok(Math.abs(from - (now - 3 * 86_400_000)) < 60_000);
});

test('a window that fails keeps the trades of the windows before it, and the next sync starts at that window', async () => {
  const windows: [number, number][] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === '/v5/market/instruments-info') return new Response(JSON.stringify(ok({ list: [] })));
    windows.push([Number(url.searchParams.get('startTime')), Number(url.searchParams.get('endTime'))]);
    if (windows.length === 2)
      return new Response(JSON.stringify({ retCode: 10006, retMsg: 'Too many visits', result: {} }));
    const list = [
      {
        symbol: 'ETHUSDT',
        side: 'Buy',
        execPrice: '2000',
        execQty: '1',
        execValue: '2000',
        execTime: String(windows[0]![0] + 1),
        execId: `x${windows.length}`,
        execType: 'Trade',
      },
    ];
    return new Response(JSON.stringify(ok({ list, nextPageCursor: '' })));
  }) as typeof fetch;
  const [trades] = bybitStreams(keys);
  const result = await trades!.fetch(null, { pages: 5 });
  assert.equal(windows.length, 2);
  assert.equal(result.lots.length, 2);
  assert.match(result.error!, /Too many visits/);
  assert.deepEqual(result.cursor, { from: windows[1]![0] });
  assert.equal(result.backfilled, false);
  assert.deepEqual(result.warnings, []);
});
