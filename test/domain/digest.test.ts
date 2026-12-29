import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestDue, digestText } from '../../src/domain/digest.ts';

test('an update is one line for the portfolio and one for what moved most', () => {
  const assets = [
    { key: 'ETH', share: 0.5, change: 0.012 },
    { key: 'SOL', share: 0.2, change: 0.0612 },
    { key: 'BTC', share: 0.2, change: -0.004 },
    { key: 'BONK', share: 0.02, change: -0.082 },
    { key: 'DUST', share: 0.001, change: 9 },
  ];
  assert.equal(digestText({ change: 0.0241, assets }), 'Portfolio +2.4% in 3 days\nSOL +6.1%, BONK −8.2%');
  assert.equal(digestText({ change: -0.01, assets: [assets[2]!] }), 'Portfolio −1.0% in 3 days\nBTC −0.4%');
  assert.equal(digestText({ change: -0.0001, assets: [] }), 'Portfolio unchanged in 3 days');
});

test('an update is due on the third day, in the daytime, whatever the hour of the last one', () => {
  const since = '2026-12-01T17:50:00.000Z';
  assert.equal(digestDue(since, new Date('2026-12-03T12:00:00Z')), false);
  assert.equal(digestDue(since, new Date('2026-12-04T08:59:00Z')), false);
  assert.equal(digestDue(since, new Date('2026-12-04T09:00:00Z')), true);
  assert.equal(digestDue(since, new Date('2026-12-04T18:00:00Z')), false);
  assert.equal(digestDue(since, new Date('2026-12-05T09:00:00Z')), true);
});
