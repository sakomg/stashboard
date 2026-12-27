import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../lib/config.ts';
import { ADMIN_ID, addWallet, openDb, saveReport, saveSignals, type Account } from '../storage/index.ts';
import { heatScore, type Readings } from '../domain/heat.ts';
import type { HoldingType } from '../domain/types.ts';
import { seal, vaultKey } from '../storage/vault.ts';
import { storeLogo } from '../services/logos.ts';
import { seedDemoLots } from './demo-lots.ts';

process.env.DATA_DIR ??= 'data-demo';
process.env.DEMO = '1';

const dir = process.env.DATA_DIR;
for (const suffix of ['', '-wal', '-shm']) rmSync(join(dir, `stashboard.db${suffix}`), { force: true });
const db = openDb(dir);

if (!process.env.CONFIG_PATH) {
  const project = (id: string, name: string) => ({
    id,
    name,
    url: `https://example.com/${id}`,
    token: randomBytes(24).toString('hex'),
  });
  process.env.CONFIG_PATH = join(dir, 'config.json');
  const example = JSON.parse(readFileSync('config.example.json', 'utf8')) as object;
  const projects = [project('market-maker', 'Market maker'), project('grid-bot', 'Grid bot')];
  writeFileSync(process.env.CONFIG_PATH, JSON.stringify({ ...example, projects }));
}
const config = loadConfig();
const DEMO_ICONS = [
  'M10 42h9V26h-9zm17 12h9V14h-9zm17-8h9V22h-9z',
  'M14 14h15v15H14zm21 0h15v15H35zM14 35h15v15H14zm21 0h15v15H35z',
];
config.projects.forEach(({ id, url }, i) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path fill="${['#2f9f83', '#4f8fd0'][i % 2]}" d="M0 0h64v64H0z"/><path fill="#fff" d="${DEMO_ICONS[i % 2]}"/></svg>`;
  storeLogo(
    db,
    { kind: 'project', key: id, name: url, url: null },
    { bytes: Buffer.from(svg), type: 'image/svg+xml' },
    Date.now(),
  );
});

let seed = 20_261_115;
const random = (): number => {
  seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
  return seed / 4_294_967_296;
};

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(bytes: number[]): string {
  let n = BigInt(`0x${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}`);
  let out = '';
  while (n > 0n) {
    out = BASE58[Number(n % 58n)] + out;
    n /= 58n;
  }
  return out;
}
const bytes = (count: number): number[] => Array.from({ length: count }, () => Math.floor(random() * 256));

const hex = (count: number): string =>
  bytes(count)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

function addExchange(userId: number, kind: string, label: string): number {
  const id = Number(
    db
      .prepare("INSERT INTO accounts (user_id, kind, label, address, address_key) VALUES (?, ?, ?, '', 'demo')")
      .run(userId, kind, label).lastInsertRowid,
  );
  db.prepare('INSERT INTO exchange_keys (account_id, key_hint, sealed) VALUES (?, ?, ?)').run(
    id,
    '…demo',
    seal(vaultKey(dir), { apiKey: 'demo', apiSecret: 'demo' }),
  );
  return id;
}

const exchange = addExchange(ADMIN_ID, 'binance', 'Binance');
const ledger: Account = addWallet(db, ADMIN_ID, '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', 'Ledger');
const phantom: Account = addWallet(db, ADMIN_ID, base58([1, ...bytes(31)]), 'Phantom');
const tonkeeper: Account = addWallet(db, ADMIN_ID, `0:${hex(32)}`, 'Tonkeeper');

const TODAY: Record<string, number> = {
  BTC: 65_400,
  ETH: 1_832,
  SOL: 72.6,
  BNB: 597,
  GRAM: 1.05,
  ARB: 0.136,
  LDO: 0.274,
  JUP: 0.41,
  BONK: 0.0000142,
  NOT: 0.000303,
  NVDA: 160.6,
  USDC: 1,
  USDT: 1,
};
const PRICE_OF: Record<string, string> = { WETH: 'ETH', JitoSOL: 'SOL', NVDAB: 'NVDA' };
const RATIO: Record<string, number> = { JitoSOL: 1.16 };

const STEPS = 90 * 4;
const STEP_MS = 6 * 60 * 60_000;
const prices = new Map<string, number[]>();
for (const [symbol, today] of Object.entries(TODAY)) {
  const series = new Array<number>(STEPS + 1);
  series[STEPS] = today;
  const stable = symbol === 'USDC' || symbol === 'USDT';
  const volatility = symbol === 'BONK' || symbol === 'NOT' ? 0.035 : symbol === 'NVDA' ? 0.012 : 0.016;
  for (let i = STEPS - 1; i >= 0; i--) {
    series[i] = stable ? 1 : series[i + 1]! * (1 + 0.0011 + volatility * (random() - 0.5) * 2);
  }
  prices.set(symbol, series);
}
const priceAt = (symbol: string, step: number): number =>
  prices.get(PRICE_OF[symbol] ?? symbol)![step]! * (RATIO[symbol] ?? 1);

interface Position {
  account: number;
  chain: string;
  protocol: string | null;
  symbol: string;
  type: HoldingType;
  quantity: (step: number) => number;
}
const fixed = (q: number) => () => q;
const POSITIONS: Position[] = [
  { account: exchange, chain: 'binance', protocol: 'Spot', symbol: 'BTC', type: 'wallet', quantity: fixed(0.118) },
  { account: exchange, chain: 'binance', protocol: 'Spot', symbol: 'BNB', type: 'wallet', quantity: fixed(3.2) },
  {
    account: exchange,
    chain: 'binance',
    protocol: 'Earn',
    symbol: 'USDT',
    type: 'earn',
    quantity: (step) => (step < 278 ? 2_750 : step < 300 ? 4_150 : step < 318 ? 3_800 : 2_450),
  },
  { account: exchange, chain: 'binance', protocol: 'Earn', symbol: 'SOL', type: 'earn', quantity: fixed(38) },
  { account: exchange, chain: 'binance', protocol: 'Spot', symbol: 'NVDAB', type: 'wallet', quantity: fixed(6) },
  {
    account: ledger.id,
    chain: 'ethereum',
    protocol: null,
    symbol: 'ETH',
    type: 'wallet',
    quantity: (step) => (step < 240 ? 3.1 : 4.2),
  },
  { account: ledger.id, chain: 'ethereum', protocol: null, symbol: 'LDO', type: 'wallet', quantity: fixed(1_150) },
  { account: ledger.id, chain: 'arbitrum', protocol: null, symbol: 'ARB', type: 'wallet', quantity: fixed(3_200) },
  {
    account: ledger.id,
    chain: 'base',
    protocol: null,
    symbol: 'USDC',
    type: 'wallet',
    quantity: (step) => (step < 240 ? 6_111 : 3_900),
  },
  { account: ledger.id, chain: 'arbitrum', protocol: 'Aave V3', symbol: 'WETH', type: 'deposit', quantity: fixed(1.5) },
  {
    account: ledger.id,
    chain: 'arbitrum',
    protocol: 'Aave V3',
    symbol: 'USDC',
    type: 'borrow',
    quantity: fixed(1_000),
  },
  { account: phantom.id, chain: 'solana', protocol: null, symbol: 'SOL', type: 'wallet', quantity: fixed(21) },
  { account: phantom.id, chain: 'solana', protocol: 'Jito', symbol: 'JitoSOL', type: 'staked', quantity: fixed(30) },
  { account: phantom.id, chain: 'solana', protocol: null, symbol: 'JUP', type: 'wallet', quantity: fixed(2_400) },
  {
    account: phantom.id,
    chain: 'solana',
    protocol: null,
    symbol: 'BONK',
    type: 'wallet',
    quantity: (step) => (step < 300 ? 25_000_000 : 48_000_000),
  },
  { account: tonkeeper.id, chain: 'ton', protocol: null, symbol: 'GRAM', type: 'wallet', quantity: fixed(880) },
  { account: tonkeeper.id, chain: 'ton', protocol: null, symbol: 'NOT', type: 'wallet', quantity: fixed(1_400_000) },
];

const addPerson = (name: string): number =>
  Number(db.prepare('INSERT INTO users (name, name_key) VALUES (?, ?)').run(name, name.toLowerCase()).lastInsertRowid);
const held = (
  account: number,
  chain: string,
  protocol: string | null,
  type: HoldingType,
  symbol: string,
  quantity: number,
): Position => ({ account, chain, protocol, symbol, type, quantity: fixed(quantity) });

const mila = addPerson('Mila');
const milaBybit = addExchange(mila, 'bybit', 'Bybit');
const milaCold = addWallet(db, mila, `0x${hex(20)}`, 'Cold').id;
const ben = addPerson('Ben');
const benMain = addWallet(db, ben, base58([1, ...bytes(31)]), 'Main').id;
const benStaking = addWallet(db, ben, base58([1, ...bytes(31)]), 'Staking').id;
const benDegen = addWallet(db, ben, base58([1, ...bytes(31)]), 'Degen').id;
const sora = addPerson('Sora');
const soraTon = addWallet(db, sora, `0:${hex(32)}`, 'Tonkeeper').id;
const soraOkx = addExchange(sora, 'okx', 'OKX');
const kai = addPerson('Kai');
const kaiBinance = addExchange(kai, 'binance', 'Binance');

POSITIONS.push(
  held(milaBybit, 'bybit', 'Unified', 'wallet', 'BTC', 1.45),
  held(milaBybit, 'bybit', 'Unified', 'wallet', 'ETH', 6),
  held(milaBybit, 'bybit', 'Earn', 'earn', 'USDT', 18_000),
  held(milaCold, 'ethereum', null, 'wallet', 'ETH', 8.5),
  held(milaCold, 'base', null, 'wallet', 'USDC', 4_200),
  held(benMain, 'solana', null, 'wallet', 'SOL', 420),
  held(benStaking, 'solana', 'Jito', 'staked', 'JitoSOL', 150),
  held(benDegen, 'solana', null, 'wallet', 'JUP', 18_000),
  held(benDegen, 'solana', null, 'wallet', 'BONK', 300_000_000),
  held(benDegen, 'solana', null, 'wallet', 'USDC', 3_000),
  held(soraTon, 'ton', null, 'wallet', 'GRAM', 6_500),
  held(soraTon, 'ton', null, 'wallet', 'NOT', 9_000_000),
  held(soraOkx, 'okx', 'Trading', 'wallet', 'USDT', 2_100),
  held(soraOkx, 'okx', 'Trading', 'wallet', 'BTC', 0.015),
  held(kaiBinance, 'binance', 'Earn', 'earn', 'USDT', 2_300),
  held(kaiBinance, 'binance', 'Spot', 'wallet', 'NVDAB', 8),
  held(kaiBinance, 'binance', 'Spot', 'wallet', 'BNB', 1),
);

const now = Date.now();
const insertSnapshot = db.prepare('INSERT INTO snapshots (started_at, finished_at) VALUES (?, ?)');
const insertOutcome = db.prepare(
  "INSERT INTO snapshot_accounts (snapshot_id, account_id, status, warnings) VALUES (?, ?, 'ok', '[]')",
);
const insertHolding = db.prepare(
  `INSERT INTO holdings (snapshot_id, account_id, chain, protocol, symbol, type, quantity, price, value_usd)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);
const accounts = [...new Set(POSITIONS.map((p) => p.account))];
db.exec('BEGIN');
for (let step = 0; step <= STEPS; step++) {
  const at = new Date(now - (STEPS - step) * STEP_MS - 60 * 60_000).toISOString();
  const id = Number(insertSnapshot.run(at, at).lastInsertRowid);
  for (const account of accounts) insertOutcome.run(id, account);
  for (const p of POSITIONS) {
    const quantity = p.quantity(step);
    const price = priceAt(p.symbol, step);
    const value = quantity * price * (p.type === 'borrow' ? -1 : 1);
    insertHolding.run(id, p.account, p.chain, p.protocol, p.symbol, p.type, quantity, price, value);
  }
}
db.exec('COMMIT');

const READINGS: Record<string, Readings> = {
  BTC: { rsiDaily: 27, rsiWeekly: 34, funding: 0.004, ma200: -24, oiGrowth: -6 },
  ETH: { rsiDaily: 24, rsiWeekly: 31, funding: 0.002, ma200: -38, oiGrowth: -9 },
  SOL: { rsiDaily: 36, rsiWeekly: 41, funding: 0.006, ma200: -21, oiGrowth: 2 },
  BNB: { rsiDaily: 44, rsiWeekly: 47, funding: 0.008, ma200: -4, oiGrowth: 1 },
  GRAM: { rsiDaily: 45, rsiWeekly: 47, funding: 0.01, ma200: 3, oiGrowth: 0 },
  ARB: { rsiDaily: 31, rsiWeekly: 38, funding: -0.004, ma200: -29, oiGrowth: -3 },
  LDO: { rsiDaily: 39, rsiWeekly: 40, funding: 0.005, ma200: -22, oiGrowth: 0 },
  JUP: { rsiDaily: 52, rsiWeekly: 49, funding: 0.011, ma200: 6, oiGrowth: 4 },
  BONK: { rsiDaily: 79, rsiWeekly: 72, funding: 0.046, ma200: 64, oiGrowth: 38 },
  NOT: { rsiDaily: 67, rsiWeekly: 62, funding: 0.024, ma200: 29, oiGrowth: 14 },
  NVDA: { rsiDaily: 57, rsiWeekly: 55, funding: null, ma200: 9, oiGrowth: null },
};
saveSignals(
  db,
  Object.entries(READINGS).flatMap(([asset, readings]) => {
    const heat = heatScore(readings, config.heat);
    return heat ? [{ asset, time: new Date(now - 40 * 60_000).toISOString(), pair: `${asset}USDT`, ...heat }] : [];
  }),
);
seedDemoLots(db, ADMIN_ID, { exchange, wallet: ledger.id }, now);

const reportDemoProjects = (): void => {
  const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
  saveReport(db, 'market-maker', {
    problem: null,
    lastTradeAt: ago(4),
    day: { total: 86.4, own: 51.2 },
    month: { total: 1_940.75, own: 1_122.3 },
    quarter: { total: 5_312.4, own: 3_068.9 },
    capital: { total: 24_800, own: 13_100 },
  });
  saveReport(db, 'grid-bot', {
    problem: 'Price feed disconnected',
    lastTradeAt: ago(95),
    day: { total: -12.85, own: null },
    month: { total: 214.1, own: null },
    quarter: { total: 1_087.6, own: null },
    capital: { total: 5_300, own: null },
  });
};
reportDemoProjects();
setInterval(reportDemoProjects, 60_000).unref();

console.log(`Demo data written to ${dir}. Nothing in it is real, and the demo does not call any balance API.`);
await import('../main.ts');
