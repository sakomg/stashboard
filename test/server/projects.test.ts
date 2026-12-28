import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../../src/lib/config.ts';
import { createApp } from '../../src/server/app.ts';
import { createContext } from '../../src/server/context.ts';
import { watchedProjects } from '../../src/server/project-watch.ts';
import {
  ADMIN_ID,
  addProject,
  addSubscription,
  addUser,
  claimAdmin,
  createSession,
  importProjects,
  openDb,
  reportOf,
  vaultKey,
} from '../../src/storage/index.ts';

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

const LOGO = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64')}`;

function withFriend() {
  const { app, db, report, read } = server();
  const friend = addUser(db, { name: 'Mila', passwordHash: 'x', totpSecret: 'JBSWY3DPEHPK3PXP', totpStep: 0 }).id;
  const as = (userId: number) => {
    const headers = { cookie: `stashboard_session=${createSession(db, userId, 60_000)}` };
    return (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
      app.inject({ method, url, headers, ...(payload && { payload }) });
  };
  return { app, db, report, read, friend, admin: as(ADMIN_ID), mila: as(friend) };
}

test('strangers see no projects, and a friend does not see the admin’s', async () => {
  const { app, read, friend, report, mila } = withFriend();
  await report('bot', TOKEN, { logo: LOGO });
  assert.equal((await app.inject({ url: '/api/projects' })).statusCode, 401);
  assert.deepEqual((await read(friend)).json(), []);
  assert.equal((await mila('GET', '/logo/project/bot')).statusCode, 404);
});

test('a friend adds a project, connects it with its token and removes it, and nobody else sees it', async () => {
  const { db, report, admin, mila } = withFriend();
  const { id } = (await mila('POST', '/api/projects', { name: ' Grid ', url: '' })).json();
  const { token } = (await mila('GET', `/api/projects/${id}/token`)).json();
  assert.equal((await report(id, TOKEN, {})).statusCode, 401);
  assert.equal((await report('bot', token, {})).statusCode, 401);
  assert.equal((await report(id, token, { day: { total: 5 }, logo: LOGO })).statusCode, 200);

  const seen = await mila('GET', '/api/projects');
  assert.equal(seen.json().length, 1);
  assert.equal(seen.json()[0].name, 'Grid');
  assert.equal(seen.json()[0].url, null);
  assert.equal(seen.json()[0].status, 'ok');
  assert.ok(!seen.body.includes(token));
  assert.equal((await mila('GET', `/logo/project/${id}`)).statusCode, 200);

  assert.deepEqual(
    (await admin('GET', '/api/projects')).json().map((p: { id: string }) => p.id),
    ['bot'],
  );
  assert.equal((await admin('GET', `/logo/project/${id}`)).statusCode, 404);
  assert.equal((await admin('GET', `/api/projects/${id}/token`)).statusCode, 404);
  assert.equal((await admin('DELETE', `/api/projects/${id}`)).statusCode, 404);
  assert.equal((await admin('PATCH', `/api/projects/${id}`, { name: 'Mine' })).statusCode, 404);
  assert.equal((await mila('PATCH', `/api/projects/${id}`, { name: 'Grid', share: 2 })).statusCode, 400);
  assert.equal((await mila('PATCH', `/api/projects/${id}`, { name: 'Grid 2', share: 0.5 })).statusCode, 200);
  const [changed] = (await mila('GET', '/api/projects')).json();
  assert.deepEqual([changed.name, changed.report.day.own], ['Grid 2', 2.5]);
  assert.equal((await admin('GET', '/api/projects/bot/token')).json().token, TOKEN);

  assert.equal((await mila('DELETE', `/api/projects/${id}`)).statusCode, 200);
  assert.equal((await report(id, token, {})).statusCode, 401);
  assert.equal(reportOf(db, id), null);
  assert.equal((await mila('GET', `/logo/project/${id}`)).statusCode, 404);
});

test('a project needs a name, a web link or none, and there are at most 20', async () => {
  const { mila } = withFriend();
  for (const body of [{}, { name: ' ' }, { name: 'x'.repeat(41) }, { name: 'Bot', url: 'javascript:alert(1)' }]) {
    assert.equal((await mila('POST', '/api/projects', body)).statusCode, 400);
  }
  for (let i = 0; i < 20; i++)
    assert.equal((await mila('POST', '/api/projects', { name: `Bot ${i}` })).statusCode, 200);
  assert.equal((await mila('POST', '/api/projects', { name: 'One more' })).statusCode, 409);
});

test('removing a person removes their projects and reports', async () => {
  const { db, report, friend, admin, mila } = withFriend();
  const { id } = (await mila('POST', '/api/projects', { name: 'Grid' })).json();
  const { token } = (await mila('GET', `/api/projects/${id}/token`)).json();
  await report(id, token, {});
  assert.equal((await admin('DELETE', `/api/users/${friend}`)).statusCode, 200);
  assert.equal((await report(id, token, {})).statusCode, 401);
  assert.equal(reportOf(db, id), null);
});

test('alerts go to Telegram for the admin, and to the devices of a friend who turned them on', async () => {
  const db = openDb(folder());
  const friend = addUser(db, { name: 'Mila', passwordHash: 'x', totpSecret: 'JBSWY3DPEHPK3PXP', totpStep: 0 }).id;
  importProjects(db, vaultKey(), ADMIN_ID, configWith({ projects: [BOT] }).projects);
  const own = addProject(db, vaultKey(), { userId: ADMIN_ID, name: 'Own', url: null, share: 1 });
  const theirs = addProject(db, vaultKey(), { userId: friend, name: 'Theirs', url: null, share: 1 });
  const ids = (extra: object) =>
    watchedProjects(createContext({ config: configWith(extra), db, env: {} })).map((p) => p.id);
  const telegram = { botToken: 'x', chatId: '42' };
  assert.deepEqual(ids({}), []);
  assert.deepEqual(ids({ telegram }), ['bot', own]);
  addSubscription(db, friend, { endpoint: 'https://push.example/1', p256dh: 'x', auth: 'x' });
  assert.deepEqual(ids({ telegram }), ['bot', own, theirs]);
  assert.deepEqual(ids({}), [theirs]);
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
