import { createHash, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  ownedBy,
  recoveredMessage,
  statusOf,
  troubleMessage,
  troubleOf,
  type ProjectReport,
  type ProjectStatus,
} from '../domain/projects.ts';
import type { Project } from '../lib/config.ts';
import { projectLogos } from './project-logos.ts';
import { noteAlerted, reportOf } from '../storage/index.ts';

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

export function projectFor(projects: Project[], id: string, token: string): Project | null {
  const project = projects.find((p) => p.id === id);
  const matches = timingSafeEqual(digest(project?.token ?? ''), digest(token));
  return project && matches ? project : null;
}

interface ProjectRow {
  id: string;
  name: string;
  url: string;
  logo: string | null;
  status: ProjectStatus;
  receivedAt: string | null;
  report: ProjectReport | null;
}

export function projectsView(db: DatabaseSync, projects: Project[], now = new Date()): ProjectRow[] {
  const logos = projectLogos(db);
  return projects.map(({ id, name, url, share }) => {
    const reported = reportOf(db, id);
    return {
      id,
      name,
      url,
      logo: logos.get(id) ?? null,
      status: statusOf(reported, now.getTime()),
      receivedAt: reported?.receivedAt ?? null,
      report: reported && ownedBy(share, reported.report),
    };
  });
}

interface WatchOptions {
  listeningSince: number;
  send: (text: string) => Promise<void>;
  warn: (err: unknown) => void;
  now?: number;
}

export async function watchProjects(db: DatabaseSync, projects: Project[], options: WatchOptions): Promise<void> {
  const now = options.now ?? Date.now();
  for (const { id, name } of projects) {
    const reported = reportOf(db, id);
    if (!reported) continue;
    const { alerted, report } = reported;
    const trouble = troubleOf(reported, now, options.listeningSince);
    try {
      if (trouble && !alerted) {
        await options.send(troubleMessage(name, trouble, report, now));
        noteAlerted(db, id, trouble);
      } else if (alerted && statusOf(reported, now) === 'ok') {
        await options.send(recoveredMessage(name, alerted, now));
        noteAlerted(db, id, null);
      }
    } catch (err) {
      options.warn(err);
    }
  }
}
