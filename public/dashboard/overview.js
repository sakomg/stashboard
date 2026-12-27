import { h, help, icon } from '/common/ui.js';
import { api } from './api.js';
import { CATEGORY_ORDER, OTHER_COLOR, PALETTE, colorOf } from './colors.js';
import { hideTip, showBanner, showTip } from './feedback.js';
import { change, exactTime, inTime, money, percent, signedRound, usdRound } from './format.js';
import { HELP } from './help.js';
import { chainLogoSpec, chainName, isExchange, kindLogoSpec, logo } from './logos.js';
import { $, apiBase, state } from './state.js';

export const DIMENSIONS = [
  ['category', 'Category', (x) => x.category, null],
  ['asset', 'Asset', (x) => x.asset, (x) => ({ kind: 'token', key: x.asset })],
  ['chain', 'Chain', (x) => chainName(x.chain), (x) => chainLogoSpec(x.chain)],
  ['venue', 'Account', (x) => x.account, (x) => kindLogoSpec(x.kind)],
  ['place', 'Kind', (x) => (isExchange(x.kind) ? 'Exchange' : x.protocol ? 'DeFi' : 'Wallet'), null],
];
const PERIODS = [
  ['7', '7 d'],
  ['30', '30 d'],
  ['90', '90 d'],
  ['', 'All'],
];
const HISTORY_MODES = [
  ['total', 'Total'],
  ['category', 'By category'],
];
const CHART_FONT = "Commissioner, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

export function groups(dimension) {
  const [, , keyOf, logoOf] = DIMENSIONS.find(([id]) => id === dimension);
  const sums = new Map();
  const samples = new Map();
  for (const x of state.data.holdings) {
    const key = keyOf(x);
    sums.set(key, (sums.get(key) ?? 0) + x.value);
    if (!samples.has(key)) samples.set(key, x);
  }
  const sorted = [...sums].sort((a, b) => b[1] - a[1]);
  const net = sorted.reduce((s, [, v]) => s + v, 0);
  const base = net > 0 ? net : sorted.reduce((s, [, v]) => s + Math.max(v, 0), 0);

  const visible = (name, value) => name !== 'Other' && Math.abs(value) / base >= 0.005;
  const owing = sorted.filter(([name, value]) => value < 0 && visible(name, value)).length;
  const shown = [];
  const owed = [];
  let other = 0;
  for (const [name, value] of sorted) {
    if (value < 0 && visible(name, value)) owed.push({ name, value });
    else if (
      value > 0 &&
      visible(name, value) &&
      shown.length + owing < PALETTE.length &&
      colorOf(dimension, name) !== OTHER_COLOR
    ) {
      shown.push({ name, value });
    } else other += value;
  }
  if (Math.abs(other) / base >= 0.0005) (other > 0 ? shown : owed).push({ name: 'Other', value: other });
  owed.sort((a, b) => a.value - b.value);
  const held = shown.reduce((s, r) => s + r.value, 0);
  return [...shown, ...owed].map((r) => ({
    ...r,
    share: r.value / base,
    slice: r.value > 0 ? r.value / held : 0,
    color: colorOf(dimension, r.name),
    logo: logoOf && r.name !== 'Other' && samples.has(r.name) ? logoOf(samples.get(r.name)) : null,
  }));
}

const swatchStyle = (r) =>
  r.value < 0 ? { background: 'none', boxShadow: `inset 0 0 0 2px ${r.color}` } : { background: r.color };

export function totals() {
  let held = 0;
  let borrowed = 0;
  for (const { value } of state.data.holdings) {
    if (value > 0) held += value;
    else borrowed -= value;
  }
  return { netWorth: state.data.netWorth, held, borrowed };
}

export function segmented(id, options, current, choose) {
  $(id).replaceChildren(
    ...options.map(([value, label]) =>
      h('button', { type: 'button', 'aria-pressed': String(current === value), onclick: () => choose(value) }, label),
    ),
  );
}

export function renderAllocation() {
  segmented('dimension', DIMENSIONS, state.dimension, (id) => {
    state.dimension = id;
    renderAllocation();
  });

  const rows = groups(state.dimension);
  const strip = $('strip');
  const legend = $('legend');
  const focus = (index) => {
    for (const list of [strip, legend]) {
      list.classList.toggle('focus', index !== null);
      [...list.children].forEach((el, i) => el.classList.toggle('on', i === index));
    }
  };

  strip.replaceChildren(
    ...rows
      .filter((r) => r.slice > 0)
      .map((r, i) =>
        h('span', {
          style: { flex: `${r.slice} 1 0`, background: r.color },
          onmousemove: (e) => {
            focus(i);
            showTip(e, r.name, `${money(r.value)}, ${percent(r.share)}`);
          },
          onmouseleave: () => {
            focus(null);
            hideTip();
          },
        }),
      ),
  );
  strip.setAttribute('aria-label', `Allocation: ${rows.map((r) => `${r.name} ${percent(r.share)}`).join(', ')}`);

  legend.replaceChildren(
    ...rows.map((r, i) =>
      h(
        'li',
        { onmouseenter: () => focus(i), onmouseleave: () => focus(null) },
        h('span', { class: 'swatch', style: swatchStyle(r) }),
        h('span', { class: 'name' }, r.logo && logo(r.logo.kind, r.logo.key, r.name), h('span', {}, r.name)),
        h('span', { class: 'num' }, money(r.value)),
        h('span', { class: 'num share' }, percent(r.share)),
      ),
    ),
  );

  const top = state.data.assets.filter((a) => a.value > 0).slice(0, 5);
  $('largest').replaceChildren(
    h('h3', {}, 'Largest positions'),
    h(
      'ol',
      {},
      ...top.map((a) =>
        h(
          'li',
          {},
          h('span', { class: 'name' }, logo('token', a.key), h('span', {}, a.key)),
          h('span', { class: 'num day' }, change(a.change1d)),
          h('span', { class: 'num' }, money(a.value)),
          h('span', { class: 'num share' }, percent(a.share)),
        ),
      ),
    ),
  );
}

let chart;
let points = [];
let marks = [];

export async function renderHistory() {
  segmented('period', PERIODS, state.period, (id) => {
    state.period = id;
    renderHistory().catch(showBanner);
  });

  const { period } = state;
  const answer = await api(`${apiBase}/history${period ? `?days=${period}` : ''}`);
  if (period !== state.period) return;
  ({ points, marks } = answer);
  const enough = points.length >= 2;
  $('history').hidden = !enough;
  $('marks').hidden = !enough;
  $('history-mode').hidden = !enough;
  $('history-empty').hidden = enough;
  renderFlows(answer.period);
  if (!enough) {
    const { updatedAt, collectEveryMinutes } = state.data;
    const due = updatedAt ? Date.parse(updatedAt) + collectEveryMinutes * 60_000 - Date.now() : null;
    $('history-empty').replaceChildren(
      h('span', { class: 'ghost-line', 'aria-hidden': 'true' }),
      h(
        'span',
        {},
        h('b', {}, 'History starts with the next update'),
        due === null ? '.' : due > 60_000 ? `, in about ${inTime(due)}.` : ', any minute now.',
      ),
    );
    return;
  }
  await document.fonts.load(`12px ${CHART_FONT}`).catch(() => null);
  drawHistory();
}

function renderFlows(sums) {
  const box = $('flows');
  box.hidden = !sums || state.hideAmounts;
  if (box.hidden) return;
  const about = sums.approximate && Math.round(sums.moved) !== 0 ? '≈ ' : '';
  const item = (label, info, amount) =>
    h('div', {}, h('dt', {}, label, info && help(info)), h('dd', { class: 'num' }, amount));
  box.replaceChildren(
    ...[
      item('Market', HELP.marketChange, signedRound(sums.market)),
      item('Deposits and withdrawals', HELP.moved, `${about}${signedRound(sums.moved)}`),
      Math.round(sums.added) !== 0 && item('Accounts added', null, signedRound(sums.added)),
    ].filter(Boolean),
  );
}

const MARK_GAP = 24;
const MARK_RAIL = 40;
const LEGEND_ROW = 24;

let legendHeight = 0;

function measureLegend(names) {
  const pen = document.createElement('canvas').getContext('2d');
  pen.font = `12px ${CHART_FONT}`;
  const room = $('history').clientWidth;
  let rows = 1;
  let used = 0;
  for (const name of names) {
    const width = pen.measureText(name).width + 32;
    if (used > 0 && used + width > room) {
      rows += 1;
      used = 0;
    }
    used += width;
  }
  return rows * LEGEND_ROW + 6;
}

const heightOf = (mark, split) => {
  if (!split) return mark.total;
  const point = points.find((p) => p.time === mark.time);
  return Object.values(point?.categories ?? {}).reduce((sum, v) => sum + Math.max(v, 0), 0);
};
const markAmount = (m) => `${m.approximate ? '≈ ' : ''}${money(Math.abs(m.amount))}`;
const markText = (m) => `${m.amount > 0 ? 'Deposited' : 'Withdrawn'} ${markAmount(m)}`;

function markSeries(token, split) {
  return ['Deposited', 'Withdrawn'].flatMap((name, i) => {
    const list = marks.filter((m) => m.amount > 0 === (i === 0));
    if (list.length === 0) return [];
    return {
      name,
      type: 'scatter',
      symbol: 'circle',
      symbolSize: 9,
      z: 5,
      itemStyle: { color: token('--ink'), borderColor: token('--bone'), borderWidth: 2 },
      emphasis: { disabled: true },
      tooltip: { valueFormatter: (_, index) => markAmount(list[index]) },
      data: list.map((m) => [m.time, heightOf(m, split)]),
    };
  });
}

function placeMarks() {
  const box = $('marks');
  if (!chart || marks.length === 0) return box.replaceChildren();
  const split = state.historyMode === 'category';
  const top = legendHeight;
  const groups = [];
  for (const mark of marks) {
    const [x, y] = chart.convertToPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [
      Date.parse(mark.time),
      heightOf(mark, split),
    ]);
    const last = groups.at(-1);
    if (last && x - last.x < MARK_GAP) last.list.push({ mark, x, y });
    else groups.push({ x, list: [{ mark, x, y }] });
  }
  box.replaceChildren(
    ...groups.map(({ list }) => {
      const x = (list[0].x + list.at(-1).x) / 2;
      const ins = list.some(({ mark }) => mark.amount > 0);
      const outs = list.some(({ mark }) => mark.amount < 0);
      const name = ins && outs ? 'arrow-right-left' : ins ? 'arrow-down-left' : 'arrow-up-right';
      const lines = list.map(({ mark }) => [exactTime(mark.time), markText(mark)]);
      const show = (e) => {
        const at = e.currentTarget.getBoundingClientRect();
        const text = lines.length === 1 ? lines[0][1] : lines.map(([time, what]) => h('div', {}, `${time}: ${what}`));
        showTip({ clientX: at.right - 8, clientY: at.bottom - 12 }, lines.length === 1 ? lines[0][0] : null, text);
      };
      return h(
        'li',
        {},
        ...list.map((m) =>
          h('i', { style: { left: `${m.x}px`, top: `${top + 22}px`, height: `${Math.max(0, m.y - top - 27)}px` } }),
        ),
        h(
          'button',
          {
            type: 'button',
            style: { left: `${x}px`, top: `${top}px` },
            'aria-label': lines.map((line) => line.join(': ')).join(', '),
            onmouseenter: show,
            onmouseleave: hideTip,
            onfocus: show,
            onblur: hideTip,
            onclick: show,
          },
          icon(name),
        ),
      );
    }),
  );
}

function categorySeries(token) {
  const peak = Math.max(...points.map((p) => p.total), 0);
  const present = new Set(
    points
      .flatMap((p) => Object.keys(p.categories))
      .filter((name) => points.some((p) => (p.categories[name] ?? 0) >= peak * 0.001)),
  );
  const names = [
    ...CATEGORY_ORDER.filter((n) => present.has(n)),
    ...[...present].filter((n) => !CATEGORY_ORDER.includes(n)),
  ];
  return names.map((name) => ({
    name,
    type: 'line',
    stack: 'total',
    showSymbol: false,
    lineStyle: { width: 2, color: token('--ink') },
    areaStyle: { opacity: 1, color: colorOf('category', name) },
    itemStyle: { color: colorOf('category', name) },
    emphasis: { disabled: true },
    data: points.map((p) => [p.time, Math.max(p.categories[name] ?? 0, 0)]),
  }));
}

const totalSeries = (token) => [
  {
    name: 'Net worth',
    type: 'line',
    showSymbol: false,
    lineStyle: { width: 2, color: token('--amber') },
    areaStyle: {
      color: {
        type: 'linear',
        x: 0,
        y: 0,
        x2: 0,
        y2: 1,
        colorStops: [
          { offset: 0, color: `${token('--amber')}2e` },
          { offset: 1, color: `${token('--amber')}00` },
        ],
      },
    },
    itemStyle: { color: token('--amber') },
    emphasis: { disabled: true },
    data: points.map((p) => [p.time, p.total]),
  },
];

function drawHistory() {
  segmented('history-mode', HISTORY_MODES, state.historyMode, (id) => {
    state.historyMode = id;
    drawHistory();
  });
  if (!chart) $('history').replaceChildren();

  const css = getComputedStyle(document.documentElement);
  const token = (name) => css.getPropertyValue(name).trim();
  const split = state.historyMode === 'category';
  const lines = split ? categorySeries(token) : totalSeries(token);
  legendHeight = split ? measureLegend(lines.map((s) => s.name)) : 0;
  const label = { color: token('--slate'), fontFamily: CHART_FONT, fontSize: 12 };

  chart ??= echarts.init($('history'), null, { renderer: 'svg' });
  chart.setOption(
    {
      animation: false,
      textStyle: { fontFamily: CHART_FONT, color: token('--slate') },
      grid: {
        left: 10,
        right: 8,
        top: legendHeight + (marks.length > 0 ? MARK_RAIL : 16),
        bottom: 0,
        containLabel: true,
      },
      legend: {
        show: split,
        data: lines.map((s) => s.name),
        top: 0,
        left: 0,
        icon: 'circle',
        itemWidth: 8,
        itemHeight: 8,
        itemGap: 16,
        textStyle: label,
      },
      tooltip: {
        trigger: 'axis',
        backgroundColor: token('--raised'),
        borderColor: token('--line'),
        borderRadius: 10,
        padding: [10, 14],
        textStyle: { color: token('--bone'), fontFamily: CHART_FONT, fontSize: 13 },
        valueFormatter: (v) => money(v),
        axisPointer: { lineStyle: { color: token('--dim') } },
      },
      xAxis: {
        type: 'time',
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { ...label, hideOverlap: true },
        axisPointer: { label: { formatter: ({ value }) => exactTime(value) } },
        splitLine: { show: false },
      },
      yAxis: {
        type: 'value',
        scale: !split,
        splitNumber: 4,
        axisLabel: { ...label, formatter: (v) => (state.hideAmounts ? '' : usdRound(v)) },
        splitLine: { lineStyle: { color: token('--line') } },
      },
      series: [...lines, ...markSeries(token, split)],
    },
    true,
  );
  resizeHistory();
}

export function resizeHistory() {
  chart?.resize();
  placeMarks();
}

window.addEventListener('resize', () => (chart && state.historyMode === 'category' ? drawHistory() : resizeHistory()));
