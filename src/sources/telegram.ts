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
): Promise<void> {
  await call(botToken, 'sendMessage', {
    chat_id: chatId,
    text,
    link_preview_options: { is_disabled: true },
    ...(miniApp && {
      reply_markup: { inline_keyboard: [[{ text: 'Open Stashboard', web_app: { url: miniApp } }]] },
    }),
  });
}

export async function setMenuButton({ botToken, chatId }: TelegramChat, miniApp: string): Promise<void> {
  await call(botToken, 'setChatMenuButton', {
    chat_id: Number(chatId),
    menu_button: { type: 'web_app', text: 'Stashboard', web_app: { url: miniApp } },
  });
}
