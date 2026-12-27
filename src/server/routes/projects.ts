import type { FastifyInstance } from 'fastify';
import { parseReport, reportedLogo, type ProjectReport } from '../../domain/projects.ts';
import { errorText } from '../../lib/errors.ts';
import { keepReportedLogo } from '../../services/project-logos.ts';
import { projectFor, projectsView } from '../../services/projects.ts';
import { getUser, saveReport } from '../../storage/index.ts';
import type { Context } from '../context.ts';

const REPORT_BYTES = 16 * 1024;

export function registerProjectRoutes(app: FastifyInstance, ctx: Context): void {
  const { projects } = ctx.config;

  app.get('/api/projects', async (request, reply) => {
    if (!getUser(ctx.db, request.userId)?.admin) {
      return reply.code(403).send({ error: 'Only the admin can see projects' });
    }
    return projectsView(ctx.db, projects);
  });

  app.post<{ Params: { id: string } }>(
    '/api/projects/:id/report',
    { bodyLimit: REPORT_BYTES },
    async (request, reply) => {
      const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
      const project = projectFor(projects, request.params.id, token);
      if (!project) return reply.code(401).send({ error: 'Unknown project or wrong token' });
      let report: ProjectReport;
      try {
        report = parseReport(request.body);
      } catch (err) {
        return reply.code(400).send({ error: errorText(err) });
      }
      saveReport(ctx.db, project.id, report);
      const logo = reportedLogo(request.body);
      if (logo) keepReportedLogo(ctx.db, project, logo);
      return { ok: true };
    },
  );
}
