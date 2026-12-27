import { createHmac, timingSafeEqual } from 'node:crypto';

const FRESH_MS = 60 * 60_000;
const AHEAD_MS = 60_000;

const hmac = (key: string | Buffer, text: string): Buffer => createHmac('sha256', key).update(text).digest();

export function telegramUser(launchData: unknown, botToken: string, now = Date.now()): number | null {
  if (typeof launchData !== 'string') return null;
  const fields = new URLSearchParams(launchData);
  const given = Buffer.from(fields.get('hash') ?? '', 'hex');
  fields.delete('hash');
  const signed = [...fields]
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join('\n');
  const expected = hmac(hmac('WebAppData', botToken), signed);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  const age = now - Number(fields.get('auth_date')) * 1000;
  if (!(age <= FRESH_MS && age >= -AHEAD_MS)) return null;
  try {
    const { id } = JSON.parse(fields.get('user') ?? '') as { id?: unknown };
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}
