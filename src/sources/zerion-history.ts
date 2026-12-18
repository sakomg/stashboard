import type { LotFetch, LotKind, LotRecord, LotStream, PageBudget } from '../domain/basis.ts';
import { errorText } from '../lib/errors.ts';
import { zerionGet } from './zerion.ts';

interface Transfer {
  fungible_info?: { symbol?: string } | null;
  direction?: string;
  quantity?: { float?: number } | null;
  price?: number | null;
  value?: number | null;
}

interface TransactionsPage {
  links?: { next?: string };
  data: {
    id?: string;
    attributes: {
      operation_type?: string;
      hash?: string;
      mined_at?: string;
      status?: string;
      transfers?: Transfer[];
    };
    relationships?: { chain?: { data?: { id?: string } } };
  }[];
}

interface ZerionCursor {
  next: string | null;
  newest: string | null;
  backfilled: boolean;
}

const OVERLAP_MS = 60 * 60 * 1000;

const KINDS: Record<string, LotKind> = {
  trade: 'trade',
  send: 'transfer',
  receive: 'transfer',
  claim: 'reward',
};

export function transactionLots(page: TransactionsPage): { lots: LotRecord[]; newest: string | null } {
  const lots: LotRecord[] = [];
  let newest: string | null = null;
  for (const tx of page.data) {
    const a = tx.attributes;
    if (!a.mined_at) continue;
    if (!newest || a.mined_at > newest) newest = a.mined_at;
    if (a.status && a.status !== 'confirmed') continue;
    const chain = tx.relationships?.chain?.data?.id ?? 'unknown';
    const transfers = (a.transfers ?? []).filter(
      (t) => (t.direction === 'in' || t.direction === 'out') && t.fungible_info?.symbol && (t.quantity?.float ?? 0) > 0,
    );
    const both = transfers.some((t) => t.direction === 'in') && transfers.some((t) => t.direction === 'out');
    const kind: LotKind = KINDS[a.operation_type ?? ''] ?? (both ? 'trade' : 'transfer');
    for (const [i, t] of transfers.entries()) {
      const quantity = t.quantity!.float!;
      const price = t.price ?? (t.value != null ? t.value / quantity : null);
      lots.push({
        externalId: `${chain}:${a.hash ?? tx.id}:${i}`,
        kind,
        symbol: t.fungible_info!.symbol!,
        side: t.direction as 'in' | 'out',
        quantity,
        price: price !== null && Number.isFinite(price) ? price : null,
        counter: transfers.find((o) => o.direction !== t.direction)?.fungible_info?.symbol ?? null,
        time: a.mined_at,
      });
    }
  }
  return { lots, newest };
}

const readCursor = (cursor: unknown): ZerionCursor => ({
  next: null,
  newest: null,
  backfilled: false,
  ...(cursor && typeof cursor === 'object' ? (cursor as Partial<ZerionCursor>) : {}),
});

export function zerionTransactions(apiKey: string, address: string): LotStream {
  const base =
    `https://api.zerion.io/v1/wallets/${address}/transactions/` +
    '?currency=usd&page[size]=100&filter[trash]=only_non_trash';
  return {
    source: 'zerion',
    async fetch(raw: unknown, budget: PageBudget, onWait?: (note: string) => void): Promise<LotFetch> {
      const cursor = readCursor(raw);
      const lots: LotRecord[] = [];
      let newest = cursor.newest;
      let error: string | undefined;
      const read = async (url: string): Promise<string | null> => {
        budget.pages--;
        let page: TransactionsPage;
        try {
          page = await zerionGet<TransactionsPage>(url, apiKey, { onWait });
        } catch (err) {
          error = errorText(err);
          return url;
        }
        const found = transactionLots(page);
        lots.push(...found.lots);
        if (found.newest && (!newest || found.newest > newest)) newest = found.newest;
        return page.links?.next ?? null;
      };

      if (!cursor.backfilled) {
        let url: string | null = cursor.next ?? base;
        while (url && !error && budget.pages > 0) url = await read(url);
        return {
          lots,
          cursor: url ? { ...cursor, next: url, newest } : { next: null, newest, backfilled: true },
          warnings: url && !error ? ['Older transactions are still being read. The next sync carries on'] : [],
          backfilled: !url,
          ...(error && { error }),
        };
      }

      const since = cursor.newest ? Date.parse(cursor.newest) - OVERLAP_MS : 0;
      let url: string | null = `${base}&filter[min_mined_at]=${since}`;
      while (url && !error && budget.pages > 0) url = await read(url);
      return {
        lots,
        cursor: url ? cursor : { ...cursor, newest },
        warnings: url && !error ? ['New transactions did not fit into this sync. The next sync carries on'] : [],
        backfilled: true,
        ...(error && { error }),
      };
    },
  };
}
