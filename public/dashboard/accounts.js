import { checkFilled, checkLength } from '/common/checks.js';
import { h, iconButton } from '/common/ui.js';
import { api } from './api.js';
import { openRemove, openReplaceKey } from './dialogs.js';
import { showDone } from './feedback.js';
import { ago, money } from './format.js';
import { KINDS, isExchange, kindLogo } from './logos.js';
import { $, actions, state } from './state.js';
import { isOld } from './summary.js';

function accountStatus(s) {
  if (s.status === null) return ['muted', 'Not read yet'];
  if (s.stale && !s.collectedAt) return ['warn', `Could not be read yet. ${s.error ?? ''}`];
  if (s.stale) return ['warn', `Out of date, from ${ago(s.collectedAt)}. ${s.error ?? ''}`];
  if (isOld(s)) return ['muted', `Updated ${ago(s.collectedAt)}. Some balances are from ${ago(s.oldestRead)}`];
  return ['muted', `Updated ${ago(s.collectedAt)}`];
}

let renaming = null;

function renameRow(w) {
  const input = h('input', { value: w.label, 'aria-label': 'Wallet name' });
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const close = () => {
    state.renaming = null;
    renaming = null;
    renderAccounts();
  };
  const fail = (message) => {
    error.textContent = message;
    error.hidden = false;
  };
  const save = async () => {
    if (confirm.disabled) return;
    const label = input.value.trim();
    const problem = checkFilled('Enter a name for the account.')(label) ?? checkLength(40, 'a name')(label);
    if (problem) {
      input.setAttribute('aria-invalid', 'true');
      fail(problem);
      input.focus();
      return;
    }
    confirm.disabled = true;
    try {
      await api(`/api/accounts/${w.id}`, { method: 'PATCH', body: JSON.stringify({ label }) });
    } catch (err) {
      confirm.disabled = false;
      fail(err.message);
      return;
    }
    const saved = state.data.sources.find((s) => s.id === w.id);
    if (saved) saved.label = label;
    if (state.renaming === w.id) close();
    else renderAccounts();
    showDone('Name saved');
    actions.load();
  };
  const confirm = iconButton('check', 'Save name', save, 'confirm');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save();
    if (e.key === 'Escape') close();
  });
  const row = h(
    'li',
    { class: 'renaming' },
    h('span', { class: 'label name' }, kindLogo(w.kind), input),
    h('span', { class: 'actions' }, confirm, iconButton('x', 'Cancel', close)),
    error,
  );
  return { id: w.id, row, input };
}

export function renderAccounts() {
  const before = renaming;
  const typing = before && document.activeElement === before.input;
  const selection = typing && [before.input.selectionStart, before.input.selectionEnd];
  const { sources, netWorth } = state.data;
  $('wallets').replaceChildren(
    ...sources.map((w) => {
      const exchange = isExchange(w.kind);
      const [tone, status] = accountStatus(w);
      const details = h(
        'div',
        { class: 'details' },
        h('p', { class: tone }, status),
        ...w.warnings.map((text) => h('p', { class: 'muted' }, text)),
      );

      if (state.renaming !== w.id) {
        return h(
          'li',
          {},
          h('span', { class: 'label name' }, kindLogo(w.kind), h('span', {}, w.label)),
          h('span', { class: 'kind muted' }, exchange ? 'Exchange' : KINDS[w.kind]),
          h('span', { class: 'address num muted' }, w.address),
          h('span', { class: 'num' }, w.collectedAt === null ? '—' : money(w.value)),
          h(
            'span',
            { class: 'actions' },
            exchange && iconButton('rotate-ccw-key', `New key for ${w.label}`, () => openReplaceKey(w)),
            iconButton('pencil', `Rename ${w.label}`, () => {
              state.renaming = w.id;
              renderAccounts();
            }),
            iconButton('trash-2', `Remove ${w.label}`, () => openRemove(w)),
          ),
          details,
        );
      }

      if (renaming?.id !== w.id) renaming = renameRow(w);
      return renaming.row;
    }),
    ...(sources.length > 1
      ? [h('li', { class: 'total' }, h('span', {}, 'Total'), h('span', { class: 'num' }, money(netWorth)))]
      : []),
  );
  if (state.renaming === null) renaming = null;
  if (!renaming) return;
  if (renaming !== before) {
    renaming.input.focus();
    renaming.input.select();
  } else if (typing) {
    renaming.input.focus();
    renaming.input.setSelectionRange(...selection);
  }
}
