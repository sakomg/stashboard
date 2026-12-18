import type { FastifyInstance } from 'fastify';
import { lotsOf } from '../../services/basis.ts';
import { SYNCED_KINDS } from '../../services/lot-sync.ts';
import { addLot, listAccounts, lotSyncStates, removeLot, setLot, type LotPatch } from '../../storage/index.ts';
import type { Context } from '../context.ts';
import type { LotSync } from '../lots.ts';

const DAY_MS = 24 * 60 * 60_000;
const MAX_KEY = 40;
const MAX_NOTE = 120;

const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isNote = (v: unknown): v is string | null => v === null || (typeof v === 'string' && v.length <= MAX_NOTE);

export function registerLotRoutes(app: FastifyInstance, ctx: Context, lots: LotSync): void {
  const own = (userId: number) => listAccounts(ctx.db, userId).filter((a) => SYNCED_KINDS.includes(a.kind));

  app.get<{ Params: { key: string } }>('/api/assets/:key/lots', async (request, reply) => {
    const { key } = request.params;
    if (!key || key.length > MAX_KEY) return reply.code(400).send({ error: 'Unknown asset' });
    return lotsOf(ctx.db, request.userId, ctx.resolveFor(request.userId), key);
  });

  app.post<{
    Params: { key: string };
    Body: { time?: unknown; side?: unknown; quantity?: unknown; price?: unknown; note?: unknown; kind?: unknown };
  }>('/api/assets/:key/lots', async (request, reply) => {
    const { key } = request.params;
    const { time, side, quantity, price, note = null, kind = 'manual' } = request.body ?? {};
    const at = typeof time === 'string' ? Date.parse(time) : NaN;
    if (!key || key.length > MAX_KEY) return reply.code(400).send({ error: 'Unknown asset' });
    if (!Number.isFinite(at) || at > Date.now() + DAY_MS) return reply.code(400).send({ error: 'Enter a past date' });
    if (side !== 'in' && side !== 'out') return reply.code(400).send({ error: 'Choose bought or sold' });
    if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0)
      return reply.code(400).send({ error: 'Enter a quantity above zero' });
    if (price !== null && !isPrice(price)) return reply.code(400).send({ error: 'Enter a price of zero or more' });
    if (!isNote(note)) return reply.code(400).send({ error: `Keep the note under ${MAX_NOTE} characters` });
    if (kind !== 'manual' && kind !== 'opening') return reply.code(400).send({ error: 'Unknown kind of record' });
    const id = addLot(ctx.db, request.userId, {
      kind,
      symbol: key,
      side,
      quantity,
      price,
      time: new Date(at).toISOString(),
      note: note?.trim() || null,
    });
    return { id };
  });

  app.patch<{ Params: { id: string }; Body: { skipped?: unknown; price?: unknown; note?: unknown } }>(
    '/api/lots/:id',
    async (request, reply) => {
      const id = Number(request.params.id);
      const { skipped, price, note } = request.body ?? {};
      const patch: LotPatch = {};
      if (skipped !== undefined) {
        if (typeof skipped !== 'boolean') return reply.code(400).send({ error: 'skipped must be true or false' });
        patch.skipped = skipped;
      }
      if (price !== undefined) {
        if (price !== null && !isPrice(price)) return reply.code(400).send({ error: 'Enter a price of zero or more' });
        patch.setPrice = price;
      }
      if (note !== undefined) {
        if (!isNote(note)) return reply.code(400).send({ error: `Keep the note under ${MAX_NOTE} characters` });
        patch.note = note?.trim() || null;
      }
      if (Object.keys(patch).length === 0) return reply.code(400).send({ error: 'Nothing to change' });
      if (!Number.isInteger(id) || !setLot(ctx.db, request.userId, id, patch))
        return reply.code(404).send({ error: 'No such record' });
      return { ok: true };
    },
  );

  app.delete<{ Params: { id: string } }>('/api/lots/:id', async (request, reply) => {
    const id = Number(request.params.id);
    const outcome = Number.isInteger(id) ? removeLot(ctx.db, request.userId, id) : 'missing';
    if (outcome === 'missing') return reply.code(404).send({ error: 'No such record' });
    if (outcome === 'synced')
      return reply.code(400).send({ error: 'A synced record comes back on the next sync. Leave it out instead.' });
    return { ok: true };
  });

  app.get('/api/lots/sync', async (request) => {
    const accounts = own(request.userId);
    const states = lotSyncStates(
      ctx.db,
      accounts.map((a) => a.id),
    );
    return {
      running: lots.running,
      progress: lots.progressFor(new Set(accounts.map((a) => a.id))),
      gate: lots.gate(request.userId),
      accounts: accounts.map((a) => {
        const mine = states.filter((s) => s.accountId === a.id);
        const synced = mine.map((s) => s.syncedAt).filter((t): t is string => t !== null);
        return {
          id: a.id,
          label: a.label,
          kind: a.kind,
          syncedAt: synced.length > 0 ? synced.sort()[0] : null,
          error: mine.map((s) => s.error).find((e) => e !== null) ?? null,
        };
      }),
    };
  });

  app.post('/api/lots/sync', async (request, reply) => {
    const gate = lots.gate(request.userId);
    if (!gate.allowed) return reply.code(429).send({ error: gate.reason });
    const accounts = own(request.userId);
    if (accounts.length === 0)
      return reply.code(400).send({ error: 'None of your accounts has a history to read yet' });
    await lots.read(request.userId, new Set(accounts.map((a) => a.id)));
    return { ok: true };
  });
}
