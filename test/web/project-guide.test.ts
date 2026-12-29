import assert from 'node:assert/strict';
import { test } from 'node:test';

const { agentGuide } = await import(new URL('../../public/dashboard/project-guide.js', import.meta.url).href);

test('the instructions carry the address and token, and protect recipients that are already there', () => {
  Object.assign(globalThis, { location: { origin: 'https://stash.example' } });
  const text: string = agentGuide({ id: 'p-1', name: 'Bot', token: 'secret' });

  assert.match(text, /POST https:\/\/stash\.example\/api\/projects\/p-1\/report\nAuthorization: Bearer secret\n/);
  assert.match(text, /Never replace, reuse or remove an address or token that is already there/);
  assert.ok(text.indexOf('already reports to Stashboard') < text.indexOf('## Request'));
});
