import { validate } from '/common/checks.js';
import { h, icon, iconButton, segmented, select } from '/common/ui.js';
import { api } from './api.js';
import { setError } from './dialogs.js';
import { ago, inMinutes, joinNames, percent, price, units } from './format.js';
import { logo } from './logos.js';
import { $, actions, viewing } from './state.js';

const RECORD = {
  trade: { in: 'Bought', out: 'Sold' },
  convert: { in: 'Converted into', out: 'Converted away' },
  transfer: { in: 'Received', out: 'Sent' },
  reward: { in: 'Claimed', out: 'Sent' },
  opening: { in: 'Held without a record', out: 'Held without a record' },
  manual: { in: 'Bought, added by hand', out: 'Sold, added by hand' },
};

const COVERED = 0.995;
const dialog = $('lots-dialog');
const form = $('lots-form');
const addToggle = $('lots-add-toggle');
let current = null;
let side = 'in';
let reading = false;
let deferred = null;

const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const today = () => new Date().toISOString().slice(0, 10);
const numberOf = (value) => Number(String(value).replace(/\s/g, '').replace(',', '.'));
const checkNumber = (message, zero) => (value) => {
  const n = numberOf(value);
  return value.trim() && Number.isFinite(n) && (zero ? n >= 0 : n > 0) ? null : message;
};

export function basisCell(a) {
  const basis = a.basis;
  const stable = a.category === 'Stablecoins';
  const estimated = basis?.price == null;
  const value = estimated ? a.entry : basis.price;
  const content = [
    estimated && value != null && h('span', { class: 'muted', title: 'Estimated from balance history' }, '≈ '),
    price(value),
    !estimated && basis.covered < COVERED && h('span', { class: 'muted basis-share' }, ` ${percent(basis.covered)}`),
  ];
  if (viewing) return h('span', {}, ...content);
  return h(
    'button',
    {
      type: 'button',
      class: 'basis-cell',
      title: stable ? 'Show the records' : 'Show the records behind the average',
      'aria-label': stable ? `${a.key}: show its records` : `${a.key}: average cost. Show its records`,
      onclick: (e) => {
        e.stopPropagation();
        void openLots(a.key, stable);
      },
    },
    ...content,
  );
}

async function change(request) {
  setError('lots-error', null);
  try {
    await request();
  } catch (err) {
    setError('lots-error', err.message);
    return;
  }
  await Promise.all([render(), actions.load()]);
}

const patch = (id, body) => change(() => api(`/api/lots/${id}`, { method: 'PATCH', body: JSON.stringify(body) }));

function priceEditor(lot, cell) {
  const input = h('input', {
    type: 'text',
    inputmode: 'decimal',
    value: lot.price ?? '',
    'aria-label': 'Price in dollars',
  });
  const save = () => {
    const n = numberOf(input.value);
    if (!input.value.trim() || !Number.isFinite(n) || n < 0) {
      setError('lots-error', 'Enter a price of zero or more.');
      input.focus();
      return;
    }
    void patch(lot.id, { price: n });
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      void render();
    }
  });
  cell.replaceChildren(
    h(
      'span',
      { class: 'lot-price-edit' },
      input,
      iconButton('check', 'Save the price', save),
      iconButton('x', 'Keep the price', () => void render()),
    ),
  );
  input.focus();
}

function lotRow(lot, key, stable) {
  const [from, to] = lot.side === 'out' ? [lot.symbol, lot.counter] : [lot.counter, lot.symbol];
  const neutral = lot.paired || lot.sameAsset;
  const what = lot.paired
    ? 'Moved between your accounts'
    : lot.sameAsset
      ? `Swapped ${from} for ${to}`
      : RECORD[lot.kind][lot.side];
  const counter =
    lot.counter && !neutral && ['trade', 'convert'].includes(lot.kind)
      ? ` ${lot.side === 'in' ? 'with' : 'for'} ${lot.counter}`
      : '';
  const label = `${what}${counter}`;
  const cut = label.lastIndexOf(' ');
  const quantity = `${lot.side === 'out' ? '−' : ''}${units(lot.quantity)}`;
  const priceCell = h(
    'td',
    { class: 'num' },
    h(
      'span',
      { class: 'lot-price' },
      lot.setPrice !== null &&
        lot.side === 'in' &&
        h(
          'span',
          { class: 'tag', title: `Set by you. The source said ${price(lot.sourcePrice)}` },
          'set',
          !lot.manual && iconButton('x', 'Use the price from the source', () => void patch(lot.id, { price: null })),
        ),
      lot.side === 'in' ? price(lot.price) : h('span', { class: 'muted' }, '—'),
      lot.side === 'in' && !neutral
        ? iconButton('pencil', 'Set the price', () => priceEditor(lot, priceCell))
        : h('span', { class: 'lot-icon-space', 'aria-hidden': 'true' }),
    ),
  );
  return h(
    'tr',
    { class: neutral || (lot.skipped && !stable) ? 'lot-muted' : '' },
    h('td', {}, day(lot.time)),
    h(
      'td',
      {},
      lot.link
        ? h(
            'span',
            {},
            label.slice(0, cut + 1),
            h(
              'span',
              { class: 'lot-tail' },
              label.slice(cut + 1),
              h(
                'a',
                {
                  class: 'lot-link',
                  href: lot.link,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  title: 'Open the transaction',
                  'aria-label': `Open the transaction of ${day(lot.time)}`,
                },
                icon('external-link'),
              ),
            ),
          )
        : h('span', {}, label),
      h('span', { class: 'muted lot-when' }, `${day(lot.time)} · ${quantity}`),
      lot.note && h('span', { class: 'muted lot-note' }, lot.note),
    ),
    h('td', { class: 'num' }, quantity),
    !stable && priceCell,
    h('td', {}, lot.account ?? h('span', { class: 'muted' }, 'You')),
    !stable &&
      h(
        'td',
        {},
        h(
          'span',
          { class: 'lot-count' },
          lot.manual &&
            iconButton('trash-2', 'Remove this record', () =>
              change(() => api(`/api/lots/${lot.id}`, { method: 'DELETE' })),
            ),
          h(
            'label',
            {
              class: 'check',
              title: lot.paired
                ? 'A move between your accounts never counts'
                : lot.sameAsset
                  ? 'A swap into the same asset, such as a deposit to Aave, never counts'
                  : 'Count this record',
            },
            h('input', {
              type: 'checkbox',
              checked: !lot.skipped,
              disabled: neutral,
              'aria-label': `Count this record of ${key}`,
              onchange: (e) => void patch(lot.id, { skipped: !e.target.checked }),
            }),
            h('span', { class: 'box', 'aria-hidden': 'true' }, icon('check')),
          ),
        ),
      ),
  );
}

function untrackedRow(detail) {
  if (detail.backfilling) {
    return h(
      'div',
      { class: 'lots-untracked' },
      h(
        'p',
        {},
        h('b', {}, `${units(detail.untracked)} ${detail.key}`),
        ' you hold have no record yet. Their records may still arrive while the history is being read. Set what they cost once every account has been read.',
      ),
    );
  }
  const input = h('input', {
    type: 'text',
    inputmode: 'decimal',
    placeholder: 'Price in $',
    'aria-label': 'Price in dollars',
  });
  const save = () => {
    const n = numberOf(input.value);
    if (!input.value.trim() || !Number.isFinite(n) || n < 0) {
      setError('lots-error', 'Enter a price of zero or more.');
      input.focus();
      return;
    }
    void change(() =>
      api(`/api/assets/${encodeURIComponent(detail.key)}/lots`, {
        method: 'POST',
        body: JSON.stringify({
          kind: 'opening',
          side: 'in',
          quantity: detail.untracked,
          price: n,
          time: new Date().toISOString(),
        }),
      }),
    );
  };
  return h(
    'div',
    { class: 'lots-untracked' },
    h(
      'p',
      {},
      h('b', {}, `${units(detail.untracked)} ${detail.key}`),
      ' you hold have no record. Set what they cost to count them in the average.',
    ),
    detail.unread.length > 0 &&
      h(
        'p',
        { class: 'muted' },
        `${joinNames(detail.unread)} could not be read in full, so some records may be missing.`,
      ),
    h(
      'span',
      { class: 'lot-price-edit' },
      input,
      h('button', { class: 'button', type: 'button', onclick: save }, 'Set price'),
    ),
  );
}

function syncLine(sync) {
  const accounts = sync.accounts;
  if (accounts.length === 0) {
    return h(
      'p',
      { class: 'muted lots-sync' },
      'Trades are read from EVM, Solana, TON and Hedera wallets and Bybit. Add one to read its history.',
    );
  }
  return h(
    'div',
    { class: 'lots-sync' },
    h(
      'ul',
      {},
      ...accounts.map((a) => {
        const live = sync.progress?.accounts.find((p) => p.id === a.id);
        const state = live
          ? live.state === 'reading'
            ? 'reading…'
            : live.state === 'waiting'
              ? 'waiting'
              : 'done'
          : a.syncedAt
            ? `read ${ago(a.syncedAt)}`
            : 'not read yet';
        return h(
          'li',
          {},
          h('b', {}, a.label),
          ` ${state}`,
          (live?.note ?? a.error) && h('span', { class: 'muted' }, `. ${live?.note ?? a.error}`),
        );
      }),
    ),
    h(
      'button',
      {
        class: 'button',
        type: 'button',
        disabled: !sync.gate.allowed || reading,
        title: sync.gate.allowed
          ? 'Read new trades now'
          : `${sync.gate.reason}${sync.gate.availableAt ? `. Available again in ${inMinutes(sync.gate.availableAt)}` : ''}.`,
        onclick: readTrades,
      },
      icon('refresh-cw'),
      reading ? 'Reading…' : 'Read trades now',
    ),
  );
}

function renderWhenIdle() {
  const body = $('lots-body');
  if (!body.contains(document.activeElement)) return render();
  if (deferred) return;
  deferred = (event) => {
    if (body.contains(event.relatedTarget)) return;
    void render();
  };
  body.addEventListener('focusout', deferred);
}

async function readTrades() {
  reading = true;
  setError('lots-error', null);
  if (shown) $('lots-body').querySelector('.lots-sync')?.replaceWith(syncLine(shown.sync));
  try {
    await api('/api/lots/sync', { method: 'POST', body: '{}' });
  } catch (err) {
    setError('lots-error', err.message);
  }
  reading = false;
  await Promise.all([renderWhenIdle(), actions.load()]);
}

const ALL = '';
const noFilters = () => ({ open: false, account: ALL, from: '', to: '' });
let filters = noFilters();
let shown = null;

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const accountOf = (lot) => lot.account ?? 'You';
const activeFilters = () => [filters.account !== ALL, filters.from, filters.to].filter(Boolean).length;

function matches(lot) {
  const d = dayKey(lot.time);
  return (
    (filters.account === ALL || accountOf(lot) === filters.account) &&
    (!filters.from || d >= filters.from) &&
    (!filters.to || d <= filters.to)
  );
}

function lotsTable(lots, key, stable) {
  return h(
    'div',
    { class: 'places-card lots-table' },
    h(
      'table',
      {},
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          ...(stable
            ? ['Date', 'Record', 'Quantity', 'Account']
            : ['Date', 'Record', 'Quantity', 'Price', 'Account', 'Count']
          ).map((t) => h('th', { scope: 'col' }, t)),
        ),
      ),
      h('tbody', {}, ...lots.map((lot) => lotRow(lot, key, stable))),
    ),
  );
}

function filterPanel(lots, onChange) {
  const accounts = [...new Set(lots.map(accountOf))].sort((a, b) => a.localeCompare(b));
  const dateField = (name, label) =>
    h(
      'label',
      {},
      h('span', {}, label),
      h('input', {
        type: 'date',
        value: filters[name],
        onchange: (e) => {
          filters[name] = e.target.value;
          onChange();
        },
      }),
    );
  return h(
    'div',
    { class: 'lots-filters', id: 'lots-filters' },
    h(
      'div',
      { class: 'lots-filter' },
      h('span', {}, 'Account'),
      select({
        label: 'Account',
        options: [{ value: ALL, label: 'All accounts' }, ...accounts.map((a) => ({ value: a, label: a }))],
        value: filters.account,
        onChange: (value) => {
          filters.account = value;
          onChange();
        },
      }),
    ),
    dateField('from', 'From'),
    dateField('to', 'To'),
    h(
      'button',
      {
        class: 'link lots-clear',
        type: 'button',
        onclick: () => {
          filters = { ...noFilters(), open: true };
          draw();
        },
      },
      'Clear',
    ),
  );
}

function recordsPart(detail, key) {
  if (detail.lots.length === 0) return [h('p', { class: 'muted' }, `No records of ${key} yet.`)];
  const count = h('span', { class: 'muted' });
  const toggleText = h('span');
  const list = h('div', { class: 'lots-list' });
  const refresh = () => {
    const lots = detail.lots.filter(matches);
    const total = detail.lots.length;
    count.textContent =
      lots.length === total ? `${total} ${total === 1 ? 'record' : 'records'}` : `${lots.length} of ${total} records`;
    const n = activeFilters();
    toggleText.textContent = n > 0 ? `Filters (${n})` : 'Filters';
    list.replaceChildren(
      lots.length > 0
        ? lotsTable(lots, key, detail.stable)
        : h('p', { class: 'muted lots-none' }, 'No records match the filters.'),
    );
  };
  const toolbar = h(
    'div',
    { class: 'lots-toolbar' },
    count,
    h(
      'button',
      {
        class: 'link lots-filter-toggle',
        type: 'button',
        'aria-expanded': String(filters.open),
        'aria-controls': 'lots-filters',
        onclick: () => {
          filters.open = !filters.open;
          draw();
        },
      },
      toggleText,
      icon(filters.open ? 'chevron-up' : 'chevron-down'),
    ),
  );
  refresh();
  return [toolbar, filters.open ? filterPanel(detail.lots, refresh) : null, list];
}

function draw() {
  if (!shown) return;
  const { key, detail, sync } = shown;
  const { basis } = detail;
  const records = h('div', { class: 'lots-records' }, ...recordsPart(detail, key).filter(Boolean));
  const parts = detail.stable
    ? [records]
    : [
        h(
          'p',
          { class: 'lots-average' },
          h('b', {}, basis.price === null ? 'No price yet' : price(basis.price)),
          h(
            'span',
            { class: 'muted' },
            basis.held <= 0
              ? `You hold no ${key} now.`
              : basis.priced >= basis.held
                ? `Records with a price cover all the ${units(basis.held)} ${key} you hold.`
                : `Records with a price cover ${units(basis.priced)} of the ${units(basis.held)} ${key} you hold (${percent(basis.covered)}).`,
          ),
        ),
        detail.untracked ? untrackedRow(detail) : null,
        records,
        syncLine(sync),
      ];
  const body = $('lots-body');
  const tableTop = body.querySelector('.lots-table')?.scrollTop ?? 0;
  const dialogTop = dialog.scrollTop;
  body.replaceChildren(...parts.filter(Boolean));
  const table = body.querySelector('.lots-table');
  if (table) table.scrollTop = tableTop;
  dialog.scrollTop = dialogTop;
}

async function render() {
  if (deferred) {
    $('lots-body').removeEventListener('focusout', deferred);
    deferred = null;
  }
  if (!current) return;
  const key = current;
  let detail;
  let sync;
  try {
    [detail, sync] = await Promise.all([api(`/api/assets/${encodeURIComponent(key)}/lots`), api('/api/lots/sync')]);
  } catch (err) {
    setError('lots-error', err.message);
    return;
  }
  if (key !== current) return;
  showKind(key, detail.stable);
  shown = { key, detail, sync };
  draw();
}

function showKind(key, stable) {
  $('lots-title').replaceChildren(logo('token', key), h('span', {}, `${key} · ${stable ? 'records' : 'average cost'}`));
  form.hidden = stable;
}

async function openLots(key, stable) {
  current = key;
  side = 'in';
  shown = null;
  filters = noFilters();
  setError('lots-error', null);
  setError('lots-form-error', null);
  form.reset();
  form.elements.namedItem('date').value = today();
  showAdd(false);
  renderSide();
  $('lots-body').replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
  showKind(key, stable);
  dialog.showModal();
  await render();
}

function showAdd(open) {
  $('lots-add-fields').hidden = !open;
  addToggle.setAttribute('aria-expanded', String(open));
  addToggle.replaceChildren('Add a record by hand', icon(open ? 'chevron-up' : 'chevron-down'));
}

function renderSide() {
  $('lots-side').replaceChildren(
    segmented({
      label: 'Bought or sold',
      options: [
        ['in', 'Bought'],
        ['out', 'Sold'],
      ],
      value: side,
      onChange: (next) => {
        side = next;
        renderSide();
      },
    }),
  );
}

addToggle.addEventListener('click', () => showAdd(addToggle.getAttribute('aria-expanded') !== 'true'));
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const show = (message) => setError('lots-form-error', message);
  const ok = validate(
    form,
    [
      ['date', (v) => (v && Date.parse(v) <= Date.now() ? null : 'Enter a date that has passed.')],
      ['quantity', checkNumber('Enter a quantity above zero.', false)],
      ['price', checkNumber('Enter a price of zero or more.', true)],
    ],
    show,
  );
  if (!ok) return;
  const data = new FormData(form);
  await change(() =>
    api(`/api/assets/${encodeURIComponent(current)}/lots`, {
      method: 'POST',
      body: JSON.stringify({
        time: new Date(`${data.get('date')}T12:00:00Z`).toISOString(),
        side,
        quantity: numberOf(data.get('quantity')),
        price: numberOf(data.get('price')),
        note: String(data.get('note') ?? '').trim() || null,
      }),
    }),
  );
  form.elements.namedItem('quantity').value = '';
  form.elements.namedItem('price').value = '';
  form.elements.namedItem('note').value = '';
});
dialog.addEventListener('close', () => {
  current = null;
});
