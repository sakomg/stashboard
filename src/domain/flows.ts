const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const RETURN_MS = DAY_MS;
const UNRECORDED_RETURN_MS = 7 * DAY_MS;
const RECORD_LAG_MS = DAY_MS;
const RECORD_TOLERANCE = 0.1;
const MIN_USD = 1;
const MIN_PORTION = 0.005;
const MIN_TURNOVER = 0.05;
const LEFTOVER = 0.1;
const MIN_COVERAGE = 0.5;

export interface Position {
  symbol: string;
  quantity: number;
  price: number | null;
  value: number;
  earning: boolean;
}

export interface Snapshot {
  time: number;
  accounts: Map<number, Position[]>;
}

interface Transfer {
  account: number;
  time: number;
  symbol: string;
  quantity: number;
  price: number | null;
}

export interface Records {
  transfers: Transfer[];
  readUntil: Map<number, number>;
  decisive: Set<number>;
}

interface Step {
  time: number;
  total: number;
  moved: number;
  added: number;
  recorded: boolean;
  mark: number;
}

interface Flow {
  held: number;
  earning: number;
  turnover: number;
}

interface Draft {
  time: number;
  total: number;
  gross: number;
  added: number;
  flows: Map<number, Flow>;
  records: Map<number, number>;
  matched: number;
}

const valueOf = (positions: Position[]): number => positions.reduce((sum, p) => sum + p.value, 0);

function unitsOf(positions: Position[]): Map<string, { units: number; price: number | null; earning: boolean }> {
  const units = new Map<string, { units: number; price: number | null; earning: boolean }>();
  for (const p of positions) {
    const price = p.price || (p.value !== 0 && p.quantity !== 0 ? Math.abs(p.value / p.quantity) : null);
    units.set(`${p.earning ? 1 : 0}:${p.symbol}`, {
      units: price ? p.value / price : p.quantity,
      price,
      earning: p.earning,
    });
  }
  return units;
}

function flowBetween(before: Position[], after: Position[]): Flow {
  const then = unitsOf(before);
  const now = unitsOf(after);
  const flow: Flow = { held: 0, earning: 0, turnover: 0 };
  for (const key of new Set([...then.keys(), ...now.keys()])) {
    const [a, b] = [then.get(key), now.get(key)];
    const amount = ((b?.units ?? 0) - (a?.units ?? 0)) * (b?.price ?? a?.price ?? 0);
    flow[(b ?? a)!.earning ? 'earning' : 'held'] += amount;
    flow.turnover += Math.abs(amount);
  }
  return flow;
}

function draftSteps(snapshots: Snapshot[], transfers: Transfer[]): Draft[] {
  const waiting = [...transfers].sort((a, b) => a.time - b.time);
  const prices = new Map<string, number>();
  let next = 0;
  let before = new Map<number, Position[]>();
  return snapshots.map(({ time, accounts }) => {
    const draft: Draft = { time, total: 0, gross: 0, added: 0, flows: new Map(), records: new Map(), matched: 0 };
    for (const [id, positions] of accounts) {
      const value = valueOf(positions);
      const earlier = before.get(id);
      draft.total += value;
      for (const p of positions) {
        draft.gross += Math.max(0, p.value);
        if (p.price) prices.set(p.symbol, p.price);
      }
      if (!earlier) draft.added += value;
      else if (earlier !== positions) draft.flows.set(id, flowBetween(earlier, positions));
    }
    for (; next < waiting.length && waiting[next]!.time <= time; next++) {
      const t = waiting[next]!;
      if (!before.has(t.account)) continue;
      const amount = t.quantity * (prices.get(t.symbol) ?? t.price ?? 0);
      draft.records.set(t.account, (draft.records.get(t.account) ?? 0) + amount);
    }
    before = accounts;
    return draft;
  });
}

function matchRecords(drafts: Draft[], decisive: Set<number>): void {
  const taken = new Set<string>();
  drafts.forEach((draft, i) => {
    for (const [account, amount] of draft.records) {
      if (Math.abs(amount) < MIN_USD) continue;
      const fits = (index: number): boolean => {
        const flow = drafts[index]?.flows.get(account);
        return (
          flow !== undefined &&
          !taken.has(`${index}:${account}`) &&
          Math.abs(flow.held + flow.earning - amount) <= RECORD_TOLERANCE * Math.abs(amount)
        );
      };
      const nearby = [i];
      for (let j = i - 1; j > 0 && draft.time - drafts[j]!.time <= RECORD_LAG_MS; j--) nearby.push(j);
      nearby.push(i + 1);
      const match = nearby.find(fits);
      if (match === undefined && !decisive.has(account)) continue;
      const index = match ?? i;
      const target = drafts[index]!;
      taken.add(`${index}:${account}`);
      target.matched += amount;
      if (decisive.has(account)) {
        target.flows.set(account, { held: amount, earning: 0, turnover: Math.abs(amount) });
      }
    }
  });
}

function movedIn(draft: Draft): { moved: number; recorded: boolean } {
  let held = 0;
  let earning = 0;
  let turnover = 0;
  for (const flow of draft.flows.values()) {
    held += flow.held;
    earning += flow.earning;
    turnover += flow.turnover;
  }
  const moved = held * earning < 0 ? Math.sign(held) * Math.max(0, Math.abs(held) - Math.abs(earning)) : held;
  const size = Math.abs(moved);
  const recorded = draft.matched !== 0 && Math.abs(moved - draft.matched) <= RECORD_TOLERANCE * size;
  const least = recorded ? MIN_USD : Math.max(MIN_USD, MIN_PORTION * draft.gross, MIN_TURNOVER * turnover);
  return size < least ? { moved: 0, recorded: false } : { moved, recorded };
}

export function moneySteps(snapshots: Snapshot[], { transfers, readUntil, decisive }: Records): Step[] {
  const drafts = draftSteps(snapshots, transfers);
  matchRecords(drafts, decisive);
  const open: { step: Step; left: number; unrecorded: boolean }[] = [];
  const steps = drafts.map((draft): Step => {
    const { moved, recorded } = movedIn(draft);
    const step: Step = { time: draft.time, total: draft.total, moved, added: draft.added, recorded, mark: 0 };
    if (moved === 0) return step;
    const unrecorded =
      !recorded &&
      [...draft.flows].every(
        ([id, f]) => Math.abs(f.held + f.earning) < MIN_USD || (readUntil.get(id) ?? 0) >= draft.time,
      );
    let left = moved;
    for (const earlier of [...open].reverse()) {
      const age = step.time - earlier.step.time;
      if (earlier.left * left >= 0) continue;
      if (age > (unrecorded && earlier.unrecorded ? UNRECORDED_RETURN_MS : RETURN_MS)) continue;
      const returned = Math.min(Math.abs(left), Math.abs(earlier.left));
      earlier.left += Math.sign(left) * returned;
      left -= Math.sign(left) * returned;
    }
    open.push({ step, left, unrecorded });
    return step;
  });
  const grossAt = new Map(drafts.map((d) => [d.time, d.gross]));
  for (const { step, left } of open) {
    const size = Math.abs(left);
    const gross = Math.max(grossAt.get(step.time) ?? 0, Math.abs(step.moved));
    if (size >= Math.max(MIN_USD, MIN_PORTION * gross, LEFTOVER * Math.abs(step.moved))) step.mark = left;
  }
  return steps;
}

export interface Period {
  market: number;
  moved: number;
  added: number;
  approximate: boolean;
  change: number | null;
}

export function baseIndex(steps: Pick<Step, 'time'>[], since: number): number {
  return steps.findLastIndex((s) => s.time <= since);
}

export function periodSince(steps: Step[], base: number): Period | null {
  const [first, last] = [steps[base], steps.at(-1)];
  if (!first || !last || first === last) return null;
  const span = last.time - first.time;
  let moved = 0;
  let added = 0;
  let capital = first.total;
  let approximate = false;
  for (const step of steps.slice(base + 1)) {
    moved += step.moved;
    added += step.added;
    if (span > 0) capital += ((step.moved + step.added) * (last.time - step.time)) / span;
    if (step.moved !== 0 && !step.recorded) approximate = true;
  }
  const market = last.total - first.total - moved - added;
  const change = capital > 0 && market >= -capital ? market / capital : null;
  return { market, moved, added, approximate, change };
}

export function covers(then: Snapshot, now: Snapshot): boolean {
  let covered = 0;
  let total = 0;
  for (const [id, positions] of now.accounts) {
    const value = Math.abs(valueOf(positions));
    total += value;
    if (then.accounts.has(id)) covered += value;
  }
  return total === 0 || covered / total >= MIN_COVERAGE;
}

export interface Mark {
  time: number;
  total: number;
  amount: number;
  approximate: boolean;
}

export function marksOf(steps: Step[], apartMs: number): Mark[] {
  const marks: Mark[] = [];
  for (const { time, total, mark, recorded } of steps) {
    if (mark === 0) continue;
    const last = marks.at(-1);
    if (last && last.amount * mark > 0 && time - last.time <= apartMs) {
      Object.assign(last, { time, total, amount: last.amount + mark, approximate: last.approximate || !recorded });
    } else marks.push({ time, total, amount: mark, approximate: !recorded });
  }
  return marks;
}
