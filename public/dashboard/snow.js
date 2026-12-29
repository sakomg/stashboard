const SVG = 'http://www.w3.org/2000/svg';
const WINTER = [11, 0, 1];
const LIGHT = (-135 * Math.PI) / 180;
const SHADE = [104, 128, 162];
const ICE = [182, 200, 222];
const LIT = [251, 248, 241];

const TIERS = [
  { count: 3, size: [18, 24], alpha: 0.92, fall: [14, 17], swing: [16, 24], tumble: [5, 7] },
  { count: 6, size: [11, 14], alpha: 0.72, fall: [18, 23], swing: [10, 16], tumble: [6, 9] },
  { count: 7, size: [6, 8], alpha: 0.45, fall: [24, 30], swing: [5, 9], tumble: [8, 11], far: true },
];

const deg = (d) => (d * Math.PI) / 180;
const between = ([low, high]) => low + Math.random() * (high - low);
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const turn = ([x, y], a) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
const points = (ps) => ps.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ');

function tone(normal) {
  const light = (1 + Math.cos(normal - LIGHT)) / 2;
  const rgb = light < 0.5 ? mix(SHADE, ICE, light * 2) : mix(ICE, LIT, (light - 0.5) * 2);
  return `rgb(${rgb.join(' ')})`;
}

const BRANCHES = [
  { at: 20, length: 14, width: 2.8 },
  { at: 31, length: 10.5, width: 2.3 },
  { at: 40, length: 5.5, width: 1.6 },
];
const SIDES = [deg(-60), deg(60)];
const SIX = [0, 1, 2, 3, 4, 5].map((i) => deg(60 * i));

const move = (p, angle, [dx, dy] = [0, 0]) => {
  const [x, y] = turn(p, angle);
  return [x + dx, y + dy];
};

function blade(length, width, start = 0) {
  const side = (s) => [
    [0, -start],
    [s * width, -start - width * 1.2],
    [s * width * 0.72, -length + width * 1.4],
    [0, -length],
  ];
  return [
    { pts: side(-1), normal: Math.PI },
    { pts: side(1), normal: 0 },
  ];
}

const place = (faces, angle, offset) =>
  faces.map((f) => ({ pts: f.pts.map((p) => move(p, angle, offset)), normal: f.normal + angle }));

const arm = () => [
  ...blade(47, 4, 7),
  ...BRANCHES.flatMap((b) => SIDES.flatMap((side) => place(blade(b.length, b.width), side, [0, -b.at]))),
];

const ridge = (from, to, a, angle = 0, offset = [0, 0]) => [from, to].map((r) => move(move([0, -r], angle, offset), a));

function crystal() {
  const faces = SIX.flatMap((a) => place(arm(), a));
  const corner = (i, r) => turn([0, -r], deg(60 * i));
  const core = [0, 1, 2, 3, 4, 5].map((i) => {
    const [a, b] = [corner(i, 11), corner(i + 1, 11)];
    return { pts: [[0, 0], a, b], normal: Math.atan2(a[1] + b[1], a[0] + b[0]) };
  });
  const ridges = SIX.flatMap((a) => [
    { line: ridge(12, 44, a), width: 0.8, alpha: 0.7 },
    ...BRANCHES.flatMap((b) =>
      SIDES.map((side) => ({
        line: ridge(1, b.length - 2.5, a, side, [0, -b.at]),
        width: b.width * 0.2,
        alpha: 0.5,
      })),
    ),
  ]);
  const polygon = (f, fill) => `<polygon points="${points(f.pts)}" fill="${fill}"/>`;
  return `
    <defs>
      <radialGradient id="snow-depth" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="48">
        <stop offset="0" stop-color="rgb(36 58 92)" stop-opacity="0.55"/>
        <stop offset="0.38" stop-color="rgb(36 58 92)" stop-opacity="0.16"/>
        <stop offset="0.75" stop-color="rgb(36 58 92)" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="snow-heart" cx="0.42" cy="0.38" r="0.7">
        <stop offset="0" stop-color="#ffffff"/>
        <stop offset="0.45" stop-color="#e2f2ea"/>
        <stop offset="1" stop-color="#86bfae"/>
      </radialGradient>
    </defs>
    <symbol id="snow-crystal" viewBox="-50 -50 100 100">
      <g stroke="rgb(255 255 255 / 0.1)" stroke-width="0.4" stroke-linejoin="round">
        ${faces.map((f) => polygon(f, tone(f.normal))).join('')}
      </g>
      <g fill="url(#snow-depth)">${faces.map((f) => `<polygon points="${points(f.pts)}"/>`).join('')}</g>
      <g stroke-linecap="round">
        ${ridges
          .map(
            (r) =>
              `<line x1="${r.line[0][0].toFixed(2)}" y1="${r.line[0][1].toFixed(2)}" x2="${r.line[1][0].toFixed(2)}" y2="${r.line[1][1].toFixed(2)}" stroke="rgb(255 255 255 / ${r.alpha})" stroke-width="${r.width}"/>`,
          )
          .join('')}
      </g>
      <g stroke="rgb(255 255 255 / 0.18)" stroke-width="0.4" stroke-linejoin="round">
        ${core.map((f) => polygon(f, tone(f.normal))).join('')}
      </g>
      <polygon points="${points([0, 1, 2, 3, 4, 5].map((i) => corner(i, 4.6)))}" fill="url(#snow-heart)"/>
    </symbol>`;
}

function flake(tier, x) {
  const size = between(tier.size);
  const fall = between(tier.fall);
  const span = document.createElement('span');
  span.className = tier.far ? 'snow-flake far' : 'snow-flake';
  span.style.cssText = [
    `--x: ${x.toFixed(2)}%`,
    `--size: ${size.toFixed(1)}px`,
    `--alpha: ${tier.alpha}`,
    `--fall: ${fall.toFixed(1)}s`,
    `--delay: ${(-Math.random() * fall).toFixed(1)}s`,
    `--drift: ${(Math.random() * 60 - 30).toFixed(0)}px`,
    `--swing: ${between(tier.swing).toFixed(0)}px`,
    `--sway: ${between([3, 6]).toFixed(1)}s`,
    `--tumble: ${between(tier.tumble).toFixed(1)}s`,
  ].join('; ');
  const sway = document.createElement('span');
  const svg = document.createElementNS(SVG, 'svg');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', '#snow-crystal');
  svg.append(use);
  sway.append(svg);
  span.append(sway);
  return span;
}

function snowfall() {
  const layer = document.createElement('div');
  layer.className = 'snow';
  layer.setAttribute('aria-hidden', 'true');
  const defs = document.createElementNS(SVG, 'svg');
  defs.setAttribute('class', 'snow-defs');
  defs.innerHTML = crystal();
  const tiers = TIERS.flatMap((tier) => Array.from({ length: tier.count }, () => tier));
  for (let i = tiers.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [tiers[i], tiers[j]] = [tiers[j], tiers[i]];
  }
  layer.append(defs, ...tiers.map((tier, i) => flake(tier, ((i + 0.1 + Math.random() * 0.8) / tiers.length) * 100)));
  return layer;
}

export const canSnow = () =>
  WINTER.includes(new Date().getMonth()) && !matchMedia('(prefers-reduced-motion: reduce)').matches;

export function renderSnow(on) {
  const layer = document.querySelector('.snow');
  if (!on || !canSnow()) layer?.remove();
  else if (!layer) document.body.prepend(snowfall());
}
