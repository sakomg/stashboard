import { checkFilled, checkLength, validate } from '/common/checks.js';
import { h, icon } from '/common/ui.js';
import { api } from './api.js';
import { setError, submitDialog } from './dialogs.js';
import { showDone } from './feedback.js';
import { ago, dash, exactTime, money } from './format.js';
import { logo } from './logos.js';
import { EXAMPLE, agentGuide, reportUrl } from './project-guide.js';
import { $, state, viewing } from './state.js';

const REFRESH_MS = 60_000;

const STATUS = {
  ok: () => 'Working',
  waiting: () => 'No report yet',
  problem: (row) => row.report.problem,
  silent: (row) => `Silent, last heard ${ago(row.receivedAt)}`,
};

const checkUrl = (value) => {
  const url = value.trim();
  return !url || (/^https?:\/\//i.test(url) && URL.canParse(url))
    ? null
    : 'Enter a link that starts with https://, or leave it empty.';
};

const percentOf = (value) => Number(value.trim().replace(',', '.').replace(/\s*%$/, ''));

const checkShare = (value) =>
  !value.trim() || (percentOf(value) > 0 && percentOf(value) <= 100) ? null : 'Enter a share above 0 and up to 100%.';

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
  h('td', { class: 'num', 'data-label': '24 hours' }, figure(read('day'), signed)),
  h('td', { class: 'num', 'data-label': '30 days' }, figure(read('month'), signed)),
  h('td', { class: 'num', 'data-label': '90 days' }, figure(read('quarter'), signed)),
  h('td', { class: 'num', 'data-label': 'Capital' }, figure(read('capital'), plain)),
];

const projectName = (row) => {
  const parts = [logo('project', row.id, row.name), row.name];
  return row.url
    ? h('a', { class: 'project-name', href: row.url, target: '_blank', rel: 'noopener noreferrer' }, parts)
    : h('span', { class: 'project-name' }, parts);
};

const projectRow = (row) =>
  h(
    'tr',
    {},
    h(
      'td',
      { class: 'left' },
      projectName(row),
      h(
        'div',
        { class: `project-note project-${row.status}` },
        STATUS[row.status](row),
        row.report?.lastTradeAt && [
          ', ',
          h('span', { title: exactTime(row.report.lastTradeAt) }, `last trade ${ago(row.report.lastTradeAt)}`),
        ],
      ),
      h(
        'div',
        { class: 'project-note project-actions' },
        h('button', { class: 'link', type: 'button', onclick: () => openConnect(row) }, 'Connect'),
        h('button', { class: 'link', type: 'button', onclick: () => openProject(row) }, 'Edit'),
        h('button', { class: 'link', type: 'button', onclick: () => openRemoveProject(row) }, 'Remove'),
      ),
    ),
    ...figures((key) => row.report?.[key]),
  );

const addButton = (cls = '') =>
  h('button', { class: `button ${cls}`, type: 'button', onclick: () => openProject() }, icon('plus'), 'Add project');

const introduction = () =>
  h(
    'div',
    { class: 'projects-intro' },
    h('h2', {}, 'Keep track of your bots and services'),
    h(
      'p',
      {},
      'See in one place whether each one works, when it last traded, what it earned and how much capital it uses. A project sends this once a minute:',
    ),
    h('pre', { class: 'code' }, EXAMPLE),
    h('p', {}, 'Add a project to get its address, a token and instructions to paste into your coding agent.'),
    addButton('primary'),
  );

function renderProjects() {
  const { projects } = state;
  if (projects.length === 0) return $('projects').replaceChildren(introduction());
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
    h('div', { class: 'projects-add' }, addButton()),
  );
}

const projectForm = $('project-form');
let editing = null;

function openProject(row = null) {
  editing = row;
  projectForm.reset();
  if (row) {
    projectForm.projectName.value = row.name;
    projectForm.projectUrl.value = row.url ?? '';
    projectForm.projectShare.value = row.share === 1 ? '' : String(Number((row.share * 100).toFixed(4)));
  }
  setError('project-error', null);
  $('project-title').textContent = row ? `Edit ${row.name}` : 'Add project';
  $('project-submit').textContent = row ? 'Save' : 'Add project';
  $('project-dialog').showModal();
}

projectForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const checks = [
    ['projectName', checkFilled('Enter a name for the project.')],
    ['projectName', checkLength(40, 'a name')],
    ['projectUrl', checkUrl],
    ['projectShare', checkShare],
  ];
  if (!validate(projectForm, checks, (message) => setError('project-error', message))) return;
  const row = editing;
  const share = projectForm.projectShare.value;
  const body = JSON.stringify({
    name: projectForm.projectName.value,
    url: projectForm.projectUrl.value,
    share: share.trim() ? percentOf(share) / 100 : 1,
  });
  let added;
  const done = await submitDialog(projectForm, 'project-error', async () => {
    if (row) await api(`/api/projects/${row.id}`, { method: 'PATCH', body });
    else added = await api('/api/projects', { method: 'POST', body });
  });
  if (!done) return;
  loadProjects();
  if (row) showDone('Project saved');
  else openConnect(added);
});

let guide = '';

async function openConnect({ id, name }) {
  guide = '';
  setError('connect-error', null);
  $('connect-title').textContent = `Connect ${name}`;
  $('connect-url').textContent = reportUrl(id);
  $('connect-example').textContent = EXAMPLE;
  $('connect-full').open = false;
  $('connect-guide').textContent = '';
  $('connect-copy').disabled = true;
  $('connect-dialog').showModal();
  try {
    const { token } = await api(`/api/projects/${id}/token`);
    guide = agentGuide({ id, name, token });
    $('connect-guide').textContent = guide;
    $('connect-copy').disabled = false;
  } catch (err) {
    setError('connect-error', err.message);
  }
}

$('connect-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(guide);
    showDone('Instructions copied');
  } catch {
    $('connect-full').open = true;
    getSelection().selectAllChildren($('connect-guide'));
    setError('connect-error', 'The browser did not allow copying. Copy the selected text by hand.');
  }
});

let removing = null;

function openRemoveProject(row) {
  removing = row;
  setError('remove-project-error', null);
  $('remove-project-text').replaceChildren(
    h('b', {}, row.name),
    ' disappears from this page and its reports are no longer accepted. The project itself keeps running.',
  );
  $('remove-project-dialog').showModal();
}

$('remove-project-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const removed = await submitDialog(event.currentTarget, 'remove-project-error', () =>
    api(`/api/projects/${removing.id}`, { method: 'DELETE' }),
  );
  if (!removed) return;
  await loadProjects();
  showDone(`${removing.name} removed`);
});

export async function loadProjects() {
  if (viewing || !state.data) return;
  try {
    state.projects = await api('/api/projects');
  } catch {
    return;
  }
  for (const { id, logo } of state.projects) if (logo) state.logos.set(`project/${id}`, logo);
  renderProjects();
  const troubled = state.projects.filter((p) => p.status === 'problem' || p.status === 'silent').length;
  const count = document.querySelector('[data-count="projects"]');
  count.textContent = troubled ? `${troubled} !` : String(state.projects.length || '');
  count.className = `count ${troubled ? 'warn' : ''}`;
}

setInterval(() => {
  if (state.view === 'projects' && document.visibilityState === 'visible') loadProjects();
}, REFRESH_MS);
