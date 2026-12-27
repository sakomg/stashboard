import type { DatabaseSync } from 'node:sqlite';

export function linkTelegram(db: DatabaseSync, userId: number, telegramId: number, now = Date.now()): void {
  db.exec('BEGIN');
  try {
    const other = linkedUser(db, telegramId);
    if (other !== null && other !== userId) unlinkTelegram(db, other);
    db.prepare('DELETE FROM telegram_links WHERE user_id = ? OR telegram_id = ?').run(userId, telegramId);
    db.prepare('INSERT INTO telegram_links (telegram_id, user_id, linked_at) VALUES (?, ?, ?)').run(
      telegramId,
      userId,
      new Date(now).toISOString(),
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function linkedUser(db: DatabaseSync, telegramId: number): number | null {
  const row = db.prepare('SELECT user_id FROM telegram_links WHERE telegram_id = ?').get(telegramId) as
    { user_id: number } | undefined;
  return row?.user_id ?? null;
}

export function telegramLinked(db: DatabaseSync, userId: number): boolean {
  return db.prepare('SELECT 1 FROM telegram_links WHERE user_id = ?').get(userId) !== undefined;
}

export function unlinkTelegram(db: DatabaseSync, userId: number): void {
  db.prepare('DELETE FROM telegram_links WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND telegram = 1').run(userId);
}
