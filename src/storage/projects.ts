import type { DatabaseSync } from 'node:sqlite';
import { parseReport, type ProjectReport, type ReportedProject, type Trouble } from '../domain/projects.ts';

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
