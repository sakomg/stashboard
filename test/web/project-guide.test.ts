import assert from 'node:assert/strict';
import { test } from 'node:test';

const { agentGuide } = await import(new URL('../../public/dashboard/project-guide.js', import.meta.url).href);

test('the instructions carry the address and token, ask for one list of recipients and protect those already there', () => {
  Object.assign(globalThis, { location: { origin: 'https://stash.example' } });
  const text: string = agentGuide({ id: 'p-1', name: 'Bot', token: 'secret' });

  assert.match(text, /POST https:\/\/stash\.example\/api\/projects\/p-1\/report\nAuthorization: Bearer secret\n/);
  assert.ok(text.includes('\nhttps://stash.example/api/projects/p-1/report|secret\n'));
  assert.match(text, /Never replace, reuse or remove an entry that is already there/);
  assert.match(text, /Do not divide own between the participants/);
  assert.doesNotMatch(text, /STASHBOARD_(URL|TOKEN)/);
});
