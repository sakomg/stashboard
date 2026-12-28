import type { FastifyBaseLogger } from 'fastify';
import { projectMessage } from '../domain/notices.ts';
import { pushSubject, pushTo } from '../services/notify.ts';
import { watchProjects, type Watched } from '../services/projects.ts';
import { sendTelegram } from '../sources/telegram.ts';
import { ADMIN_ID, listProjects, subscribedPeople } from '../storage/index.ts';
import type { Context } from './context.ts';
import { miniAppUrl } from './mini-app.ts';

const CHECK_MS = 30_000;

export interface ProjectWatch {
  start: () => void;
}

export function watchedProjects(ctx: Context): Watched[] {
  const { projects, telegram, domain } = ctx.config;
  const viaTelegram = telegram && ((text: string) => sendTelegram(telegram, text, miniAppUrl(ctx, 'projects')));
  const listening = new Set(subscribedPeople(ctx.db));
  return [...projects.map(({ id, name }) => ({ id, name, userId: ADMIN_ID })), ...listProjects(ctx.db, 'all')].flatMap(
    ({ id, name, userId }) => {
      if (viaTelegram && userId === ADMIN_ID) return [{ id, name, send: viaTelegram }];
      if (!listening.has(userId)) return [];
      const send = (text: string) => pushTo(ctx.db, userId, projectMessage(id, text), { subject: pushSubject(domain) });
      return [{ id, name, send }];
    },
  );
}

export function createProjectWatch(ctx: Context, log: FastifyBaseLogger): ProjectWatch {
  return {
    start() {
      if (ctx.demo) return;
      const listeningSince = Date.now();
      let checking = false;
      const check = async (): Promise<void> => {
        if (checking) return;
        checking = true;
        try {
          await watchProjects(ctx.db, watchedProjects(ctx), { listeningSince, warn: (err) => log.warn(err) });
        } finally {
          checking = false;
        }
      };
      setInterval(() => void check().catch((err) => log.error(err)), CHECK_MS).unref();
    },
  };
}
