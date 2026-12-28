const NAME_LENGTH = 40;
const URL_LENGTH = 300;

function shareOf(v: unknown): number {
  if (v === null || v === undefined) return 1;
  if (typeof v !== 'number' || !(v > 0 && v <= 1)) throw new Error('Enter a share above 0 and up to 100%.');
  return v;
}

export function parseProject(body: unknown): { name: string; url: string | null; share: number } {
  const src = record(body);
  const name = typeof src?.name === 'string' ? src.name.trim() : '';
  if (!name) throw new Error('Enter a name for the project.');
  if (name.length > NAME_LENGTH) throw new Error(`Use a name of up to ${NAME_LENGTH} characters.`);
  const url = typeof src?.url === 'string' ? src.url.trim() : '';
  const share = shareOf(src?.share);
  if (!url) return { name, url: null, share };
  if (url.length > URL_LENGTH || !/^https?:\/\//i.test(url) || !URL.canParse(url)) {
    throw new Error('Enter a link that starts with https://, or leave it empty.');
  }
  return { name, url, share };
}

interface Split {
  total: number | null;
  own: number | null;
}

export interface ProjectReport {
  problem: string | null;
  lastTradeAt: string | null;
  day: Split;
  month: Split;
  quarter: Split;
  capital: Split;
}

export function ownedBy(share: number, report: ProjectReport): ProjectReport {
  if (share === 1) return report;
  const part = ({ total, own }: Split): Split => {
    const joint = own ?? total;
    return { total, own: joint === null ? null : joint * share };
  };
  return {
    ...report,
    day: part(report.day),
    month: part(report.month),
    quarter: part(report.quarter),
    capital: part(report.capital),
  };
}

export interface ReportedProject {
  report: ProjectReport;
  receivedAt: string;
  problemSince: string | null;
}

export type ProjectStatus = 'waiting' | 'ok' | 'problem' | 'silent';

export interface Trouble {
  kind: 'silent' | 'problem';
  since: string;
}

const SILENT_AFTER_MS = 5 * 60_000;
const PROBLEM_LENGTH = 200;

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function amount(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('Amounts must be numbers or null');
  return v;
}

function split(v: unknown): Split {
  if (v === null || v === undefined) return { total: null, own: null };
  const src = record(v);
  if (!src) throw new Error('day, month, quarter and capital must be objects with total and own');
  return { total: amount(src.total), own: amount(src.own) };
}

function moment(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const time = typeof v === 'string' ? Date.parse(v) : NaN;
  if (Number.isNaN(time)) throw new Error('lastTradeAt must be an ISO time or null');
  return new Date(time).toISOString();
}

export function parseReport(body: unknown): ProjectReport {
  const src = record(body);
  if (!src) throw new Error('The report must be an object');
  const { problem } = src;
  if (problem !== null && problem !== undefined && typeof problem !== 'string') {
    throw new Error('problem must be text or null');
  }
  return {
    problem: problem?.trim().slice(0, PROBLEM_LENGTH) || null,
    lastTradeAt: moment(src.lastTradeAt),
    day: split(src.day),
    month: split(src.month),
    quarter: split(src.quarter),
    capital: split(src.capital),
  };
}

const LOGO = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/]+={0,2})$/;

export function reportedLogo(body: unknown): Buffer | null {
  const logo = record(body)?.logo;
  const data = typeof logo === 'string' ? LOGO.exec(logo)?.[1] : undefined;
  return data ? Buffer.from(data, 'base64') : null;
}

const since = (iso: string, now: number): number => now - Date.parse(iso);

export function statusOf(project: ReportedProject | null, now: number): ProjectStatus {
  if (!project) return 'waiting';
  if (since(project.receivedAt, now) >= SILENT_AFTER_MS) return 'silent';
  return project.report.problem ? 'problem' : 'ok';
}

export function troubleOf(project: ReportedProject, now: number, listeningSince: number): Trouble | null {
  const status = statusOf(project, now);
  if (status === 'silent') {
    if (now - listeningSince < SILENT_AFTER_MS) return null;
    return { kind: 'silent', since: project.receivedAt };
  }
  if (status !== 'problem' || !project.problemSince || since(project.problemSince, now) < SILENT_AFTER_MS) return null;
  return { kind: 'problem', since: project.problemSince };
}

function lasted(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
}

const clock = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

export function troubleMessage(name: string, trouble: Trouble, report: ProjectReport, now: number): string {
  const time = lasted(since(trouble.since, now));
  const head =
    trouble.kind === 'silent'
      ? `🔴 ${name} has not reported for ${time}.`
      : `🟠 ${name} has had a problem for ${time}: ${report.problem}`;
  return report.lastTradeAt ? `${head}\nLast trade: ${clock(report.lastTradeAt)}` : head;
}

export const recoveredMessage = (name: string, trouble: Trouble, now: number): string =>
  `🟢 ${name} is working again after ${lasted(since(trouble.since, now))}.`;
