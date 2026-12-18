import { getJson, HttpError } from '../lib/http.ts';
import type { CollectResult, ContractHint, Holding } from '../domain/types.ts';

export const MIRROR = 'https://mainnet.mirrornode.hedera.com';
export const SAUCERSWAP = 'https://api.saucerswap.finance/tokens';
export const HBAR = '0.0.0';
export const TINYBARS = 1e8;

const LIST_REUSE_MS = 5 * 60_000;
let listed: { tokens: Map<string, Vetted>; at: number } | null = null;

export function resetHederaState(): void {
  listed = null;
}

interface ListedToken {
  id: string;
  symbol: string;
  decimals?: number;
  priceUsd: number | null;
  dueDiligenceComplete: boolean;
}

export interface Vetted {
  symbol: string;
  decimals: number | null;
  price: number | null;
  contract: string | null;
}

export async function vettedTokens(): Promise<Map<string, Vetted>> {
  if (listed && Date.now() - listed.at < LIST_REUSE_MS) return listed.tokens;
  const rows = (await getJson<ListedToken[]>(SAUCERSWAP)).filter((t) => t.dueDiligenceComplete || t.id === HBAR);
  const symbolOf = (t: ListedToken): string => (t.symbol === 'HBAR' && t.id !== HBAR ? 'WHBAR' : t.symbol);
  const shared = new Map<string, number>();
  for (const t of rows) shared.set(symbolOf(t), (shared.get(symbolOf(t)) ?? 0) + 1);
  const tokens = new Map(
    rows.map((t) => [
      t.id,
      {
        symbol: symbolOf(t),
        decimals: t.decimals ?? null,
        price: t.priceUsd,
        contract: shared.get(symbolOf(t)) === 1 ? t.id : null,
      },
    ]),
  );
  listed = { tokens, at: Date.now() };
  return tokens;
}

interface MirrorAccount {
  balance: { balance: number };
  pending_reward?: number;
  deleted?: boolean;
}

interface TokenBalance {
  token_id: string;
  balance: number;
  decimals: number;
}

async function readAccount(id: string): Promise<MirrorAccount> {
  try {
    return await getJson<MirrorAccount>(`${MIRROR}/api/v1/accounts/${id}?transactions=false`);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) throw new Error(`Hedera has no account ${id}`);
    throw err;
  }
}

async function readTokens(id: string): Promise<TokenBalance[]> {
  const balances: TokenBalance[] = [];
  for (let next: string | null = `/api/v1/accounts/${id}/tokens?limit=100`; next;) {
    const page: { tokens: TokenBalance[]; links?: { next: string | null } } = await getJson(`${MIRROR}${next}`);
    balances.push(...page.tokens);
    next = page.links?.next ?? null;
  }
  return balances;
}

export async function collectHedera(id: string): Promise<CollectResult> {
  const account = await readAccount(id);
  if (account.deleted) throw new Error(`Hedera account ${id} is deleted`);
  const balances = await readTokens(id);
  const tokens = await vettedTokens();
  const holdings: Holding[] = [];
  const warnings: string[] = [];
  const contracts: ContractHint[] = [];

  const add = (symbol: string, quantity: number, price: number | null | undefined, type: Holding['type']): boolean => {
    if (!price) {
      warnings.push(`no price for ${quantity} ${symbol}`);
      return false;
    }
    holdings.push({ chain: 'hedera', protocol: null, symbol, quantity, price, value: quantity * price, type });
    return true;
  };

  const hbarPrice = tokens.get(HBAR)?.price;
  if (account.balance.balance > 0) add('HBAR', account.balance.balance / TINYBARS, hbarPrice, 'wallet');
  if (account.pending_reward) add('HBAR', account.pending_reward / TINYBARS, hbarPrice, 'reward');

  for (const b of balances) {
    const token = tokens.get(b.token_id);
    if (!token || b.balance <= 0) continue;
    if (add(token.symbol, b.balance / 10 ** b.decimals, token.price, 'wallet') && token.contract)
      contracts.push({ symbol: token.symbol, chain: 'hedera', address: token.contract });
  }

  return { holdings, warnings, contracts };
}
