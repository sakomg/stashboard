import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hashPassword, telegramUser, totpCode } from '../../src/auth/index.ts';
import { loadConfig } from '../../src/lib/config.ts';
import { createApp } from '../../src/server/app.ts';
import { createContext } from '../../src/server/context.ts';
import { alertButtonUrl, offerMiniApp } from '../../src/server/mini-app.ts';
import { sendTelegram } from '../../src/sources/telegram.ts';
import { ADMIN_ID, addUser, claimAdmin, clearCredentials, openDb } from '../../src/storage/index.ts';

const folder = (): string => mkdtempSync(join(tmpdir(), 'stashboard-test-'));
process.env.DATA_DIR = folder();
const BOT = '123456:test-token';
const PASSWORD = 'correct horse battery';
const SECRET = 'JBSWY3DPEHPK3PXP';
const passwordHash = hashPassword(PASSWORD);
const STEP_MS = 30_000;

function launchData(id: number, { token = BOT, at = Date.now() } = {}): string {
  const fields = {
    auth_date: String(Math.floor(at / 1000)),
    query_id: 'q=1&x',
    user: JSON.stringify({ id, name: 'Ё' }),
  };
  const signed = Object.entries(fields)
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join('\n');
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', key).update(signed).digest('hex') }).toString();
}

function server(telegram: object | null = { botToken: BOT, chatId: '42' }) {
  const path = join(folder(), 'config.json');
  writeFileSync(path, JSON.stringify({ domain: 'stash.example', telegram }));
  const db = openDb(folder());
  claimAdmin(db, { name: 'admin', passwordHash, totpSecret: SECRET, totpStep: 0 });
  const ctx = createContext({ config: loadConfig(path), db, env: { HOST: '0.0.0.0' } });
  const { app } = createApp(ctx);
  const send = (method: 'POST' | 'DELETE' | 'GET', url: string, payload?: object, cookie = '') =>
    app.inject({ method, url, payload, headers: { cookie } });
  const signIn = (launch?: string, at = Date.now()) =>
    send('POST', '/api/login', {
      name: 'admin',
      password: PASSWORD,
      code: totpCode(SECRET, Math.floor(at / STEP_MS)),
      launch,
    });
  return { ctx, db, app, send, signIn };
}

const cookieOf = (res: { headers: Record<string, unknown> }): string =>
  String(res.headers['set-cookie']).split(';')[0]!;

test('only data Telegram signed for this bot within the hour names a person', () => {
  assert.equal(telegramUser(launchData(7), BOT), 7);
  assert.equal(telegramUser(launchData(7, { token: '1:other' }), BOT), null);
  assert.equal(telegramUser(launchData(7).replace('%3A7', '%3A8'), BOT), null);
  assert.equal(telegramUser(launchData(7, { at: Date.now() - 61 * 60_000 }), BOT), null);
  assert.equal(telegramUser(launchData(7, { at: Date.now() + 5 * 60_000 }), BOT), null);
  assert.equal(telegramUser(launchData(-7), BOT), null);
  for (const wrong of ['', 'hash=', 'hash=zz&user=1', undefined, 7]) assert.equal(telegramUser(wrong, BOT), null);
});

test('a Telegram account opens the dashboard only after a sign-in with password and code links it', async () => {
  const { send, signIn } = server();
  assert.equal((await send('GET', '/telegram')).statusCode, 200);
  const before = await send('POST', '/api/telegram/login', { launch: launchData(7) });
  assert.deepEqual(before.json(), { linked: false });
  assert.equal(before.headers['set-cookie'], undefined);

  assert.equal((await signIn(launchData(7))).statusCode, 200);
  const opened = await send('POST', '/api/telegram/login', { launch: launchData(7) });
  assert.deepEqual(opened.json(), { linked: true });
  assert.equal((await send('GET', '/api/progress', undefined, cookieOf(opened))).statusCode, 200);
  assert.deepEqual((await send('POST', '/api/telegram/login', { launch: launchData(8) })).json(), { linked: false });
  assert.equal(
    (await send('POST', '/api/telegram/login', { launch: launchData(7, { token: '1:x' }) })).statusCode,
    401,
  );
});

test('a wrong password links nothing, and an ordinary sign-in stays unlinked', async () => {
  const { send, signIn } = server();
  const wrong = { name: 'admin', password: 'nope', code: totpCode(SECRET, Math.floor(Date.now() / STEP_MS)) };
  assert.equal((await send('POST', '/api/login', { ...wrong, launch: launchData(7) })).statusCode, 401);
  assert.equal((await signIn()).statusCode, 200);
  assert.deepEqual((await send('POST', '/api/telegram/login', { launch: launchData(7) })).json(), { linked: false });
});

test('disconnecting ends the link and every session opened from Telegram, and no other', async () => {
  const { send, signIn } = server();
  const browser = cookieOf(await signIn());
  const linked = cookieOf(await signIn(launchData(7), Date.now() + STEP_MS));
  const again = cookieOf(await send('POST', '/api/telegram/login', { launch: launchData(7) }));
  assert.equal((await send('DELETE', '/api/telegram')).statusCode, 401);
  assert.equal((await send('DELETE', '/api/telegram', undefined, browser)).statusCode, 200);
  const reach = async (cookie: string) => (await send('GET', '/api/progress', undefined, cookie)).statusCode;
  assert.deepEqual([await reach(browser), await reach(linked), await reach(again)], [200, 401, 401]);
  assert.deepEqual((await send('POST', '/api/telegram/login', { launch: launchData(7) })).json(), { linked: false });
});

test('a reset of the sign-in drops the link', async () => {
  const { db, send, signIn } = server();
  await signIn(launchData(7));
  clearCredentials(db, ADMIN_ID);
  assert.deepEqual((await send('POST', '/api/telegram/login', { launch: launchData(7) })).json(), { linked: false });
});

test('without a bot nothing is accepted', async () => {
  const { send } = server(null);
  assert.equal((await send('POST', '/api/telegram/login', { launch: launchData(7) })).statusCode, 401);
});

test('everyone who opens the bot gets the menu button, and only a private chat a button under alerts', async (t) => {
  const calls: { url: string; body: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(url.endsWith('/getMe') ? '{"ok":true,"result":{"username":"stash_bot"}}' : '{"ok":true}');
  });
  const { ctx, app, send, signIn } = server();
  const cookie = cookieOf(await signIn());
  const shownBot = async () => (await send('GET', '/api/portfolio', undefined, cookie)).json().bot;
  assert.equal(await shownBot(), null);
  calls.length = 0;
  await offerMiniApp(ctx, app.log);
  const url = `https://api.telegram.org/bot${BOT}/setChatMenuButton`;
  const forEveryone = {
    url,
    body: { menu_button: { type: 'web_app', text: 'Stashboard', web_app: { url: 'https://stash.example/telegram' } } },
  };
  const askedName = { url: `https://api.telegram.org/bot${BOT}/getMe`, body: {} };
  assert.deepEqual(calls, [forEveryone, askedName, { url, body: { chat_id: 42, menu_button: { type: 'default' } } }]);
  assert.equal(alertButtonUrl(ctx, 'projects'), 'https://stash.example/telegram?view=projects');
  calls.length = 3;
  assert.equal(await shownBot(), 'stash_bot');
  calls.length = 3;
  const group = server({ botToken: BOT, chatId: '-100' });
  await offerMiniApp(group.ctx, group.app.log);
  await offerMiniApp({ ...ctx, demo: true }, app.log);
  assert.deepEqual(calls.slice(3), [forEveryone, askedName]);
  assert.equal(alertButtonUrl(group.ctx, 'projects'), null);
});

test('each person links their own Telegram account and opens their own portfolio', async () => {
  const { db, send, signIn } = server();
  const secret = 'KRSXG5CTMVRXEZLU';
  addUser(db, { name: 'Mila', passwordHash, totpSecret: secret, totpStep: 0 });
  await signIn(launchData(42));
  const code = totpCode(secret, Math.floor(Date.now() / STEP_MS));
  await send('POST', '/api/login', { name: 'Mila', password: PASSWORD, code, launch: launchData(7) });
  const nameFor = async (id: number) => {
    const opened = cookieOf(await send('POST', '/api/telegram/login', { launch: launchData(id) }));
    return (await send('GET', '/api/portfolio', undefined, opened)).json().me.name;
  };
  assert.deepEqual([await nameFor(42), await nameFor(7)], ['admin', 'Mila']);
});

test('a Telegram account moves to the person who signs in with it last', async () => {
  const { db, send, signIn } = server();
  const secret = 'KRSXG5CTMVRXEZLU';
  addUser(db, { name: 'Mila', passwordHash, totpSecret: secret, totpStep: 0 });
  const first = cookieOf(await signIn(launchData(7)));
  const code = totpCode(secret, Math.floor(Date.now() / STEP_MS));
  await send('POST', '/api/login', { name: 'Mila', password: PASSWORD, code, launch: launchData(7) });
  assert.equal((await send('GET', '/api/progress', undefined, first)).statusCode, 401);
  const opened = cookieOf(await send('POST', '/api/telegram/login', { launch: launchData(7) }));
  assert.equal((await send('GET', '/api/users', undefined, opened)).statusCode, 403);
});

test('a quiet message makes no sound, and an alert does', async (t) => {
  const bodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response('{"ok":true}');
  });
  await sendTelegram({ botToken: BOT, chatId: '7' }, 'Hi', null, true);
  await sendTelegram({ botToken: BOT, chatId: '7' }, 'Hi', null);
  assert.deepEqual(
    bodies.map((b) => b.disable_notification),
    [true, undefined],
  );
});
