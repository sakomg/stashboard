import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { downloadImage, dropLogo, logoVersions, sniffImage, storeLogo } from './logos.ts';

interface Pictured {
  id: string;
  url: string | null;
  logo: string | null;
}

const KIND = 'project';
const REPORTED = 'report:';
const RETRY_MS = 6 * 60 * 60 * 1000;
const REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
const PAGE_CHARS = 200_000;
const USUAL_PLACES = ['/apple-touch-icon.png', '/favicon.svg', '/favicon.ico'];

const attribute = (tag: string, name: string): string | null => {
  const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return found ? (found[1] ?? found[2] ?? found[3] ?? '').replaceAll('&amp;', '&') : null;
};

export function iconLinks(html: string, page: string): string[] {
  const icons: { url: string; rank: number }[] = [];
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attribute(tag, 'rel') ?? '').toLowerCase().split(/\s+/);
    const href = attribute(tag, 'href');
    const touch = rel.includes('apple-touch-icon');
    if (!href || !(touch || rel.includes('icon')) || !URL.canParse(href, page)) continue;
    const url = new URL(href, page);
    if (!/^https?:$/.test(url.protocol)) continue;
    const vector = attribute(tag, 'type') === 'image/svg+xml' || url.pathname.endsWith('.svg');
    const size = Number.parseInt(attribute(tag, 'sizes') ?? '', 10) || 0;
    icons.push({ url: url.href, rank: vector ? 10_000 : touch ? 1_000 + size : size });
  }
  return icons.sort((a, b) => b.rank - a.rank).map((i) => i.url);
}

async function candidates(url: string, logo: string | null): Promise<string[]> {
  if (logo) return [logo];
  let linked: string[] = [];
  let page = url;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8_000), headers: { accept: 'text/html' } });
    page = response.url || url;
    linked = iconLinks((await response.text()).slice(0, PAGE_CHARS), page);
  } catch {}
  return [...new Set([...linked, ...USUAL_PLACES.map((path) => new URL(path, page).href)])];
}

export async function fetchProjectLogos(db: DatabaseSync, projects: Pictured[], now = Date.now()): Promise<void> {
  const known = logoVersions(db, KIND);
  await Promise.all(
    projects.map(async (project) => {
      const origin = project.logo ?? project.url;
      if (!origin) return;
      const saved = known.get(project.id);
      if (!project.logo && saved?.name?.startsWith(REPORTED)) return;
      const same = saved?.name === origin;
      const age = now - Date.parse(saved?.triedAt ?? '');
      if (same && age < (saved?.version ? REFRESH_MS : RETRY_MS)) return;
      for (const url of await candidates(origin, project.logo)) {
        const image = await downloadImage(url).catch(() => null);
        if (!image) continue;
        storeLogo(db, { kind: KIND, key: project.id, name: origin, url }, image, now);
        return;
      }
      storeLogo(db, { kind: KIND, key: project.id, name: origin, url: null }, null, now, same);
    }),
  );
}

export function keepReportedLogo(
  db: DatabaseSync,
  project: Pick<Pictured, 'id' | 'logo'>,
  bytes: Buffer,
  now = Date.now(),
): void {
  const type = sniffImage(bytes);
  if (project.logo || !type) return;
  const name = REPORTED + createHash('sha1').update(bytes).digest('hex');
  if (logoVersions(db, KIND).get(project.id)?.name === name) return;
  storeLogo(db, { kind: KIND, key: project.id, name, url: name }, { bytes, type }, now);
}

export const dropProjectLogo = (db: DatabaseSync, id: string): void => dropLogo(db, KIND, id);

export function projectLogos(db: DatabaseSync): Map<string, string> {
  return new Map([...logoVersions(db, KIND)].flatMap(([id, { version }]) => (version ? [[id, version]] : [])));
}
