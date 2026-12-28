import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { parseProject, parseReport, reportedLogo, type ProjectReport } from '../../domain/projects.ts';
import { errorText } from '../../lib/errors.ts';
import { keepReportedLogo } from '../../services/project-logos.ts';
import { forgetProject, projectsView } from '../../services/projects.ts';
import {
  addProject,
  changeProject,
  listProjects,
  projectFor,
  projectToken,
  saveReport,
  vaultKey,
} from '../../storage/index.ts';
import type { Context } from '../context.ts';

const REPORT_BYTES = 16 * 1024;
const MOST_PROJECTS = 20;
const NOT_FOUND = 'No such project';

function read(request: FastifyRequest, reply: FastifyReply): ReturnType<typeof parseProject> | null {
  try {
    return parseProject(request.body);
  } catch (err) {
    reply.code(400).send({ error: errorText(err) });
    return null;
  }
}

export function registerProjectRoutes(app: FastifyInstance, ctx: Context): void {
  app.get('/api/projects', async (request) => projectsView(ctx.db, listProjects(ctx.db, request.userId)));

  app.post('/api/projects', async (request, reply) => {
    if (listProjects(ctx.db, request.userId).length >= MOST_PROJECTS) {
      return reply.code(409).send({ error: `You can add up to ${MOST_PROJECTS} projects.` });
    }
    const project = read(request, reply);
    if (!project) return reply;
    return { id: addProject(ctx.db, vaultKey(), { userId: request.userId, ...project }), name: project.name };
  });

  app.patch<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
    const project = read(request, reply);
    if (!project) return reply;
    if (!changeProject(ctx.db, request.userId, request.params.id, project)) {
      return reply.code(404).send({ error: NOT_FOUND });
    }
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/token', async (request, reply) => {
    const token = projectToken(ctx.db, vaultKey(), request.userId, request.params.id);
    if (!token) return reply.code(404).send({ error: NOT_FOUND });
    return reply.header('Cache-Control', 'no-store').send({ token });
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
    if (!forgetProject(ctx.db, request.userId, request.params.id)) return reply.code(404).send({ error: NOT_FOUND });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>(
    '/api/projects/:id/report',
    { bodyLimit: REPORT_BYTES },
    async (request, reply) => {
      const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
      const project = projectFor(ctx.db, request.params.id, token);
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
