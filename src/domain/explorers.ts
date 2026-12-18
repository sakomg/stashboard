const EVM_EXPLORERS: Record<string, string> = {
  ethereum: 'https://etherscan.io',
  arbitrum: 'https://arbiscan.io',
  optimism: 'https://optimistic.etherscan.io',
  base: 'https://basescan.org',
  polygon: 'https://polygonscan.com',
  'binance-smart-chain': 'https://bscscan.com',
  avalanche: 'https://snowtrace.io',
  xdai: 'https://gnosisscan.io',
  linea: 'https://lineascan.build',
  scroll: 'https://scrollscan.com',
  blast: 'https://blastscan.io',
  mantle: 'https://mantlescan.xyz',
  celo: 'https://celoscan.io',
  sonic: 'https://sonicscan.org',
  unichain: 'https://uniscan.xyz',
  berachain: 'https://berascan.com',
  abstract: 'https://abscan.org',
  'zksync-era': 'https://explorer.zksync.io',
  zora: 'https://explorer.zora.energy',
  robinhood: 'https://robinhoodchain.blockscout.com',
};

const EVM_HASH = /^0x[0-9a-f]{64}$/i;
const TON_HASH = /^[0-9a-f]{64}$/i;
const SOLANA_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const HEDERA_STAMP = /^\d+\.\d{9}$/;

export function explorerLink(source: string, externalId: string | null): string | null {
  if (!externalId) return null;
  const [first, second] = externalId.split(':');
  if (source === 'zerion') {
    if (first === 'solana') return second && SOLANA_SIGNATURE.test(second) ? `https://solscan.io/tx/${second}` : null;
    const explorer = EVM_EXPLORERS[first ?? ''];
    return explorer && second && EVM_HASH.test(second) ? `${explorer}/tx/${second}` : null;
  }
  if (source === 'ton') return first && TON_HASH.test(first) ? `https://tonviewer.com/transaction/${first}` : null;
  if (source === 'hedera')
    return first && HEDERA_STAMP.test(first) ? `https://hashscan.io/mainnet/transaction/${first}` : null;
  return null;
}
