import type { DatabaseSync } from 'node:sqlite';
import type { LotStream, PageBudget } from '../domain/basis.ts';
import type { Config } from '../lib/config.ts';
import { errorText } from '../lib/errors.ts';
import { bybitStreams } from '../sources/bybit-history.ts';
import { tonEvents } from '../sources/ton-history.ts';
import { zerionQuota } from '../sources/zerion.ts';
import { zerionTransactions } from '../sources/zerion-history.ts';
import { listAccounts, listUsers, lotSyncStates, saveLotSync, upsertLots, type Account } from '../storage/index.ts';
import { exchangeKeys } from './exchanges.ts';

export type LotSyncEvent =
  | { type: 'start'; accounts: Account[] }
  | { type: 'reading'; accountId: number }
  | { type: 'waiting'; accountId: number; note: string }
  | { type: 'done'; accountId: number; ok: boolean; note?: string };

export const SYNCED_KINDS: readonly string[] = ['evm', 'ton', 'bybit'];

const ZERION_SHARE = 0.05;
const ZERION_ASSUMED_DAY_LIMIT = 500;
const EXCHANGE_PAGES = 400;
const TON_PAGES = 60;

function streamsFor(db: DatabaseSync, config: Config, account: Account): LotStream[] {
  switch (account.kind) {
    case 'evm':
      if (!config.zerion.apiKey) throw new Error('Zerion key is not set in config.json');
      return [zerionTransactions(config.zerion.apiKey, account.address)];
    case 'ton':
      return [tonEvents(config.tonapi.apiKey, account.address)];
    case 'bybit': {
      const keys = exchangeKeys(db, account.id);
      if (!keys) throw new Error('No API key is stored for this exchange. Remove it and add it again.');
      return bybitStreams(keys);
    }
    default:
      return [];
  }
}

export function zerionPagesPerWallet(wallets: number, dayLimit: number | null): number {
  if (wallets === 0) return 0;
  const total = Math.max(wallets * 2, Math.floor(ZERION_SHARE * (dayLimit ?? ZERION_ASSUMED_DAY_LIMIT)));
  return Math.max(2, Math.floor(total / wallets));
}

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
  const zerionPages = zerionPagesPerWallet(all.filter((a) => a.kind === 'evm').length, zerionQuota().dayLimit);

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
      const budget: PageBudget = {
        pages: account.kind === 'evm' ? zerionPages : account.kind === 'ton' ? TON_PAGES : EXCHANGE_PAGES,
      };
      const saved = new Map(lotSyncStates(db, [account.id]).map((s) => [s.source, s.cursor]));
      for (const stream of streams) {
        const cursor = saved.get(stream.source) ?? null;
        try {
          const result = await stream.fetch(cursor, budget, onWait);
          upsertLots(db, person.userId, account.id, stream.source, result.lots);
          const note = result.warnings.length > 0 ? result.warnings.join('. ') : null;
          saveLotSync(db, account.id, stream.source, { cursor: result.cursor, syncedAt: now(), error: note });
          if (note) problems.push(note);
        } catch (err) {
          const message = errorText(err);
          saveLotSync(db, account.id, stream.source, { cursor, syncedAt: null, error: message });
          problems.push(message);
          failed = true;
        }
      }
      notify({
        type: 'done',
        accountId: account.id,
        ok: !failed,
        note: problems.length > 0 ? problems.join('. ') : undefined,
      });
    }
  }
}
