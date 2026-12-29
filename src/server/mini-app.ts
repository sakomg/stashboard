import type { FastifyBaseLogger } from 'fastify';
import { botName, clearChatMenuButton, setMenuButton } from '../sources/telegram.ts';
import type { Context } from './context.ts';

const isPrivate = (chatId: string): boolean => /^\d+$/.test(chatId);

export function alertButtonUrl(ctx: Context, view: string): string | null {
  const { telegram, domain } = ctx.config;
  return domain && telegram && isPrivate(telegram.chatId) ? `https://${domain}/telegram?view=${view}` : null;
}

export async function offerMiniApp(ctx: Context, log: FastifyBaseLogger): Promise<void> {
  const { telegram, domain } = ctx.config;
  if (ctx.demo || ctx.local || !telegram || !domain) return;
  try {
    await setMenuButton(telegram.botToken, `https://${domain}/telegram`);
    ctx.bot = await botName(telegram.botToken);
    if (isPrivate(telegram.chatId)) await clearChatMenuButton(telegram);
  } catch (err) {
    log.warn(err);
  }
}
