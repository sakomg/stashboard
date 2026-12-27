import { h } from '/common/ui.js';
import { api } from './api.js';
import { ago, dash, exactTime, money } from './format.js';
import { logo } from './logos.js';
import { $, state } from './state.js';

const REFRESH_MS = 60_000;

const STATUS = {
  ok: () => 'Working',
  waiting: () => 'No report yet',
  problem: (row) => row.report.problem,
  silent: (row) => `Silent, last heard ${ago(row.receivedAt)}`,
};

const signed = (n) => {
  const sign = n > 0 ? '+' : '';
  return h('span', { class: n > 0 ? 'up' : n < 0 ? 'down' : 'muted' }, `${sign}${money(n)}`);
};
const plain = (n) => h('span', {}, money(n));

function figure(split, show) {
  const own = split?.own ?? split?.total ?? null;
  if (own === null) return dash();
  const shared = split.own !== null && split.total !== null && Math.abs(split.total - split.own) >= 0.01;
  return h('div', {}, show(own), shared && h('div', { class: 'project-note' }, `of ${money(split.total)}`));
}

function sum(rows, key) {
  const splits = rows.map((row) => row.report?.[key]).filter((s) => s && (s.own ?? s.total) !== null);
  if (splits.length === 0) return null;
  return {
    own: splits.reduce((n, s) => n + (s.own ?? s.total), 0),
    total: splits.reduce((n, s) => n + (s.total ?? s.own), 0),
  };
}

const figures = (read) => [
  h('td', { class: 'num' }, figure(read('day'), signed)),
  h('td', { class: 'num' }, figure(read('month'), signed)),
  h('td', { class: 'num' }, figure(read('quarter'), signed)),
  h('td', { class: 'num' }, figure(read('capital'), plain)),
];

const projectRow = (row) =>
  h(
    'tr',
    {},
    h(
      'td',
      { class: 'left' },
      h('a', { href: row.url, target: '_blank', rel: 'noopener' }, logo('project', row.id, row.name), row.name),
      h(
        'div',
        { class: `project-note project-${row.status}` },
        STATUS[row.status](row),
        row.report?.lastTradeAt && [
          ', ',
          h('span', { title: exactTime(row.report.lastTradeAt) }, `last trade ${ago(row.report.lastTradeAt)}`),
        ],
      ),
    ),
    ...figures((key) => row.report?.[key]),
  );

function renderProjects() {
  const { projects } = state;
  $('projects').replaceChildren(
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        { class: 'projects-table' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', { scope: 'col', class: 'left' }, 'Project'),
            h('th', { scope: 'col' }, '24 hours'),
            h('th', { scope: 'col' }, '30 days'),
            h('th', { scope: 'col' }, '90 days'),
            h('th', { scope: 'col' }, 'Capital'),
          ),
        ),
        h('tbody', {}, ...projects.map(projectRow)),
        projects.length > 1 &&
          h(
            'tfoot',
            {},
            h('tr', {}, h('th', { scope: 'row', class: 'left' }, 'Together'), ...figures((key) => sum(projects, key))),
          ),
      ),
    ),
    h(
      'p',
      { class: 'muted' },
      'The large figures are your own share. “Of” is the whole project, partners and clients included. Profit is realized only.',
    ),
  );
}

export async function loadProjects() {
  if (!state.data?.projects) return;
  try {
    state.projects = await api('/api/projects');
  } catch {
    return;
  }
  for (const { id, logo } of state.projects) if (logo) state.logos.set(`project/${id}`, logo);
  renderProjects();
  const troubled = state.projects.filter((p) => p.status === 'problem' || p.status === 'silent').length;
  const count = document.querySelector('[data-count="projects"]');
  count.textContent = troubled ? `${troubled} !` : String(state.projects.length);
  count.className = `count ${troubled ? 'warn' : ''}`;
}

setInterval(() => {
  if (state.view === 'projects' && document.visibilityState === 'visible') loadProjects();
}, REFRESH_MS);
