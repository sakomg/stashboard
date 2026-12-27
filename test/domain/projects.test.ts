import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ownedBy,
  parseReport,
  recoveredMessage,
  statusOf,
  troubleMessage,
  troubleOf,
} from '../../src/domain/projects.ts';

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-27T12:00:00Z');
const ago = (minutes: number): string => new Date(NOW - minutes * MINUTE).toISOString();
const reported = (receivedAgo: number, problem: string | null = null, problemAgo = 0) => ({
  report: parseReport({ problem, lastTradeAt: '2026-12-27T11:32:10Z' }),
  receivedAt: ago(receivedAgo),
  problemSince: problem ? ago(problemAgo) : null,
});

test('a report keeps what it knows and leaves the rest empty', () => {
  assert.deepEqual(parseReport({ day: { total: 5, own: 2 }, problem: '  ' }), {
    problem: null,
    lastTradeAt: null,
    day: { total: 5, own: 2 },
    month: { total: null, own: null },
    quarter: { total: null, own: null },
    capital: { total: null, own: null },
  });
});

test('a malformed report is refused', () => {
  for (const body of [null, [], { day: 5 }, { day: { total: '5' } }, { lastTradeAt: 'soon' }, { problem: 1 }]) {
    assert.throws(() => parseReport(body), Error, JSON.stringify(body));
  }
});

test('status follows the last report and its problem', () => {
  assert.equal(statusOf(null, NOW), 'waiting');
  assert.equal(statusOf(reported(1), NOW), 'ok');
  assert.equal(statusOf(reported(1, 'Feed down'), NOW), 'problem');
  assert.equal(statusOf(reported(5), NOW), 'silent');
});

test('trouble starts after five minutes, and never right after Stashboard itself starts', () => {
  assert.equal(troubleOf(reported(4), NOW, 0), null);
  assert.deepEqual(troubleOf(reported(6), NOW, 0), { kind: 'silent', since: ago(6) });
  assert.equal(troubleOf(reported(6), NOW, NOW - MINUTE), null);
  assert.equal(troubleOf(reported(1, 'Feed down', 3), NOW, 0), null);
  assert.deepEqual(troubleOf(reported(1, 'Feed down', 7), NOW, 0), { kind: 'problem', since: ago(7) });
});

test('messages say what happened, for how long, and when it last traded', () => {
  const { report } = reported(6);
  const silent = { kind: 'silent', since: ago(6) } as const;
  assert.equal(
    troubleMessage('Bot', silent, report, NOW),
    '🔴 Bot has not reported for 6 min.\nLast trade: 2026-12-27 11:32 UTC',
  );
  assert.equal(
    recoveredMessage('Bot', { ...silent, since: ago(75) }, NOW),
    '🟢 Bot is working again after 1 h 15 min.',
  );
});

test('a share takes its part of own, or of the whole without a split', () => {
  const report = parseReport({ day: { total: 10, own: 6 }, month: { total: -8 }, quarter: { total: 30, own: 18 } });
  assert.equal(ownedBy(1, report), report);
  const half = ownedBy(0.5, report);
  assert.deepEqual(half.day, { total: 10, own: 3 });
  assert.deepEqual(half.month, { total: -8, own: -4 });
  assert.deepEqual(half.quarter, { total: 30, own: 9 });
  assert.deepEqual(half.capital, { total: null, own: null });
});
