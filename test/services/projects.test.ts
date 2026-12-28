import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseReport } from '../../src/domain/projects.ts';
import { projectFor, projectsView, watchProjects } from '../../src/services/projects.ts';
import { openDb, saveReport } from '../../src/storage/index.ts';

const MINUTE = 60_000;
const START = Date.parse('2026-12-27T12:00:00Z');
const BOT = {
  id: 'bot',
  name: 'Bot',
  url: 'https://bot.example',
  logo: null,
  token: 'a'.repeat(32),
  share: 1,
  own: false,
};

function setup() {
  const db = openDb(mkdtempSync(join(tmpdir(), 'stashboard-test-')));
  const sent: string[] = [];
  const warned: unknown[] = [];
  const report = (minute: number, problem: string | null = null) =>
    saveReport(db, 'bot', parseReport({ problem }), new Date(START + minute * MINUTE));
  const watch = (minute: number, { listeningSince = 0, fail = false } = {}) =>
    watchProjects(
      db,
      [
        {
          ...BOT,
          send: async (text) => {
            if (fail) throw new Error('Telegram is down');
            sent.push(text);
          },
        },
      ],
      { listeningSince, now: START + minute * MINUTE, warn: (err) => warned.push(err) },
    );
  return { db, sent, warned, report, watch };
}

test('only the token of the project opens it', () => {
  const { db } = setup();
  assert.equal(projectFor(db, [BOT], 'bot', BOT.token), BOT);
  assert.equal(projectFor(db, [BOT], 'bot', 'b'.repeat(32)), null);
  assert.equal(projectFor(db, [BOT], 'other', BOT.token), null);
  assert.equal(projectFor(db, [BOT], 'other', ''), null);
});

test('silence is told once, and so is the return', async () => {
  const { sent, report, watch } = setup();
  report(0);
  await watch(4);
  assert.deepEqual(sent, []);
  await watch(5);
  await watch(6);
  assert.deepEqual(sent, ['🔴 Bot has not reported for 5 min.']);
  report(12);
  await watch(12);
  await watch(13);
  assert.deepEqual(sent.slice(1), ['🟢 Bot is working again after 12 min.']);
});

test('a problem that passes within five minutes is not told', async () => {
  const { sent, report, watch } = setup();
  report(0, 'Feed down');
  report(3, 'Feed down');
  await watch(3);
  report(4);
  report(5, 'Feed down');
  await watch(6);
  assert.deepEqual(sent, []);
  report(10, 'Feed down');
  await watch(10);
  assert.deepEqual(sent, ['🟠 Bot has had a problem for 5 min: Feed down']);
});

test('a message Telegram did not take is sent at the next check', async () => {
  const { sent, warned, report, watch } = setup();
  report(0);
  await watch(5, { fail: true });
  assert.equal(warned.length, 1);
  await watch(6);
  assert.deepEqual(sent, ['🔴 Bot has not reported for 6 min.']);
});

test('a restart of Stashboard neither alarms nor calls a silent project back', async () => {
  const { sent, report, watch } = setup();
  report(0);
  await watch(10, { listeningSince: START + 9 * MINUTE });
  assert.deepEqual(sent, []);
  await watch(14, { listeningSince: START + 9 * MINUTE });
  await watch(20, { listeningSince: START + 19 * MINUTE });
  assert.equal(sent.length, 1);
});

test('a project that never reported waits without an alarm', async () => {
  const { db, sent, watch } = setup();
  await watch(60);
  assert.deepEqual(sent, []);
  assert.deepEqual(projectsView(db, [BOT]), [
    { id: 'bot', name: 'Bot', url: BOT.url, own: false, logo: null, status: 'waiting', receivedAt: null, report: null },
  ]);
});

test('the view counts only the share of a project run with partners', () => {
  const { db } = setup();
  saveReport(db, 'bot', parseReport({ capital: { total: 100, own: 40 } }));
  assert.deepEqual(projectsView(db, [{ ...BOT, share: 0.5 }])[0]?.report?.capital, { total: 100, own: 20 });
  assert.deepEqual(projectsView(db, [BOT])[0]?.report?.capital, { total: 100, own: 40 });
});

test('a report stored before a figure existed reads that figure as empty', () => {
  const { db } = setup();
  saveReport(db, 'bot', parseReport({ month: { total: 50, own: 20 } }));
  const old = { problem: null, lastTradeAt: null, day: { total: 5, own: 2 }, month: { total: 50, own: 20 } };
  db.prepare('UPDATE project_reports SET report = ? WHERE id = ?').run(JSON.stringify(old), 'bot');
  const [view] = projectsView(db, [{ ...BOT, share: 0.5 }]);
  assert.deepEqual(view?.report?.month, { total: 50, own: 10 });
  assert.deepEqual(view?.report?.quarter, { total: null, own: null });
});
