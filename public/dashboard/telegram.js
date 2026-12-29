import { inTelegram } from '/common/telegram.js';
import { api } from './api.js';
import { setError } from './dialogs.js';
import { showDone } from './feedback.js';
import { $, state, viewing } from './state.js';

const CLOSED = 'stashboard.telegram-invite';

const canConnect = () => Boolean(state.data.bot) && !state.data.telegram && !inTelegram;

export function renderTelegramInvite() {
  const shown = canConnect() && !viewing && !localStorage.getItem(CLOSED);
  $('telegram-invite').hidden = !shown;
  if (shown) $('telegram-invite-open').href = `https://t.me/${state.data.bot}`;
}

export function renderTelegramSettings() {
  const { bot, telegram } = state.data;
  $('telegram').hidden = !telegram && !canConnect();
  $('telegram-text').textContent = telegram
    ? 'Your Telegram account opens this dashboard without a password.'
    : 'Press Start in the bot, then Stashboard next to the message field. You sign in there once.';
  $('telegram-disconnect').hidden = !telegram;
  $('telegram-open').hidden = telegram;
  if (bot) $('telegram-open').href = `https://t.me/${bot}`;
}

$('telegram-invite-close').addEventListener('click', () => {
  localStorage.setItem(CLOSED, '1');
  renderTelegramInvite();
  showDone('The bot is still in Settings');
});

$('telegram-disconnect').addEventListener('click', async () => {
  setError('telegram-error', null);
  try {
    await api('/api/telegram', { method: 'DELETE' });
  } catch (err) {
    setError('telegram-error', err.message);
    return;
  }
  if (inTelegram) {
    location.replace('/login');
    return;
  }
  state.data.telegram = false;
  renderTelegramSettings();
  renderTelegramInvite();
  showDone('Telegram disconnected');
});
