import type { FastifyBaseLogger } from 'fastify';
import { syncLots, type LotSyncEvent } from '../services/lot-sync.ts';
import { getSetting, setSetting } from '../storage/index.ts';
import type { Collection } from './collection.ts';
import type { Context } from './context.ts';

type SyncState = 'waiting' | 'reading' | 'done' | 'failed';

interface SyncProgress {
  accounts: { id: number; state: SyncState; note: string | null }[];
}

interface LotGate {
  allowed: boolean;
  reason: string | null;
  availableAt: number | null;
}

export interface LotSync {
  readonly running: boolean;
  progressFor(own: Set<number>): SyncProgress | null;
  sync(userId?: number): Promise<void>;
  read(userId: number, own: Set<number>): Promise<void>;
  gate(userId: number): LotGate;
  start(): void;
}

const SYNCED_AT = 'basis_synced_at';
const DAY_MS = 24 * 60 * 60_000;
const CHECK_EVERY_MS = 15 * 60_000;
const FIRST_CHECK_MS = 2 * 60_000;
const MANUAL_GAP_MS = 60 * 60_000;

export function createLotSync(ctx: Context, collection: Collection, log: FastifyBaseLogger): LotSync {
  let progress: SyncProgress | null = null;
  let running: Promise<void> | null = null;
  const manualAt = new Map<number, number>();
  const waiters = new Set<{ own: Set<number>; resolve: () => void }>();

  const pending = (own: Set<number>): boolean =>
    progress?.accounts.some((a) => own.has(a.id) && (a.state === 'waiting' || a.state === 'reading')) ?? false;
  const wake = (): void => {
    for (const waiter of waiters) {
      if (pending(waiter.own)) continue;
      waiters.delete(waiter);
      waiter.resolve();
    }
  };
  const recent = (userId: number): boolean => Date.now() - (manualAt.get(userId) ?? 0) < MANUAL_GAP_MS;

  const track = (event: LotSyncEvent): void => {
    if (event.type === 'start') {
      progress = { accounts: event.accounts.map((a) => ({ id: a.id, state: 'waiting', note: null })) };
      return;
    }
    const entry = progress?.accounts.find((a) => a.id === event.accountId);
    if (!entry) return;
    if (event.type === 'reading') Object.assign(entry, { state: 'reading', note: null });
    else if (event.type === 'waiting') entry.note = event.note;
    else Object.assign(entry, { state: event.ok ? 'done' : 'failed', note: event.note ?? null });
    wake();
  };

  const sync = (userId?: number): Promise<void> => {
    if (userId !== undefined && !running) manualAt.set(userId, Date.now());
    running ??= syncLots(ctx.db, ctx.config, track, { userId })
      .then(() => {
        if (userId === undefined) setSetting(ctx.db, SYNCED_AT, String(Date.now()));
      })
      .catch((err: unknown) => log.error(err))
      .finally(() => {
        running = null;
        progress = null;
        wake();
      });
    return running;
  };

  const read = async (userId: number, own: Set<number>): Promise<void> => {
    while (running) {
      if (progress?.accounts.some((a) => own.has(a.id))) {
        if (pending(own)) await new Promise<void>((resolve) => waiters.add({ own, resolve }));
        return;
      }
      await running;
    }
    if (!recent(userId)) await sync(userId);
  };

  const due = (): boolean => Date.now() - Number(getSetting(ctx.db, SYNCED_AT) ?? 0) >= DAY_MS;
  const check = (): void => {
    if (!running && !collection.running && due()) void sync();
  };

  return {
    get running() {
      return running !== null;
    },
    progressFor(own) {
      if (!progress) return null;
      const accounts = progress.accounts.filter((a) => own.has(a.id));
      return accounts.length > 0 ? { accounts } : null;
    },
    sync,
    read,
    gate(userId) {
      if (ctx.demo) return { allowed: false, reason: 'Demo data. Sync is off', availableAt: null };
      if (!running && recent(userId))
        return {
          allowed: false,
          reason: 'Trades were read less than an hour ago',
          availableAt: manualAt.get(userId)! + MANUAL_GAP_MS,
        };
      return { allowed: true, reason: null, availableAt: null };
    },
    start() {
      if (ctx.demo) return;
      setTimeout(check, FIRST_CHECK_MS).unref();
      setInterval(check, CHECK_EVERY_MS).unref();
    },
  };
}
