import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../../src/lib/config.ts';
import { createApp } from '../../src/server/app.ts';
import { createContext } from '../../src/server/context.ts';
import { ADMIN_ID, addUser, claimAdmin, createSession, openDb } from '../../src/storage/index.ts';

const folder = (): string => mkdtempSync(join(tmpdir(), 'stashboard-test-'));
process.env.DATA_DIR = folder();
const TOKEN = 'a'.repeat(32);
const BOT = { id: 'bot', name: 'Bot', url: 'https://bot.example', token: TOKEN };

function configWith(extra: object) {
  const path = join(folder(), 'config.json');
  writeFileSync(path, JSON.stringify(extra));
  return loadConfig(path);
}

function server() {
  const db = openDb(folder());
  claimAdmin(db, { name: 'admin', passwordHash: 'x', totpSecret: 'JBSWY3DPEHPK3PXP', totpStep: 0 });
  const { app } = createApp(createContext({ config: configWith({ projects: [BOT] }), db, env: { HOST: '0.0.0.0' } }));
  const report = (id: string, token: string, payload: object) =>
    app.inject({
      method: 'POST',
      url: `/api/projects/${id}/report`,
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
  const read = (userId: number) =>
    app.inject({
      url: '/api/projects',
      headers: { cookie: `stashboard_session=${createSession(db, userId, 60_000)}` },
    });
  return { app, db, report, read };
}

test('a project reports with its token, and the admin sees it without the token', async () => {
  const { report, read } = server();
  assert.equal((await report('bot', TOKEN, { day: { total: 5, own: 3 } })).statusCode, 200);
  const seen = await read(ADMIN_ID);
  assert.equal(seen.json()[0].status, 'ok');
  assert.deepEqual(seen.json()[0].report.day, { total: 5, own: 3 });
  assert.ok(!seen.body.includes(TOKEN));
});

test('the logo in a report is served to the admin alone', async () => {
  const { app, db, report, read } = server();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  const logo = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  assert.equal((await report('bot', TOKEN, { logo })).statusCode, 200);
  assert.ok((await read(ADMIN_ID)).json()[0].logo);
  const cookie = `stashboard_session=${createSession(db, ADMIN_ID, 60_000)}`;
  assert.equal((await app.inject({ url: '/logo/project/bot', headers: { cookie } })).body, svg);
  assert.notEqual((await app.inject({ url: '/logo/project/bot' })).statusCode, 200);
});

test('a wrong token, an unknown project and a malformed report are refused', async () => {
  const { report } = server();
  assert.equal((await report('bot', 'b'.repeat(32), {})).statusCode, 401);
  assert.equal((await report('other', TOKEN, {})).statusCode, 401);
  assert.equal((await report('bot', TOKEN, { day: 5 })).statusCode, 400);
  assert.equal((await report('bot', TOKEN, { problem: 'x'.repeat(17_000) })).statusCode, 413);
});

test('friends and strangers do not see projects', async () => {
  const { app, db, read } = server();
  const friend = addUser(db, { name: 'Mila', passwordHash: 'x', totpSecret: 'JBSWY3DPEHPK3PXP', totpStep: 0 });
  assert.equal((await read(friend.id)).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/projects' })).statusCode, 401);
});

test('the config refuses short tokens, repeated ids, a wrong share and half a Telegram chat', () => {
  assert.throws(() => configWith({ projects: [{ ...BOT, token: 'short' }] }), /token/);
  assert.throws(() => configWith({ projects: [BOT, BOT] }), /share an id/);
  assert.equal(configWith({ projects: [BOT] }).projects[0]?.share, 1);
  assert.equal(configWith({ projects: [{ ...BOT, share: 0.5 }] }).projects[0]?.share, 0.5);
  for (const share of [0, 1.5, '0.5']) assert.throws(() => configWith({ projects: [{ ...BOT, share }] }), /share must/);
  assert.throws(() => configWith({ telegram: { botToken: 'x' } }), /chatId/);
  assert.deepEqual(configWith({ telegram: { botToken: 'x', chatId: 42 } }).telegram, { botToken: 'x', chatId: '42' });
});
