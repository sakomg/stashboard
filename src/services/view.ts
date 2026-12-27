import type { DatabaseSync } from 'node:sqlite';
import type { Asset } from '../domain/assets.ts';
import {
  currentState,
  firstReads,
  heatSeen,
  latestSignals,
  extremeSince,
  isExtreme,
  listSnapshots,
  priceChangesSince,
  snapshotAt,
  snapshotValues,
  type AccountState,
} from '../storage/index.ts';
import { EXCHANGE_KINDS, exchangeHints, isExchange } from './exchanges.ts';
import { STABLECOINS_CATEGORY, STOCKS_CATEGORY } from '../domain/assets.ts';
import { COINGECKO_EXCHANGES, logoIndex, type Wanted } from './logos.ts';
import { averageEntries, buildPortfolio, coveredSince, estimateChange, historyChange } from '../domain/portfolio.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const ESTIMATE_MAX_AGE_MS = { d1: 12 * 60 * 60 * 1000, d7: 2 * DAY_MS, d30: 2 * DAY_MS, d90: 2 * DAY_MS };
const short = (a: string): string => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
const valueOf = (s: AccountState): number => s.holdings.reduce((sum, h) => sum + h.value, 0);
const ratio = (now: number, then: number | undefined): number | null =>
  then === undefined || then === 0 ? null : now / then - 1;

export function portfolioView(db: DatabaseSync, userId: number, resolve: (symbol: string) => Asset, now = new Date()) {
  const states = currentState(db, userId);
  const portfolio = buildPortfolio(states, resolve);

  const past = (days: number) => {
    const snapshot = snapshotAt(db, new Date(now.getTime() - days * DAY_MS));
    return snapshot ? currentState(db, userId, snapshot.id) : null;
  };
  const [then1, then7, then30, then90] = [past(1), past(7), past(30), past(90)];
  const [d1, d7] = [then1, then7].map((then) => (then ? buildPortfolio(then, resolve) : null));
  const priceThen = (p: typeof d1, key: string): number | undefined =>
    p?.assets.find((a) => a.key === key)?.price ?? undefined;
  const changeSince = (then: AccountState[] | null): ReturnType<typeof historyChange> => {
    if (!then) return null;
    const read = new Map(then.filter((s) => s.collectedAt !== null).map((s) => [s.account.id, valueOf(s)]));
    return historyChange(states.map((s) => ({ now: valueOf(s), then: read.get(s.account.id) ?? null })));
  };
  const reads = firstReads(db, userId);

  const episodes = { overheated: extremeSince(db, 'overheated'), cold: extremeSince(db, 'cold') };
  const seen = heatSeen(db, userId);
  const signals = new Map(
    latestSignals(db).map((s) => {
      const since = isExtreme(s.zone) ? (episodes[s.zone].get(s.asset) ?? s.time) : null;
      return [s.asset, { ...s, since, dismissed: since !== null && seen.get(s.asset) === since }];
    }),
  );
  const hints = exchangeHints(db);
  const entries = entryPrices(db, userId, resolve);
  const changes = {
    d1: changeSince(then1),
    d7: changeSince(then7),
    d30: changeSince(then30),
    d90: changeSince(then90),
  };
  const moves = priceChangesSince(db, new Date(now.getTime() - ESTIMATE_MAX_AGE_MS.d7).toISOString());
  const estimate = (key: keyof typeof changes) =>
    changes[key] === null
      ? estimateChange(
          portfolio.assets,
          (asset) => {
            const move = moves.get(asset);
            return move && now.getTime() - Date.parse(move.time) <= ESTIMATE_MAX_AGE_MS[key] ? move[key] : null;
          },
          (category) => category === STABLECOINS_CATEGORY,
        )
      : null;

  return {
    logos: logoIndex(db, new Set(wantedLogos(states, resolve).map((w) => `${w.kind}/${w.key}`))),
    historySince: coveredSince(states.map((s) => ({ value: valueOf(s), since: reads.get(s.account.id) ?? null }))),
    updatedAt: states.reduce<string | null>(
      (max, s) => (s.collectedAt && (!max || s.collectedAt > max) ? s.collectedAt : max),
      null,
    ),
    netWorth: portfolio.netWorth,
    changes,
    estimates: { d1: estimate('d1'), d7: estimate('d7'), d30: estimate('d30'), d90: estimate('d90') },
    assets: portfolio.assets.map((a) => ({
      ...a,
      change1d: a.price === null ? null : ratio(a.price, priceThen(d1, a.key)),
      change7d: a.price === null ? null : ratio(a.price, priceThen(d7, a.key)),
      entry: entries.get(a.key) ?? null,
      signal: signals.get(a.key) ?? null,
    })),
    sources: states
      .map((s) => ({
        id: s.account.id,
        kind: s.account.kind,
        label: s.account.label,
        address: isExchange(s.account.kind) ? `API key ${hints.get(s.account.id) ?? ''}` : short(s.account.address),
        status: s.lastStatus,
        stale: s.stale,
        error: s.lastError,
        collectedAt: s.collectedAt,
        warnings: s.warnings,
        value: valueOf(s),
        oldestRead: s.holdings.reduce<string | null>(
          (min, h) => (h.readAt && (!min || h.readAt < min) ? h.readAt : min),
          s.collectedAt,
        ),
      }))
      .sort((a, b) => b.value - a.value),
    holdings: states.flatMap((s) =>
      s.holdings.map((h) => {
        const asset = resolve(h.symbol);
        return {
          ...h,
          accountId: s.account.id,
          account: s.account.label,
          kind: s.account.kind,
          asset: asset.key,
          category: asset.category,
        };
      }),
    ),
  };
}

interface HistoryPoint {
  time: string;
  total: number;
  categories: Record<string, number>;
}

interface SnapshotHolding {
  symbol: string;
  quantity: number;
  price: number | null;
  value: number;
}

function eachSnapshot(
  db: DatabaseSync,
  userId: number,
  visit: (time: string, accounts: { holdings: SnapshotHolding[]; fresh: boolean }[]) => void,
): void {
  const times = new Map(listSnapshots(db).map((s) => [s.id, s.startedAt]));
  const latest = new Map<number, SnapshotHolding[]>();
  let currentId: number | undefined;
  let pending = new Map<number, SnapshotHolding[]>();
  const flush = (): void => {
    if (currentId === undefined) return;
    for (const [account, holdings] of pending) latest.set(account, holdings);
    const time = times.get(currentId);
    if (time)
      visit(
        time,
        [...latest].map(([account, holdings]) => ({ holdings, fresh: pending.has(account) })),
      );
  };

  for (const row of snapshotValues(db, userId)) {
    if (row.snapshotId !== currentId) {
      flush();
      currentId = row.snapshotId;
      pending = new Map();
    }
    if (row.status !== 'ok') continue;
    let holdings = pending.get(row.accountId);
    if (!holdings) pending.set(row.accountId, (holdings = []));
    if (row.symbol !== null && row.value !== null) {
      holdings.push({ symbol: row.symbol, quantity: row.quantity ?? 0, price: row.price, value: row.value });
    }
  }
  flush();
}

function remembered(resolve: (symbol: string) => Asset): (symbol: string) => Asset {
  const known = new Map<string, Asset>();
  return (symbol) => {
    let asset = known.get(symbol);
    if (!asset) known.set(symbol, (asset = resolve(symbol)));
    return asset;
  };
}

function entryPrices(db: DatabaseSync, userId: number, resolve: (symbol: string) => Asset): Map<string, number> {
  const asset = remembered(resolve);
  const points: Parameters<typeof averageEntries>[0] = [];
  eachSnapshot(db, userId, (time, accounts) => {
    const { assets } = buildPortfolio(
      accounts.sort((x, y) => Number(x.fresh) - Number(y.fresh)),
      asset,
    );
    points.push({ time: Date.parse(time), assets: assets.filter((a) => a.category !== STABLECOINS_CATEGORY) });
  });
  return averageEntries(points, DAY_MS);
}

const MAX_POINTS = 240;

export function historyView(
  db: DatabaseSync,
  userId: number,
  resolve: (symbol: string) => Asset,
  days: number | null,
  now = new Date(),
): HistoryPoint[] {
  const asset = remembered(resolve);
  const points: HistoryPoint[] = [];
  eachSnapshot(db, userId, (time, accounts) => {
    const categories: Record<string, number> = {};
    for (const { holdings } of accounts) {
      const own: Record<string, number> = {};
      for (const h of holdings) {
        const { category } = asset(h.symbol);
        own[category] = (own[category] ?? 0) + h.value;
      }
      for (const [name, value] of Object.entries(own)) categories[name] = (categories[name] ?? 0) + value;
    }
    points.push({ time, total: Object.values(categories).reduce((s, v) => s + v, 0), categories });
  });

  const since = days === null ? '' : new Date(now.getTime() - days * DAY_MS).toISOString();
  const inRange = points.filter((p) => p.time >= since);
  if (inRange.length <= MAX_POINTS) return inRange;
  const step = inRange.length / MAX_POINTS;
  const thinned = Array.from({ length: MAX_POINTS - 1 }, (_, i) => inRange[Math.floor(i * step)]!);
  thinned.push(inRange.at(-1)!);
  return thinned;
}

const NATIVE_TOKENS = ['BNB', 'OKB', 'GT', 'ETH', 'SOL', 'TON', 'HBAR'];
const NETWORK_CHAINS = ['ethereum', 'base', 'arbitrum', 'binance-smart-chain', 'optimism', 'polygon', 'solana'];

export function wantedLogos(states: AccountState[], resolve: (symbol: string) => Asset): Wanted[] {
  const tokens = new Map<string, { category: string; symbols: Set<string> }>();
  const chains = new Set<string>(NETWORK_CHAINS);
  const protocols = new Set<string>();
  for (const key of NATIVE_TOKENS) tokens.set(key, { category: resolve(key).category, symbols: new Set() });

  for (const { account, holdings } of states) {
    for (const h of holdings) {
      const asset = resolve(h.symbol);
      let entry = tokens.get(asset.key);
      if (!entry) tokens.set(asset.key, (entry = { category: asset.category, symbols: new Set() }));
      if (h.symbol !== asset.key) entry.symbols.add(h.symbol);
      if (!isExchange(account.kind)) {
        chains.add(h.chain);
        if (h.protocol) protocols.add(h.protocol);
      }
    }
  }

  return [
    ...[...tokens].map(([key, { category, symbols }]) => ({
      kind: 'token' as const,
      key,
      alternatives: [...symbols],
      lookup: category === STOCKS_CATEGORY ? [`${key}x`, key] : [key],
    })),
    ...[...chains].map((key) => ({ kind: 'chain' as const, key })),
    ...[...protocols].map((key) => ({ kind: 'protocol' as const, key })),
    ...EXCHANGE_KINDS.map((key) => ({ kind: 'exchange' as const, key, lookup: [COINGECKO_EXCHANGES[key]] })),
  ];
}
