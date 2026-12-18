import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explorerLink } from '../../src/domain/explorers.ts';

const EVM = '0x0b1230cef3d4e86eb70514c32ae4f0f88d908562fc6ff63c332c9d02e68f5b3b';
const TON = '97264395bd65a255a429b11326c84128b7d70ffed7949abae3036d506ba38621';
const SOLANA = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
const HEDERA = '1797618716.406200104';

test('a wallet record links to the transaction on its chain explorer', () => {
  assert.equal(explorerLink('zerion', `arbitrum:${EVM}:0`), `https://arbiscan.io/tx/${EVM}`);
  assert.equal(explorerLink('zerion', `ethereum:${EVM}:2`), `https://etherscan.io/tx/${EVM}`);
  assert.equal(explorerLink('zerion', `robinhood:${EVM}:0`), `https://robinhoodchain.blockscout.com/tx/${EVM}`);
  assert.equal(explorerLink('ton', `${TON}:0:1`), `https://tonviewer.com/transaction/${TON}`);
  assert.equal(explorerLink('zerion', `solana:${SOLANA}:1`), `https://solscan.io/tx/${SOLANA}`);
  assert.equal(explorerLink('hedera', `${HEDERA}:0.0.0:move`), `https://hashscan.io/mainnet/transaction/${HEDERA}`);
});

test('records with no public transaction get no link', () => {
  assert.equal(explorerLink('zerion', `some-new-chain:${EVM}:0`), null);
  assert.equal(explorerLink('zerion', 'ethereum:zerion-internal-id:0'), null);
  assert.equal(explorerLink('ton', 'not-a-hash:0:0'), null);
  assert.equal(explorerLink('zerion', `solana:${EVM}:0`), null);
  assert.equal(explorerLink('hedera', '0.0.1234-1797618710-814666298:0.0.0:move'), null);
  assert.equal(explorerLink('bybit:trades', 'BTCUSDT:2290000001257344364:base'), null);
  assert.equal(explorerLink('bybit:transfers', 'deposit:283293029'), null);
  assert.equal(explorerLink('manual', null), null);
});
