import Fastify, { type FastifyInstance } from 'fastify';
import { ADMIN_ID, importProjects, vaultKey } from '../storage/index.ts';
import { registerAccess } from './access.ts';
import { createCollection, type Collection } from './collection.ts';
import type { Context } from './context.ts';
import { createLotSync, type LotSync } from './lots.ts';
import { createProjectWatch, type ProjectWatch } from './project-watch.ts';
import { registerAccountRoutes } from './routes/accounts.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerDashboardRoutes } from './routes/dashboard.ts';
import { registerLotRoutes } from './routes/lots.ts';
import { registerProjectRoutes } from './routes/projects.ts';
import { registerPushRoutes } from './routes/push.ts';
import { registerShareRoutes } from './routes/shares.ts';
import { registerUserRoutes } from './routes/users.ts';
import { buildStamp, registerStatic, staticFiles } from './static.ts';

export function createApp(ctx: Context): {
  app: FastifyInstance;
  collection: Collection;
  lots: LotSync;
  projects: ProjectWatch;
} {
  const app = Fastify({ logger: { level: 'warn' }, trustProxy: process.env.TRUST_PROXY === '1' });
  importProjects(ctx.db, vaultKey(), ADMIN_ID, ctx.config.projects);
  const files = staticFiles(ctx.root);
  const collection = createCollection(ctx, app.log);
  const lots = createLotSync(ctx, collection, app.log);

  registerAccess(app, ctx, files);
  registerStatic(app, ctx, files);
  registerAuthRoutes(app, ctx);
  registerDashboardRoutes(app, ctx, collection, buildStamp(ctx.root));
  registerAccountRoutes(app, ctx, collection);
  registerShareRoutes(app, ctx);
  registerPushRoutes(app, ctx, collection);
  registerUserRoutes(app, ctx);
  registerLotRoutes(app, ctx, lots);
  registerProjectRoutes(app, ctx);
  return { app, collection, lots, projects: createProjectWatch(ctx, app.log) };
}
