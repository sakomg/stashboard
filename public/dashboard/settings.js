import { h, icon, iconButton } from '/common/ui.js';
import { api } from './api.js';
import { setOnBoard } from './board.js';
import { setError } from './dialogs.js';
import { showBanner, showDone } from './feedback.js';
import { canSnow, renderSnow } from './snow.js';
import { $, actions, state } from './state.js';
import { renderTelegramSettings } from './telegram.js';

async function setHideAmounts(hide) {
  state.hideAmounts = hide;
  await actions.renderAll();
  try {
    await api('/api/preferences', { method: 'PUT', body: JSON.stringify({ hideAmounts: hide }) });
  } catch (err) {
    showBanner(err);
  }
}

$('privacy').addEventListener('click', () => setHideAmounts(!state.hideAmounts));
$('on-board').addEventListener('change', (event) => setOnBoard(event.target.checked));

$('winter').addEventListener('change', async ({ target }) => {
  const on = target.checked;
  setError('winter-error', null);
  renderSnow(on);
  try {
    await api('/api/preferences', { method: 'PUT', body: JSON.stringify({ winter: on }) });
    state.data.preferences.winter = on;
  } catch (err) {
    target.checked = !on;
    renderSnow(!on);
    setError('winter-error', err.message);
  }
});

export const shareUrl = (token) => `${location.origin}/s/${token}`;

const tabs = [...$('settings-tabs').children];

function openTab(name) {
  for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.tab === name));
  for (const panel of document.querySelectorAll('.settings-tab')) panel.hidden = panel.dataset.panel !== name;
}

for (const tab of tabs) tab.addEventListener('click', () => openTab(tab.dataset.tab));

const unfolded = new Set();

export function fillList(list, rows, limit, count = rows.length) {
  const toggle = $(`${list.id}-more`);
  const folds = rows.length > limit + 1;
  const open = folds && unfolded.has(list.id);
  list.replaceChildren(...(folds && !open ? rows.slice(0, limit) : rows));
  const counter = $(`${list.id}-count`);
  if (counter) counter.textContent = count > 0 ? String(count) : '';
  toggle.hidden = !folds;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.replaceChildren(open ? 'Show fewer' : `Show all ${rows.length}`, icon(open ? 'chevron-up' : 'chevron-down'));
  toggle.onclick = () => {
    if (open) unfolded.delete(list.id);
    else unfolded.add(list.id);
    fillList(list, rows, limit, count);
  };
}

export function timeLeft(iso) {
  const hours = Math.max(1, Math.round((Date.parse(iso) - Date.now()) / 3_600_000));
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
}

async function renderShareLinks() {
  const list = $('share-links');
  let links;
  try {
    links = await api('/api/shares');
  } catch (err) {
    $('share-links-empty').hidden = true;
    fillList(list, [h('li', { class: 'muted' }, err.message)], 3, 0);
    return;
  }
  $('share-links-empty').hidden = links.length > 0;
  fillList(
    list,
    links.map((link) =>
      h(
        'li',
        {},
        h(
          'div',
          {},
          h('b', {}, link.title),
          h(
            'small',
            {},
            `${link.withAmounts ? 'With amounts' : 'Shares only'}, works for ${timeLeft(link.expiresAt)} more`,
          ),
        ),
        h(
          'span',
          { class: 'actions' },
          iconButton('copy', `Copy the link to ${link.title}`, async () => {
            try {
              await navigator.clipboard.writeText(shareUrl(link.token));
              showDone('Link copied');
            } catch {
              window.open(shareUrl(link.token), '_blank', 'noopener');
            }
          }),
          h(
            'a',
            {
              class: 'icon-button',
              href: shareUrl(link.token),
              target: '_blank',
              rel: 'noopener',
              'aria-label': `Open ${link.title}`,
              title: 'Open',
            },
            icon('link'),
          ),
          iconButton('trash-2', `Turn off the link to ${link.title}`, async () => {
            try {
              await api(`/api/shares/${link.token}`, { method: 'DELETE' });
              showDone('Link turned off');
            } catch (err) {
              showBanner(err);
            }
            renderShareLinks();
          }),
        ),
      ),
    ),
    3,
  );
}

export function renderAccountPanel() {
  const { data } = state;
  const z = data.zerion;
  $('on-board').checked = state.board?.onBoard ?? false;
  $('appearance').hidden = !canSnow();
  $('winter').checked = data.preferences.winter;
  $('board-settings').hidden = !state.board?.others;
  $('session-text').hidden = data.loginEnabled;
  tabs.find((tab) => tab.dataset.tab === 'admin').hidden = !data.me?.admin;
  renderTelegramSettings();
  const fact = (term, description) => h('div', {}, h('dt', {}, term), h('dd', {}, description));
  const every = (minutes) =>
    minutes < 120 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
  $('server-facts').replaceChildren(
    fact('Updates', `Every ${every(data.collectEveryMinutes)}`),
    ...(z?.dayLimit != null ? [fact('Zerion', `${z.dayRemaining ?? '?'} of ${z.dayLimit} requests left today`)] : []),
  );
}

$('open-account').addEventListener('click', () => {
  unfolded.clear();
  openTab('general');
  renderAccountPanel();
  renderShareLinks();
  $('account').showModal();
});
