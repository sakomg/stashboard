import type { LotFetch, LotKind, LotRecord, LotStream, PageBudget } from '../domain/basis.ts';
import { errorText } from '../lib/errors.ts';
import { tonGet } from './ton.ts';

interface AccountAddress {
  address?: string;
}

interface JettonPreview {
  address: string;
  symbol: string;
  decimals: number;
  verification?: string;
}

interface Action {
  type: string;
  status?: string;
  TonTransfer?: { sender?: AccountAddress; recipient?: AccountAddress; amount: number };
  JettonTransfer?: { sender?: AccountAddress; recipient?: AccountAddress; amount: string; jetton: JettonPreview };
  JettonSwap?: {
    amount_in?: string;
    amount_out?: string;
    ton_in?: number;
    ton_out?: number;
    jetton_master_in?: JettonPreview;
    jetton_master_out?: JettonPreview;
  };
}

interface TonEvent {
  event_id: string;
  account: AccountAddress;
  timestamp: number;
  actions: Action[];
  is_scam?: boolean;
  in_progress?: boolean;
  lt: number;
}

interface EventsPage {
  events: TonEvent[];
  next_from?: number;
}

interface TonCursor {
  before: number | null;
  newest: number | null;
  backfilled: boolean;
}

const NATIVE = 'ton';
const NATIVE_SYMBOL = 'GRAM';
const STABLE = new Set(['USDT', 'USD₮', 'JUSDT', 'USDC', 'JUSDC']);
const CHART_POINTS = 200;

interface Leg {
  token: string;
  symbol: string;
  side: 'in' | 'out';
  quantity: number;
}

const jettonLeg = (j: JettonPreview | undefined, amount: string | undefined, side: 'in' | 'out'): Leg | null =>
  j && amount && j.verification === 'whitelist'
    ? { token: j.address, symbol: j.symbol, side, quantity: Number(amount) / 10 ** j.decimals }
    : null;

const tonLeg = (nano: number | undefined, side: 'in' | 'out'): Leg | null =>
  nano ? { token: NATIVE, symbol: NATIVE_SYMBOL, side, quantity: nano / 1e9 } : null;

function sideOf(me: string, sender?: AccountAddress, recipient?: AccountAddress): 'in' | 'out' | null {
  const sent = sender?.address === me;
  const received = recipient?.address === me;
  return sent === received ? null : received ? 'in' : 'out';
}

function legsOf(action: Action, me: string): { kind: LotKind; legs: Leg[] } | null {
  if (action.status && action.status !== 'ok') return null;
  if (action.TonTransfer) {
    const t = action.TonTransfer;
    const side = sideOf(me, t.sender, t.recipient);
    const leg = side && tonLeg(t.amount, side);
    return leg ? { kind: 'transfer', legs: [leg] } : null;
  }
  if (action.JettonTransfer) {
    const t = action.JettonTransfer;
    const side = sideOf(me, t.sender, t.recipient);
    const leg = side && jettonLeg(t.jetton, t.amount, side);
    return leg ? { kind: 'transfer', legs: [leg] } : null;
  }
  if (action.JettonSwap) {
    const s = action.JettonSwap;
    const legs = [
      tonLeg(s.ton_in, 'out') ?? jettonLeg(s.jetton_master_in, s.amount_in, 'out'),
      tonLeg(s.ton_out, 'in') ?? jettonLeg(s.jetton_master_out, s.amount_out, 'in'),
    ].filter((l): l is Leg => l !== null);
    return legs.length > 0 ? { kind: 'trade', legs } : null;
  }
  return null;
}

export function eventLegs(page: EventsPage): { lot: Omit<LotRecord, 'price'>; token: string; at: number }[] {
  const out: { lot: Omit<LotRecord, 'price'>; token: string; at: number }[] = [];
  for (const event of page.events) {
    if (event.is_scam || event.in_progress) continue;
    const me = event.account.address ?? '';
    for (const [a, action] of event.actions.entries()) {
      const found = legsOf(action, me);
      if (!found) continue;
      for (const [i, leg] of found.legs.entries()) {
        if (!(leg.quantity > 0)) continue;
        const counter = found.legs.find((l) => l !== leg)?.symbol ?? null;
        out.push({
          token: leg.token,
          at: event.timestamp * 1000,
          lot: {
            externalId: `${event.event_id}:${a}:${i}`,
            kind: found.kind,
            symbol: leg.symbol,
            side: leg.side,
            quantity: leg.quantity,
            counter,
            time: new Date(event.timestamp * 1000).toISOString(),
          },
        });
      }
    }
  }
  return out;
}

export function nearestPrice(points: [number, number][], at: number): number | null {
  let best: [number, number] | null = null;
  for (const point of points) {
    if (!best || Math.abs(point[0] * 1000 - at) < Math.abs(best[0] * 1000 - at)) best = point;
  }
  return best && best[1] > 0 ? best[1] : null;
}

const readCursor = (cursor: unknown): TonCursor => ({
  before: null,
  newest: null,
  backfilled: false,
  ...(cursor && typeof cursor === 'object' ? (cursor as Partial<TonCursor>) : {}),
});

export function tonEvents(apiKey: string, address: string): LotStream {
  return {
    source: 'ton',
    async fetch(raw: unknown, budget: PageBudget, onWait?: (note: string) => void): Promise<LotFetch> {
      const cursor = readCursor(raw);
      const legs: ReturnType<typeof eventLegs> = [];
      const warnings: string[] = [];
      let newest = cursor.newest;
      let pending: number | null = null;
      let before = cursor.backfilled ? null : cursor.before;
      let more = true;
      let error: string | undefined;
      while (more && budget.pages > 0) {
        budget.pages--;
        const query = `limit=100&subject_only=true${before ? `&before_lt=${before}` : ''}`;
        let page: EventsPage;
        try {
          page = await tonGet<EventsPage>(`/accounts/${address}/events?${query}`, apiKey, onWait);
        } catch (err) {
          error = errorText(err);
          break;
        }
        const fresh = cursor.backfilled ? page.events.filter((e) => e.lt > (cursor.newest ?? 0)) : page.events;
        for (const e of fresh) {
          if (!newest || e.lt > newest) newest = e.lt;
          if (e.in_progress && (pending === null || e.lt < pending)) pending = e.lt;
        }
        legs.push(...eventLegs({ events: fresh }));
        before = page.next_from || null;
        more = before !== null && page.events.length > 0 && fresh.length === page.events.length;
      }
      if (pending !== null && newest !== null && newest >= pending) newest = pending - 1;

      const charts = new Map<string, [number, number][]>();
      for (const token of new Set(legs.map((l) => l.token))) {
        const times = legs.filter((l) => l.token === token).map((l) => l.at);
        const symbol = legs.find((l) => l.token === token)!.lot.symbol.toUpperCase();
        if (STABLE.has(symbol)) continue;
        const start = Math.floor(Math.min(...times) / 1000) - 86_400;
        const end = Math.min(Math.ceil(Math.max(...times) / 1000) + 86_400, Math.floor(Date.now() / 1000));
        try {
          const chart = await tonGet<{ points?: [number, number][] }>(
            `/rates/chart?token=${encodeURIComponent(token)}&currency=usd&start_date=${start}&end_date=${end}&points_count=${CHART_POINTS}`,
            apiKey,
            onWait,
          );
          charts.set(token, chart.points ?? []);
        } catch (err) {
          warnings.push(`No price history for ${symbol}: ${errorText(err)}`);
        }
      }
      const lots: LotRecord[] = legs.map(({ lot, token, at }) => ({
        ...lot,
        price: STABLE.has(lot.symbol.toUpperCase()) ? 1 : nearestPrice(charts.get(token) ?? [], at),
      }));

      const backfilling = !cursor.backfilled;
      const unfinished = more || error !== undefined;
      return {
        lots,
        cursor: backfilling
          ? unfinished
            ? { before, newest, backfilled: false }
            : { before: null, newest, backfilled: true }
          : unfinished
            ? cursor
            : { ...cursor, newest },
        warnings:
          unfinished && !error
            ? ['Not every transaction fit into this sync. The next sync carries on', ...warnings]
            : warnings,
        backfilled: !backfilling || !unfinished,
        ...(error && { error }),
      };
    },
  };
}
