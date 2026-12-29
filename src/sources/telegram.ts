import { sendJson } from '../lib/http.ts';

interface TelegramChat {
  botToken: string;
  chatId: string;
}

const call = (botToken: string, method: string, body: object): Promise<unknown> =>
  sendJson(`https://api.telegram.org/bot${botToken}/${method}`, body);

export async function sendTelegram(
  { botToken, chatId }: TelegramChat,
  text: string,
  miniApp: string | null,
  quiet = false,
): Promise<void> {
  await call(botToken, 'sendMessage', {
    chat_id: chatId,
    text,
    link_preview_options: { is_disabled: true },
    ...(quiet && { disable_notification: true }),
    ...(miniApp && {
      reply_markup: { inline_keyboard: [[{ text: 'Open Stashboard', web_app: { url: miniApp } }]] },
    }),
  });
}

export async function botName(botToken: string): Promise<string | null> {
  const { result } = (await call(botToken, 'getMe', {})) as { result?: { username?: unknown } };
  const name = result?.username;
  return typeof name === 'string' && /^\w+$/.test(name) ? name : null;
}

export async function setMenuButton(botToken: string, miniApp: string): Promise<void> {
  await call(botToken, 'setChatMenuButton', {
    menu_button: { type: 'web_app', text: 'Stashboard', web_app: { url: miniApp } },
  });
}

export async function clearChatMenuButton({ botToken, chatId }: TelegramChat): Promise<void> {
  await call(botToken, 'setChatMenuButton', { chat_id: Number(chatId), menu_button: { type: 'default' } });
}
