import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { parseReport, type ProjectReport, type ReportedProject, type Trouble } from '../domain/projects.ts';
import type { Project } from '../lib/config.ts';
import { getSetting, setSetting } from './settings.ts';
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
  share: number;
  logo: string | null;
}

type Editable = Pick<OwnProject, 'name' | 'url' | 'share'>;

const IMPORTED = 'imported_projects';
const COLUMNS = 'SELECT id, user_id AS userId, name, url, share, logo FROM projects';
const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

function insertProject(db: DatabaseSync, key: Buffer, project: OwnProject & { token: string }, now: Date): void {
  const { id, userId, name, url, share, logo, token } = project;
  db.prepare(
    `INSERT OR IGNORE INTO projects (id, user_id, name, url, share, logo, token_hash, sealed, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, userId, name, url, share, logo, hashOf(token), seal(key, token), now.toISOString());
}

export function addProject(
  db: DatabaseSync,
  key: Buffer,
  project: Editable & { userId: number },
  now = new Date(),
): string {
  const id = `p-${randomBytes(8).toString('hex')}`;
  insertProject(db, key, { ...project, id, logo: null, token: randomBytes(32).toString('hex') }, now);
  return id;
}

export function importProjects(
  db: DatabaseSync,
  key: Buffer,
  userId: number,
  projects: Project[],
  now = new Date(),
): void {
  const known = new Set(JSON.parse(getSetting(db, IMPORTED) ?? '[]') as string[]);
  const fresh = projects.filter((p) => !known.has(p.id));
  if (fresh.length === 0) return;
  db.exec('BEGIN');
  try {
    for (const project of fresh) insertProject(db, key, { ...project, userId }, now);
    setSetting(db, IMPORTED, JSON.stringify([...known, ...fresh.map((p) => p.id)]));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function changeProject(db: DatabaseSync, userId: number, id: string, { name, url, share }: Editable): boolean {
  return (
    db
      .prepare('UPDATE projects SET name = ?, url = ?, share = ? WHERE id = ? AND user_id = ?')
      .run(name, url, share, id, userId).changes > 0
  );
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

export function projectFor(db: DatabaseSync, id: string, token: string): Pick<OwnProject, 'id' | 'logo'> | null {
  const row = db.prepare('SELECT id, logo FROM projects WHERE id = ? AND token_hash = ?').get(id, hashOf(token));
  return (row as Pick<OwnProject, 'id' | 'logo'> | undefined) ?? null;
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
