import type { FastifyBaseLogger } from 'fastify';
import { watchProjects } from '../services/projects.ts';
import { sendTelegram } from '../sources/telegram.ts';
import type { Context } from './context.ts';
import { miniAppUrl } from './mini-app.ts';

const CHECK_MS = 30_000;

export interface ProjectWatch {
  start: () => void;
}

export function createProjectWatch(ctx: Context, log: FastifyBaseLogger): ProjectWatch {
  const { projects, telegram } = ctx.config;
  return {
    start() {
      if (ctx.demo || !telegram || projects.length === 0) return;
      const listeningSince = Date.now();
      let checking = false;
      const check = async (): Promise<void> => {
        if (checking) return;
        checking = true;
        try {
          await watchProjects(ctx.db, projects, {
            listeningSince,
            send: (text) => sendTelegram(telegram, text, miniAppUrl(ctx, 'projects')),
            warn: (err) => log.warn(err),
          });
        } finally {
          checking = false;
        }
      };
      setInterval(() => void check().catch((err) => log.error(err)), CHECK_MS).unref();
    },
  };
}
