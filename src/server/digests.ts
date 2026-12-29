import type { FastifyBaseLogger } from 'fastify';
import { sendDigests } from '../services/digest.ts';
import { sendTelegram } from '../sources/telegram.ts';
import type { Context } from './context.ts';

const CHECK_MS = 30 * 60_000;

export function startDigests(ctx: Context, log: FastifyBaseLogger): void {
  const { telegram } = ctx.config;
  if (ctx.demo || ctx.local || !telegram) return;
  const send = (telegramId: number, text: string) =>
    sendTelegram({ botToken: telegram.botToken, chatId: String(telegramId) }, text, null, true);
  let sending = false;
  const check = async (): Promise<void> => {
    if (sending) return;
    sending = true;
    try {
      await sendDigests(ctx.db, { resolveFor: ctx.resolveFor, send, warn: (err) => log.warn(err) });
    } finally {
      sending = false;
    }
  };
  setInterval(() => void check().catch((err) => log.error(err)), CHECK_MS).unref();
}
