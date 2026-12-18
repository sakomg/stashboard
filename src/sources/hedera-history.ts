import type { LotFetch, LotKind, LotRecord, LotStream, PageBudget } from '../domain/basis.ts';
import { errorText } from '../lib/errors.ts';
import { getJson } from '../lib/http.ts';
import { HBAR, MIRROR, SAUCERSWAP, TINYBARS, vettedTokens, type Vetted } from './hedera.ts';

const WHBAR = '0.0.1456986';
const STABLE = new Set(['USDC', 'USDT']);
const DAY_S = 86_400;
const NEAR_MS = 2 * DAY_S * 1000;
const DUST_TINYBARS = 10_000;

interface Transfer {
  account: string;
  amount: number;
}

interface TokenTransfer extends Transfer {
  token_id: string;
}

export interface MirrorTransaction {
  transaction_id: string;
  consensus_timestamp: string;
  result: string;
  charged_tx_fee?: number;
  transfers?: Transfer[] | null;
  token_transfers?: TokenTransfer[] | null;
  staking_reward_transfers?: Transfer[] | null;
}

interface TransactionsPage {
  transactions: MirrorTransaction[];
  links?: { next: string | null };
}

interface HederaCursor {
  next: string | null;
  newest: string | null;
  backfilled: boolean;
}

interface Leg {
  token: string;
  symbol: string;
  side: 'in' | 'out';
  quantity: number;
}

interface HederaLeg {
  lot: Omit<LotRecord, 'price'>;
  token: string;
  at: number;
}

const mine = (items: Transfer[] | null | undefined, me: string): number =>
  (items ?? []).filter((t) => t.account === me).reduce((s, t) => s + t.amount, 0);

export function transactionLegs(
  transactions: MirrorTransaction[],
  me: string,
  tokens: Map<string, Vetted>,
): HederaLeg[] {
  const groups = new Map<string, MirrorTransaction[]>();
  for (const tx of transactions) {
    if (tx.result !== 'SUCCESS') continue;
    groups.set(tx.transaction_id, [...(groups.get(tx.transaction_id) ?? []), tx]);
  }
  const out: HederaLeg[] = [];
  for (const group of groups.values()) {
    const stamp = group.map((t) => t.consensus_timestamp).sort()[0]!;
    const at = Math.floor(Number(stamp) * 1000);
    const time = new Date(at).toISOString();
    const reward = group.reduce((s, t) => s + mine(t.staking_reward_transfers, me), 0);
    const fee = group.reduce((s, t) => s + (t.charged_tx_fee ?? 0), 0);
    let hbar = group.reduce((s, t) => s + mine(t.transfers, me), 0) - reward;
    if (hbar < 0) hbar = Math.min(0, hbar + fee);

    const legs: Leg[] = [];
    if (Math.abs(hbar) >= DUST_TINYBARS)
      legs.push({ token: HBAR, symbol: 'HBAR', side: hbar > 0 ? 'in' : 'out', quantity: Math.abs(hbar) / TINYBARS });
    const units = new Map<string, number>();
    for (const t of group.flatMap((g) => g.token_transfers ?? [])) {
      if (t.account === me) units.set(t.token_id, (units.get(t.token_id) ?? 0) + t.amount);
    }
    for (const [id, amount] of units) {
      const token = tokens.get(id);
      if (!token || token.decimals === null || amount === 0) continue;
      legs.push({
        token: id,
        symbol: token.symbol,
        side: amount > 0 ? 'in' : 'out',
        quantity: Math.abs(amount) / 10 ** token.decimals,
      });
    }

    const both = legs.some((l) => l.side === 'in') && legs.some((l) => l.side === 'out');
    const kind: LotKind = both ? 'trade' : 'transfer';
    for (const leg of legs) {
      out.push({
        token: leg.token,
        at,
        lot: {
          externalId: `${stamp}:${leg.token}:move`,
          kind,
          symbol: leg.symbol,
          side: leg.side,
          quantity: leg.quantity,
          counter: both ? legs.find((l) => l.side !== leg.side)!.symbol : null,
          time,
        },
      });
    }
    if (reward > 0) {
      out.push({
        token: HBAR,
        at,
        lot: {
          externalId: `${stamp}:${HBAR}:reward`,
          kind: 'reward',
          symbol: 'HBAR',
          side: 'in',
          quantity: reward / TINYBARS,
          counter: null,
          time,
        },
      });
    }
  }
  return out;
}

export function dayPrice(points: [number, number][], at: number): number | null {
  let best: [number, number] | null = null;
  for (const point of points) {
    const off = Math.abs(point[0] * 1000 - at);
    if (off <= NEAR_MS && (!best || off < Math.abs(best[0] * 1000 - at))) best = point;
  }
  return best && best[1] > 0 ? best[1] : null;
}

async function candles(token: string, from: number, to: number): Promise<[number, number][]> {
  const rows = await getJson<{ timestampSeconds: number; avgUsd: number }[]>(
    `${SAUCERSWAP}/prices/${token}?from=${from}&to=${to}&interval=DAY`,
  );
  return rows.map((r) => [r.timestampSeconds, r.avgUsd]);
}

const readCursor = (cursor: unknown): HederaCursor => ({
  next: null,
  newest: null,
  backfilled: false,
  ...(cursor && typeof cursor === 'object' ? (cursor as Partial<HederaCursor>) : {}),
});

export function hederaTransactions(id: string): LotStream {
  const base = `/api/v1/transactions?account.id=${id}&limit=100&result=success`;
  return {
    source: 'hedera',
    async fetch(raw: unknown, budget: PageBudget): Promise<LotFetch> {
      const cursor = readCursor(raw);
      let tokens: Map<string, Vetted>;
      try {
        tokens = await vettedTokens();
      } catch (err) {
        return { lots: [], cursor: raw ?? null, warnings: [], backfilled: cursor.backfilled, error: errorText(err) };
      }

      const transactions: MirrorTransaction[] = [];
      let newest = cursor.newest;
      let error: string | undefined;
      const read = async (path: string): Promise<string | null> => {
        budget.pages--;
        let page: TransactionsPage;
        try {
          page = await getJson<TransactionsPage>(`${MIRROR}${path}`);
        } catch (err) {
          error = errorText(err);
          return path;
        }
        transactions.push(...page.transactions);
        for (const t of page.transactions)
          if (!newest || t.consensus_timestamp > newest) newest = t.consensus_timestamp;
        return page.links?.next ?? null;
      };

      let path: string | null = cursor.backfilled
        ? `${base}&order=asc${cursor.newest ? `&timestamp=gt:${cursor.newest}` : ''}`
        : (cursor.next ?? `${base}&order=desc`);
      while (path && !error && budget.pages > 0) path = await read(path);

      const legs = transactionLegs(transactions, id, tokens);
      const warnings: string[] = [];
      const charts = new Map<string, [number, number][]>();
      for (const token of new Set(legs.map((l) => l.token))) {
        const own = legs.filter((l) => l.token === token);
        const symbol = own[0]!.lot.symbol;
        if (STABLE.has(symbol)) continue;
        const seconds = own.map((l) => l.at / 1000);
        try {
          charts.set(
            token,
            await candles(
              token === HBAR ? WHBAR : token,
              Math.floor(Math.min(...seconds)) - DAY_S,
              Math.ceil(Math.max(...seconds)) + DAY_S,
            ),
          );
        } catch (err) {
          warnings.push(`No price history for ${symbol}: ${errorText(err)}`);
        }
      }
      const lots: LotRecord[] = legs.map(({ lot, token, at }) => ({
        ...lot,
        price: STABLE.has(lot.symbol) ? 1 : dayPrice(charts.get(token) ?? [], at),
      }));

      const unfinished = path !== null && !error;
      if (cursor.backfilled) {
        return {
          lots,
          cursor: { next: null, newest, backfilled: true },
          warnings: unfinished
            ? ['New transactions did not fit into this sync. The next sync carries on', ...warnings]
            : warnings,
          backfilled: true,
          ...(error && { error }),
        };
      }
      return {
        lots,
        cursor: path ? { next: path, newest, backfilled: false } : { next: null, newest, backfilled: true },
        warnings: unfinished
          ? ['Older transactions are still being read. The next sync carries on', ...warnings]
          : warnings,
        backfilled: path === null,
        ...(error && { error }),
      };
    },
  };
}
