import type { FastifyBaseLogger } from 'fastify';
import { setMenuButton } from '../sources/telegram.ts';
import type { Context } from './context.ts';

export function miniAppUrl(ctx: Context, view?: string): string | null {
  const { telegram, domain } = ctx.config;
  if (!domain || !telegram || !/^\d+$/.test(telegram.chatId)) return null;
  return `https://${domain}/telegram${view ? `?view=${view}` : ''}`;
}

export async function offerMiniApp(ctx: Context, log: FastifyBaseLogger): Promise<void> {
  const url = miniAppUrl(ctx);
  if (ctx.demo || ctx.local || !ctx.config.telegram || !url) return;
  try {
    await setMenuButton(ctx.config.telegram, url);
  } catch (err) {
    log.warn(err);
  }
}
