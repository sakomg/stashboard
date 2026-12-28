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
import { dropProjectLogo, projectLogos } from './project-logos.ts';
import { listProjects, noteAlerted, projectOpens, removeProject, reportOf } from '../storage/index.ts';

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

type Reporter = Pick<Project, 'id' | 'logo'>;

export function projectFor(db: DatabaseSync, projects: Project[], id: string, token: string): Reporter | null {
  if (projectOpens(db, id, token)) return { id, logo: null };
  const project = projects.find((p) => p.id === id);
  const matches = timingSafeEqual(digest(project?.token ?? ''), digest(token));
  return project && matches ? project : null;
}

interface Listed {
  id: string;
  name: string;
  url: string | null;
  share: number;
  own: boolean;
}

export function projectsOf(
  db: DatabaseSync,
  configured: Project[],
  { id, admin }: { id: number; admin: boolean },
): Listed[] {
  return [
    ...(admin ? configured.map((p) => ({ ...p, own: false })) : []),
    ...listProjects(db, id).map((p) => ({ ...p, share: 1, own: true })),
  ];
}

export function forgetProject(db: DatabaseSync, userId: number, id: string): boolean {
  if (!removeProject(db, userId, id)) return false;
  dropProjectLogo(db, id);
  return true;
}

interface ProjectRow {
  id: string;
  name: string;
  url: string | null;
  own: boolean;
  logo: string | null;
  status: ProjectStatus;
  receivedAt: string | null;
  report: ProjectReport | null;
}

export function projectsView(db: DatabaseSync, projects: Listed[], now = new Date()): ProjectRow[] {
  const logos = projectLogos(db);
  return projects.map(({ id, name, url, share, own }) => {
    const reported = reportOf(db, id);
    return {
      id,
      name,
      url,
      own,
      logo: logos.get(id) ?? null,
      status: statusOf(reported, now.getTime()),
      receivedAt: reported?.receivedAt ?? null,
      report: reported && ownedBy(share, reported.report),
    };
  });
}

export interface Watched {
  id: string;
  name: string;
  send: (text: string) => Promise<void>;
}

interface WatchOptions {
  listeningSince: number;
  warn: (err: unknown) => void;
  now?: number;
}

export async function watchProjects(db: DatabaseSync, projects: Watched[], options: WatchOptions): Promise<void> {
  const now = options.now ?? Date.now();
  for (const { id, name, send } of projects) {
    const reported = reportOf(db, id);
    if (!reported) continue;
    const { alerted, report } = reported;
    const trouble = troubleOf(reported, now, options.listeningSince);
    try {
      if (trouble && !alerted) {
        await send(troubleMessage(name, trouble, report, now));
        noteAlerted(db, id, trouble);
      } else if (alerted && statusOf(reported, now) === 'ok') {
        await send(recoveredMessage(name, alerted, now));
        noteAlerted(db, id, null);
      }
    } catch (err) {
      options.warn(err);
    }
  }
}
