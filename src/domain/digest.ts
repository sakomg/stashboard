const DAY_MS = 24 * 60 * 60_000;
const FROM_HOUR = 9;
const UNTIL_HOUR = 18;
const WORTH_NAMING = 0.01;

export const DIGEST_DAYS = 3;

export interface Moves {
  change: number;
  assets: { key: string; share: number; change: number }[];
}

const dayOf = (time: number): number => Math.floor(time / DAY_MS);

export function digestDue(since: string, now: Date): boolean {
  const hour = now.getUTCHours();
  return hour >= FROM_HOUR && hour < UNTIL_HOUR && dayOf(now.getTime()) - dayOf(Date.parse(since)) >= DIGEST_DAYS;
}

const rounded = (change: number): number => Math.round(change * 1000) / 10;

function signed(change: number): string {
  const n = rounded(change);
  return `${n > 0 ? '+' : '−'}${Math.abs(n).toFixed(1)}%`;
}

export function digestText({ change, assets }: Moves): string {
  const moved = assets
    .filter((a) => a.share >= WORTH_NAMING && rounded(a.change) !== 0)
    .sort((a, b) => b.change - a.change);
  const up = moved.find((a) => a.change > 0);
  const down = moved.findLast((a) => a.change < 0);
  const named = [up, down].flatMap((a) => (a ? [`${a.key} ${signed(a.change)}`] : []));
  const first = rounded(change) === 0 ? 'Portfolio unchanged' : `Portfolio ${signed(change)}`;
  return [`${first} in ${DIGEST_DAYS} days`, named.join(', ')].filter(Boolean).join('\n');
}
