import { setTimeout as sleep } from 'node:timers/promises';
import type { LotFetch, LotRecord, LotStream, PageBudget } from '../domain/basis.ts';
import type { ExchangeKeys } from '../domain/exchange.ts';
import { errorText } from '../lib/errors.ts';
import { bybitPublic, bybitSigned, hostOf } from './bybit.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const HORIZON_MS = 729 * DAY_MS;
const TRADE_WINDOW_MS = 7 * DAY_MS;
const TRANSFER_WINDOW_MS = 30 * DAY_MS;
const TRADE_OVERLAP_MS = 10 * 60 * 1000;
const TRANSFER_OVERLAP_MS = 3 * DAY_MS;
const CONVERT_PAGES = 20;
const PENDING_HOLD_MS = 30 * DAY_MS;
const DEPOSIT_CREDITED = new Set(['3', '10012', '70012']);
const DEPOSIT_ENDED = new Set([...DEPOSIT_CREDITED, '4', '70011']);
const WITHDRAW_ENDED = new Set(['success', 'cancelbyuser', 'reject', 'fail']);

export const bybitHistoryTiming = { pauseMs: 150 };

const USD_LIKE = new Set([
  'USDT',
  'USDC',
  'USDE',
  'DAI',
  'FDUSD',
  'USD',
  'USD1',
  'PYUSD',
  'TUSD',
  'USDD',
  'USDQ',
  'USDR',
]);
const QUOTES = [
  'USDT',
  'USDC',
  'USDE',
  'USDR',
  'USDQ',
  'DAI',
  'FDUSD',
  'BTC',
  'ETH',
  'EUR',
  'BRL',
  'TRY',
  'PLN',
  'MNT',
];

const num = (value: string | undefined): number => Number(value || 0);
const iso = (ms: string | number): string => new Date(Number(ms)).toISOString();

interface Execution {
  symbol: string;
  side: 'Buy' | 'Sell';
  execPrice: string;
  execQty: string;
  execValue: string;
  execFee?: string;
  feeCurrency?: string;
  execTime: string;
  execId: string;
  execType?: string;
}

interface Instrument {
  symbol: string;
  baseCoin: string;
  quoteCoin: string;
}

interface WindowCursor {
  from: number;
}

const windowCursor = (raw: unknown, now: number): WindowCursor => {
  const from = raw && typeof raw === 'object' ? Number((raw as Partial<WindowCursor>).from) : NaN;
  return { from: Number.isFinite(from) && from > 0 ? from : now - HORIZON_MS };
};

async function paced<T>(call: () => Promise<T>): Promise<T> {
  const result = await call();
  await sleep(bybitHistoryTiming.pauseMs);
  return result;
}

interface Window {
  lots: LotRecord[];
  pendingAt?: number | null;
}

async function walkWindows(
  raw: unknown,
  budget: PageBudget,
  windowMs: number,
  overlapMs: number,
  readWindow: (start: number, end: number) => Promise<Window>,
): Promise<LotFetch> {
  const now = Date.now();
  let { from } = windowCursor(raw, now);
  from = Math.max(from, now - HORIZON_MS);
  const lots: LotRecord[] = [];
  let pending: number | null = null;
  let error: string | undefined;
  while (from < now && budget.pages > 0) {
    const end = Math.min(from + windowMs, now);
    let window: Window;
    try {
      window = await readWindow(from, end);
    } catch (err) {
      error = errorText(err);
      break;
    }
    lots.push(...window.lots);
    const held = window.pendingAt != null && window.pendingAt >= now - PENDING_HOLD_MS ? window.pendingAt : null;
    if (held !== null && (pending === null || held < pending)) pending = held;
    from = end;
  }
  const caughtUp = from >= now;
  const next = caughtUp ? now - overlapMs : from;
  return {
    lots,
    cursor: { from: pending === null ? next : Math.min(next, pending) },
    warnings: caughtUp || error ? [] : ['Older records are still being read. The next sync carries on'],
    backfilled: caughtUp,
    ...(error && { error }),
  };
}

export function splitSymbol(symbol: string, instruments: Map<string, Instrument>): [string, string] | null {
  const known = instruments.get(symbol);
  if (known) return [known.baseCoin, known.quoteCoin];
  const quote = QUOTES.find((q) => symbol.endsWith(q) && symbol.length > q.length);
  return quote ? [symbol.slice(0, -quote.length), quote] : null;
}

function usdRates(keys: ExchangeKeys) {
  const host = hostOf(keys);
  const cache = new Map<string, number | null>();
  return async (coin: string, time: number): Promise<number | null> => {
    if (USD_LIKE.has(coin)) return 1;
    const hour = Math.floor(time / 3_600_000) * 3_600_000;
    const key = `${coin}:${hour}`;
    if (cache.has(key)) return cache.get(key)!;
    let price: number | null = null;
    try {
      const kline = await paced(() =>
        bybitPublic<{ list: string[][] }>(
          host,
          `/v5/market/kline?category=spot&symbol=${coin}USDT&interval=60&start=${hour}&end=${hour + 3_600_000}&limit=1`,
        ),
      );
      const close = Number(kline.list[0]?.[4]);
      price = close > 0 ? close : null;
    } catch {
      price = null;
    }
    cache.set(key, price);
    return price;
  };
}

export function bybitStreams(keys: ExchangeKeys): LotStream[] {
  const host = hostOf(keys);
  const usd = usdRates(keys);
  let instruments: Promise<Map<string, Instrument>> | null = null;
  const loadInstruments = (): Promise<Map<string, Instrument>> =>
    (instruments ??= bybitPublic<{ list: Instrument[] }>(host, '/v5/market/instruments-info?category=spot')
      .then((r) => new Map(r.list.map((i) => [i.symbol, i])))
      .catch(() => new Map()));

  const trades: LotStream = {
    source: 'bybit:trades',
    fetch: (raw, budget) =>
      walkWindows(raw, budget, TRADE_WINDOW_MS, TRADE_OVERLAP_MS, async (start, end) => {
        const pairs = await loadInstruments();
        const lots: LotRecord[] = [];
        let cursor = '';
        do {
          budget.pages--;
          const params: Record<string, string> = {
            category: 'spot',
            startTime: String(start),
            endTime: String(end),
            limit: '100',
          };
          if (cursor) params.cursor = cursor;
          const page = await paced(() =>
            bybitSigned<{ list: Execution[]; nextPageCursor?: string }>(keys, '/v5/execution/list', params),
          );
          for (const e of page.list) {
            if (e.execType && e.execType !== 'Trade') continue;
            const split = splitSymbol(e.symbol, pairs);
            if (!split) continue;
            lots.push(...(await executionLots(e, split, usd)));
          }
          cursor = page.list.length > 0 ? (page.nextPageCursor ?? '') : '';
        } while (cursor);
        return { lots };
      }),
  };

  const transfers: LotStream = {
    source: 'bybit:transfers',
    fetch: (raw, budget) =>
      walkWindows(raw, budget, TRANSFER_WINDOW_MS, TRANSFER_OVERLAP_MS, async (start, end) => {
        const lots: LotRecord[] = [];
        let pendingAt: number | null = null;
        const window = { startTime: String(start), endTime: String(end), limit: '50' };
        for (const [path, extra] of [
          ['/v5/asset/deposit/query-record', {}],
          ['/v5/asset/withdraw/query-record', { withdrawType: '2' }],
        ] as const) {
          let cursor = '';
          do {
            budget.pages--;
            const params: Record<string, string> = { ...window, ...extra };
            if (cursor) params.cursor = cursor;
            const page = await paced(() =>
              bybitSigned<{ rows: Record<string, string | number>[]; nextPageCursor?: string }>(keys, path, params),
            );
            const deposit = path.includes('deposit');
            for (const row of page.rows) {
              lots.push(...transferLots(row, deposit));
              const at = pendingSince(row, deposit, start);
              if (at !== null && (pendingAt === null || at < pendingAt)) pendingAt = at;
            }
            cursor = page.rows.length > 0 ? (page.nextPageCursor ?? '') : '';
          } while (cursor);
        }
        return { lots, pendingAt };
      }),
  };

  const convert: LotStream = {
    source: 'bybit:convert',
    async fetch(_raw, budget): Promise<LotFetch> {
      const lots: LotRecord[] = [];
      const warnings: string[] = [];
      for (let index = 1; index <= CONVERT_PAGES && budget.pages > 0; index++) {
        budget.pages--;
        let page: { list: Record<string, string>[] };
        try {
          page = await paced(() =>
            bybitSigned<{ list: Record<string, string>[] }>(keys, '/v5/asset/exchange/query-convert-history', {
              index: String(index),
              limit: '100',
            }),
          );
        } catch (err) {
          warnings.push(`Convert history could not be read: ${errorText(err)}`);
          break;
        }
        for (const row of page.list) lots.push(...(await convertLots(row, usd)));
        if (page.list.length < 100) break;
      }
      return { lots, cursor: null, warnings, backfilled: true };
    },
  };

  return [trades, transfers, convert];
}

type UsdRate = (coin: string, time: number) => Promise<number | null>;

export async function executionLots(e: Execution, [base, quote]: [string, string], usd: UsdRate): Promise<LotRecord[]> {
  const time = Number(e.execTime);
  const quoteUsd = await usd(quote, time);
  const fee = num(e.execFee);
  const buy = e.side === 'Buy';
  let baseQty = num(e.execQty);
  let quoteQty = num(e.execValue) || baseQty * num(e.execPrice);
  if (buy && e.feeCurrency === base) baseQty -= fee;
  if (!buy && e.feeCurrency === quote) quoteQty -= fee;
  const spent = num(e.execValue) || num(e.execQty) * num(e.execPrice);
  const basePrice =
    quoteUsd === null || baseQty <= 0 ? null : buy ? (spent * quoteUsd) / baseQty : num(e.execPrice) * quoteUsd;
  const at = iso(time);
  return [
    {
      externalId: `${e.symbol}:${e.execId}:base`,
      kind: 'trade',
      symbol: base,
      side: buy ? 'in' : 'out',
      quantity: baseQty,
      price: basePrice,
      counter: quote,
      time: at,
    },
    {
      externalId: `${e.symbol}:${e.execId}:quote`,
      kind: 'trade',
      symbol: quote,
      side: buy ? 'out' : 'in',
      quantity: quoteQty,
      price: quoteUsd,
      counter: base,
      time: at,
    },
  ];
}

export function pendingSince(row: Record<string, string | number>, deposit: boolean, fallback: number): number | null {
  const status = String(row.status ?? '').toLowerCase();
  if (deposit ? DEPOSIT_ENDED.has(status) : WITHDRAW_ENDED.has(status)) return null;
  if (deposit) return fallback;
  const created = Number(row.createTime);
  return Number.isFinite(created) && created > 0 ? created : fallback;
}

export function transferLots(row: Record<string, string | number>, deposit: boolean): LotRecord[] {
  const status = String(row.status ?? '');
  if (deposit ? !DEPOSIT_CREDITED.has(status) : status.toLowerCase() !== 'success') return [];
  const time = Number(deposit ? (row.successAt ?? row.updatedTime) : (row.updateTime ?? row.createTime));
  const quantity = num(String(row.amount ?? ''));
  if (!(quantity > 0) || !Number.isFinite(time) || time <= 0) return [];
  const id = String(row.id ?? row.withdrawId ?? row.txID ?? `${row.coin}:${time}:${quantity}`);
  return [
    {
      externalId: `${deposit ? 'deposit' : 'withdraw'}:${id}`,
      kind: 'transfer',
      symbol: String(row.coin),
      side: deposit ? 'in' : 'out',
      quantity,
      price: null,
      counter: null,
      time: iso(time),
    },
  ];
}

export async function convertLots(row: Record<string, string>, usd: UsdRate): Promise<LotRecord[]> {
  if (row.exchangeStatus && row.exchangeStatus !== 'success') return [];
  const time = Number(row.createdAt);
  const fromQty = num(row.fromAmount);
  const toQty = num(row.toAmount);
  if (!(fromQty > 0) || !(toQty > 0) || !(time > 0)) return [];
  const fromUsd = await usd(row.fromCoin!, time);
  const toUsd = await usd(row.toCoin!, time);
  const valueUsd = fromUsd !== null ? fromQty * fromUsd : toUsd !== null ? toQty * toUsd : null;
  const at = iso(time);
  return [
    {
      externalId: `${row.exchangeTxId}:from`,
      kind: 'convert',
      symbol: row.fromCoin!,
      side: 'out',
      quantity: fromQty,
      price: valueUsd === null ? null : valueUsd / fromQty,
      counter: row.toCoin ?? null,
      time: at,
    },
    {
      externalId: `${row.exchangeTxId}:to`,
      kind: 'convert',
      symbol: row.toCoin!,
      side: 'in',
      quantity: toQty,
      price: valueUsd === null ? null : valueUsd / toQty,
      counter: row.fromCoin ?? null,
      time: at,
    },
  ];
}
