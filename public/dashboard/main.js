import './backup.js';
import './people.js';
import './settings.js';
import './share-dialog.js';
import './views.js';
import { onTryAgain, showOpening } from '/common/loader.js';
import { inTelegram, settleInTelegram } from '/common/telegram.js';
import { h, skeleton } from '/common/ui.js';
import { renderAccounts } from './accounts.js';
import { api } from './api.js';
import { renderBoard } from './board.js';
import { renderDefi } from './defi.js';
import { renderAddLogos } from './dialogs.js';
import { showBanner, showDone, showInfo } from './feedback.js';
import { renderAllocation, renderHistory } from './overview.js';
import { forgetDevice } from './notifications.js';
import { loadProjects } from './projects.js';
import { renderPositions } from './positions.js';
import { renderAccountPanel } from './settings.js';
import { renderSignals } from './signals.js';
import { renderSnow } from './snow.js';
import { $, actions, apiBase, firstRead, hasBalances, state, viewing } from './state.js';
import { renderSummary, renderUpdating } from './summary.js';
import { renderTelegramInvite } from './telegram.js';
import { renderCounts } from './views.js';

let progressTimer;

function watchProgress() {
  if (progressTimer) return;
  const tick = async () => {
    try {
      const { collecting, progress, update: gate } = await api('/api/progress');
      state.progress = progress;
      if (state.data) {
        state.data.update = gate;
        setPhase(false);
        renderUpdating();
      }
      if (!collecting && !state.updating) {
        progressTimer = null;
        state.progress = null;
        await load();
        return;
      }
    } catch {}
    progressTimer = setTimeout(tick, 1000);
  };
  progressTimer = setTimeout(tick, 300);
}

function setPhase(redraw = true) {
  const { data } = state;
  const phase = data.sources.length === 0 ? 'empty' : firstRead() ? 'reading' : 'ready';
  const changed = document.body.dataset.state !== phase;
  if (changed) document.body.dataset.state = phase;
  if (!changed && !redraw) return;
  $('facts').removeAttribute('aria-busy');
  $('overview-empty').hidden = hasBalances();
  $('overview-content').hidden = !hasBalances();
  $('history-section').hidden = !hasBalances();
  if (hasBalances()) return;
  const failed = data.sources.filter((s) => s.status === 'error').length;
  $('overview-empty').replaceChildren(
    ...(firstRead()
      ? [skeleton('sk-strip'), h('p', { class: 'reading-note' }, h('b', {}, 'Reading your accounts…'))]
      : [
          h(
            'p',
            { class: 'empty' },
            h('b', {}, 'No balances found yet.'),
            failed
              ? ` ${failed === 1 ? 'One account' : `${failed} accounts`} could not be read. The notice above says why.`
              : ' The accounts added so far hold nothing Stashboard can price.',
            ' Update again, or add another wallet or exchange.',
          ),
        ]),
  );
}

async function renderAll() {
  setPhase();
  renderAddLogos();
  renderSummary();
  renderAccounts();
  renderCounts();
  renderPositions();
  renderSignals();
  renderDefi();
  renderBoard();
  renderTelegramInvite();
  if (state.data.holdings.length > 0) {
    renderAllocation();
    await renderHistory();
  }
}

let loadedAt = 0;

async function load() {
  loadedAt = Date.now();
  showOpening();
  try {
    const [data, board] = await Promise.all([api(`${apiBase}/portfolio`), viewing ? null : api('/api/board')]);
    state.build ??= data.build;
    if (data.build !== state.build) {
      location.reload();
      return;
    }
    state.data = data;
    state.board = board;
    $('sign-out').hidden = !data.loginEnabled;
    state.hideAmounts = data.preferences.hideAmounts;
    renderSnow(data.preferences.winter);
    state.progress = data.progress ?? state.progress;
    state.logos = new Map(Object.entries({ ...board?.logos, ...data.logos.available }));
    state.chainNames = data.logos.chains;
    $('banner').hidden = true;

    if (!viewing) loadProjects();
    await renderAll();
    if (data.demo && !state.demoNoticed) {
      state.demoNoticed = true;
      showInfo('This is demo data. Nothing in it is real, and updates and new accounts are off.');
    }
    if ($('account').open) renderAccountPanel();
    if (data.collecting) watchProgress();
  } catch (err) {
    showBanner(err);
  }
}

async function update() {
  if (state.updating) return;
  state.updating = true;
  if (state.data) renderUpdating();
  watchProgress();
  let failure = null;
  let refused = false;
  try {
    await api('/api/collect', { method: 'POST', body: '{}' });
  } catch (err) {
    refused = err.status === 429;
    if (!refused) failure = err;
  }
  state.updating = false;
  state.progress = null;
  await load();
  if (failure) showBanner(failure);
  else {
    if (!refused && !state.data?.sources.some((s) => s.stale)) showDone('Balances updated');
    setTimeout(load, 20000);
  }
}

$('collect').addEventListener('click', update);
$('sign-out').addEventListener('click', async () => {
  await forgetDevice().catch(() => null);
  if (inTelegram) await api('/api/telegram', { method: 'DELETE' });
  await api('/api/logout', { method: 'POST', body: '{}' });
  location.replace('/login');
});
setInterval(load, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - loadedAt > 60_000) load();
});

onTryAgain(load);
settleInTelegram();
Object.assign(actions, { load, renderAll, watchProgress });
load();
