import type { DatabaseSync } from 'node:sqlite';
import type { LotStream, PageBudget } from '../domain/basis.ts';
import type { Config } from '../lib/config.ts';
import { errorText } from '../lib/errors.ts';
import { bybitStreams } from '../sources/bybit-history.ts';
import { hederaTransactions } from '../sources/hedera-history.ts';
import { tonEvents } from '../sources/ton-history.ts';
import { zerionQuota } from '../sources/zerion.ts';
import { zerionTransactions } from '../sources/zerion-history.ts';
import {
  getSetting,
  listAccounts,
  listUsers,
  lotSyncStates,
  saveLotSync,
  setSetting,
  upsertLots,
  type Account,
} from '../storage/index.ts';
import { exchangeKeys } from './exchanges.ts';

export type LotSyncEvent =
  | { type: 'start'; accounts: Account[] }
  | { type: 'reading'; accountId: number }
  | { type: 'waiting'; accountId: number; note: string }
  | { type: 'done'; accountId: number; ok: boolean; note?: string };

export const SYNCED_KINDS: readonly string[] = ['evm', 'solana', 'ton', 'hedera', 'bybit'];
const ZERION_KINDS: readonly string[] = ['evm', 'solana'];

const ZERION_SHARE = 0.05;
const ZERION_MANUAL_SHARE = 0.01;
const ZERION_ASSUMED_DAY_LIMIT = 500;
const ZERION_MIN_PAGES = 2;
const ZERION_MANUAL_SPENT = 'basis_zerion_manual';
const EXCHANGE_PAGES = 400;
const TON_PAGES = 60;
const HEDERA_PAGES = 60;
const REMOVED = 'This account was removed while its history was being read';
const NO_SHARE = "Zerion's share for today is spent. This wallet is read on the next daily sync";

function streamsFor(db: DatabaseSync, config: Config, account: Account): LotStream[] {
  switch (account.kind) {
    case 'evm':
    case 'solana':
      if (!config.zerion.apiKey) throw new Error('Zerion key is not set in config.json');
      return [zerionTransactions(config.zerion.apiKey, account.address)];
    case 'ton':
      return [tonEvents(config.tonapi.apiKey, account.address)];
    case 'hedera':
      return [hederaTransactions(account.address)];
    case 'bybit': {
      const keys = exchangeKeys(db, account.id);
      if (!keys) throw new Error('No API key is stored for this exchange. Remove it and add it again.');
      return bybitStreams(keys);
    }
    default:
      return [];
  }
}

export function allotPages(total: number, wallets: number): number[] {
  if (wallets === 0) return [];
  const each = Math.max(ZERION_MIN_PAGES, Math.floor(total / wallets));
  const served = Math.min(wallets, Math.floor(total / each));
  return Array.from({ length: wallets }, (_, i) => (i < served ? each : 0));
}

export const zerionSharePages = (dayLimit: number | null, manual: boolean): number =>
  Math.floor((manual ? ZERION_MANUAL_SHARE : ZERION_SHARE) * (dayLimit ?? ZERION_ASSUMED_DAY_LIMIT));

interface ManualSpent {
  day: string;
  pages: number;
}

function manualSpent(db: DatabaseSync, day: string): number {
  const raw = getSetting(db, ZERION_MANUAL_SPENT);
  if (!raw) return 0;
  const spent = JSON.parse(raw) as ManualSpent;
  return spent.day === day ? spent.pages : 0;
}

const byLastSync = (states: Map<number, string | null>, a: Account, b: Account): number =>
  (states.get(a.id) ?? '').localeCompare(states.get(b.id) ?? '');

interface SyncOptions {
  userId?: number;
  only?: number[];
  now?: () => string;
}

export async function syncLots(
  db: DatabaseSync,
  config: Config,
  notify: (event: LotSyncEvent) => void = () => {},
  { userId, only, now = () => new Date().toISOString() }: SyncOptions = {},
): Promise<void> {
  const people = listUsers(db)
    .filter((u) => userId === undefined || u.id === userId)
    .map((u) => ({
      userId: u.id,
      accounts: listAccounts(db, u.id).filter((a) => SYNCED_KINDS.includes(a.kind) && (!only || only.includes(a.id))),
    }))
    .filter((p) => p.accounts.length > 0);
  if (people.length === 0) return;
  const all = people.flatMap((p) => p.accounts);
  notify({ type: 'start', accounts: all });

  const manual = userId !== undefined;
  const day = now().slice(0, 10);
  let spent = manual ? manualSpent(db, day) : 0;
  const wallets = all.filter((a) => ZERION_KINDS.includes(a.kind));
  const lastSync = new Map(
    lotSyncStates(
      db,
      wallets.map((a) => a.id),
    )
      .filter((s) => s.source === 'zerion')
      .map((s) => [s.accountId, s.syncedAt]),
  );
  const ordered = [...wallets].sort((a, b) => byLastSync(lastSync, a, b));
  const total = Math.max(0, zerionSharePages(zerionQuota().dayLimit, manual) - spent);
  const zerionPages = new Map(allotPages(total, ordered.length).map((pages, i) => [ordered[i]!.id, pages]));

  for (const person of people) {
    for (const account of person.accounts) {
      notify({ type: 'reading', accountId: account.id });
      const onWait = (note: string): void => notify({ type: 'waiting', accountId: account.id, note });
      const problems: string[] = [];
      let failed = false;
      let streams: LotStream[];
      try {
        streams = streamsFor(db, config, account);
      } catch (err) {
        notify({ type: 'done', accountId: account.id, ok: false, note: errorText(err) });
        continue;
      }
      const allotted = ZERION_KINDS.includes(account.kind)
        ? zerionPages.get(account.id)!
        : account.kind === 'ton'
          ? TON_PAGES
          : account.kind === 'hedera'
            ? HEDERA_PAGES
            : EXCHANGE_PAGES;
      if (allotted === 0) {
        notify({ type: 'done', accountId: account.id, ok: true, note: NO_SHARE });
        continue;
      }
      const budget: PageBudget = { pages: allotted };
      const saved = new Map(lotSyncStates(db, [account.id]).map((s) => [s.source, s.cursor]));
      let gone = false;
      for (const stream of streams) {
        const cursor = saved.get(stream.source) ?? null;
        try {
          const result = await stream.fetch(cursor, budget, onWait);
          const note = result.warnings.length > 0 ? result.warnings.join('. ') : null;
          const kept =
            upsertLots(db, person.userId, account.id, stream.source, result.lots) !== null &&
            saveLotSync(db, account.id, stream.source, {
              cursor: result.cursor,
              syncedAt: result.error ? null : now(),
              error: result.error ?? note,
              caughtUp: result.backfilled,
              failed: result.error !== undefined,
            });
          if (!kept) {
            gone = true;
            break;
          }
          if (result.error) {
            problems.push(result.error);
            failed = true;
          } else if (note) problems.push(note);
        } catch (err) {
          const message = errorText(err);
          problems.push(message);
          failed = true;
          if (
            !saveLotSync(db, account.id, stream.source, {
              cursor,
              syncedAt: null,
              error: message,
              caughtUp: null,
              failed: true,
            })
          ) {
            gone = true;
            break;
          }
        }
      }
      if (manual && ZERION_KINDS.includes(account.kind)) {
        spent += allotted - Math.max(0, budget.pages);
        setSetting(db, ZERION_MANUAL_SPENT, JSON.stringify({ day, pages: spent } satisfies ManualSpent));
      }
      notify({
        type: 'done',
        accountId: account.id,
        ok: !failed && !gone,
        note: gone ? REMOVED : problems.length > 0 ? problems.join('. ') : undefined,
      });
    }
  }
}
