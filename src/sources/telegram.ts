import { sendJson } from '../lib/http.ts';

interface TelegramChat {
  botToken: string;
  chatId: string;
}

export async function sendTelegram({ botToken, chatId }: TelegramChat, text: string): Promise<void> {
  await sendJson(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    chat_id: chatId,
    text,
    link_preview_options: { is_disabled: true },
  });
}
