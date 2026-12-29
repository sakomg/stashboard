import type { DatabaseSync } from 'node:sqlite';
import type { Asset } from '../domain/assets.ts';
import { digestDue, digestText, DIGEST_DAYS } from '../domain/digest.ts';
import { HttpError } from '../lib/http.ts';
import { digestReaders, noteDigest } from '../storage/index.ts';
import { movesOver } from './view.ts';

const UNREACHABLE = [400, 403];

interface DigestOptions {
  resolveFor: (userId: number) => (symbol: string) => Asset;
  send: (telegramId: number, text: string) => Promise<void>;
  warn: (err: unknown) => void;
  now?: Date;
}

export async function sendDigests(
  db: DatabaseSync,
  { resolveFor, send, warn, now = new Date() }: DigestOptions,
): Promise<void> {
  for (const { userId, telegramId, since } of digestReaders(db)) {
    if (!digestDue(since, now)) continue;
    try {
      const moves = movesOver(db, userId, resolveFor(userId), DIGEST_DAYS, now);
      if (!moves) continue;
      await send(telegramId, digestText(moves));
      noteDigest(db, userId, now);
    } catch (err) {
      if (err instanceof HttpError && UNREACHABLE.includes(err.status)) noteDigest(db, userId, now);
      warn(err);
    }
  }
}
