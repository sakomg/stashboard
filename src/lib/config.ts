import { readFileSync } from 'node:fs';
import { errorText } from './errors.ts';

export interface Project {
  id: string;
  name: string;
  url: string;
  logo: string | null;
  token: string;
  share: number;
}

export interface Config {
  zerion: { apiKey: string };
  tonapi: { apiKey: string };
  coingecko: { apiKey: string };
  domain: string;
  projects: Project[];
  telegram: { botToken: string; chatId: string } | null;
  schedule: { balancesMinutes: number; signalsMinutes: number };
  heat: {
    weights: { rsiDaily: number; rsiWeekly: number; funding: number; ma200: number; oiGrowth: number };
    overheated: {
      rsiDaily: number;
      rsiWeekly: number;
      funding8hPct: number;
      ma200Pct: number;
      oiGrowth7dPct: number;
    };
    zones: { neutral: number; warm: number; overheated: number };
  };
}

const DEFAULTS: Pick<Config, 'schedule' | 'heat'> = {
  schedule: { balancesMinutes: 60, signalsMinutes: 240 },
  heat: {
    weights: { rsiDaily: 30, rsiWeekly: 25, funding: 20, ma200: 15, oiGrowth: 10 },
    overheated: { rsiDaily: 70, rsiWeekly: 75, funding8hPct: 0.03, ma200Pct: 50, oiGrowth7dPct: 30 },
    zones: { neutral: 30, warm: 60, overheated: 80 },
  },
};

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function numbers<T extends Record<string, number>>(raw: unknown, defaults: T, path: string): T {
  const src = obj(raw);
  const out: Record<string, number> = { ...defaults };
  for (const key of Object.keys(defaults)) {
    const v = src[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new Error(`config: ${path}.${key} must be a non-negative number`);
    }
    out[key] = v;
  }
  return out as T;
}

const TOKEN_LENGTH = 32;

function projectList(raw: unknown): Project[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('config: projects must be a list');
  const projects = raw.map((item, i) => {
    const src = obj(item);
    const { share = 1 } = src;
    if (typeof share !== 'number' || !(share > 0 && share <= 1)) {
      throw new Error(`config: projects[${i}].share must be above 0 and at most 1`);
    }
    const project = {
      id: str(src.id),
      name: str(src.name),
      url: str(src.url),
      logo: str(src.logo) || null,
      token: str(src.token),
      share,
    };
    const path = `projects[${i}]`;
    if (!/^[a-z0-9-]{1,32}$/.test(project.id)) {
      throw new Error(`config: ${path}.id must be 1 to 32 lower-case letters, digits or dashes`);
    }
    if (!project.name) throw new Error(`config: ${path}.name is missing`);
    if (!/^https?:\/\//.test(project.url)) throw new Error(`config: ${path}.url must start with https://`);
    if (project.logo && !/^https?:\/\//.test(project.logo)) {
      throw new Error(`config: ${path}.logo must start with https://`);
    }
    if (project.token.length < TOKEN_LENGTH) {
      throw new Error(`config: ${path}.token must have at least ${TOKEN_LENGTH} characters`);
    }
    return project;
  });
  if (new Set(projects.map((p) => p.id)).size < projects.length) throw new Error('config: projects share an id');
  return projects;
}

function telegramChat(raw: unknown): Config['telegram'] {
  const src = obj(raw);
  const chatId = typeof src.chatId === 'number' ? String(src.chatId) : str(src.chatId);
  const botToken = str(src.botToken);
  if (!botToken && !chatId) return null;
  if (!botToken || !chatId) throw new Error('config: telegram needs both botToken and chatId');
  return { botToken, chatId };
}

export function loadConfig(path = process.env.CONFIG_PATH ?? 'config.json'): Config {
  let raw: Obj;
  try {
    raw = obj(JSON.parse(readFileSync(path, 'utf8')));
  } catch (err) {
    const reason = errorText(err);
    throw new Error(`Cannot read ${path}: ${reason}\nCreate it with: cp config.example.json config.json`);
  }

  const heat = obj(raw.heat);
  return {
    zerion: { apiKey: str(obj(raw.zerion).apiKey) },
    tonapi: { apiKey: str(obj(raw.tonapi).apiKey) },
    coingecko: { apiKey: str(obj(raw.coingecko).apiKey) },
    domain: str(raw.domain),
    projects: projectList(raw.projects),
    telegram: telegramChat(raw.telegram),
    schedule: numbers(raw.schedule, DEFAULTS.schedule, 'schedule'),
    heat: {
      weights: numbers(heat.weights, DEFAULTS.heat.weights, 'heat.weights'),
      overheated: numbers(heat.overheated, DEFAULTS.heat.overheated, 'heat.overheated'),
      zones: numbers(heat.zones, DEFAULTS.heat.zones, 'heat.zones'),
    },
  };
}
