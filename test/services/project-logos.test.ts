import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { reportedLogo } from '../../src/domain/projects.ts';
import { logoFile } from '../../src/services/logos.ts';
import { fetchProjectLogos, iconLinks, keepReportedLogo, projectLogos } from '../../src/services/project-logos.ts';
import { openDb } from '../../src/storage/index.ts';

const HOUR = 60 * 60 * 1000;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

test('the icons a page names are taken sharpest first, against the address it answered from', () => {
  const html = `<link rel="stylesheet" href="/a.css"><link rel="shortcut icon" href="old.ico">
    <link sizes="180x180" href='/touch.png' rel='apple-touch-icon'><link rel=icon type="image/svg+xml" href="/i.svg?a=1&amp;b=2">
    <link rel="icon" href="javascript:alert(1)">`;
  assert.deepEqual(iconLinks(html, 'https://bot.example/login/'), [
    'https://bot.example/i.svg?a=1&b=2',
    'https://bot.example/touch.png',
    'https://bot.example/login/old.ico',
  ]);
});

test('a project gets the icon of its site, keeps it while the site is down, and asks again only when due', async (t) => {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'stashboard-test-'));
  const db = openDb(process.env.DATA_DIR);
  const asked: string[] = [];
  let up = true;
  const server = createServer((request, response) => {
    asked.push(request.url!);
    if (!up) return void response.writeHead(500).end();
    if (request.url === '/') return void response.end('<link rel="icon" href="/missing.png">');
    if (request.url === '/favicon.svg') return void response.end(SVG);
    response.writeHead(404).end('nothing here');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const bot = { id: 'bot', name: 'Bot', url, logo: null, token: 'a'.repeat(32), share: 1 };
  const start = Date.parse('2026-12-27T12:00:00Z');

  await fetchProjectLogos(db, [bot], start);
  assert.deepEqual(asked, ['/', '/missing.png', '/apple-touch-icon.png', '/favicon.svg']);
  assert.equal(readFileSync(logoFile(db, 'project', 'bot')!.path, 'utf8'), SVG);
  const version = projectLogos(db).get('bot');
  assert.ok(version);

  await fetchProjectLogos(db, [bot], start + 24 * HOUR);
  assert.equal(asked.length, 4);
  up = false;
  await fetchProjectLogos(db, [bot], start + 8 * 24 * HOUR);
  assert.ok(asked.length > 4);
  assert.equal(projectLogos(db).get('bot'), version);

  up = true;
  asked.length = 0;
  await fetchProjectLogos(db, [{ ...bot, logo: `${url}favicon.svg` }], start + 8 * 24 * HOUR);
  assert.deepEqual(asked, ['/favicon.svg']);
});

test('the logo in a report wins over the site, and the one in the config over both', async () => {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'stashboard-test-'));
  const db = openDb(process.env.DATA_DIR);
  const bot = { id: 'bot', name: 'Bot', url: 'http://127.0.0.1:1/', logo: null, token: 'a'.repeat(32), share: 1 };
  const logo = `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`;
  assert.equal(reportedLogo({ logo })?.toString(), SVG);
  for (const other of [null, 'https://bot.example/logo.svg', 'data:text/html,<p>', 7]) {
    assert.equal(reportedLogo({ logo: other }), null);
  }

  keepReportedLogo(db, bot, Buffer.from('<p>not an image</p>'));
  assert.equal(projectLogos(db).size, 0);
  keepReportedLogo(db, bot, Buffer.from(SVG));
  const version = projectLogos(db).get('bot');
  assert.ok(version);
  await fetchProjectLogos(db, [bot], Date.now() + 30 * 24 * HOUR);
  assert.equal(projectLogos(db).get('bot'), version, 'the site is not asked');
  keepReportedLogo(
    db,
    { ...bot, logo: 'https://bot.example/logo.svg' },
    Buffer.from(SVG.replace('></svg>', '> </svg>')),
  );
  assert.equal(projectLogos(db).get('bot'), version);
});
