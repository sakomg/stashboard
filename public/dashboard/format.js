import { h } from '/common/ui.js';
import { state } from './state.js';

export const MASK = '•••••';
export const money = (n) => (state.hideAmounts ? `$${MASK}` : usd(n));
export const moneyRound = (n) => (state.hideAmounts ? `$${MASK}` : usdRound(n));
export const units = (n) => (state.hideAmounts ? MASK.slice(0, 3) : quantity(n));
export const usd = (n) =>
  `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const usdRound = (n) =>
  `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
const SUBSCRIPT = '₀₁₂₃₄₅₆₇₈₉';
function tiny(n) {
  const [digits, exponent] = Math.abs(n).toExponential(3).split('e-');
  const zeros = [...String(Number(exponent) - 1)].map((d) => SUBSCRIPT[d]).join('');
  return `${n < 0 ? '−' : ''}0.0${zeros}${digits.replace('.', '').replace(/0+$/, '')}`;
}
const isTiny = (n) => n !== 0 && Math.abs(n) < 0.0001;
function quantity(n) {
  if (isTiny(n)) return tiny(n);
  if (Math.abs(n) >= 1e15) return n.toExponential(2).replace('e+', 'e');
  if (Math.abs(n) >= 1e9) return n.toLocaleString('en-US', { notation: 'compact', maximumSignificantDigits: 4 });
  return n.toLocaleString('en-US', { maximumSignificantDigits: 6 });
}
const priceDigits = (n) =>
  n === 0 || Math.abs(n) >= 1
    ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
    : { minimumSignificantDigits: 4, maximumSignificantDigits: 4 };
export const price = (n) => (n == null ? '—' : `$${isTiny(n) ? tiny(n) : n.toLocaleString('en-US', priceDigits(n))}`);
export const signedRound = (n) => `${Math.round(n) > 0 ? '+' : ''}${usdRound(Math.round(n) || 0)}`;
export const exactTime = (time) =>
  new Date(time).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
export const fixed = (n, digits) =>
  (Number(n.toFixed(digits)) === 0 ? (0).toFixed(digits) : n.toFixed(digits)).replace('-', '−');
export const signedPercent = (v) => {
  const rounded = Math.round(v);
  return rounded === 0 ? '0%' : `${rounded > 0 ? '+' : '−'}${Math.abs(rounded)}%`;
};
export const percent = (n) => `${fixed(n * 100, 1)}%`;
export function wholePercents(shares) {
  const steps = shares.map((share) => share * 1000);
  const parts = steps.map(Math.floor);
  const missing = Math.round(steps.reduce((sum, step) => sum + step, 0)) - parts.reduce((sum, part) => sum + part, 0);
  const order = steps.map((step, i) => [step - parts[i], i]).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order.slice(0, missing)) parts[i] += 1;
  return parts.map((part) => percent(part / 1000));
}
export const dash = () => h('span', { class: 'muted' }, '—');

export function change(n) {
  if (n == null) return h('span', { class: 'num muted' }, '—');
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return h(
    'span',
    { class: `num ${n > 0 ? 'up' : n < 0 ? 'down' : 'muted'}` },
    `${sign}${Math.abs(n * 100).toFixed(Math.abs(n) >= 1 ? 0 : 1)}%`,
  );
}

export function ago(iso) {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 72) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} d ago`;
}

export function inTime(ms) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 90) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 36 ? `${hours} h` : `${Math.round(hours / 24)} days`;
}

export const joinNames = (names) =>
  names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

export const inMinutes = (at) => {
  const minutes = Math.max(1, Math.ceil((at - Date.now()) / 60_000));
  return minutes < 90 ? `${minutes} min` : `${Math.ceil(minutes / 60)} h`;
};
