import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { parseReport, type ProjectReport, type ReportedProject, type Trouble } from '../domain/projects.ts';
import { seal, unseal } from './vault.ts';

interface Row {
  received_at: string;
  report: string;
  problem_since: string | null;
  alerted: string | null;
}

export function saveReport(db: DatabaseSync, id: string, report: ProjectReport, now = new Date()): void {
  const at = now.toISOString();
  db.prepare(
    `INSERT INTO project_reports (id, received_at, report, problem_since) VALUES (:id, :at, :report, :since)
     ON CONFLICT (id) DO UPDATE SET
       received_at = excluded.received_at,
       report = excluded.report,
       problem_since = CASE WHEN excluded.problem_since IS NULL THEN NULL
                            ELSE COALESCE(project_reports.problem_since, excluded.problem_since) END`,
  ).run({ id, at, report: JSON.stringify(report), since: report.problem ? at : null });
}

export function reportOf(db: DatabaseSync, id: string): (ReportedProject & { alerted: Trouble | null }) | null {
  const row = db
    .prepare('SELECT received_at, report, problem_since, alerted FROM project_reports WHERE id = ?')
    .get(id) as Row | undefined;
  if (!row) return null;
  return {
    receivedAt: row.received_at,
    report: parseReport(JSON.parse(row.report)),
    problemSince: row.problem_since,
    alerted: row.alerted ? (JSON.parse(row.alerted) as Trouble) : null,
  };
}

export function noteAlerted(db: DatabaseSync, id: string, trouble: Trouble | null): void {
  db.prepare('UPDATE project_reports SET alerted = ? WHERE id = ?').run(trouble && JSON.stringify(trouble), id);
}

interface OwnProject {
  id: string;
  userId: number;
  name: string;
  url: string | null;
}

const COLUMNS = 'SELECT id, user_id AS userId, name, url FROM projects';
const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

export function addProject(
  db: DatabaseSync,
  key: Buffer,
  { userId, name, url }: Omit<OwnProject, 'id'>,
  now = new Date(),
): string {
  const id = `p-${randomBytes(8).toString('hex')}`;
  const token = randomBytes(32).toString('hex');
  db.prepare(
    'INSERT INTO projects (id, user_id, name, url, token_hash, sealed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, userId, name, url, hashOf(token), seal(key, token), now.toISOString());
  return id;
}

export function listProjects(db: DatabaseSync, owner: number | 'all'): OwnProject[] {
  return (owner === 'all'
    ? db.prepare(`${COLUMNS} ORDER BY rowid`).all()
    : db.prepare(`${COLUMNS} WHERE user_id = ? ORDER BY rowid`).all(owner)) as unknown as OwnProject[];
}

export function projectOwner(db: DatabaseSync, id: string): number | null {
  const row = db.prepare('SELECT user_id FROM projects WHERE id = ?').get(id) as { user_id: number } | undefined;
  return row?.user_id ?? null;
}

export function projectOpens(db: DatabaseSync, id: string, token: string): boolean {
  return Boolean(db.prepare('SELECT 1 FROM projects WHERE id = ? AND token_hash = ?').get(id, hashOf(token)));
}

export function projectToken(db: DatabaseSync, key: Buffer, userId: number, id: string): string | null {
  const row = db.prepare('SELECT sealed FROM projects WHERE id = ? AND user_id = ?').get(id, userId) as
    { sealed: string } | undefined;
  return row ? unseal<string>(key, row.sealed) : null;
}

export function removeProject(db: DatabaseSync, userId: number, id: string): boolean {
  if (db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(id, userId).changes === 0) return false;
  db.prepare('DELETE FROM project_reports WHERE id = ?').run(id);
  return true;
}
